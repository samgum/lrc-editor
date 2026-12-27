export interface SpectrogramData {
    values: Uint8Array<ArrayBuffer>;
    vocalMask?: Uint8Array<ArrayBuffer>;
    vocalBands?: number;
    vocalStrength?: Uint8Array<ArrayBuffer>;
    hasStereoVocal?: boolean;
    columns: number;
    bins: number;
    hop: number;
    fftSize: number;
    sampleRate: number;
    estimatedBpm?: number;
}

export const SPECTROGRAM_MAX_DISPLAY_HZ = 6_000;
const VOCAL_BANDS = 64;
const maximumFrequencyBytes = 16 * 1024 * 1024;
const maximumCacheBytes = 20 * 1024 * 1024;
const DB_FLOOR = -56;
const DB_CEIL = -6;
const DB_SPAN = DB_CEIL - DB_FLOOR;

let cached: { source: string; data: SpectrogramData } | undefined;

export const readSpectrogramData = (source: string): SpectrogramData | undefined =>
    cached?.source === source ? cached.data : undefined;
export const cacheSpectrogramData = (source: string, data: SpectrogramData): void => {
    const totalBytes = data.values.byteLength
        + (data.vocalMask?.byteLength ?? 0)
        + (data.vocalStrength?.byteLength ?? 0);
    cached = totalBytes <= maximumCacheBytes ? { source, data } : undefined;
};
export const clearOtherSpectrogramData = (source: string): void => {
    if (cached?.source !== source) cached = undefined;
};

export const spectrogramLayout = (length: number): Pick<SpectrogramData, "fftSize" | "bins" | "hop" | "columns"> => {
    if (!Number.isSafeInteger(length) || length <= 0) throw new Error("INVALID_SPECTRUM_AUDIO");
    const fftSize = 1024;
    const bins = fftSize / 2;
    const hop = Math.max(fftSize / 4, Math.ceil(length * bins / maximumFrequencyBytes));
    const columns = Math.ceil(length / hop);
    return { fftSize, bins, hop, columns };
};

const vocalBandWeight = (freq: number): number => {
    if (freq < 140 || freq > 5_200) return 0;
    if (freq < 260) return (freq - 140) / 120;
    if (freq <= 2_800) return 1;
    return Math.max(0, 1 - (freq - 2_800) / 2_400);
};

const runRadix2Fft = (
    real: Float64Array,
    imaginary: Float64Array,
    twiddleReal: Float64Array,
    twiddleImag: Float64Array,
    fftSize: number,
): void => {
    for (let size = 2; size <= fftSize; size *= 2) {
        const half = size / 2;
        for (let block = 0; block < fftSize; block += size) {
            for (let index = 0; index < half; index++) {
                const left = block + index;
                const right = left + half;
                const unitReal = twiddleReal[half + index];
                const unitImaginary = twiddleImag[half + index];
                const nextReal = unitReal * real[right] - unitImaginary * imaginary[right];
                const nextImaginary = unitReal * imaginary[right] + unitImaginary * real[right];
                real[right] = real[left] - nextReal;
                imaginary[right] = imaginary[left] - nextImaginary;
                real[left] += nextReal;
                imaginary[left] += nextImaginary;
            }
        }
    }
};

const smoothEnvelope = (
    raw: Float32Array,
    frameRate: number,
): Uint8Array<ArrayBuffer> => {
    const columns = raw.length;
    const out = new Uint8Array(columns);
    if (columns === 0) return out;

    // Normalize against the 92nd percentile of active frames so one loud peak doesn't squash the whole song.
    const active: number[] = [];
    const stride = Math.max(1, Math.floor(columns / 2000));
    for (let i = 0; i < columns; i += stride) {
        if (raw[i] > 1e-5) active.push(raw[i]);
    }
    if (active.length === 0) return out;
    active.sort((a, b) => a - b);
    const ref = Math.max(0.004, active[Math.min(active.length - 1, Math.floor(active.length * 0.92))]);

    const attackAlpha = 1 - Math.exp(-1 / Math.max(1, frameRate * 0.045));
    const releaseAlpha = 1 - Math.exp(-1 / Math.max(1, frameRate * 0.16));
    let smooth = 0;
    for (let i = 0; i < columns; i++) {
        const normalized = Math.max(0, Math.min(1.4, raw[i] / ref));
        // Soft floor gate clears low accompaniment leakage while keeping singing entrances responsive.
        const gated = normalized <= 0.14 ? 0 : Math.min(1, (normalized - 0.14) / 0.86);
        const alpha = gated > smooth ? attackAlpha : releaseAlpha;
        smooth += (gated - smooth) * alpha;
        out[i] = Math.max(0, Math.min(255, Math.round(smooth * 255)));
    }
    return out;
};

const temporalSmoothMask = (
    mask: Uint8Array<ArrayBuffer>,
    columns: number,
    bands: number,
    radius: number,
): void => {
    if (columns <= 2 || radius <= 0) return;
    const tmp = new Uint8Array(columns);
    for (let band = 0; band < bands; band++) {
        let sum = 0;
        let count = 0;
        for (let col = 0; col <= Math.min(columns - 1, radius); col++) {
            sum += mask[col * bands + band];
            count += 1;
        }
        for (let col = 0; col < columns; col++) {
            tmp[col] = Math.round(sum / count);
            const removeCol = col - radius;
            if (removeCol >= 0) {
                sum -= mask[removeCol * bands + band];
                count -= 1;
            }
            const addCol = col + radius + 1;
            if (addCol < columns) {
                sum += mask[addCol * bands + band];
                count += 1;
            }
        }
        for (let col = 0; col < columns; col++) {
            mask[col * bands + band] = tmp[col];
        }
    }
};

export const calculateSpectrogram = (channels: readonly Float32Array[], sampleRate: number): SpectrogramData => {
    const length = channels[0]?.length || 0;
    if (!length || !Number.isFinite(sampleRate) || sampleRate <= 0) throw new Error("INVALID_SPECTRUM_AUDIO");
    const { fftSize, bins, hop, columns } = spectrogramLayout(length);
    const values = new Uint8Array(columns * bins);
    const vocalMask = new Uint8Array(columns * VOCAL_BANDS);
    const rawStereoVocal = new Float32Array(columns);
    const rawMonoVocal = new Float32Array(columns);
    const real = new Float64Array(fftSize);
    const imaginary = new Float64Array(fftSize);
    const sideReal = new Float64Array(fftSize);
    const sideImag = new Float64Array(fftSize);
    const power = new Float64Array(bins);
    const midPower = new Float64Array(bins);
    const sidePower = new Float64Array(bins);
    const window = Float64Array.from(
        { length: fftSize },
        (_, index) => 0.5 - 0.5 * Math.cos(2 * Math.PI * index / (fftSize - 1)),
    );
    const reverse = Uint16Array.from({ length: fftSize }, (_, index) => {
        let result = 0;
        for (let bit = 0; bit < 10; bit++) result = result * 2 + (index >>> bit & 1);
        return result;
    });
    const twiddleReal = new Float64Array(fftSize);
    const twiddleImag = new Float64Array(fftSize);
    for (let size = 2; size <= fftSize; size *= 2) {
        const half = size / 2;
        for (let index = 0; index < half; index++) {
            const angle = -2 * Math.PI * index / size;
            twiddleReal[half + index] = Math.cos(angle);
            twiddleImag[half + index] = Math.sin(angle);
        }
    }
    const scaleNorm = 1 / (fftSize / 2);
    const displayMaxHz = Math.max(80, Math.min(SPECTROGRAM_MAX_DISPLAY_HZ, sampleRate / 2));
    const binWeight = Float64Array.from({ length: bins }, (_, bin) => {
        const freq = bin * sampleRate / fftSize;
        if (freq < 120) return 0.25 + 0.75 * (freq / 120);
        if (freq < 220) return 1.0;
        if (freq <= 3_200) return 1.15;
        if (freq <= 6_000) return 1.15 - 0.6 * ((freq - 3_200) / 2_800);
        return 0.35;
    });
    const vocalWeights = Float64Array.from({ length: bins }, (_, bin) => vocalBandWeight(bin * sampleRate / fftSize));

    // Precompute frequency-bin ranges matching the display scale (0 = top/high, VOCAL_BANDS - 1 = bottom/low).
    const bandBinLo = new Int32Array(VOCAL_BANDS);
    const bandBinHi = new Int32Array(VOCAL_BANDS);
    const bandWeight = new Float32Array(VOCAL_BANDS);
    for (let b = 0; b < VOCAL_BANDS; b++) {
        const fHi = spectrumFrequencyAt(b / VOCAL_BANDS, displayMaxHz);
        const fLo = spectrumFrequencyAt((b + 1) / VOCAL_BANDS, displayMaxHz);
        const center = Math.sqrt(Math.max(1, fLo * fHi));
        const lo = Math.max(0, Math.min(bins - 1, Math.floor(fLo * fftSize / sampleRate)));
        const hi = Math.max(lo, Math.min(bins - 1, Math.ceil(fHi * fftSize / sampleRate)));
        bandBinLo[b] = lo;
        bandBinHi[b] = hi;
        bandWeight[b] = vocalBandWeight(center);
    }

    const isStereo = channels.length === 2;
    const ch0 = channels[0];
    const ch1 = isStereo ? channels[1] : undefined;
    let totalMidVocalEnergy = 0;
    let totalSideVocalEnergy = 0;

    for (let column = 0; column < columns; column++) {
        const start = column * hop - fftSize / 2;
        const firstValid = Math.max(0, -start);

        if (isStereo && ch1) {
            // Orthogonal M/S transform preserves exact average stereo power (|M|^2 + |S|^2 = (|L|^2 + |R|^2) / 2)
            // while isolating center-panned lead vocals from wide stereo accompaniment with zero extra FFTs.
            const lastValid = Math.min(fftSize, ch0.length - start, ch1.length - start);
            real.fill(0);
            imaginary.fill(0);
            sideReal.fill(0);
            sideImag.fill(0);
            for (let index = firstValid; index < lastValid; index++) {
                const w = window[index];
                const l = ch0[start + index];
                const r = ch1[start + index];
                const target = reverse[index];
                real[target] = 0.5 * (l + r) * w;
                sideReal[target] = 0.5 * (l - r) * w;
            }
            runRadix2Fft(real, imaginary, twiddleReal, twiddleImag, fftSize);
            runRadix2Fft(sideReal, sideImag, twiddleReal, twiddleImag, fftSize);

            let colStereoVocalSq = 0;
            let colMonoVocalSq = 0;
            let colBassSq = 0;
            let colHighSq = 0;
            let bassCount = 0;
            let highCount = 0;

            for (let bin = 0; bin < bins; bin++) {
                const mp = real[bin] * real[bin] + imaginary[bin] * imaginary[bin];
                const sp = sideReal[bin] * sideReal[bin] + sideImag[bin] * sideImag[bin];
                midPower[bin] = mp;
                sidePower[bin] = sp;
                power[bin] = mp + sp;

                const vw = vocalWeights[bin];
                if (vw > 0) {
                    const midMag = Math.sqrt(mp) * scaleNorm;
                    const sideMag = Math.sqrt(sp) * scaleNorm;
                    totalMidVocalEnergy += mp * vw;
                    totalSideVocalEnergy += sp * vw;
                    const centerExcess = Math.max(0, midMag - sideMag * 1.15);
                    colStereoVocalSq += centerExcess * centerExcess * vw;
                    colMonoVocalSq += (mp + sp) * scaleNorm * scaleNorm * vw;
                } else {
                    const freq = bin * sampleRate / fftSize;
                    if (freq >= 40 && freq < 140) {
                        colBassSq += (mp + sp) * scaleNorm * scaleNorm;
                        bassCount += 1;
                    } else if (freq > 5_200 && freq <= 10_000) {
                        colHighSq += (mp + sp) * scaleNorm * scaleNorm;
                        highCount += 1;
                    }
                }
            }
            const bassRms = bassCount > 0 ? Math.sqrt(colBassSq / bassCount) : 0;
            const highRms = highCount > 0 ? Math.sqrt(colHighSq / highCount) : 0;
            rawStereoVocal[column] = Math.max(0, Math.sqrt(colStereoVocalSq) - bassRms * 0.25 - highRms * 0.4);
            rawMonoVocal[column] = Math.max(0, Math.sqrt(colMonoVocalSq) - bassRms * 0.35 - highRms * 0.5);

            const maskOffset = column * VOCAL_BANDS;
            for (let b = 0; b < VOCAL_BANDS; b++) {
                const weight = bandWeight[b];
                if (weight <= 0) continue;
                const lo = bandBinLo[b];
                const hi = bandBinHi[b];
                let sumMid = 0;
                let sumSide = 0;
                for (let bin = lo; bin <= hi; bin++) {
                    sumMid += midPower[bin];
                    sumSide += sidePower[bin];
                }
                const count = hi - lo + 1;
                const midMag = Math.sqrt(sumMid / count) * scaleNorm;
                const sideMag = Math.sqrt(sumSide / count) * scaleNorm;
                if (midMag < 0.0025) continue;
                const ratio = Math.max(
                    0,
                    Math.min(1, (midMag - sideMag * 0.85) / (midMag + sideMag * 0.35 + 1e-6)),
                );
                // Smooth perceptual curve keeps clear center vocals luminous while suppressing wide pads/reverb.
                const maskVal = Math.pow(ratio, 1.15) * weight;
                vocalMask[maskOffset + b] = Math.max(0, Math.min(255, Math.round(maskVal * 255)));
            }
        } else {
            power.fill(0);
            for (const channel of channels) {
                const lastValid = Math.min(fftSize, channel.length - start);
                real.fill(0);
                for (let index = firstValid; index < lastValid; index++) {
                    real[reverse[index]] = channel[start + index] * window[index];
                }
                imaginary.fill(0);
                runRadix2Fft(real, imaginary, twiddleReal, twiddleImag, fftSize);
                for (let bin = 0; bin < bins; bin++) {
                    power[bin] += real[bin] * real[bin] + imaginary[bin] * imaginary[bin];
                }
            }
            const invChannels = 1 / channels.length;
            let colMonoVocalSq = 0;
            let colBassSq = 0;
            let colHighSq = 0;
            let bassCount = 0;
            let highCount = 0;
            for (let bin = 0; bin < bins; bin++) {
                const p = power[bin] * invChannels;
                power[bin] = p;
                const vw = vocalWeights[bin];
                if (vw > 0) {
                    colMonoVocalSq += p * scaleNorm * scaleNorm * vw;
                } else {
                    const freq = bin * sampleRate / fftSize;
                    if (freq >= 40 && freq < 140) {
                        colBassSq += p * scaleNorm * scaleNorm;
                        bassCount += 1;
                    } else if (freq > 5_200 && freq <= 10_000) {
                        colHighSq += p * scaleNorm * scaleNorm;
                        highCount += 1;
                    }
                }
            }
            const bassRms = bassCount > 0 ? Math.sqrt(colBassSq / bassCount) : 0;
            const highRms = highCount > 0 ? Math.sqrt(colHighSq / highCount) : 0;
            rawMonoVocal[column] = Math.max(0, Math.sqrt(colMonoVocalSq) - bassRms * 0.35 - highRms * 0.5);
        }

        const columnOffset = column * bins;
        for (let bin = 0; bin < bins; bin++) {
            const magnitude = Math.sqrt(power[bin]) * scaleNorm * binWeight[bin];
            const db = 20 * Math.log10(Math.max(1e-12, magnitude));
            const normalized = Math.max(0, Math.min(1, (db - DB_FLOOR) / DB_SPAN));
            values[columnOffset + bin] = Math.round(normalized * 255);
        }
    }

    const frameRate = sampleRate / hop;
    const hasStereoVocal = isStereo && totalSideVocalEnergy > totalMidVocalEnergy * 0.015;
    if (hasStereoVocal) {
        // Temporal smoothing over ~±45 ms crushes short center snare/clap spikes while keeping sung vowels solid.
        const radius = Math.max(1, Math.min(8, Math.round(frameRate * 0.045)));
        temporalSmoothMask(vocalMask, columns, VOCAL_BANDS, radius);
    }

    const vocalStrength = smoothEnvelope(hasStereoVocal ? rawStereoVocal : rawMonoVocal, frameRate);
    const data: SpectrogramData = {
        values,
        ...(hasStereoVocal ? { vocalMask, vocalBands: VOCAL_BANDS } : {}),
        vocalStrength,
        hasStereoVocal,
        columns,
        bins,
        hop,
        fftSize,
        sampleRate,
    };
    data.estimatedBpm = estimateBpmFromSpectrogram(data);
    return data;
};

export const estimateBpmFromSpectrogram = (
    data: Pick<SpectrogramData, "values" | "columns" | "bins" | "hop" | "sampleRate">,
): number | undefined => {
    const frameRate = data.sampleRate / data.hop;
    const duration = data.columns / frameRate;
    if (!Number.isFinite(duration) || duration < 8 || data.columns < 64) return undefined;

    const maxBin = Math.min(data.bins, 96);
    const flux = new Float32Array(data.columns);
    let totalFlux = 0;
    for (let col = 1; col < data.columns; col++) {
        const cur = col * data.bins;
        const prev = (col - 1) * data.bins;
        let sum = 0;
        for (let bin = 2; bin < maxBin; bin += 2) {
            const diff = data.values[cur + bin] - data.values[prev + bin];
            if (diff > 0) sum += diff;
        }
        flux[col] = sum;
        totalFlux += sum;
    }
    if (totalFlux <= 0) return undefined;

    // Subtract local mean so sustained pads don't bias autocorrelation, then evaluate 65..175 BPM.
    const onset = new Float32Array(data.columns);
    const halfWin = Math.max(4, Math.round(frameRate * 0.25));
    for (let col = 0; col < data.columns; col++) {
        const lo = Math.max(0, col - halfWin);
        const hi = Math.min(data.columns - 1, col + halfWin);
        let sum = 0;
        for (let k = lo; k <= hi; k++) sum += flux[k];
        const mean = sum / (hi - lo + 1);
        onset[col] = Math.max(0, flux[col] - mean);
    }

    const analysisCols = Math.min(data.columns, Math.round(frameRate * 90));
    const stride = Math.max(1, Math.floor(analysisCols / 3000));
    let bestBpm = 0;
    let bestScore = 0;
    for (let bpm = 65; bpm <= 175; bpm++) {
        const lag = Math.round(frameRate * 60 / bpm);
        if (lag <= 1 || lag >= analysisCols / 2) continue;
        let score = 0;
        for (let col = 0; col + lag < analysisCols; col += stride) {
            score += onset[col] * onset[col + lag];
        }
        // Slight preference for typical pop/dance 85..155 BPM to avoid half-tempo picks.
        const weight = bpm >= 85 && bpm <= 155 ? 1.08 : 1;
        if (score * weight > bestScore) {
            bestScore = score * weight;
            bestBpm = bpm;
        }
    }
    return bestBpm > 0 ? bestBpm : undefined;
};

export const spectrumFrequencyAt = (fractionFromTop: number, maximum: number): number => {
    const safeMax = Math.max(80, maximum);
    const low = Math.log1p(40 / 300);
    const high = Math.log1p(safeMax / 300);
    return 300 * Math.expm1(high - Math.max(0, Math.min(1, fractionFromTop)) * (high - low));
};

export const spectrumFractionAt = (frequency: number, maximum: number): number => {
    const safeMax = Math.max(80, maximum);
    const low = Math.log1p(40 / 300);
    const high = Math.log1p(safeMax / 300);
    return (high - Math.log1p(frequency / 300)) / (high - low);
};

import { afterEach, describe, expect, it } from "vitest";
import {
    cacheSpectrogramData,
    calculateSpectrogram,
    clearOtherSpectrogramData,
    readSpectrogramData,
    spectrogramLayout,
    spectrumFractionAt,
    spectrumFrequencyAt,
} from "./spectrogram-data.js";

afterEach(() => clearOtherSpectrogramData(""));

describe("independent spectrogram analysis", () => {
    it("locates a known frequency from real PCM samples", () => {
        const rate = 24_000;
        const frequency = 1_000;
        const samples = Float32Array.from(
            { length: rate },
            (_, index) => 0.5 * Math.sin(2 * Math.PI * frequency * index / rate),
        );
        const data = calculateSpectrogram([samples], rate);
        const column = Math.floor(0.5 * rate / data.hop);
        const values = data.values.slice(column * data.bins, (column + 1) * data.bins);
        const strongest = values.indexOf(Math.max(...values));
        expect(strongest * rate / data.fftSize).toBeCloseTo(1_008, -1);
        expect(samples[1]).toBeCloseTo(0.5 * Math.sin(2 * Math.PI * frequency / rate));
    });

    it("does not cancel opposite-phase stereo audio or ignore the right channel", () => {
        const left = Float32Array.from({ length: 2_048 }, (_, index) => 0.5 * Math.sin(2 * Math.PI * index / 24));
        const right = Float32Array.from(left, (sample) => -sample);
        const mono = calculateSpectrogram([left], 24_000);
        expect(calculateSpectrogram([left, right], 24_000).values).toEqual(mono.values);
        expect(Math.max(...calculateSpectrogram([new Float32Array(left.length), right], 24_000).values))
            .toBeGreaterThan(180);
    });

    it("handles silence and audio shorter than an FFT window", () => {
        const quiet = calculateSpectrogram([new Float32Array(200)], 24_000);
        expect(quiet.columns).toBe(1);
        expect(quiet.values.every((value) => value === 0)).toBe(true);
        expect(() => calculateSpectrogram([], 24_000)).toThrow("INVALID_SPECTRUM_AUDIO");
    });

    it("reuses analysis across display changes and evicts other media", () => {
        const data = calculateSpectrogram([new Float32Array(2_048)], 24_000);
        cacheSpectrogramData("track-a", data);
        expect(readSpectrogramData("track-a")).toBe(data);
        expect(readSpectrogramData("track-b")).toBeUndefined();
        clearOtherSpectrogramData("track-b");
        expect(readSpectrogramData("track-a")).toBeUndefined();
    });

    it("keeps the frequency scale invertible and bounded by the real sample rate", () => {
        expect(spectrumFrequencyAt(0, 12_000)).toBeCloseTo(12_000);
        expect(spectrumFrequencyAt(1, 12_000)).toBeCloseTo(40);
        for (const frequency of [100, 500, 1_000, 4_000, 8_000]) {
            expect(spectrumFrequencyAt(spectrumFractionAt(frequency, 12_000), 12_000)).toBeCloseTo(frequency);
        }
    });

    it("bounds frequency-cache size even for hour-long audio", () => {
        for (const samples of [24_000, 24_000 * 600, 24_000 * 3600, 24_000 * 86_400]) {
            const layout = spectrogramLayout(samples);
            expect(layout.columns * layout.bins).toBeLessThanOrEqual(16 * 1024 * 1024);
        }
    });

    it("estimates BPM from rhythmic pulses without failing on silence", () => {
        const rate = 24_000;
        const durationSec = 10;
        const samples = new Float32Array(rate * durationSec);
        // 120 BPM = 0.5s beat interval
        for (let beat = 0; beat < durationSec * 2; beat++) {
            const start = Math.round(beat * 0.5 * rate);
            for (let i = 0; i < 600 && start + i < samples.length; i++) {
                samples[start + i] = 0.8 * Math.sin(2 * Math.PI * 180 * i / rate) * (1 - i / 600);
            }
        }
        const data = calculateSpectrogram([samples], rate);
        expect(data.estimatedBpm).toBeGreaterThanOrEqual(118);
        expect(data.estimatedBpm).toBeLessThanOrEqual(122);
    });

    it("isolates center-panned vocal energy from wide stereo backing and sub-bass", () => {
        const rate = 24_000;
        const durationSec = 2;
        const length = rate * durationSec;
        const left = new Float32Array(length);
        const right = new Float32Array(length);
        // First half: wide opposite-phase backing at 1200 Hz + center sub-bass kick at 80 Hz.
        // Second half: center-panned lead vocal tone at 800 Hz.
        for (let i = 0; i < length; i++) {
            const t = i / rate;
            if (t < 1) {
                const wide = 0.4 * Math.sin(2 * Math.PI * 1_200 * t);
                const bass = 0.4 * Math.sin(2 * Math.PI * 80 * t);
                left[i] = bass + wide;
                right[i] = bass - wide;
            } else {
                const vocal = 0.45 * Math.sin(2 * Math.PI * 800 * t);
                left[i] = vocal;
                right[i] = vocal;
            }
        }
        const data = calculateSpectrogram([left, right], rate);
        expect(data.hasStereoVocal).toBe(true);
        expect(data.vocalMask).toBeDefined();
        expect(data.vocalStrength).toBeDefined();

        const strength = data.vocalStrength!;
        const frameRate = rate / data.hop;
        const backingFrame = Math.floor(0.5 * frameRate);
        const vocalFrame = Math.floor(1.5 * frameRate);
        expect(strength[vocalFrame]).toBeGreaterThan(180);
        expect(strength[backingFrame]).toBeLessThan(60);

        const bands = data.vocalBands!;
        const bassBand = bands - 1;
        expect(data.vocalMask![vocalFrame * bands + bassBand]).toBe(0);
    });

    it("treats dual-mono stereo files as mono fallback and leaves silence at zero vocal strength", () => {
        const rate = 24_000;
        const quiet = calculateSpectrogram([new Float32Array(2_048)], rate);
        expect(quiet.vocalStrength?.every((value) => value === 0)).toBe(true);

        const mono = Float32Array.from({ length: rate }, (_, i) => 0.4 * Math.sin(2 * Math.PI * 600 * i / rate));
        const dualMono = calculateSpectrogram([mono, mono], rate);
        expect(dualMono.hasStereoVocal).toBe(false);
        expect(dualMono.vocalMask).toBeUndefined();
        expect(Math.max(...dualMono.vocalStrength!)).toBeGreaterThan(180);
    });
});

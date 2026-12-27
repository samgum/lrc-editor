import { useEffect, useRef, useState } from "react";
import {
    cacheSpectrogramData,
    readSpectrogramData,
    SPECTROGRAM_MAX_DISPLAY_HZ,
    type SpectrogramData,
    spectrumFractionAt,
    spectrumFrequencyAt,
} from "../utils/spectrogram-data.js";
import type { WaveformViewport } from "./waveform.js";

export const SpectrogramCanvas: React.FC<{
    source: string;
    audio: AudioBuffer | null;
    viewport: WaveformViewport;
    height: number;
    brightness?: number;
    themeColor?: string;
    onUnavailable: () => void;
    onReady?: () => void;
    onBpmDetected?: (bpm: number) => void;
}> = ({ source, audio, viewport, height, brightness = 1, onUnavailable, onReady, onBpmDetected }) => {
    const canvas = useRef<HTMLCanvasElement>(null);
    const [spectrum, setSpectrum] = useState(() => readSpectrogramData(source));

    useEffect(() => {
        const saved = readSpectrogramData(source);
        setSpectrum(saved);
        if (saved || !audio) return;
        let active = true;
        let worker: Worker;
        try {
            worker = new Worker(new URL("../workers/spectrogram.worker.ts", import.meta.url), { type: "module" });
        } catch {
            onUnavailable();
            return;
        }
        const timer = setTimeout(() => {
            if (!active) return;
            worker.terminate();
            onUnavailable();
        }, 30_000);
        worker.onmessage = (event: MessageEvent<{ ok: boolean; data: SpectrogramData }>) => {
            if (!active) return;
            clearTimeout(timer);
            worker.terminate();
            if (!event.data.ok) {
                onUnavailable();
                return;
            }
            cacheSpectrogramData(source, event.data.data);
            setSpectrum(event.data.data);
        };
        worker.onerror = () => {
            if (!active) return;
            clearTimeout(timer);
            worker.terminate();
            onUnavailable();
        };
        try {
            worker.postMessage({
                channels: Array.from({ length: audio.numberOfChannels }, (_, index) => audio.getChannelData(index)),
                sampleRate: audio.sampleRate,
            });
        } catch {
            active = false;
            clearTimeout(timer);
            worker.terminate();
            onUnavailable();
        }
        return () => {
            active = false;
            clearTimeout(timer);
            worker.terminate();
        };
    }, [audio, onUnavailable, source]);

    useEffect(() => {
        if (spectrum?.estimatedBpm) onBpmDetected?.(spectrum.estimatedBpm);
    }, [onBpmDetected, spectrum]);

    useEffect(() => {
        const target = canvas.current;
        if (!target || !spectrum || viewport.width <= 0 || height <= 0) return;
        const frame = requestAnimationFrame(() => {
            try {
                paintSpectrum(target, spectrum, viewport, height, brightness);
                onReady?.();
            } catch {
                onUnavailable();
            }
        });
        return () => cancelAnimationFrame(frame);
    }, [brightness, height, onReady, onUnavailable, spectrum, viewport]);

    return <canvas className="timing-spectrogram" ref={canvas} aria-hidden="true" data-ready={Boolean(spectrum)} />;
};

interface CachedSpectrogramAtlas {
    data: SpectrogramData;
    atlasHeight: number;
    brightnessKey: number;
    tileColumns: number;
    tiles: HTMLCanvasElement[];
}

type ColorStop = readonly [number, number, number, number];

// Calm dark background + cool slate accompaniment palette so non-vocal sounds visually recede.
const BG_STOPS: readonly ColorStop[] = [
    [0.0, 13, 17, 24],
    [0.32, 20, 32, 48],
    [0.62, 34, 62, 92],
    [0.86, 58, 98, 130],
    [1.0, 102, 148, 178],
];

// Warm luminous amber/gold foreground palette reserved for sustained center-vocal formants.
const VOCAL_STOPS: readonly ColorStop[] = [
    [0.0, 13, 17, 24],
    [0.24, 50, 56, 68],
    [0.48, 168, 114, 52],
    [0.74, 232, 168, 68],
    [0.9, 255, 214, 112],
    [1.0, 255, 245, 212],
];

const buildPalette = (stops: readonly ColorStop[]): [Uint8Array, Uint8Array, Uint8Array] => {
    const r = new Uint8Array(256);
    const g = new Uint8Array(256);
    const b = new Uint8Array(256);
    for (let v = 0; v < 256; v++) {
        const strength = v / 255;
        let stopIndex = 0;
        while (stopIndex < stops.length - 2 && strength > stops[stopIndex + 1][0]) {
            stopIndex += 1;
        }
        const [t0, r0, g0, b0] = stops[stopIndex];
        const [t1, r1, g1, b1] = stops[stopIndex + 1];
        const local = t1 > t0 ? Math.max(0, Math.min(1, (strength - t0) / (t1 - t0))) : 0;
        r[v] = Math.round(r0 + (r1 - r0) * local);
        g[v] = Math.round(g0 + (g1 - g0) * local);
        b[v] = Math.round(b0 + (b1 - b0) * local);
    }
    return [r, g, b];
};

const [bgR, bgG, bgB] = buildPalette(BG_STOPS);
const [vocR, vocG, vocB] = buildPalette(VOCAL_STOPS);

const monoVocalFreqWeight = (freq: number): number => {
    if (freq < 180 || freq > 4_800) return 0;
    if (freq < 300) return (freq - 180) / 120;
    if (freq <= 2_600) return 0.78;
    return Math.max(0, 0.78 * (1 - (freq - 2_600) / 2_200));
};

const tileMaxColumns = 4096;
let cachedAtlas: CachedSpectrogramAtlas | null = null;

const getSpectrogramAtlas = (
    data: SpectrogramData,
    displayHeight: number,
    maximum: number,
    brightness: number,
): CachedSpectrogramAtlas => {
    const atlasHeight = Math.max(96, Math.min(200, Math.round(displayHeight)));
    const safeBrightness = Number.isFinite(brightness) ? Math.max(0.25, Math.min(4, brightness)) : 1;
    const brightnessKey = Math.round(safeBrightness * 20);
    if (
        cachedAtlas
        && cachedAtlas.data === data
        && cachedAtlas.atlasHeight === atlasHeight
        && cachedAtlas.brightnessKey === brightnessKey
    ) {
        return cachedAtlas;
    }

    const binFloor = new Int32Array(atlasHeight);
    const binNext = new Int32Array(atlasHeight);
    const binMix = new Float32Array(atlasHeight);
    const maskFloor = new Int32Array(atlasHeight);
    const maskNext = new Int32Array(atlasHeight);
    const maskMix = new Float32Array(atlasHeight);
    const monoWeight = new Float32Array(atlasHeight);
    const vocalBands = data.vocalBands ?? 0;
    const hasMask = Boolean(data.vocalMask && vocalBands > 0);

    for (let y = 0; y < atlasHeight; y++) {
        const fraction = y / Math.max(1, atlasHeight - 1);
        const hz = spectrumFrequencyAt(fraction, maximum);
        const binPos = Math.min(data.bins - 1, Math.max(0, hz * data.fftSize / data.sampleRate));
        const floor = Math.floor(binPos);
        binFloor[y] = floor;
        binNext[y] = Math.min(data.bins - 1, floor + 1);
        binMix[y] = binPos - floor;
        monoWeight[y] = monoVocalFreqWeight(hz);
        if (hasMask) {
            const bandPos = Math.min(vocalBands - 1, Math.max(0, fraction * (vocalBands - 1)));
            const bf = Math.floor(bandPos);
            maskFloor[y] = bf;
            maskNext[y] = Math.min(vocalBands - 1, bf + 1);
            maskMix[y] = bandPos - bf;
        }
    }

    // Soft smoothstep + gain curve keeps the silence floor calm while letting vocal phrases bloom gently.
    const intensityLut = new Uint8Array(256);
    const gate = 0.16;
    for (let v = 0; v < 256; v++) {
        const x = v / 255;
        if (x <= gate) {
            intensityLut[v] = 0;
            continue;
        }
        const t = Math.min(1, (x - gate) / (1 - gate));
        const curved = Math.pow(t, 1.28) * safeBrightness;
        const clamped = Math.max(0, Math.min(1, curved));
        intensityLut[v] = Math.round(clamped * 255);
    }

    // Sample vertical 3-tap average + horizontal 5-tap Gaussian [1, 4, 6, 4, 1] / 16 to eliminate confetti/moire.
    const totalColumns = data.columns;
    const totalTiles = Math.max(1, Math.ceil(totalColumns / tileMaxColumns));
    const tiles: HTMLCanvasElement[] = [];
    const colSampled = new Float32Array(atlasHeight);
    const colSmoothed = new Float32Array(atlasHeight);
    const ring0 = new Float32Array(atlasHeight);
    const ring1 = new Float32Array(atlasHeight);
    const ring2 = new Float32Array(atlasHeight);
    const ring3 = new Float32Array(atlasHeight);
    const ring4 = new Float32Array(atlasHeight);
    const vocalRow = new Float32Array(atlasHeight);

    const sampleColumn = (absCol: number, target: Float32Array): void => {
        const clampedCol = Math.max(0, Math.min(totalColumns - 1, absCol));
        const offset = clampedCol * data.bins;
        for (let y = 0; y < atlasHeight; y++) {
            const b0 = binFloor[y];
            const b1 = binNext[y];
            const m = binMix[y];
            colSampled[y] = data.values[offset + b0] * (1 - m) + data.values[offset + b1] * m;
        }
        // Soft 3-tap vertical smoothing removes sharp aliased ridges on horizontal harmonics.
        for (let y = 0; y < atlasHeight; y++) {
            const up = colSampled[y > 0 ? y - 1 : 0];
            const mid = colSampled[y];
            const dn = colSampled[y + 1 < atlasHeight ? y + 1 : atlasHeight - 1];
            target[y] = up * 0.22 + mid * 0.56 + dn * 0.22;
        }
    };

    const rowBuffers = [ring0, ring1, ring2, ring3, ring4];
    for (let tileIndex = 0; tileIndex < totalTiles; tileIndex++) {
        const colStart = tileIndex * tileMaxColumns;
        const colCount = Math.min(tileMaxColumns, Math.max(1, totalColumns - colStart));
        const tile = document.createElement("canvas");
        tile.width = colCount;
        tile.height = atlasHeight;
        const tileCtx = tile.getContext("2d");
        if (!tileCtx) throw new Error("SPECTROGRAM_CANVAS_UNAVAILABLE");
        const img = tileCtx.createImageData(colCount, atlasHeight);
        const out = img.data;

        for (let slot = 0; slot < 5; slot++) {
            sampleColumn(colStart + slot - 2, rowBuffers[slot]);
        }

        for (let localCol = 0; localCol < colCount; localCol++) {
            const absCol = Math.min(totalColumns - 1, colStart + localCol);
            const r0 = rowBuffers[localCol % 5];
            const r1 = rowBuffers[(localCol + 1) % 5];
            const r2 = rowBuffers[(localCol + 2) % 5];
            const r3 = rowBuffers[(localCol + 3) % 5];
            const r4 = rowBuffers[(localCol + 4) % 5];

            for (let y = 0; y < atlasHeight; y++) {
                colSmoothed[y] = (r0[y] + r4[y] + (r1[y] + r3[y]) * 4 + r2[y] * 6) * 0.0625;
            }

            if (hasMask && data.vocalMask) {
                const maskOffset = absCol * vocalBands;
                for (let y = 0; y < atlasHeight; y++) {
                    const bf = maskFloor[y];
                    const bn = maskNext[y];
                    const bm = maskMix[y];
                    vocalRow[y] = (data.vocalMask[maskOffset + bf] * (1 - bm)
                        + data.vocalMask[maskOffset + bn] * bm) / 255;
                }
            } else {
                for (let y = 0; y < atlasHeight; y++) {
                    vocalRow[y] = monoWeight[y];
                }
            }

            for (let y = 0; y < atlasHeight; y++) {
                const levelIdx = intensityLut[Math.max(0, Math.min(255, Math.round(colSmoothed[y])))];
                const rawVocal = vocalRow[y];
                // Keep vocal highlight clean and restrained unless energy is genuinely present,
                // then lift confirmed vocal harmonics slightly so singing stands out effortlessly.
                const vocalBlend = levelIdx < 16 ? 0 : Math.min(1, rawVocal * Math.min(1, levelIdx / 100));
                const vocIdx = Math.min(255, Math.round(levelIdx * (1 + vocalBlend * 0.28)));
                const invBlend = 1 - vocalBlend;
                const idx = (y * colCount + localCol) * 4;
                out[idx] = Math.round(bgR[levelIdx] * invBlend + vocR[vocIdx] * vocalBlend);
                out[idx + 1] = Math.round(bgG[levelIdx] * invBlend + vocG[vocIdx] * vocalBlend);
                out[idx + 2] = Math.round(bgB[levelIdx] * invBlend + vocB[vocIdx] * vocalBlend);
                out[idx + 3] = 255;
            }

            if (localCol + 1 < colCount) {
                sampleColumn(colStart + localCol + 3, rowBuffers[localCol % 5]);
            }
        }
        tileCtx.putImageData(img, 0, 0);
        tiles.push(tile);
    }

    cachedAtlas = {
        data,
        atlasHeight,
        brightnessKey,
        tileColumns: tileMaxColumns,
        tiles,
    };
    return cachedAtlas;
};

const paintVocalRibbon = (
    context: CanvasRenderingContext2D,
    data: SpectrogramData,
    startCol: number,
    endCol: number,
    width: number,
    height: number,
): void => {
    const strength = data.vocalStrength;
    if (!strength || strength.length === 0 || endCol <= startCol || width <= 0 || height < 80) return;

    const ribbonHeight = Math.max(18, Math.min(30, height * 0.14));
    const baseY = height;
    const stepPx = Math.max(2, Math.floor(width / 360));
    const spanCols = endCol - startCol;

    context.save();
    context.beginPath();
    context.moveTo(0, baseY);
    for (let x = 0; x <= width; x += stepPx) {
        const col = Math.max(0, Math.min(strength.length - 1, Math.round(startCol + (x / width) * spanCols)));
        const value = strength[col] / 255;
        context.lineTo(x, baseY - value * ribbonHeight);
    }
    context.lineTo(width, baseY);
    context.closePath();

    const grad = context.createLinearGradient(0, baseY - ribbonHeight, 0, baseY);
    grad.addColorStop(0, "rgba(255, 214, 112, 0.56)");
    grad.addColorStop(1, "rgba(232, 168, 68, 0.16)");
    context.fillStyle = grad;
    context.fill();

    // Subtle crisp crest line so vocal phrase entrances pop clearly even when zoomed out.
    context.beginPath();
    for (let x = 0; x <= width; x += stepPx) {
        const col = Math.max(0, Math.min(strength.length - 1, Math.round(startCol + (x / width) * spanCols)));
        const value = strength[col] / 255;
        const y = baseY - value * ribbonHeight;
        if (x === 0) context.moveTo(x, y);
        else context.lineTo(x, y);
    }
    context.strokeStyle = "rgba(255, 224, 138, 0.78)";
    context.lineWidth = 1.25;
    context.stroke();
    context.restore();
};

const paintSpectrum = (
    canvas: HTMLCanvasElement,
    data: SpectrogramData,
    viewport: WaveformViewport,
    height: number,
    brightness: number,
): void => {
    const ratio = Math.min(2, window.devicePixelRatio || 1);
    const width = Math.max(1, Math.round(viewport.width * ratio));
    const pixelsHigh = Math.max(1, Math.round(height * ratio));
    const maximum = Math.max(80, Math.min(SPECTROGRAM_MAX_DISPLAY_HZ, data.sampleRate / 2));
    const context = canvas.getContext("2d");
    if (!context) throw new Error("SPECTROGRAM_CANVAS_UNAVAILABLE");
    const atlas = getSpectrogramAtlas(data, height, maximum, brightness);
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== pixelsHigh) canvas.height = pixelsHigh;

    context.fillStyle = "#0d1118";
    context.fillRect(0, 0, width, pixelsHigh);
    context.imageSmoothingEnabled = true;

    const columnsPerSec = data.sampleRate / data.hop;
    const startCol = Math.max(0, viewport.start * columnsPerSec);
    const endCol = Math.min(data.columns, (viewport.start + width / ratio / viewport.pixelsPerSecond) * columnsPerSec);
    const spanCols = endCol - startCol;
    if (spanCols > 0) {
        const firstTile = Math.floor(startCol / atlas.tileColumns);
        const lastTile = Math.min(atlas.tiles.length - 1, Math.floor(endCol / atlas.tileColumns));
        for (let tileIdx = firstTile; tileIdx <= lastTile; tileIdx++) {
            const tile = atlas.tiles[tileIdx];
            const tileColOrigin = tileIdx * atlas.tileColumns;
            const segStart = Math.max(startCol, tileColOrigin);
            const segEnd = Math.min(endCol, tileColOrigin + tile.width);
            if (segEnd <= segStart) continue;
            const dstX = (segStart - startCol) / spanCols * width;
            const dstW = (segEnd - segStart) / spanCols * width;
            context.drawImage(
                tile,
                segStart - tileColOrigin,
                0,
                segEnd - segStart,
                atlas.atlasHeight,
                dstX,
                0,
                dstW,
                pixelsHigh,
            );
        }
    }

    context.save();
    context.scale(ratio, ratio);

    if (spanCols > 0) {
        paintVocalRibbon(context, data, startCol, endCol, viewport.width, height);
    }

    context.font = "600 10px system-ui, sans-serif";
    context.textBaseline = "middle";
    let lastLabel = -Infinity;
    for (const frequency of [6_000, 4_000, 2_000, 1_000, 500, 250, 100]) {
        if (frequency > maximum) continue;
        const y = Math.max(10, Math.min(height - 12, spectrumFractionAt(frequency, maximum) * height));
        if (y - lastLabel < 26) continue;
        const text = frequency >= 1000 ? `${frequency / 1000}k` : String(frequency);
        context.fillStyle = "rgba(13, 17, 24, 0.7)";
        context.fillRect(4, y - 7, 28, 14);
        context.fillStyle = "rgba(196, 208, 226, 0.82)";
        context.fillText(text, 7, y);
        lastLabel = y;
    }
    context.restore();
};

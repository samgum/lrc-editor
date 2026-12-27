import { calculateSpectrogram } from "../utils/spectrogram-data.js";

const worker = self as unknown as DedicatedWorkerGlobalScope & EventTarget;
worker.addEventListener("message", (event) => {
    try {
        const message = (event as MessageEvent<{ channels: Float32Array[]; sampleRate: number }>).data;
        const data = calculateSpectrogram(message.channels, message.sampleRate);
        const transfers: Transferable[] = [data.values.buffer];
        if (data.vocalMask) transfers.push(data.vocalMask.buffer);
        if (data.vocalStrength) transfers.push(data.vocalStrength.buffer);
        worker.postMessage({ ok: true, data }, transfers);
    } catch {
        worker.postMessage({ ok: false });
    }
});

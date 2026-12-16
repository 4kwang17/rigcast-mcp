import { writeFileSync } from 'node:fs';
import { FFMPEG, run } from './encode.js';
export const SR = 48000;
/** Decode any audio file ffmpeg can read to mono float32 PCM at `sr`. */
export async function decodePcm(path, sr = SR) {
    const { stdout } = await run(FFMPEG, ['-v', 'error', '-i', path, '-ac', '1', '-ar', String(sr), '-f', 'f32le', 'pipe:1']);
    const out = new Float32Array(stdout.length / 4);
    for (let i = 0; i < out.length; i++)
        out[i] = stdout.readFloatLE(i * 4);
    return out;
}
/** 16-bit PCM WAV. */
export function writeWav(path, pcm, sr = SR) {
    const n = pcm.length;
    const buf = Buffer.alloc(44 + n * 2);
    buf.write('RIFF', 0);
    buf.writeUInt32LE(36 + n * 2, 4);
    buf.write('WAVE', 8);
    buf.write('fmt ', 12);
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sr, 24);
    buf.writeUInt32LE(sr * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36);
    buf.writeUInt32LE(n * 2, 40);
    for (let i = 0; i < n; i++) {
        const v = Math.max(-1, Math.min(1, pcm[i]));
        buf.writeInt16LE(Math.round(v * 32767), 44 + i * 2);
    }
    writeFileSync(path, buf);
}
/** Mix clips into one track of `seconds` length (soft-clipped). */
export function mix(clips, seconds, sr = SR) {
    const out = new Float32Array(Math.ceil(seconds * sr));
    for (const c of clips) {
        const off = Math.round(c.start * sr);
        for (let i = 0; i < c.pcm.length; i++) {
            const j = off + i;
            if (j >= 0 && j < out.length)
                out[j] += c.pcm[i];
        }
    }
    let peak = 0;
    for (let i = 0; i < out.length; i++)
        peak = Math.max(peak, Math.abs(out[i]));
    if (peak > 1)
        for (let i = 0; i < out.length; i++)
            out[i] = Math.tanh(out[i]);
    return out;
}

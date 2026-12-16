import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { analyzeEmotion, type Emotion, type EmotionResult, type Lang } from './emotion.js';
import { decodePcm, SR } from './audio.js';
import { estimateSeconds } from './lipsync.js';
import { expandHome, isSrtText } from './paths.js';

export interface ScriptLine {
  text: string;
  audio?: string;
  start?: number;
  duration?: number;
  emotion?: Emotion;
  intensity?: number;
  motion?: string;
  expression?: string;
}

export interface ScriptInput {
  lines?: ScriptLine[];
  audio?: string;      // one voice track for the whole clip (with srt)
  srt?: string;        // SRT file path or SRT text
  lang?: Lang | 'auto';
  gap?: number;        // seconds between lines that have no explicit start
  lead_in?: number;    // seconds before the first line
  tail?: number;       // seconds after the last line
  trim_silence?: boolean; // cut leading/trailing silence from per-line audio (default true)
}

export interface TimedLine extends ScriptLine {
  index: number;
  start: number;
  end: number;
  timing: 'given' | 'audio' | 'srt' | 'estimate';
  emo: EmotionResult;
  pcm?: Float32Array;  // decoded line audio (48 kHz mono)
}

export interface TimedScript {
  lines: TimedLine[];
  duration: number;
  globalAudio?: { path: string; pcm: Float32Array };
  warnings: string[];
}

/** Cut leading/trailing silence (below -45 dBFS in 10 ms windows), keeping `pad` seconds. TTS output often starts with a long pause. */
export function trimSilence(pcm: Float32Array, sr = SR, pad = 0.06): Float32Array {
  const win = Math.round(sr * 0.01);
  const thr = Math.pow(10, -45 / 20);
  const loud = (i: number) => {
    let e = 0;
    for (let k = i; k < Math.min(pcm.length, i + win); k++) e += pcm[k] * pcm[k];
    return Math.sqrt(e / win) > thr;
  };
  let a = 0, b = pcm.length;
  while (a < pcm.length && !loud(a)) a += win;
  while (b > a && !loud(Math.max(0, b - win))) b -= win;
  if (a >= b) return pcm;
  return pcm.subarray(Math.max(0, a - Math.round(pad * sr)), Math.min(pcm.length, b + Math.round(pad * sr)));
}

function tc(s: string): number {
  const m = /(\d+):(\d+):(\d+)[,.](\d+)/.exec(s);
  if (!m) throw new Error(`bad SRT timecode "${s}"`);
  return +m[1] * 3600 + +m[2] * 60 + +m[3] + +m[4] / 10 ** m[4].length;
}

/** Parse SRT text into cues. Tags like <i> and {\an8} are stripped. */
export function parseSrt(text: string): { start: number; end: number; text: string }[] {
  const out: { start: number; end: number; text: string }[] = [];
  for (const block of text.replace(/\r/g, '').split(/\n\s*\n/)) {
    const rows = block.split('\n').map((r) => r.trim()).filter(Boolean);
    const ti = rows.findIndex((r) => r.includes('-->'));
    if (ti < 0) continue;
    const [a, b] = rows[ti].split('-->');
    const body = rows.slice(ti + 1).join(' ').replace(/<[^>]+>|\{[^}]*\}/g, '').trim();
    if (!body) continue;
    out.push({ start: tc(a), end: tc(b), text: body });
  }
  return out.sort((x, y) => x.start - y.start);
}

/** Resolve timing + emotion for every line; decodes audio. */
export async function timeScript(input: ScriptInput, baseDir = process.cwd()): Promise<TimedScript> {
  const warnings: string[] = [];
  const gap = input.gap ?? 0.35;
  const leadIn = input.lead_in ?? 0.4;
  const tail = input.tail ?? 0.6;
  const lang = input.lang ?? 'auto';
  const abs = (p: string) => resolve(baseDir, expandHome(p));
  let raw: (ScriptLine & { srtStart?: number; srtEnd?: number })[] = [];
  let globalAudio: TimedScript['globalAudio'];

  if (input.srt) {
    let srtText = input.srt;
    if (!isSrtText(input.srt)) {
      if (!existsSync(abs(input.srt))) throw new Error(`srt file not found: ${abs(input.srt)} (pass an absolute path, a '~/...' path, or the SRT text itself)`);
      srtText = readFileSync(abs(input.srt), 'utf8');
    }
    const cues = parseSrt(srtText);
    if (!cues.length) throw new Error('SRT has no cues');
    const extra = input.lines || [];
    raw = cues.map((c, i) => ({ ...(extra[i] || {}), text: c.text, srtStart: c.start, srtEnd: c.end }));
  } else {
    raw = input.lines || [];
  }
  if (!raw.length) throw new Error('script has no lines');
  if (input.audio) {
    const p = abs(input.audio);
    if (!existsSync(p)) throw new Error(`audio not found: ${p}`);
    globalAudio = { path: p, pcm: await decodePcm(p) };
  }

  const lines: TimedLine[] = [];
  let cursor = leadIn;
  for (let i = 0; i < raw.length; i++) {
    const l = raw[i];
    const emo = analyzeEmotion(l.text, { lang, override: l.emotion, intensity: l.intensity });
    let pcm: Float32Array | undefined;
    if (l.audio) {
      const p = abs(l.audio);
      if (!existsSync(p)) throw new Error(`line ${i + 1}: audio not found: ${p}`);
      pcm = await decodePcm(p);
      if (input.trim_silence !== false) pcm = trimSilence(pcm);
    }
    let start: number, end: number, timing: TimedLine['timing'];
    if (l.srtStart !== undefined) {
      start = l.srtStart; end = l.srtEnd!; timing = 'srt';
    } else {
      start = l.start ?? cursor;
      const dur = pcm ? pcm.length / SR : (l.duration ?? estimateSeconds(l.text, emo.lang));
      end = start + dur;
      timing = l.start !== undefined ? 'given' : pcm ? 'audio' : 'estimate';
    }
    if (lines.length && start < lines[lines.length - 1].start) warnings.push(`line ${i + 1} starts before line ${i}`);
    lines.push({ ...l, index: i, start: +start.toFixed(3), end: +end.toFixed(3), timing, emo, pcm, audio: l.audio ? abs(l.audio) : undefined });
    cursor = end + gap;
  }
  let duration = Math.max(...lines.map((l) => l.end)) + tail;
  if (globalAudio) duration = Math.max(duration, globalAudio.pcm.length / SR);
  return { lines, duration: +duration.toFixed(3), globalAudio, warnings };
}

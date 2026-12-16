import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';

export const FFMPEG = process.env.RIGCAST_FFMPEG || 'ffmpeg';
export const FFPROBE = process.env.RIGCAST_FFPROBE || 'ffprobe';

export interface EncodeOutputs {
  webm?: string;   // VP9 + alpha (yuva420p)
  mov?: string;    // ProRes 4444 + alpha
  pngDir?: string; // PNG sequence (RGBA)
  png?: string;    // single PNG (stills)
  preview?: string; // H.264 MP4 (or PNG for stills) over a background
}

export interface EncodeJob {
  width: number;
  height: number;
  fps: number;
  frames: number;
  outputs: EncodeOutputs;
  audio?: string | null;        // WAV muxed into webm/mov/preview
  background?: string | null;   // '#rrggbb', 'checker' or an image path (preview only)
  threads?: number;
  still?: boolean;
}

function bgInput(bg: string | null | undefined, w: number, h: number, fps: number): { args: string[]; filter: string } {
  if (bg && !bg.startsWith('#') && bg !== 'checker' && existsSync(bg)) {
    return { args: ['-loop', '1', '-framerate', String(fps), '-i', bg], filter: `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=rgba` };
  }
  if (bg === 'checker') {
    const c = Math.max(8, Math.round(Math.min(w, h) / 40));
    return {
      args: ['-f', 'lavfi', '-i', `color=c=0xcfcfcf:s=${w}x${h}:r=${fps}`],
      filter: `geq=lum='if(eq(mod(floor(X/${c})+floor(Y/${c}),2),0),207,160)':cb=128:cr=128,format=rgba`,
    };
  }
  const col = (bg && /^#[0-9a-fA-F]{6}$/.test(bg)) ? '0x' + bg.slice(1) : '0x1d2230';
  return { args: ['-f', 'lavfi', '-i', `color=c=${col}:s=${w}x${h}:r=${fps}`], filter: 'format=rgba' };
}

/** Starts one ffmpeg that reads PNG frames (straight alpha, in order) on stdin and writes every requested output. */
export function startEncoder(job: EncodeJob): { write: (buf: Buffer) => Promise<void>; end: () => Promise<void>; args: string[] } {
  const { width: w, height: h, fps, outputs: o } = job;
  const threads = String(job.threads ?? 4);
  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y',
    '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', 'pipe:0'];
  let next = 1;
  let audioIdx = -1;
  if (job.audio && !job.still) { args.push('-i', job.audio); audioIdx = next++; }
  const wants: string[] = [];
  if (o.webm) wants.push('webm');
  if (o.mov) wants.push('mov');
  if (o.pngDir) wants.push('pngseq');
  if (o.png) wants.push('png');
  if (o.preview) wants.push('preview');
  if (!wants.length) throw new Error('no outputs requested');
  let bgIdx = -1;
  let bgFilter = '';
  if (o.preview) {
    const b = bgInput(job.background, w, h, fps);
    args.push(...b.args); bgIdx = next++; bgFilter = b.filter;
  }
  const labels = wants.map((_, i) => `[v${i}]`);
  let fc = `[0:v]format=rgba${wants.length > 1 ? `,split=${wants.length}${labels.join('')}` : labels[0]}`;
  if (o.preview) {
    const pi = wants.indexOf('preview');
    fc += `;[${bgIdx}:v]${bgFilter}[bg];[bg][v${pi}]overlay=format=auto:shortest=1${o.preview.endsWith('.png') ? ',format=rgb24' : ',format=yuv420p'}[pv]`;
  }
  args.push('-filter_complex', fc);
  const aud = (codec: string[]) => (audioIdx >= 0 ? ['-map', `${audioIdx}:a`, ...codec] : []);
  wants.forEach((k, i) => {
    const lab = k === 'preview' ? '[pv]' : `[v${i}]`;
    if (k === 'webm') {
      args.push('-map', lab, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28',
        '-deadline', 'good', '-cpu-used', '5', '-row-mt', '1', '-threads', threads, '-auto-alt-ref', '0',
        ...aud(['-c:a', 'libopus', '-b:a', '128k']), '-frames:v', String(job.frames), o.webm!);
    } else if (k === 'mov') {
      args.push('-map', lab, '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0',
        '-threads', threads, ...aud(['-c:a', 'pcm_s16le']), '-frames:v', String(job.frames), o.mov!);
    } else if (k === 'pngseq') {
      mkdirSync(o.pngDir!, { recursive: true });
      args.push('-map', lab, '-c:v', 'png', '-pix_fmt', 'rgba', '-start_number', '0', '-f', 'image2', `${o.pngDir}/frame_%05d.png`);
    } else if (k === 'png') {
      args.push('-map', lab, '-frames:v', '1', '-c:v', 'png', '-pix_fmt', 'rgba', '-update', '1', o.png!);
    } else if (k === 'preview') {
      if (o.preview!.endsWith('.png')) args.push('-map', lab, '-frames:v', '1', '-c:v', 'png', '-update', '1', o.preview!);
      else args.push('-map', lab, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-threads', threads,
        '-movflags', '+faststart', ...aud(['-c:a', 'aac', '-b:a', '160k']), '-frames:v', String(job.frames), o.preview!);
    }
  });
  const ff: ChildProcessWithoutNullStreams = spawn(FFMPEG, args, { stdio: ['pipe', 'pipe', 'pipe'] });
  let stderr = '';
  ff.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 20000) stderr = stderr.slice(-20000); });
  const done = new Promise<void>((ok, fail) => {
    ff.on('error', fail);
    ff.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}: ${stderr.trim().slice(-2000)}`))));
  });
  done.catch(() => {});
  let broken: Error | null = null;
  ff.stdin.on('error', (e) => { broken = e; });
  return {
    args,
    write: (buf: Buffer) => new Promise<void>((ok, fail) => {
      if (broken) return fail(new Error(`ffmpeg stopped: ${stderr.trim().slice(-800) || broken.message}`));
      if (ff.stdin.write(buf)) ok(); else ff.stdin.once('drain', ok);
    }),
    end: async () => { ff.stdin.end(); await done; },
  };
}

export function run(cmd: string, args: string[], input?: Buffer): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', fail);
    p.on('close', (code) => (code === 0 ? ok({ stdout: Buffer.concat(out), stderr: err }) : fail(new Error(`${cmd} exited ${code}: ${err.slice(-1500)}`))));
    if (input) p.stdin.end(input); else p.stdin.end();
  });
}

export async function probe(path: string): Promise<any> {
  const { stdout } = await run(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path]);
  return JSON.parse(stdout.toString());
}

/** Frames arrive from the page's encoder pool out of order; hand them to `write` strictly by index. */
export function orderedSink(first: number, write: (buf: Buffer) => Promise<void>) {
  const pending = new Map<number, Buffer>();
  let next = first;
  let chain: Promise<void> = Promise.resolve();
  let count = 0;
  const drain = async () => {
    while (pending.has(next)) {
      const b = pending.get(next)!;
      pending.delete(next);
      next++;
      count++;
      await write(b);
    }
  };
  return {
    push(buf: Buffer, index: number): Promise<void> {
      pending.set(index, buf);
      chain = chain.then(drain);
      return chain;
    },
    get written() { return count; },
    get waiting() { return pending.size; },
  };
}

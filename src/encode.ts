import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants, existsSync, mkdirSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

export const FFMPEG = process.env.RIGCAST_FFMPEG || 'ffmpeg';
export const FFPROBE = process.env.RIGCAST_FFPROBE || 'ffprobe';

/** One line on how to get ffmpeg, current OS first. */
export function ffmpegInstallHint(platform: string = process.platform): string {
  const hints: Record<string, string> = {
    darwin: 'macOS: brew install ffmpeg',
    win32: 'Windows: winget install --id Gyan.FFmpeg -e (then restart the MCP client so it sees the new PATH)',
    linux: 'Debian/Ubuntu: sudo apt install ffmpeg (Fedora: sudo dnf install ffmpeg, Arch: sudo pacman -S ffmpeg)',
  };
  const order = [platform, ...Object.keys(hints).filter((k) => k !== platform)].filter((k) => hints[k]);
  return `Install it - ${order.map((k) => hints[k]).join('; ')} - or set RIGCAST_FFMPEG to the full path of the ffmpeg binary.`;
}

/** The error for a tool binary that cannot be started (ENOENT / EACCES), with install hints for ffmpeg and ffprobe. */
function startError(cmd: string, e: NodeJS.ErrnoException): Error {
  if (cmd === FFMPEG || cmd === FFPROBE) {
    const what = cmd === FFPROBE ? 'ffprobe' : 'ffmpeg';
    return new Error(`${what} could not be started ("${cmd}": ${e.code || e.message}). rigcast needs ffmpeg to read audio and encode video. ${ffmpegInstallHint()}`);
  }
  return e;
}

let checked: Promise<string> | null = null;

/**
 * Checks once per process that ffmpeg starts and answers `-version` (rigcast needs no ffprobe at run time). Call it
 * before launching Chrome so a missing ffmpeg fails in milliseconds with install hints. Only success is cached:
 * after installing ffmpeg the next call checks again. Resolves to ffmpeg's version line.
 */
export function ensureFfmpeg(timeoutMs = 15000): Promise<string> {
  if (!checked) {
    checked = new Promise<string>((ok, fail) => {
      const p = spawn(FFMPEG, ['-hide_banner', '-version'], { stdio: ['ignore', 'pipe', 'pipe'] });
      let out = '';
      const timer = setTimeout(() => { p.kill('SIGKILL'); fail(new Error(`"${FFMPEG} -version" did not answer within ${timeoutMs / 1000} s. ${ffmpegInstallHint()}`)); }, timeoutMs);
      p.stdout.on('data', (d) => { out += d; });
      p.on('error', (e) => { clearTimeout(timer); fail(startError(FFMPEG, e)); });
      p.on('close', (code) => {
        clearTimeout(timer);
        if (code === 0) ok(out.split('\n')[0].trim());
        else fail(new Error(`"${FFMPEG} -version" exited ${code}. ${ffmpegInstallHint()}`));
      });
    });
    checked.catch(() => { checked = null; });
  }
  return checked;
}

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
  background?: string | null;   // '#rrggbb', 'checker', or an image / GIF / video path (preview only; video audio is not used)
  threads?: number;
  still?: boolean;
  /** Called with ffmpeg's count of frames written to the outputs (from -progress, about twice a second). */
  onEncoded?: (frames: number) => void;
}

export type Background =
  | { kind: 'color'; color: string }          // ffmpeg colour, 0xrrggbb
  | { kind: 'checker' }
  | { kind: 'transparent' }                   // stills only: no preview at all (renderClip previews it as 'checker')
  | { kind: 'image'; path: string }
  | { kind: 'video'; path: string };

export const DEFAULT_BACKGROUND = '0x1d2230';
const bgCache = new Map<string, Background>();

/**
 * Reads a background argument: '#rrggbb' / '#rgb', 'checker', 'transparent', or a file. Files must exist, be readable
 * and be something ffmpeg can decode. A still image is repeated; a GIF or video loops (-stream_loop -1) and is cut
 * to the clip's length, without its audio. Throws naming the absolute path instead of falling back to the default
 * colour.
 */
export function classifyBackground(bg: string | null | undefined): Background {
  if (!bg) return { kind: 'color', color: DEFAULT_BACKGROUND };
  if (bg === 'checker') return { kind: 'checker' };
  if (bg === 'transparent') return { kind: 'transparent' };
  if (/^#[0-9a-fA-F]{6}$/.test(bg)) return { kind: 'color', color: '0x' + bg.slice(1) };
  if (/^#[0-9a-fA-F]{3}$/.test(bg)) return { kind: 'color', color: '0x' + [...bg.slice(1)].map((c) => c + c).join('') };
  const p = resolve(bg);
  if (!existsSync(p)) throw new Error(`background not found: ${p} (use "#rrggbb", "checker", or the path of an image, GIF or video)`);
  const st = statSync(p);
  if (!st.isFile()) throw new Error(`background is not a file: ${p}`);
  try { accessSync(p, constants.R_OK); } catch { throw new Error(`background is not readable: ${p}`); }
  const key = `${p}|${st.size}|${st.mtimeMs}`;
  const hit = bgCache.get(key);
  if (hit) return hit;
  // ffmpeg itself (not ffprobe, which rigcast never needed) names the demuxer and the streams on stderr
  const r = spawnSync(FFMPEG, ['-hide_banner', '-nostdin', '-i', p], { encoding: 'utf8', timeout: 20000 });
  if (r.error) throw startError(FFMPEG, r.error as NodeJS.ErrnoException);
  const info = r.stderr || '';
  const fmt = /Input #0, (.+?), from '/.exec(info)?.[1] ?? '';
  if (!fmt || !/Stream #0:\d+.*?: Video: /.test(info)) {
    const why = info.split('\n').filter((l) => /error|invalid/i.test(l)).join(' ').trim().slice(0, 300);
    throw new Error(`background is not an image or video ffmpeg can read: ${p}${why ? ` (${why})` : ''}`);
  }
  // image2 / *_pipe demuxers (png, jpeg, webp, bmp ...) take -loop 1; GIF, APNG and video loop with -stream_loop
  const out: Background = /(_pipe|^image2)$/.test(fmt) ? { kind: 'image', path: p } : { kind: 'video', path: p };
  bgCache.set(key, out);
  return out;
}

function bgInput(bg: string | null | undefined, w: number, h: number, fps: number): { args: string[]; filter: string } {
  const b = classifyBackground(bg);
  const fit = `scale=${w}:${h}:force_original_aspect_ratio=increase,crop=${w}:${h},setsar=1,format=rgba`;
  if (b.kind === 'image') return { args: ['-loop', '1', '-framerate', String(fps), '-i', b.path], filter: fit };
  if (b.kind === 'video') return { args: ['-stream_loop', '-1', '-i', b.path], filter: `setpts=PTS-STARTPTS,fps=${fps},${fit}` };
  if (b.kind === 'checker') {
    const c = Math.max(8, Math.round(Math.min(w, h) / 40));
    return {
      args: ['-f', 'lavfi', '-i', `color=c=0xcfcfcf:s=${w}x${h}:r=${fps}`],
      filter: `geq=lum='if(eq(mod(floor(X/${c})+floor(Y/${c}),2),0),207,160)':cb=128:cr=128,format=rgba`,
    };
  }
  if (b.kind === 'transparent') throw new Error('background "transparent": the preview is an MP4 and has no alpha. The webm / mov / png outputs are transparent already; use "checker" to see the transparency in the preview.');
  return { args: ['-f', 'lavfi', '-i', `color=c=${b.color}:s=${w}x${h}:r=${fps}`], filter: 'format=rgba' };
}

/** Starts one ffmpeg that reads PNG frames (straight alpha, in order) on stdin and writes every requested output. */
export function startEncoder(job: EncodeJob): { write: (buf: Buffer) => Promise<void>; end: () => Promise<void>; args: string[]; readonly error: Error | null; abort: () => void } {
  const { width: w, height: h, fps, outputs: o } = job;
  const threads = String(job.threads ?? 4);
  const args: string[] = ['-hide_banner', '-loglevel', 'error', '-y', ...(job.onEncoded ? ['-progress', 'pipe:1'] : []),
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
  let progressText = '';
  ff.stdout.on('data', (d) => { // always drained, so ffmpeg never blocks on a full stdout pipe
    if (!job.onEncoded) return;
    progressText = (progressText + d.toString()).slice(-4000);
    const all = [...progressText.matchAll(/^frame=(\d+)$/gm)];
    if (all.length) { job.onEncoded(Number(all[all.length - 1][1])); progressText = progressText.slice(all[all.length - 1].index! + 6); }
  });
  // Any failure of the ffmpeg process rejects pending and later write() / end() calls at once (a dead ffmpeg
  // never emits 'drain', so a write waiting for it used to hang the render).
  let failure: Error | null = null;
  let exitedOk = false;
  let rejectFailed!: (e: Error) => void;
  const failed = new Promise<never>((_, fail) => { rejectFailed = fail; });
  failed.catch(() => {});
  const setFailure = (e: Error) => { if (failure || exitedOk) return; failure = e; rejectFailed(e); };
  const tail = (n: number) => stderr.trim().slice(-n);
  const done = new Promise<void>((ok, fail) => {
    ff.on('error', (e) => { setFailure(startError(FFMPEG, e)); fail(failure); });
    ff.on('close', (code, signal) => {
      if (code === 0) { exitedOk = true; ok(); return; }
      setFailure(new Error(`ffmpeg exited ${code ?? signal}: ${tail(2000)}`));
      fail(failure);
    });
  });
  done.catch(() => {});
  // EPIPE: ffmpeg stopped reading. Its 'close' (with the exit code and stderr) normally follows within milliseconds.
  ff.stdin.on('error', (e) => { setTimeout(() => setFailure(new Error(`ffmpeg stopped reading frames: ${tail(800) || e.message}`)), 1000).unref(); });
  return {
    args,
    write: (buf: Buffer) => {
      if (failure) return Promise.reject(failure);
      if (exitedOk) return Promise.reject(new Error('ffmpeg finished before all frames were written'));
      if (ff.stdin.write(buf)) return Promise.resolve();
      return Promise.race([new Promise<void>((ok) => ff.stdin.once('drain', ok)), failed]);
    },
    end: async () => {
      if (failure) throw failure;
      ff.stdin.end();
      await Promise.race([done, failed]);
    },
    /** The ffmpeg failure, if any (ENOENT, a non-zero exit, a broken pipe). */
    get error() { return failure; },
    /** Kill ffmpeg (after a failed render) so it does not wait on stdin forever. */
    abort: () => { if (ff.exitCode === null && !ff.killed) { ff.stdin.destroy(); ff.kill('SIGKILL'); } },
  };
}

export function run(cmd: string, args: string[], input?: Buffer): Promise<{ stdout: Buffer; stderr: string }> {
  return new Promise((ok, fail) => {
    const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const out: Buffer[] = [];
    let err = '';
    p.stdout.on('data', (d: Buffer) => out.push(d));
    p.stderr.on('data', (d) => { err += d.toString(); });
    p.on('error', (e) => fail(startError(cmd, e)));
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

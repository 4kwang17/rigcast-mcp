import { spawn } from 'node:child_process';
import { existsSync, mkdirSync } from 'node:fs';
export const FFMPEG = process.env.RIGCAST_FFMPEG || 'ffmpeg';
export const FFPROBE = process.env.RIGCAST_FFPROBE || 'ffprobe';
function bgInput(bg, w, h, fps) {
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
export function startEncoder(job) {
    const { width: w, height: h, fps, outputs: o } = job;
    const threads = String(job.threads ?? 4);
    const args = ['-hide_banner', '-loglevel', 'error', '-y',
        '-f', 'image2pipe', '-c:v', 'png', '-framerate', String(fps), '-i', 'pipe:0'];
    let next = 1;
    let audioIdx = -1;
    if (job.audio && !job.still) {
        args.push('-i', job.audio);
        audioIdx = next++;
    }
    const wants = [];
    if (o.webm)
        wants.push('webm');
    if (o.mov)
        wants.push('mov');
    if (o.pngDir)
        wants.push('pngseq');
    if (o.png)
        wants.push('png');
    if (o.preview)
        wants.push('preview');
    if (!wants.length)
        throw new Error('no outputs requested');
    let bgIdx = -1;
    let bgFilter = '';
    if (o.preview) {
        const b = bgInput(job.background, w, h, fps);
        args.push(...b.args);
        bgIdx = next++;
        bgFilter = b.filter;
    }
    const labels = wants.map((_, i) => `[v${i}]`);
    let fc = `[0:v]format=rgba${wants.length > 1 ? `,split=${wants.length}${labels.join('')}` : labels[0]}`;
    if (o.preview) {
        const pi = wants.indexOf('preview');
        fc += `;[${bgIdx}:v]${bgFilter}[bg];[bg][v${pi}]overlay=format=auto:shortest=1${o.preview.endsWith('.png') ? ',format=rgb24' : ',format=yuv420p'}[pv]`;
    }
    args.push('-filter_complex', fc);
    const aud = (codec) => (audioIdx >= 0 ? ['-map', `${audioIdx}:a`, ...codec] : []);
    wants.forEach((k, i) => {
        const lab = k === 'preview' ? '[pv]' : `[v${i}]`;
        if (k === 'webm') {
            args.push('-map', lab, '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuva420p', '-b:v', '0', '-crf', '28', '-deadline', 'good', '-cpu-used', '5', '-row-mt', '1', '-threads', threads, '-auto-alt-ref', '0', ...aud(['-c:a', 'libopus', '-b:a', '128k']), '-frames:v', String(job.frames), o.webm);
        }
        else if (k === 'mov') {
            args.push('-map', lab, '-c:v', 'prores_ks', '-profile:v', '4444', '-pix_fmt', 'yuva444p10le', '-vendor', 'apl0', '-threads', threads, ...aud(['-c:a', 'pcm_s16le']), '-frames:v', String(job.frames), o.mov);
        }
        else if (k === 'pngseq') {
            mkdirSync(o.pngDir, { recursive: true });
            args.push('-map', lab, '-c:v', 'png', '-pix_fmt', 'rgba', '-start_number', '0', '-f', 'image2', `${o.pngDir}/frame_%05d.png`);
        }
        else if (k === 'png') {
            args.push('-map', lab, '-frames:v', '1', '-c:v', 'png', '-pix_fmt', 'rgba', '-update', '1', o.png);
        }
        else if (k === 'preview') {
            if (o.preview.endsWith('.png'))
                args.push('-map', lab, '-frames:v', '1', '-c:v', 'png', '-update', '1', o.preview);
            else
                args.push('-map', lab, '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '20', '-pix_fmt', 'yuv420p', '-threads', threads, '-movflags', '+faststart', ...aud(['-c:a', 'aac', '-b:a', '160k']), '-frames:v', String(job.frames), o.preview);
        }
    });
    const ff = spawn(FFMPEG, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    let stderr = '';
    ff.stderr.on('data', (d) => { stderr += d.toString(); if (stderr.length > 20000)
        stderr = stderr.slice(-20000); });
    const done = new Promise((ok, fail) => {
        ff.on('error', fail);
        ff.on('close', (code) => (code === 0 ? ok() : fail(new Error(`ffmpeg exited ${code}: ${stderr.trim().slice(-2000)}`))));
    });
    done.catch(() => { });
    let broken = null;
    ff.stdin.on('error', (e) => { broken = e; });
    return {
        args,
        write: (buf) => new Promise((ok, fail) => {
            if (broken)
                return fail(new Error(`ffmpeg stopped: ${stderr.trim().slice(-800) || broken.message}`));
            if (ff.stdin.write(buf))
                ok();
            else
                ff.stdin.once('drain', ok);
        }),
        end: async () => { ff.stdin.end(); await done; },
    };
}
export function run(cmd, args, input) {
    return new Promise((ok, fail) => {
        const p = spawn(cmd, args, { stdio: ['pipe', 'pipe', 'pipe'] });
        const out = [];
        let err = '';
        p.stdout.on('data', (d) => out.push(d));
        p.stderr.on('data', (d) => { err += d.toString(); });
        p.on('error', fail);
        p.on('close', (code) => (code === 0 ? ok({ stdout: Buffer.concat(out), stderr: err }) : fail(new Error(`${cmd} exited ${code}: ${err.slice(-1500)}`))));
        if (input)
            p.stdin.end(input);
        else
            p.stdin.end();
    });
}
export async function probe(path) {
    const { stdout } = await run(FFPROBE, ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', path]);
    return JSON.parse(stdout.toString());
}
/** Frames arrive from the page's encoder pool out of order; hand them to `write` strictly by index. */
export function orderedSink(first, write) {
    const pending = new Map();
    let next = first;
    let chain = Promise.resolve();
    let count = 0;
    const drain = async () => {
        while (pending.has(next)) {
            const b = pending.get(next);
            pending.delete(next);
            next++;
            count++;
            await write(b);
        }
    };
    return {
        push(buf, index) {
            pending.set(index, buf);
            chain = chain.then(drain);
            return chain;
        },
        get written() { return count; },
        get waiting() { return pending.size; },
    };
}

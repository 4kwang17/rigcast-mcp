#!/usr/bin/env node
// Rebuilds the README media in docs/ from the Kyu sample rig.
//
//   node scripts/make-demo.mjs <folder with line1.wav..line4.wav> [work dir]
//
// The voice lines were made with KRAFTON Raon-Speech-9B (default voice, CC-BY-NC-4.0); any Korean voice
// files work. Captions are burned in here with ffmpeg (system Noto Sans CJK) from the timeline JSON that
// render_clip writes; rigcast itself only renders the character.
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { renderClip, renderStill } from '../dist/render.js';
import { makeSampleRig } from '../dist/mascot.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const voices = resolve(process.argv[2] || '.');
const work = resolve(process.argv[3] || join(root, '.cache', 'demo'));
const docs = join(root, 'docs');
mkdirSync(work, { recursive: true });
mkdirSync(docs, { recursive: true });
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', ...a], { stdio: 'inherit' });
const FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc';

const rig = join(root, 'examples', 'kyu', 'kyu.json');
if (!existsSync(rig)) await makeSampleRig(join(root, 'examples', 'kyu'));

// 1) a plain "shorts" backdrop: the content screen up top, room for captions, the host in the corner
const bg = join(work, 'bg.png');
const bars = [[150, 470], [300, 340], [450, 560], [600, 270], [750, 410], [900, 200]];
const barFx = bars.map(([x, h], i) => `drawbox=x=${x - 50}:y=${850 - h}:w=100:h=${h}:color=${i % 2 ? '0xff6b4a' : '0x3fe0b0'}@0.9:t=fill`).join(',');
ff('-f', 'lavfi', '-i', 'gradients=s=1080x1920:c0=0x1b2440:c1=0x3a2d63:x0=0:y0=0:x1=1080:y1=1920:nb_colors=2',
  '-vf', `drawgrid=w=90:h=90:t=2:c=white@0.05,drawbox=x=60:y=150:w=960:h=740:color=0x0f1428@0.85:t=fill,drawbox=x=60:y=150:w=960:h=740:color=white@0.25:t=4,drawgrid=x=60:y=150:w=960:h=74:t=1:c=white@0.06,${barFx}`,
  '-frames:v', '1', bg);

// 2) the character clip
const lines = [
  { text: '안녕! 나는 큐야. 코드만으로 움직이는 숏츠 진행자!', audio: join(voices, 'line1.wav'), motion: 'wave' },
  { text: '헐, 배경이 진짜 투명하다고?', audio: join(voices, 'line2.wav') },
  { text: '렌더가 끝나면 나 혼자 남는 거야? 좀 슬프다.', audio: join(voices, 'line3.wav') },
  { text: '괜찮아! 편집기에 바로 올리면 되니까!', audio: join(voices, 'line4.wav'), motion: 'nod' },
];
const r = await renderClip({
  model: rig, preset: 'wipe-right', placement: { height: 0.44 }, script: { lines, gap: 0.3, lead_in: 0.3, tail: 0.5 },
  formats: ['webm', 'preview'], background: bg, outDir: work, name: 'demo',
});
writeFileSync(join(work, 'demo.result.json'), JSON.stringify(r, null, 2));
console.log(JSON.stringify({ duration: r.duration, frames: r.frames, render_seconds: r.render_seconds, lines: r.lines.map((l) => [l.start, l.end, l.emotion]) }));

// 3) captions from the timeline, then the README media
const esc = (s) => s.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\u2019").replace(/,/g, '\\,');
const cap = r.lines.map((l) => {
  const words = l.text.split(' ');
  const mid = Math.ceil(words.length / 2);
  const rows = l.text.length > 16 ? [words.slice(0, mid).join(' '), words.slice(mid).join(' ')] : [l.text];
  return rows.map((row, k) => `drawtext=fontfile=${FONT}:text='${esc(row)}':fontsize=64:fontcolor=white:borderw=7:bordercolor=0x1b2440:x=(w-text_w)/2:y=${940 + k * 84}:enable='between(t,${l.start},${l.end + 0.25})'`).join(',');
}).join(',');
const captioned = join(work, 'demo.captioned.mp4');
ff('-i', r.outputs.preview, '-vf', cap, '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-pix_fmt', 'yuv420p', '-c:a', 'copy', '-threads', '4', captioned);
ff('-i', captioned, '-vf', 'scale=540:960:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '27', '-pix_fmt', 'yuv420p',
  '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', '-threads', '4', join(docs, 'demo.mp4'));
const pal = join(work, 'palette.png');
ff('-i', captioned, '-vf', 'fps=12,scale=360:640:flags=lanczos,palettegen=max_colors=128:stats_mode=diff', pal);
ff('-i', captioned, '-i', pal, '-lavfi', 'fps=12,scale=360:640:flags=lanczos[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=4:diff_mode=rectangle', join(docs, 'demo.gif'));

// 4) proof of transparency: a frame of the alpha WebM (decoded with libvpx to keep alpha) over a checkerboard
const t = (r.lines[1].start + r.lines[1].end) / 2;
const frame = join(work, 'alpha-frame.png');
ff('-c:v', 'libvpx-vp9', '-ss', String(t), '-i', r.outputs.webm, '-frames:v', '1', '-pix_fmt', 'rgba', frame);
ff('-f', 'lavfi', '-i', 'color=c=0xcfcfcf:s=1080x1920', '-i', frame, '-filter_complex',
  "[0:v]geq=lum='if(eq(mod(floor(X/40)+floor(Y/40),2),0),207,150)':cb=128:cr=128,format=rgba[c];[c][1:v]overlay=format=auto,crop=1080:900:0:1020,scale=540:-2",
  '-frames:v', '1', join(docs, 'alpha-check.png'));
writeFileSync(join(docs, 'webm-ffprobe.txt'), execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,pix_fmt:stream_tags=alpha_mode', '-of', 'default=nw=1', r.outputs.webm]).toString());

// 5) every emotion of the rig, one render_still each
const emos = ['neutral', 'happy', 'surprised', 'sad', 'angry', 'embarrassed', 'thinking'];
const stills = [];
for (const e of emos) {
  const s = await renderStill({ model: rig, preset: 'wipe-tile', width: 360, height: 480, emotion: e, time: 1.0, background: 'transparent', outDir: work, name: `emo-${e}` });
  stills.push(s.png);
}
ff(...stills.flatMap((p) => ['-i', p]), '-filter_complex', `${stills.map((_, i) => `[${i}:v]`).join('')}hstack=${stills.length},scale=1400:-2[h];color=c=0xf4efe6:s=1400x267[bgc];[bgc][h]overlay=format=auto`, '-frames:v', '1', join(docs, 'emotions.png'));
console.log('docs written:', readFileSync(join(docs, 'webm-ffprobe.txt'), 'utf8').trim().replace(/\n/g, ' | '));

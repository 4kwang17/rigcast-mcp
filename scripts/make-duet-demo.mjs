#!/usr/bin/env node
// Rebuilds the README hero: docs/hero.gif, docs/hero.mp4, docs/hero-alpha.png and docs/social-preview.png.
//
//   npm run build && node scripts/make-duet-demo.mjs <voice dir> [work dir] [docs dir]
//
// The voice dir holds kyu1.wav, tally2.wav, kyu3.wav and tally6.wav (Raon-Speech-9B default voice; Tally's takes
// pitched up about 3 semitones with ffmpeg). Everything the characters do comes from ONE render_dialogue call over
// stdio, made with the official MCP SDK client exactly as an MCP host would make it (printed below). This script only
// dresses the call's preview MP4 for the README, from files the same call returned:
//   - captions from the speaker-labelled SRT sidecar, with an English gloss under each Korean line;
//   - a two-lane strip from the timeline JSON: each host's lines, the listener's nods and mirrored emotions, a playhead.
// Needs ffmpeg with libass and libvpx, and the Noto Sans CJK KR font (fonts are not shipped; any CJK font works).
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const voices = resolve(process.argv[2] || '');
if (!process.argv[2] || !existsSync(join(voices, 'kyu1.wav'))) { console.error('usage: make-duet-demo.mjs <voice dir with kyu1/tally2/kyu3/tally6.wav> [work dir] [docs dir]'); process.exit(2); }
const work = resolve(process.argv[3] || join(root, '.cache', 'duet-demo'));
const docs = resolve(process.argv[4] || join(root, 'docs'));
mkdirSync(work, { recursive: true });
mkdirSync(docs, { recursive: true });
const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-v', 'error', '-y', '-threads', '4', ...a], { stdio: 'inherit' });

const W = 1080, H = 1920;
const KYU = '#ff7a45', TALLY = '#3ccfa8';
const LINES = [
  { speaker: 'kyu', text: '안녕! 오늘은 탤리랑 둘이서 진행할게.', audio: 'kyu1.wav', motion: 'wave', gloss: "Hi! Today I'm hosting with Tally." },
  { speaker: 'tally', text: '헐, 진짜? 나도 나오는 거야?', audio: 'tally2.wav', gloss: "Wait, really? I'm in it too?" },
  { speaker: 'kyu', text: '응. 대본 한 번이면, 둘이 주고받는 영상이 나와.', audio: 'kyu3.wav', gloss: 'Yep. One script, and out comes a clip of us going back and forth.' },
  { speaker: 'tally', text: '와, 대박! 우리 진짜 방송 같다!', audio: 'tally6.wav', gloss: 'Whoa! We look like a real show!' },
];

// 1) backdrop: a plain gradient with a faint grid (no third-party art)
const bg = join(work, 'bg.png');
ff('-f', 'lavfi', '-i', `gradients=s=${W}x${H}:c0=0x11162e:c1=0x2d2350:x0=0:y0=0:x1=0:y1=${H}:nb_colors=2`,
  '-vf', 'drawgrid=w=60:h=60:t=1:c=white@0.035', '-frames:v', '1', bg);

// 2) the one tool call
const args = {
  cast: [{ id: 'kyu', name: '큐', model: 'builtin:kyu' }, { id: 'tally', name: '탤리', model: 'builtin:tally' }],
  script: { gap: 0.3, lines: LINES.map(({ gloss, audio, ...l }) => ({ ...l, audio: join(voices, audio) })) },
  layout: 'duo-shorts', background: bg, formats: ['webm', 'preview'], out_dir: work, name: 'duet', wait_s: 600,
};
console.log('render_dialogue', JSON.stringify({ ...args, out_dir: '<work>', background: 'bg.png', script: { ...args.script, lines: args.script.lines.map((l) => ({ ...l, audio: `voices/${l.audio.split('/').pop()}` })) } }, null, 1));
const resultPath = join(work, 'duet.result.json');
let out;
if (process.env.DEMO_REUSE === '1' && existsSync(resultPath)) out = JSON.parse(readFileSync(resultPath, 'utf8')); // restyle without re-rendering
else {
  const client = new Client({ name: 'rigcast-demo', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist', 'cli.js')], stderr: 'inherit' }));
  const t0 = Date.now();
  let res = await client.callTool({ name: 'render_dialogue', arguments: args }, undefined, { timeout: 660_000 });
  out = JSON.parse(res.content[0].text);
  while (!res.isError && out.status === 'running') {
    res = await client.callTool({ name: 'render_status', arguments: { job_id: out.job_id, wait_s: 600 } }, undefined, { timeout: 660_000 });
    out = JSON.parse(res.content[0].text);
  }
  await client.close();
  if (res.isError) throw new Error(res.content[0].text);
  console.log(`rendered in ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  writeFileSync(resultPath, JSON.stringify(out, null, 1));
}
console.log(JSON.stringify({ frames: out.frames, duration: out.duration, render_seconds: out.render_seconds, lines: out.lines.map((l) => l.emotion), reactions: out.reactions }));
const tl = JSON.parse(readFileSync(out.outputs.timeline, 'utf8'));
const D = tl.duration;

// 3) captions (from the SRT) and the lane labels as ASS
const srt = readFileSync(out.outputs.srt, 'utf8').trim().split(/\n\n+/).map((b) => {
  const [, time, ...text] = b.split('\n');
  const [a, z] = time.split(' --> ').map((s) => { const [h, m, r] = s.split(':'); return +h * 3600 + +m * 60 + +r.replace(',', '.'); });
  const t = text.join(' ');
  const i = t.indexOf(': ');
  return { start: a, end: z, name: t.slice(0, i), text: t.slice(i + 2) };
});
const assTime = (s) => { const cs = Math.round(s * 100); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, '0')}:${String(Math.floor(cs / 100) % 60).padStart(2, '0')}.${String(cs % 100).padStart(2, '0')}`; };
const bgr = (hex) => `&H${hex.slice(5, 7)}${hex.slice(3, 5)}${hex.slice(1, 3)}&`;
const em = (ch) => (/[ᄀ-ᇿ　-鿿가-힯＀-￯]/.test(ch) ? 1 : ch === ' ' ? 0.3 : 0.56);
/** Greedy wrap by estimated width (CJK 1 em, Latin ~0.56 em). */
function wrap(text, size, max) {
  const rows = [];
  let row = '';
  for (const word of text.split(' ')) {
    const next = row ? `${row} ${word}` : word;
    if (row && [...next].reduce((s, c) => s + em(c), 0) * size > max) { rows.push(row); row = word; } else row = next;
  }
  if (row) rows.push(row);
  return rows.join('\\N');
}
const color = (name) => (name === '큐' ? KYU : TALLY);
// layout (1080x1920): the call's name on top, the two-lane strip, the caption above the hosts (who start at y 1152)
const X0 = 210, X1 = 1010, LY = { kyu: 400, tally: 530 }, LH = 100;
const xt = (t) => Math.round(X0 + (t / D) * (X1 - X0));
const events = srt.map((c, i) => {
  const until = i + 1 < srt.length ? srt[i + 1].start : D;
  const body = `{\\fs46\\b1\\c${bgr(color(c.name))}}${c.name}\\N{\\fs66\\b1\\c&HFFFFFF&}${wrap(c.text, 66, 920)}\\N{\\fs42\\b0\\c&HEADCE0&}${wrap(LINES[i].gloss, 42, 960)}`;
  return `Dialogue: 0,${assTime(c.start)},${assTime(until)},Cap,,0,0,0,,{\\an2\\pos(540,1100)}${body}`;
});
const all = (style, text) => `Dialogue: 0,${assTime(0)},${assTime(D)},${style},,0,0,0,,${text}`;
events.push(all('Call', `{\\an7\\pos(70,170)}render_dialogue{\\fnNoto Sans CJK KR\\b0\\fs40\\c&HD2C2CA&}   one call, two hosts`));
for (const [id, name] of [['kyu', '큐'], ['tally', '탤리']]) events.push(all('Lane', `{\\an4\\pos(70,${LY[id] + LH / 2})\\c${bgr(id === 'kyu' ? KYU : TALLY)}}${name}`));
events.push(all('Key', `{\\an7\\pos(${X0},${LY.tally + LH + 22})}{\\c${bgr(KYU)}}■{\\c&HDCCCD4&} line   {\\c&HFFFFFF&}|{\\c&HDCCCD4&} nod   {\\c&HFFFFFF&}●{\\c&HDCCCD4&} mirrors the emotion`));
const ass = `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Cap,Noto Sans CJK KR,66,&H00FFFFFF,&H00FFFFFF,&H00241A12,&H80000000,1,0,0,0,100,100,0,0,1,5,0,2,60,60,0,1
Style: Call,DejaVu Sans Mono,52,&H00FFFFFF,&H00FFFFFF,&H00241A12,&H00000000,1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Lane,Noto Sans CJK KR,48,&H00FFFFFF,&H00FFFFFF,&H00241A12,&H00000000,1,0,0,0,100,100,0,0,1,0,0,4,0,0,0,1
Style: Key,Noto Sans CJK KR,38,&H00FFFFFF,&H00FFFFFF,&H00241A12,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
${events.join('\n')}
`;
const assPath = join(work, 'duet.ass');
writeFileSync(assPath, ass);

// 4) the strip: each host's lines on its lane; on the listener's lane its nods (ticks) and mirrored emotions (dots)
const hexc = (h) => `0x${h.slice(1)}`;
const boxes = Object.values(LY).map((y) => `drawbox=x=${X0}:y=${y}:w=${X1 - X0}:h=${LH}:color=white@0.07:t=fill`);
for (const l of tl.lines) boxes.push(`drawbox=x=${xt(l.start)}:y=${LY[l.speaker] + 16}:w=${Math.max(2, xt(l.end) - xt(l.start))}:h=${LH - 32}:color=${hexc(l.speaker === 'kyu' ? KYU : TALLY)}@0.9:t=fill`);
for (const r of tl.reactions) if (r.kind === 'motion') boxes.push(`drawbox=x=${xt(r.t) - 2}:y=${LY[r.host] + 22}:w=5:h=${LH - 44}:color=white@0.95:t=fill`);
// mirrored emotions: round dots (a disc from geq, overlaid at each contagion time)
const dots = tl.reactions.filter((r) => r.rule === 'contagion');
// 5) burn: strip, dots, playhead and captions over the call's preview
const burned = join(work, 'burned.mp4');
const fontsdir = '/usr/share/fonts/opentype/noto';
const PH = LY.tally + LH - LY.kyu + 24;
let fc = `[0:v]${boxes.join(',')}[s0]`;
const inputs = ['-i', out.outputs.preview, '-f', 'lavfi', '-i', `color=c=0xffd54a:s=6x${PH}:r=30`, '-f', 'lavfi', '-i', 'color=c=white:s=26x26:r=30,format=rgba,geq=r=255:g=255:b=255:a=\'if(lt(hypot(X-12.5,Y-12.5),12),255,0)\''];
dots.forEach((r, i) => { fc += `;[2:v]trim=end_frame=1[d${i}];[s${i}][d${i}]overlay=x=${xt(r.t) - 13}:y=${LY[r.host] + LH / 2 - 13}:eof_action=repeat[s${i + 1}]`; });
const n = dots.length;
fc += `;[s${n}][1:v]overlay=x='${X0}+(t/${D})*${X1 - X0}-3':y=${LY.kyu - 12}:eval=frame:shortest=1,subtitles=${assPath}${existsSync(fontsdir) ? `:fontsdir=${fontsdir}` : ''}[v]`;
ff(...inputs, '-filter_complex', fc, '-map', '[v]', '-map', '0:a', '-c:v', 'libx264', '-preset', 'medium', '-crf', '18', '-pix_fmt', 'yuv420p', '-c:a', 'copy', burned);

// 6) README media: the full short as MP4 with sound (540x960); a looping GIF (10 fps) cropped to the caption and the
//    two hosts, so they show on the README's first screen; one alpha frame over a checkerboard; and the 1280x640
//    social preview (the hosts from the transparent WebM over the backdrop, with the name)
const mp4 = join(docs, 'hero.mp4'), gif = join(docs, 'hero.gif'), alpha = join(docs, 'hero-alpha.png'), social = join(docs, 'social-preview.png');
ff('-i', burned, '-vf', 'scale=540:960:flags=lanczos', '-c:v', 'libx264', '-preset', 'slow', '-crf', '24', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '96k', '-movflags', '+faststart', mp4);
const GIF_W = Number(process.env.DEMO_GIF_W) || 360, GIF_FPS = Number(process.env.DEMO_GIF_FPS) || 10;
const GIF_CROP = process.env.DEMO_GIF_CROP || '1080:1100:0:820'; // w:h:x:y of the 1080x1920 short: caption + hosts
ff('-i', burned, '-filter_complex', `fps=${GIF_FPS},crop=${GIF_CROP},scale=${GIF_W}:-2:flags=lanczos,split[a][b];[a]palettegen=max_colors=${process.env.DEMO_GIF_COLORS || 64}:stats_mode=diff[p];[b][p]paletteuse=dither=${process.env.DEMO_GIF_DITHER || 'bayer:bayer_scale=5'}:diff_mode=rectangle`, '-loop', '0', gif);
const midFrame = Math.round(((out.lines[1].start + out.lines[1].end) / 2) * out.fps);
ff('-c:v', 'libvpx-vp9', '-i', out.outputs.webm, '-f', 'lavfi', '-i', `color=c=0xcfcfcf:s=${W}x${H}:r=${out.fps}`,
  '-filter_complex', `[1:v]geq=lum='if(eq(mod(floor(X/24)+floor(Y/24),2),0),207,160)':cb=128:cr=128,format=rgba[c];[c][0:v]overlay=format=auto:shortest=1,select='eq(n\\,${midFrame})',crop=1080:800:0:1120,scale=540:-2:flags=lanczos`,
  '-frames:v', '1', alpha);
const sFrame = Math.round(((out.lines[0].start + out.lines[0].end) / 2) * out.fps);
const sAss = join(work, 'social.ass');
writeFileSync(sAss, `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 640
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: T,Noto Sans CJK KR Black,116,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: S,Noto Sans CJK KR,46,&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,1,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: M,Noto Sans CJK KR,29,&H00DCCCD4,&H00FFFFFF,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: 0,0:00:00.00,0:00:10.00,T,,0,0,0,,{\\pos(60,96)}rigcast
Dialogue: 0,0:00:00.00,0:00:10.00,S,,0,0,0,,{\\pos(66,262)}Script in,\\N{\\c${bgr(KYU)}}talking {\\c${bgr(TALLY)}}hosts{\\c&HFFFFFF&} out.
Dialogue: 0,0:00:00.00,0:00:10.00,M,,0,0,0,,{\\pos(68,420)}Transparent video, rendered from\\Nyour MCP client. Spine, layered PSD,\\NPNGTuber and LivLiv characters.
`);
ff('-i', bg, '-c:v', 'libvpx-vp9', '-i', out.outputs.webm,
  '-filter_complex', `[0:v]crop=1080:540:0:0,scale=1280:640,subtitles=${sAss}${existsSync(fontsdir) ? `:fontsdir=${fontsdir}` : ''}[b];[1:v]select='eq(n\\,${sFrame})',setpts=0,crop=1080:768:0:1152,scale=-2:500:flags=lanczos[h];[b][h]overlay=x=W-w-8:y=H-h:format=auto`,
  '-frames:v', '1', social);
for (const f of [gif, mp4, alpha, social]) console.log(f, `${(statSync(f).size / 1048576).toFixed(2)} MB`);
console.log('webm', out.outputs.webm, 'timeline', out.outputs.timeline, 'srt', out.outputs.srt);

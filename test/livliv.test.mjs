// LivLiv backend: one mapping rule, one format-detection test, one stdio render of a generated PSD.
// Run after `npm run build` (tests import dist/). The render needs Chrome and ffmpeg/ffprobe on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { crc32 } from 'node:zlib';
import { writePsdBuffer } from 'ag-psd';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { proposeLivLivMapping } from '../dist/livliv.js';
import { resolveCharacter } from '../dist/model.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const NO_RENDER = process.env.RIGCAST_SKIP_RENDER_TESTS === '1' && 'RIGCAST_SKIP_RENDER_TESTS=1 (needs Chrome and ffmpeg)';

test('LivLiv mapping: rigcast emotions go to the standard expression ids, a missing id is named, an expression drawn with a still mouth is passed over', () => {
  const { mapping, warnings } = proposeLivLivMapping(['smile', 'shy', 'angry', 'sad', 'x_wink']);
  const ids = Object.fromEntries(Object.entries(mapping.emotions).map(([e, a]) => [e, a.expression]));
  assert.deepEqual(ids, { neutral: null, thinking: null, happy: 'smile', embarrassed: 'shy', angry: 'angry', sad: 'sad' });
  assert.deepEqual(warnings, ['LivLiv expression "surprised" is not in this model: emotion "surprised" is unmapped (its lines fall back)']);
  assert.deepEqual(mapping.mouth, { mode: 'parameter', openParam: 'mouthOpen', formParam: 'vowel' });
  assert.deepEqual(Object.keys(mapping.motions), ['nod', 'shake', 'tilt', 'hop', 'shy']);
  // regression: a PSD import hides the talking mouth for "smile" (a still smile mouth instead), so happy lines lost their
  // lip sync; happy now takes "laugh", and with no other id the warning says so
  assert.equal(proposeLivLivMapping(['smile', 'laugh', 'shy'], 'psd', ['smile']).mapping.emotions.happy.expression, 'laugh');
  const only = proposeLivLivMapping(['smile', 'shy'], 'psd', ['smile']);
  assert.equal(only.mapping.emotions.happy.expression, 'smile');
  assert.ok(only.warnings.some((w) => w.includes('no lip sync while it shows')), only.warnings.join(' | '));
});

// a stored (uncompressed) ZIP, as a .livliv may be
function zip(entries) {
  const locals = [], central = [];
  let off = 0;
  for (const [name, data] of entries) {
    const n = Buffer.from(name), d = Buffer.from(data), c = crc32(d);
    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt32LE(c, 14); lh.writeUInt32LE(d.length, 18); lh.writeUInt32LE(d.length, 22); lh.writeUInt16LE(n.length, 26);
    const ch = Buffer.alloc(46);
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE(20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt32LE(c, 16); ch.writeUInt32LE(d.length, 20); ch.writeUInt32LE(d.length, 24); ch.writeUInt16LE(n.length, 28); ch.writeUInt32LE(off, 42);
    locals.push(lh, n, d); central.push(ch, n);
    off += 30 + n.length + d.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

const png = (file, size) => execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'lavfi', '-i', `color=c=red:s=${size}`, '-frames:v', '1', file]);

test('formats are told apart by content; a Spine skeleton named model.json stays Spine; a PSD beside a Spine export keeps its own mapping file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-detect-'));
  try {
    const sub = (n) => { const d = join(dir, n); mkdirSync(d); return d; };
    // Kyu's Spine 4.2 skeleton as model.json, its atlas beside it
    const spine = sub('spine');
    copyFileSync(join(root, 'examples/kyu/kyu.json'), join(spine, 'model.json'));
    copyFileSync(join(root, 'examples/kyu/kyu.atlas'), join(spine, 'kyu.atlas'));
    // the PSD the skeleton was exported from, kept beside it under the same name
    writeFileSync(join(spine, 'model.psd'), Buffer.concat([Buffer.from('8BPS'), Buffer.from([0, 1]), Buffer.alloc(20)]));
    assert.equal(resolveCharacter(spine).kind, 'spine');
    assert.equal(resolveCharacter(join(spine, 'model.json')).kind, 'spine');
    // regression: the PSD used to read model.rigcast.json, the Spine mapping (no lip sync, no emotions), and
    // inspect_model's save_mapping would have overwritten it
    assert.notEqual(resolveCharacter(join(spine, 'model.psd')).mappingPath, resolveCharacter(spine).mappingPath);
    // a LivLiv folder, and the same model.json zipped under a name that says nothing
    const man = JSON.stringify({ format: 'livliv-model', version: 4, name: 't', canvas: [64, 64], meta: {}, anchors: {}, expressions: [{ id: 'smile' }], layers: [] });
    const folder = sub('folder');
    writeFileSync(join(folder, 'model.json'), man);
    assert.equal(resolveCharacter(folder).source, 'folder');
    writeFileSync(join(dir, 'character.bin'), zip([['model.json', man]]));
    const pkg = resolveCharacter(join(dir, 'character.bin'));
    assert.equal(pkg.source, 'package');
    assert.deepEqual(pkg.manifest.expressions, ['smile']);
    // a PSD by its signature
    writeFileSync(join(dir, 'art.dat'), Buffer.concat([Buffer.from('8BPS'), Buffer.from([0, 1]), Buffer.alloc(20)]));
    assert.equal(resolveCharacter(join(dir, 'art.dat')).source, 'psd');
    // PNGTuber: closed / open naming, real pictures of one size
    const tuber = sub('tuber');
    png(join(tuber, 'me-closed.png'), '32x48'); png(join(tuber, 'me-open.png'), '32x48');
    assert.deepEqual(Object.keys(resolveCharacter(tuber).pictures).sort(), ['closed', 'open']);
    // unrelated pictures are not a PNGTuber, nor are closed / open pictures of different sizes
    const loose = sub('loose');
    png(join(loose, 'a.png'), '32x48'); png(join(loose, 'b.png'), '32x48');
    assert.throws(() => resolveCharacter(loose), /no .model3.json/);
    const parts = sub('parts');
    png(join(parts, 'mouth_closed.png'), '20x8'); png(join(parts, 'mouth_open.png'), '20x16');
    assert.throws(() => resolveCharacter(parts), /no .model3.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// A tiny character drawn in code, one PSD layer per part, named as artists name them.
function syntheticPsd(file) {
  const W = 240, H = 320;
  const layer = (name, draw, hidden = false) => {
    const data = new Uint8ClampedArray(W * H * 4);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const c = draw(x, y);
      if (c) data.set(c, (y * W + x) * 4);
    }
    return { name, left: 0, top: 0, hidden, imageData: { width: W, height: H, data } };
  };
  const ell = (cx, cy, rx, ry, col) => (x, y) => (((x - cx) / rx) ** 2 + ((y - cy) / ry) ** 2 <= 1 ? col : null);
  const box = (x0, y0, x1, y1, col) => (x, y) => (x >= x0 && x < x1 && y >= y0 && y < y1 ? col : null);
  const either = (...fs) => (x, y) => fs.reduce((c, f) => c || f(x, y), null);
  const ink = [40, 30, 60, 255], skin = [250, 220, 200, 255], hair = [60, 50, 120, 255], white = [255, 255, 255, 255];
  const children = [
    layer('back_hair', ell(120, 120, 92, 100, hair)),
    layer('body', box(60, 210, 180, 320, [220, 90, 80, 255])),
    layer('face', ell(120, 130, 70, 78, skin)),
    layer('eye_l', either(ell(95, 135, 5, 8, ink), ell(95, 135, 11, 13, white))),
    layer('eye_r', either(ell(145, 135, 5, 8, ink), ell(145, 135, 11, 13, white))),
    layer('eye_l_closed', box(84, 134, 106, 138, ink), true),
    layer('eye_r_closed', box(134, 134, 156, 138, ink), true),
    layer('brows', either(box(84, 112, 106, 116, ink), box(134, 112, 156, 116, ink))),
    layer('mouth_closed', box(110, 172, 130, 175, ink)),
    layer('mouth_open', ell(120, 175, 10, 8, [150, 40, 50, 255]), true),
    layer('front_hair', (x, y) => (y < 100 && ((x - 120) ** 2) / 8100 + ((y - 95) ** 2) / 3600 <= 1 && (y < 80 || x % 30 < 18) ? hair : null)),
  ];
  writeFileSync(file, writePsdBuffer({ width: W, height: H, children }, { noBackground: true }));
}

test('stdio server: render_clip plays a layered PSD (imported once, cached) as a transparent clip; a Spine mapping passed for it is set aside', { timeout: 240_000, skip: NO_RENDER }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-livliv-'));
  const client = new Client({ name: 'rigcast-livliv-test', version: '0.0.0' });
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: [join(root, 'dist', 'cli.js')], stderr: 'ignore',
    env: { ...process.env, RIGCAST_CACHE_DIR: join(dir, 'cache') },
  }));
  try {
    const psd = join(dir, 'tiny.psd');
    syntheticPsd(psd);
    const res = await client.callTool({
      name: 'render_clip',
      arguments: {
        model: psd, preset: 'wipe-tile', width: 360, height: 480, formats: ['webm'], out_dir: dir, name: 'psd',
        mapping: { kind: 'spine', mouth: { mode: 'attachment', slot: 'mouth', open: 'mouth_a' } },
        script: { lines: [{ text: '안녕! 반가워!', duration: 1, motion: 'nod' }], lead_in: 0.1, tail: 0.2 },
      },
    });
    assert.ok(!res.isError, res.content?.[0]?.text);
    const out = JSON.parse(res.content[0].text);
    assert.equal(out.model.kind, 'livliv');
    assert.equal(out.model.version, 'livliv-player 0.7.2');
    assert.equal(out.model.mapping, 'proposed');
    assert.ok(out.warnings.some((w) => w.startsWith('the given mapping is a spine mapping')), out.warnings.join(' | '));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out.outputs.webm]).toString());
    const v = probe.streams.find((s) => s.codec_type === 'video');
    assert.equal(v.codec_name, 'vp9');
    assert.equal(v.width, 360);
    assert.equal(v.tags?.alpha_mode ?? v.tags?.ALPHA_MODE, '1');
    // the character is there: some opaque pixels, mostly transparent around it
    const rgba = execFileSync('ffmpeg', ['-v', 'error', '-c:v', 'libvpx-vp9', '-i', out.outputs.webm, '-frames:v', '1', '-pix_fmt', 'rgba', '-f', 'rawvideo', '-']);
    let opaque = 0;
    for (let i = 3; i < rgba.length; i += 4) if (rgba[i] === 255) opaque++;
    const share = opaque / (rgba.length / 4);
    assert.ok(share > 0.05 && share < 0.9, `opaque share ${share}`);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// End-to-end smoke test: the real server over stdio with the official SDK client.
// Needs Chrome (or Playwright's Chromium) and ffmpeg/ffprobe on PATH.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const NO_RENDER = process.env.RIGCAST_SKIP_RENDER_TESTS === '1' && 'RIGCAST_SKIP_RENDER_TESTS=1 (needs Chrome and ffmpeg)';

test('stdio server: list tools, make the sample rig, render a transparent clip', { timeout: 240_000, skip: NO_RENDER }, async () => {
  const dir = mkdtempSync(join(tmpdir(), 'rigcast-e2e-'));
  const client = new Client({ name: 'rigcast-e2e', version: '0.0.0' });
  await client.connect(new StdioClientTransport({ command: process.execPath, args: [join(root, 'dist', 'cli.js')], stderr: 'ignore' }));
  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name);
    for (const n of ['analyze_script', 'inspect_model', 'list_presets', 'make_sample_rig', 'render_clip', 'render_still', 'render_status', 'render_dialogue']) assert.ok(names.includes(n), n);

    const rig = await client.callTool({ name: 'make_sample_rig', arguments: { out_dir: join(dir, 'kyu') } });
    assert.ok(!rig.isError, rig.content?.[0]?.text);
    const model = JSON.parse(rig.content[0].text).skeleton;

    // inspect_model_ignored_out_dir: the thumbnail used to go to ~/rigcast-renders whatever out_dir said
    const ins = await client.callTool({ name: 'inspect_model', arguments: { model, out_dir: join(dir, 'inspect') } });
    assert.ok(!ins.isError, ins.content?.[0]?.text);
    assert.ok(JSON.parse(ins.content[0].text).thumbnail.startsWith(join(dir, 'inspect')));

    const res = await client.callTool({
      name: 'render_clip',
      arguments: {
        model, preset: 'wipe-tile', width: 360, height: 480, formats: ['webm'], out_dir: dir, name: 'smoke',
        script: { lines: [{ text: '안녕! 반가워!', duration: 1 }], lead_in: 0.1, tail: 0.2 },
      },
    });
    assert.ok(!res.isError, res.content?.[0]?.text);
    const out = JSON.parse(res.content[0].text);
    // a short render answers with the finished result (the keys it had before render jobs existed)
    assert.deepEqual(Object.keys(out).sort(), ['duration', 'fps', 'frames', 'gpu', 'lines', 'model', 'outputs', 'placement', 'render_seconds', 'size', 'warnings']);
    assert.equal(out.lines[0].emotion, 'happy');
    assert.ok(existsSync(out.outputs.webm));
    const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-show_streams', '-of', 'json', out.outputs.webm]).toString());
    const v = probe.streams.find((s) => s.codec_type === 'video');
    assert.equal(v.codec_name, 'vp9');
    assert.equal(v.width, 360);
    assert.equal(v.tags?.alpha_mode ?? v.tags?.ALPHA_MODE, '1');
    assert.equal(Number(v.nb_frames ?? out.frames), out.frames);
  } finally {
    await client.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

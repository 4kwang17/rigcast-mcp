#!/usr/bin/env node
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { serveStdio } from './server.js';
import { fetchCubismCore, spineRuntimePath, cubismCorePath, CUBISM_LICENSE_URL } from './runtimes.js';
import { findChrome, Stage } from './browser.js';
import { renderClip, renderStill, inspectModel } from './render.js';
import { makeSampleRig } from './mascot.js';
import { makeKyuPsd } from './livliv.js';
import { dialogueOptions, renderDialogue } from './dialogue.js';
import { backgroundPath, cacheDir, findPackageDir, inputPath, outputPath, resolveScriptPaths } from './paths.js';
import { ensureFfmpeg, FFMPEG, ffmpegInstallHint } from './encode.js';
const HELP = `rigcast-mcp — script in, transparent talking-host video out (MCP server; Spine, PSD, PNGTuber, LivLiv, experimental Live2D)

  rigcast-mcp                         run the MCP server on stdio (what MCP clients launch)
  rigcast-mcp doctor                  check Chrome, WebGL, ffmpeg and runtimes
  rigcast-mcp install-browser         download Playwright's Chromium (if you have no Chrome)
  rigcast-mcp fetch spine-3.8         download the official Spine 3.8 runtime (otherwise fetched on first use)
  rigcast-mcp fetch live2d-core --accept-live2d-license
                                      download Live2D Cubism Core after you accept its license
  rigcast-mcp sample-rig <dir>        write the Kyu sample mascot rig (Spine 4.2)
  rigcast-mcp sample-rig <dir> --psd  write Kyu as a layered PSD (all MIT, plays without Spine or Live2D code)
  rigcast-mcp inspect <model>         print model info + proposed mapping (JSON)
  rigcast-mcp render <job.json>       render_clip from a JSON file with the tool's arguments
  rigcast-mcp still <job.json>        render_still from a JSON file
  rigcast-mcp dialogue <job.json>     render_dialogue from a JSON file with the tool's arguments
`;
// CLI paths: '~' is expanded and relative paths stay relative to the current directory (no output-folder fallback).
const CLI = { redirect: false };
const cliPaths = (o) => ({
    ...o,
    ...(o.model && { model: inputPath(o.model, 'model', CLI) }),
    ...(o.atlas && { atlas: inputPath(o.atlas, 'atlas', CLI) }),
    ...(typeof o.mapping === 'string' && { mapping: inputPath(o.mapping, 'mapping', CLI) }),
    ...(o.background && { background: backgroundPath(o.background, CLI) }),
    ...(o.outDir && { outDir: outputPath(o.outDir, CLI) }),
    ...(o.script && { script: resolveScriptPaths(o.script, CLI) }),
});
const camel = (o) => {
    const m = { out_dir: 'outDir', mouth_gain: 'mouthGain', lip_lead_ms: 'lipLeadMs', mouth_open: 'mouthOpen', save_mapping: 'saveMapping' };
    const r = {};
    for (const [k, v] of Object.entries(o))
        r[m[k] || k] = v;
    if (r.placement) {
        const pm = { anchor_x: 'anchorX', anchor_y: 'anchorY', margin_x: 'marginX', margin_y: 'marginY', offset_x: 'offsetX', offset_y: 'offsetY' };
        r.placement = Object.fromEntries(Object.entries(r.placement).map(([k, v]) => [pm[k] || k, v]));
    }
    return r;
};
async function main() {
    const [cmd, ...rest] = process.argv.slice(2);
    const out = (x) => process.stdout.write(JSON.stringify(x, null, 2) + '\n');
    switch (cmd) {
        case undefined:
        case 'serve':
            await serveStdio();
            return;
        case 'help':
        case '--help':
        case '-h':
            process.stdout.write(HELP);
            return;
        case 'doctor': {
            const chrome = findChrome();
            const ff = spawnSync(FFMPEG, ['-hide_banner', '-encoders'], { encoding: 'utf8' });
            const enc = ff.stdout || '';
            let gl = null;
            if (chrome) {
                const st = new Stage();
                try {
                    await st.open();
                    gl = await st.init(64, 64, 1, []);
                }
                catch (e) {
                    gl = String(e.message);
                }
                finally {
                    await st.close();
                }
            }
            out({
                chrome, webgl: gl,
                ffmpeg: ff.status === 0, libvpx_vp9: /libvpx-vp9/.test(enc), prores_ks: /prores_ks/.test(enc), libx264: /libx264/.test(enc),
                ...(ff.status !== 0 && { ffmpeg_hint: ffmpegInstallHint() }),
                spine_4x: 'bundled via npm (@esotericsoftware/spine-webgl 4.0-4.3)',
                live2d_core: cubismCorePath() || `missing (see ${CUBISM_LICENSE_URL}, then: rigcast-mcp fetch live2d-core --accept-live2d-license)`,
            });
            return;
        }
        case 'install-browser': {
            const cli = join(findPackageDir('playwright-core'), 'cli.js');
            const r = spawnSync(process.execPath, [cli, 'install', 'chromium'], { stdio: 'inherit' });
            process.exit(r.status ?? 1);
        }
        case 'fetch': {
            const what = rest[0];
            if (what === 'spine-3.8') {
                out({ path: await spineRuntimePath('3.8.0', (m) => console.error(m)) });
                return;
            }
            if (what === 'live2d-core') {
                out({ path: await fetchCubismCore(rest.includes('--accept-live2d-license'), (m) => console.error(m)) });
                return;
            }
            throw new Error('fetch what? spine-3.8 | live2d-core');
        }
        case 'sample-rig': {
            await ensureFfmpeg();
            const dir = outputPath(rest.find((x) => !x.startsWith('--')) || 'kyu', CLI);
            if (!rest.includes('--psd')) {
                out(await makeSampleRig(dir));
                return;
            }
            const tmp = mkdtempSync(join(cacheDir('tmp'), 'kyu-'));
            try {
                await makeSampleRig(tmp);
                out(await makeKyuPsd(tmp, join(dir, 'kyu.psd')));
            }
            finally {
                rmSync(tmp, { recursive: true, force: true });
            }
            return;
        }
        case 'inspect':
            if (!rest[0])
                throw new Error('usage: rigcast-mcp inspect <model>');
            out(await inspectModel({ model: inputPath(rest[0], 'model', CLI), thumbnail: false }));
            return;
        case 'render':
            await ensureFfmpeg();
            out(await renderClip({ ...cliPaths(camel(JSON.parse(readFileSync(rest[0], 'utf8')))), baseDir: process.cwd() }));
            return;
        case 'still':
            await ensureFfmpeg();
            out(await renderStill(cliPaths(camel(JSON.parse(readFileSync(rest[0], 'utf8'))))));
            return;
        case 'dialogue':
            await ensureFfmpeg();
            out(await renderDialogue({ ...dialogueOptions(JSON.parse(readFileSync(rest[0], 'utf8'))), baseDir: process.cwd() }, { onProgress: (p) => console.error(`[rigcast] ${(p.progress * 100).toFixed(0)}% ${p.message}`) }));
            return;
        default:
            process.stderr.write(HELP);
            process.exit(2);
    }
}
main().catch((e) => {
    process.stderr.write(`rigcast: ${e?.message || e}\n`);
    process.exit(1);
});

#!/usr/bin/env node
// Downloads third-party test models into .cache/test-models/ (gitignored). Nothing here is ever committed.
//
//   node scripts/fetch-test-models.mjs                 Spine examples only (spineboy 3.8, 4.0, 4.1, 4.2, 4.3)
//   node scripts/fetch-test-models.mjs --live2d --accept-live2d-license
//                                                      also the Live2D sample "Haru" (Free Material License)
//
// Spine: Esoteric Software's example exports from github.com/EsotericSoftware/spine-runtimes (branches 3.8, 4.0, 4.1, 4.2, 4.3).
//   They are covered by the Spine Runtimes License; use them only for local testing.
// Live2D: "Haru" from github.com/Live2D/CubismWebSamples, under the Live2D Free Material License Agreement
//   https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const dest = join(root, '.cache', 'test-models');
const args = new Set(process.argv.slice(2));
const accept = args.has('--accept-live2d-license') || process.env.RIGCAST_ACCEPT_LIVE2D_LICENSE === '1';

function sparse(repo, branch, path, to) {
  if (existsSync(to)) { console.log(`have ${to}`); return; }
  const tmp = mkdtempSync(join(tmpdir(), 'rigcast-fetch-'));
  try {
    const git = (...a) => execFileSync('git', a, { cwd: tmp, stdio: ['ignore', 'ignore', 'inherit'] });
    git('clone', '-q', '--depth', '1', '--branch', branch, '--filter=blob:none', '--sparse', `https://github.com/${repo}`, 'r');
    execFileSync('git', ['sparse-checkout', 'set', '--no-cone', `${path}/*`], { cwd: join(tmp, 'r'), stdio: 'inherit' });
    mkdirSync(dirname(to), { recursive: true });
    cpSync(join(tmp, 'r', path), to, { recursive: true });
    console.log(`fetched ${repo}@${branch}:${path} -> ${to}`);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

for (const b of ['3.8', '4.0', '4.1', '4.2', '4.3']) {
  sparse('EsotericSoftware/spine-runtimes', b, 'examples/spineboy/export', join(dest, `spine-${b}`, 'spineboy'));
}

if (args.has('--live2d')) {
  if (!accept) {
    console.error('The Live2D sample is under the Live2D Free Material License Agreement:\n'
      + '  https://www.live2d.com/eula/live2d-free-material-license-agreement_en.html\n'
      + 'Re-run with --accept-live2d-license if you agree.');
    process.exit(2);
  }
  sparse('Live2D/CubismWebSamples', 'develop', 'Samples/Resources/Haru', join(dest, 'live2d', 'Haru'));
}

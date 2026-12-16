import { existsSync, writeFileSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { cacheDir, findPackageDir } from './paths.js';

const UA = 'rigcast-mcp/0.1 (+https://github.com/4kwang17/rigcast-mcp)';

/** Official spine-webgl builds by editor version (major.minor). 4.x come from npm, 3.8 from the official repo. */
export const SPINE_RUNTIMES: Record<string, { source: string; npm?: string; url?: string; license?: string }> = {
  '3.8': {
    source: 'github.com/EsotericSoftware/spine-runtimes branch 3.8, spine-ts/build/spine-webgl.js',
    url: 'https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/3.8/spine-ts/build/spine-webgl.js',
    license: 'https://raw.githubusercontent.com/EsotericSoftware/spine-runtimes/3.8/LICENSE',
  },
  '4.0': { source: 'npm @esotericsoftware/spine-webgl@4.0.x', npm: 'spine-webgl-40' },
  '4.1': { source: 'npm @esotericsoftware/spine-webgl@4.1.x', npm: 'spine-webgl-41' },
  '4.2': { source: 'npm @esotericsoftware/spine-webgl@4.2.x', npm: 'spine-webgl-42' },
  '4.3': { source: 'npm @esotericsoftware/spine-webgl@4.3.x', npm: 'spine-webgl-43' },
};

export function spineRuntimeKey(version: string): string {
  const m = /^(\d+)\.(\d+)/.exec(version || '');
  if (!m) throw new Error(`unknown Spine version "${version}"`);
  const key = `${m[1]}.${m[2]}`;
  if (!SPINE_RUNTIMES[key]) {
    throw new Error(`Spine ${version} is not supported (supported: ${Object.keys(SPINE_RUNTIMES).join(', ')}). `
      + 'Re-export the skeleton from the Spine editor in a supported version.');
  }
  return key;
}

async function download(url: string, dest: string): Promise<void> {
  const res = await fetch(url, { headers: { 'user-agent': UA } });
  if (!res.ok) throw new Error(`download failed ${res.status} ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  writeFileSync(dest, buf);
}

/** Absolute path of the spine-webgl script for this editor version; fetches 3.8 on first use. */
export async function spineRuntimePath(version: string, log: (m: string) => void = () => {}): Promise<string> {
  const key = spineRuntimeKey(version);
  const rt = SPINE_RUNTIMES[key];
  if (rt.npm) {
    const dir = findPackageDir(rt.npm);
    // A Spine runtime reads only its own editor version's data, so a 4.2 rig on the 4.3 runtime fails deep inside it.
    const got = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8')).version as string;
    if (spineRuntimeKey(got) !== key) {
      throw new Error(`the Spine ${key} runtime ("${rt.npm}") is installed as spine-webgl ${got}, which cannot read Spine ${key} data. `
        + 'Reinstall rigcast-mcp (for npx: clear the npx cache, e.g. `rm -rf ~/.npm/_npx`, and start it again).');
    }
    return join(dir, 'dist', 'iife', 'spine-webgl.js');
  }
  const dir = cacheDir('runtimes', `spine-${key}`);
  const file = join(dir, 'spine-webgl.js');
  if (!existsSync(file) || statSync(file).size < 10000) {
    log(`fetching official Spine ${key} runtime from ${rt.url} (Spine Runtimes License: each user needs their own Spine Editor license)`);
    await download(rt.url!, file);
    if (rt.license) await download(rt.license, join(dir, 'LICENSE'));
  }
  return file;
}

// ---------------------------------------------------------------- Live2D Cubism Core (proprietary)

export const CUBISM_CORE_URL = 'https://cubism.live2d.com/sdk-web/cubismcore/live2dcubismcore.min.js';
export const CUBISM_LICENSE_URL = 'https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_en.html';

export function cubismCorePath(): string | null {
  const env = process.env.RIGCAST_CUBISM_CORE;
  if (env && existsSync(env)) return env;
  const f = join(cacheDir('runtimes', 'live2d'), 'live2dcubismcore.min.js');
  return existsSync(f) ? f : null;
}

export function live2dLicenseAccepted(flag?: boolean): boolean {
  return !!flag || process.env.RIGCAST_ACCEPT_LIVE2D_LICENSE === '1' || process.env.RIGCAST_ACCEPT_LIVE2D_LICENSE === 'yes';
}

/** Downloads Cubism Core from Live2D's official site, only after the user accepted its license. */
export async function fetchCubismCore(accept: boolean, log: (m: string) => void = console.error): Promise<string> {
  if (!live2dLicenseAccepted(accept)) {
    throw new Error('Live2D Cubism Core is proprietary. Read the Live2D Proprietary Software License Agreement\n'
      + `  ${CUBISM_LICENSE_URL}\n`
      + 'and, if you agree, run again with --accept-live2d-license (or RIGCAST_ACCEPT_LIVE2D_LICENSE=1).');
  }
  const dir = cacheDir('runtimes', 'live2d');
  const file = join(dir, 'live2dcubismcore.min.js');
  log(`downloading ${CUBISM_CORE_URL}`);
  await download(CUBISM_CORE_URL, file);
  const head = readFileSync(file, 'utf8').slice(0, 400);
  writeFileSync(join(dir, 'ACCEPTED.txt'), `License accepted by the user on ${new Date().toISOString()}\n${CUBISM_LICENSE_URL}\n`);
  if (!/Live2DCubismCore/.test(readFileSync(file, 'utf8'))) throw new Error('downloaded file does not look like Cubism Core: ' + head);
  return file;
}

/** Browser-side libraries served to the stage page. */
export function pixiPath(): string {
  return join(findPackageDir('pixi.js'), 'dist', 'pixi.min.js');
}
export function live2dPluginPath(): string {
  return join(findPackageDir('pixi-live2d-display-lipsyncpatch'), 'dist', 'cubism4.min.js');
}

// ---------------------------------------------------------------- LivLiv Player (Apache-2.0)

/** The exact @livliv-dev/player release rigcast drives. Its `runtime` entry (Puppet, LivelyIdle, ActionPlayer) is outside
 *  LivLiv's compatibility promise, so package.json pins this version with no caret and the page checks it at load. */
export const LIVLIV_PLAYER_VERSION = '0.7.2';

/** Folder of the installed @livliv-dev/player ES modules (index.js, runtime.js, chunks/ ...), served to the page as lib/livliv/. */
export function livlivDistDir(): string {
  return join(findPackageDir('@livliv-dev/player'), 'dist');
}

/** Installed @livliv-dev/player version (null when it cannot be read). */
export function livlivInstalledVersion(): string | null {
  try { return JSON.parse(readFileSync(join(findPackageDir('@livliv-dev/player'), 'package.json'), 'utf8')).version ?? null; } catch { return null; }
}

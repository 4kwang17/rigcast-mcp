import { existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Package root (the folder holding package.json, page/ and dist/). */
export const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
/** Where fetched runtimes (Spine 3.8, Cubism Core) live. Never inside the repo. */
export function cacheDir(...sub) {
    const base = process.env.RIGCAST_CACHE_DIR
        || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'rigcast-mcp');
    const dir = join(base, ...sub);
    mkdirSync(dir, { recursive: true });
    return dir;
}
/** Default output folder for renders when the caller gives none. */
export function defaultOutDir() {
    return process.env.RIGCAST_OUT_DIR || join(homedir(), 'rigcast-renders');
}
/** Find an installed npm package folder by walking up from the package root (works when npx hoists deps). */
export function findPackageDir(name) {
    let dir = PKG_ROOT;
    for (;;) {
        const cand = join(dir, 'node_modules', name);
        if (existsSync(join(cand, 'package.json')))
            return cand;
        const up = dirname(dir);
        if (up === dir)
            break;
        dir = up;
    }
    throw new Error(`npm package "${name}" not found; reinstall rigcast-mcp dependencies`);
}

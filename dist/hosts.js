// Built-in hosts for render_dialogue: "builtin:kyu" (the MIT sample mascot) and "builtin:tally" (its palette
// variant). They are drawn on first use into the cache, so a dialogue works without any model files.
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { cacheDir, PKG_ROOT } from './paths.js';
import { KYU_MAPPING, MASCOT_VARIANTS, makeSampleRig } from './mascot.js';
export const BUILTIN_HOSTS = {
    kyu: { file: 'kyu', name: 'Kyu (큐)' },
    ...Object.fromEntries(Object.entries(MASCOT_VARIANTS).map(([k, v]) => [k, { variant: k, file: v.file, name: v.name }])),
};
export const isBuiltinHost = (model) => /^builtin:/i.test(model.trim());
const pending = new Map();
/** Stamp of everything that shapes a generated host, so a newer rigcast redraws stale cached rigs. */
function stampOf(key) {
    const h = createHash('sha256');
    h.update(readFileSync(join(PKG_ROOT, 'page', 'mascot.js')));
    h.update(JSON.stringify({ key, map: KYU_MAPPING, variant: MASCOT_VARIANTS[key] ?? null }));
    return h.digest('hex');
}
/** "builtin:<name>" -> absolute path of the generated skeleton JSON (mapping sidecar next to it). */
export function resolveBuiltinHost(model) {
    const key = model.trim().slice('builtin:'.length).toLowerCase();
    const host = BUILTIN_HOSTS[key];
    if (!host)
        return Promise.reject(new Error(`unknown built-in host "${model}" (have: ${Object.keys(BUILTIN_HOSTS).map((k) => `builtin:${k}`).join(', ')})`));
    let p = pending.get(key);
    if (!p) {
        p = (async () => {
            const dir = cacheDir('hosts', key);
            const skeleton = join(dir, `${host.file}.json`);
            const stampFile = join(dir, 'rigcast-host.stamp');
            const stamp = stampOf(key);
            if (existsSync(skeleton) && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp)
                return skeleton;
            // draw into a private folder, then swap it in, so a concurrent render never sees half a rig
            const tmp = join(cacheDir('hosts'), `.${key}-${process.pid}-${randomBytes(4).toString('hex')}`);
            try {
                await makeSampleRig(tmp, host.variant ? { variant: host.variant } : {});
                writeFileSync(join(tmp, 'rigcast-host.stamp'), stamp);
                rmSync(dir, { recursive: true, force: true });
                renameSync(tmp, dir);
            }
            catch (e) {
                rmSync(tmp, { recursive: true, force: true });
                if (!(existsSync(skeleton) && existsSync(stampFile) && readFileSync(stampFile, 'utf8') === stamp))
                    throw e;
            }
            return skeleton;
        })();
        pending.set(key, p);
        const done = () => { pending.delete(key); };
        p.then(done, done); // only in-flight work is shared; every later call re-checks the cache
    }
    return p;
}

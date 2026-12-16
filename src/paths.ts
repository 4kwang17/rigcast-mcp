import { accessSync, constants, existsSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, parse, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Package root (the folder holding package.json, page/ and dist/). */
export const PKG_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');

/** Where fetched runtimes (Spine 3.8, Cubism Core) live. Never inside the repo. */
export function cacheDir(...sub: string[]): string {
  const base = process.env.RIGCAST_CACHE_DIR
    || join(process.env.XDG_CACHE_HOME || join(homedir(), '.cache'), 'rigcast-mcp');
  const dir = join(base, ...sub);
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Default output folder for renders when the caller gives none ('~' in RIGCAST_OUT_DIR is expanded). */
export function defaultOutDir(): string {
  return expandHome(process.env.RIGCAST_OUT_DIR || join(homedir(), 'rigcast-renders'));
}

/** Find an installed npm package folder by walking up from the package root (works when npx hoists deps). */
export function findPackageDir(name: string): string {
  let dir = PKG_ROOT;
  for (;;) {
    const cand = join(dir, 'node_modules', name);
    if (existsSync(join(cand, 'package.json'))) return cand;
    const up = dirname(dir);
    if (up === dir) break;
    dir = up;
  }
  throw new Error(`npm package "${name}" not found; reinstall rigcast-mcp dependencies`);
}

// ---------------------------------------------------------------- caller paths
//
// MCP hosts start servers in whatever folder they like: Claude Code uses the project folder, desktop hosts may use
// '/', which is not writable. No shell runs in between, so '~' arrives literally.
//   - '~' and '~/...' always mean the home folder.
//   - Relative paths resolve against the server's working directory, as before.
//   - Only when that directory is a filesystem root or not writable do relative outputs go under
//     $RIGCAST_OUT_DIR (default ~/rigcast-renders); relative inputs are then also looked up there.
//   - A missing input fails with every absolute path that was tried.

export interface PathPolicy {
  /** Directory relative paths start from. Default process.cwd(). */
  cwd?: string;
  /** Allow the output-folder fallback for an unusable cwd (the MCP server does; the CLI does not). Default true. */
  redirect?: boolean;
}

/** '~' or '~/x' (and '~\x' on Windows) to the home folder; anything else unchanged. */
export function expandHome(p: string): string {
  if (p === '~') return homedir();
  if (p.startsWith('~/') || (process.platform === 'win32' && p.startsWith('~\\'))) return join(homedir(), p.slice(2));
  return p;
}

/** False when relative outputs cannot go to `cwd`: it is a filesystem root ('/', 'C:\') or not writable. */
export function cwdUsable(cwd: string = process.cwd()): boolean {
  const abs = resolve(cwd);
  if (parse(abs).root === abs) return false;
  try { accessSync(abs, constants.W_OK); return true; } catch { return false; }
}

/** Absolute output path for a caller's argument. Empty means the default output folder. */
export function outputPath(p: string | undefined | null, o: PathPolicy = {}): string {
  const cwd = o.cwd ?? process.cwd();
  if (!p) return resolve(cwd, defaultOutDir());
  const e = expandHome(p);
  if (isAbsolute(e)) return resolve(e);
  if (o.redirect !== false && !cwdUsable(cwd)) return resolve(cwd, defaultOutDir(), e);
  return resolve(cwd, e);
}

/** Absolute path of an existing input file or folder, or an error naming every absolute path tried. */
export function inputPath(p: string, what: string, o: PathPolicy = {}): string {
  const cwd = o.cwd ?? process.cwd();
  const e = expandHome(p);
  if (isAbsolute(e)) {
    const abs = resolve(e);
    if (!existsSync(abs)) throw new Error(`${what} not found: ${abs}`);
    return abs;
  }
  const tried = [resolve(cwd, e)];
  if (o.redirect !== false && !cwdUsable(cwd)) tried.push(resolve(cwd, defaultOutDir(), e));
  for (const t of tried) if (existsSync(t)) return t;
  throw new Error(`${what} not found: ${tried.join(' or ')}. "${p}" is a relative path and the server's working directory is ${resolve(cwd)}; pass an absolute path or a '~/...' path.`);
}

/** True when a script's `srt` value is SRT text rather than a file path. */
export function isSrtText(s: string): boolean {
  return s.includes('-->') || s.includes('\n');
}

/** Resolve every file path in a script (audio, srt when it is a path, lines[].audio). Returns a copy. */
export function resolveScriptPaths<S extends { audio?: string; srt?: string; lines?: { audio?: string }[] }>(script: S, o: PathPolicy = {}): S {
  const out: S = { ...script };
  if (script.audio) out.audio = inputPath(script.audio, 'script.audio', o);
  if (script.srt && !isSrtText(script.srt)) out.srt = inputPath(script.srt, 'script.srt file', o);
  if (script.lines) out.lines = script.lines.map((l, i) => (l.audio ? { ...l, audio: inputPath(l.audio, `line ${i + 1} audio`, o) } : l));
  return out;
}

/** A background argument: colours and keywords pass through, anything else must be an existing file. */
export function backgroundPath(bg: string | undefined, o: PathPolicy = {}): string | undefined {
  if (!bg || bg === 'checker' || bg === 'transparent' || /^#[0-9a-fA-F]{3}([0-9a-fA-F]{3})?$/.test(bg)) return bg;
  try {
    return inputPath(bg, 'background', o);
  } catch (e) {
    const m = (e as Error).message;
    throw new Error(`${m}${m.endsWith('.') ? '' : '.'} Colours are "#rrggbb" or "#rgb"; "checker" shows transparency.`);
  }
}

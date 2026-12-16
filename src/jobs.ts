// Background jobs for long tool calls.
//
// MCP clients give up on a request after a fixed time (the TypeScript SDK's default is 60 s and the client then
// sends notifications/cancelled). A render that takes longer used to be lost with the request. Here the work runs
// as a job that outlives its request: the tool waits up to `wait_s` for it and otherwise answers
// {status: 'running', job_id, ...}; render_status(job_id) waits again and returns the finished result.
//
//   - Identical calls (same kind + normalised arguments + input file stamps) attach to the running job, so a retry
//     after a client timeout does not start a second render. A finished job is reused while its outputs exist.
//   - A cancelled request (client timeout, user abort) never stops the job; it only stops waiting for it.
//   - When a cancel says the client timed out, later waits are kept under 75% of that time.
//   - Finished jobs stay for at least 30 minutes (RIGCAST_JOB_KEEP_MIN). Jobs live in memory: they are lost when the
//     server process restarts.
//   - One job runs at a time (RIGCAST_MAX_JOBS raises it); later jobs wait in stage 'queued'. Before jobs existed
//     every render blocked its call, so renders ran one by one; this keeps that peak memory (one Chrome + ffmpeg).
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

/** What a job reports while it runs. `done`/`total` are in the job's own units (frames for renders). */
export interface JobProgress {
  stage: string;
  done: number;
  total: number;
  /** Output paths the job will write, once known. */
  outputs?: Record<string, string>;
}
export type OnProgress = (p: JobProgress) => void;

export interface Job<T = unknown> {
  id: string;
  key: string;
  kind: string;
  status: 'running' | 'done' | 'error';
  startedAt: number;
  finishedAt?: number;
  progress: JobProgress;
  /** Time of the first progress report with done > 0, for the ETA. */
  firstUnitAt?: number;
  result?: T;
  error?: Error;
  promise: Promise<T>;
}

/** The answer for an unfinished job. */
export interface RunningStatus {
  status: 'running';
  job_id: string;
  kind: string;
  stage: string;
  progress: number;       // 0..1
  done: number;
  total: number;
  elapsed_s: number;
  eta_s: number | null;
  planned_outputs?: Record<string, string>;
  next: string;
}

const KEEP_MS = Math.max(30, Number(process.env.RIGCAST_JOB_KEEP_MIN) || 30) * 60_000;
const jobs = new Map<string, Job<any>>();
const byKey = new Map<string, string>();
let clientTimeoutS: number | null = null;

const log = (m: string) => process.stderr.write(`[rigcast] ${m}\n`);

const MAX_ACTIVE = Math.max(1, Math.floor(Number(process.env.RIGCAST_MAX_JOBS)) || 1);
let active = 0;
const waiting: (() => void)[] = [];
/** Resolves with a release function once fewer than MAX_ACTIVE jobs are running. */
function slot(): Promise<() => void> {
  return new Promise((ok) => {
    const take = () => { active++; ok(() => { active--; waiting.shift()?.(); }); };
    if (active < MAX_ACTIVE) take(); else waiting.push(take);
  });
}

function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`;
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).filter((k) => (v as any)[k] !== undefined).sort().map((k) => `${JSON.stringify(k)}:${stable((v as any)[k])}`).join(',')}}`;
  }
  return JSON.stringify(v);
}

/** Hash of a job kind and its arguments (key order and undefined values do not matter). */
export function jobKey(kind: string, args: unknown): string {
  return createHash('sha256').update(kind).update('\0').update(stable(args)).digest('hex');
}

// Files next to a model that can be part of it (skeleton, atlas, textures, mapping, Live2D files). Render outputs
// (.webm .mov .mp4 .wav, *.timeline.json, still previews, *_frames folders) are not, so a render that writes into
// the model's own folder does not change its own key and a retry still attaches.
const ASSET = /\.(json|skel|bytes|atlas|txt|png|webp|jpe?g|ktx2?|moc3)$/i;
const OUTPUT = /(\.timeline\.json|\.preview\.png|\.thumb\.png)$/i;

/**
 * [path, size, mtime] of each listed input file, plus the model asset files in the model's folder (one level), so a
 * changed input makes a new job key. Missing files, colours and SRT text are skipped.
 */
export function inputStamps(files: (string | undefined | null)[], model: string): [string, number, number][] {
  const stat = (p: string) => { try { return statSync(p); } catch { return null; } }; // broken links count as absent
  const seen = new Map<string, [string, number, number]>();
  const add = (p: string, listed: boolean) => {
    if (!isAbsolute(p) || seen.has(p)) return;
    const st = stat(p);
    if (st?.isFile() && (listed || (ASSET.test(p) && !OUTPUT.test(p)))) seen.set(p, [p, st.size, st.mtimeMs]);
  };
  for (const f of files) if (f) add(f, true);
  const dir = stat(model)?.isDirectory() ? model : dirname(model);
  let names: string[] = [];
  try { names = readdirSync(dir); } catch { /* unreadable folder: listed files only */ }
  for (const n of names) add(join(dir, n), false);
  return [...seen.keys()].sort().map((k) => seen.get(k)!);
}

function sweep(now = Date.now()): void {
  for (const [id, j] of jobs) {
    if (j.status !== 'running' && now - (j.finishedAt ?? now) > KEEP_MS) {
      jobs.delete(id);
      if (byKey.get(j.key) === id) byKey.delete(j.key);
    }
  }
}

export interface StartOptions<T> {
  /** May a finished result with the same key be returned instead of running again? Default: no. */
  reusable?: (result: T) => boolean;
}

/**
 * Start `run` as a background job, or attach to the job already running with the same kind and arguments.
 * `run` gets an onProgress callback; call it with {stage, done, total, outputs?} as the work advances.
 */
export function startJob<T>(kind: string, args: unknown, run: (onProgress: OnProgress) => Promise<T>, opts: StartOptions<T> = {}): { job: Job<T>; attached: boolean } {
  sweep();
  const key = jobKey(kind, args);
  const prevId = byKey.get(key);
  const prev = prevId ? jobs.get(prevId) as Job<T> | undefined : undefined;
  if (prev && (prev.status === 'running' || (prev.status === 'done' && opts.reusable?.(prev.result as T)))) {
    log(`${kind}: identical request, attached to job ${prev.id} (${prev.status})`);
    return { job: prev, attached: true };
  }
  const job: Job<T> = {
    id: `${kind.replace(/[^a-z]+/gi, '').slice(0, 12)}-${randomBytes(5).toString('hex')}`,
    key, kind, status: 'running', startedAt: Date.now(),
    progress: { stage: active < MAX_ACTIVE ? 'starting' : 'queued', done: 0, total: 0 },
    promise: null as unknown as Promise<T>,
  };
  const onProgress: OnProgress = (p) => {
    job.progress = { ...p, outputs: p.outputs ?? job.progress.outputs };
    if (p.done > 0 && !job.firstUnitAt) job.firstUnitAt = Date.now();
  };
  if (job.progress.stage === 'queued') log(`job ${job.id} queued behind ${active} running job(s)`);
  job.promise = slot().then(async (release) => {
    try {
      if (job.progress.stage === 'queued') job.progress = { ...job.progress, stage: 'starting' };
      log(`job ${job.id} started (${kind})`);
      return await run(onProgress);
    } finally { release(); }
  }).then(
    (r) => { job.status = 'done'; job.result = r; job.finishedAt = Date.now(); log(`job ${job.id} done in ${((job.finishedAt - job.startedAt) / 1000).toFixed(1)} s`); return r; },
    (e) => { job.status = 'error'; job.error = e instanceof Error ? e : new Error(String(e)); job.finishedAt = Date.now(); log(`job ${job.id} failed: ${job.error.message}`); throw job.error; },
  );
  job.promise.catch(() => {});
  jobs.set(job.id, job);
  byKey.set(key, job.id);
  return { job, attached: false };
}

export function getJob(id: string): Job<any> | undefined {
  sweep();
  return jobs.get(id);
}

/** Wait up to waitMs for the job to finish (or until `signal` aborts). True when it has finished (done or error). */
export async function awaitJob(job: Job<any>, waitMs: number, signal?: AbortSignal): Promise<boolean> {
  if (job.status !== 'running') return true;
  if (signal?.aborted || waitMs <= 0) return false;
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const stop = new Promise<void>((ok) => {
    timer = setTimeout(ok, waitMs);
    onAbort = () => ok();
    signal?.addEventListener('abort', onAbort, { once: true });
  });
  await Promise.race([job.promise.then(() => {}, () => {}), stop]);
  clearTimeout(timer);
  if (onAbort) signal?.removeEventListener('abort', onAbort);
  return job.status !== 'running';
}

export function runningStatus(job: Job<any>): RunningStatus {
  const now = Date.now();
  const { stage, done, total, outputs } = job.progress;
  let eta: number | null = null;
  if (job.firstUnitAt && done > 0 && total > 0) {
    const rate = done / Math.max(0.001, (now - job.firstUnitAt) / 1000);
    eta = +((total - done) / rate + 1).toFixed(1);
  }
  return {
    status: 'running', job_id: job.id, kind: job.kind, stage,
    progress: total > 0 ? +(done / total).toFixed(3) : 0, done, total,
    elapsed_s: +((now - job.startedAt) / 1000).toFixed(1), eta_s: eta,
    ...(outputs && { planned_outputs: outputs }),
    next: `Still working in the background. Call render_status with {"job_id": "${job.id}"} to wait for the result (repeat while status is "running"); calling ${job.kind} again with the same arguments also attaches to this job.`,
  };
}

/** The longest a tool call should wait, given what we know about the client's request timeout. */
export function waitCapS(requested: number): number {
  const cap = clientTimeoutS ? Math.max(1, clientTimeoutS * 0.75) : Infinity;
  return Math.min(requested, cap);
}

/** The subset of the MCP SDK's request `extra` this module uses. */
export interface RequestContext {
  signal: AbortSignal;
  _meta?: { progressToken?: string | number; [k: string]: unknown };
  sendNotification: (n: { method: 'notifications/progress'; params: { progressToken: string | number; progress: number; total?: number; message?: string } }) => Promise<void>;
}

/**
 * Wait for a job inside a tool call: sends notifications/progress about every 2 s when the request carries a
 * progressToken, stops waiting (not the job) when the request is cancelled, and learns the client's timeout from
 * a cancel that says it timed out. Returns true when the job has finished.
 */
export async function waitInRequest(job: Job<any>, waitS: number, extra?: RequestContext): Promise<boolean> {
  const t0 = Date.now();
  const onAbort = () => {
    const why = String((extra?.signal as any)?.reason ?? '');
    const s = (Date.now() - t0) / 1000;
    if (/timed? ?out|-32001/i.test(why) && s >= 1) {
      clientTimeoutS = clientTimeoutS ? Math.min(clientTimeoutS, s) : s;
      log(`client timed out after ${s.toFixed(1)} s; later calls answer within ${waitCapS(Infinity).toFixed(1)} s`);
    }
  };
  extra?.signal.addEventListener('abort', onAbort, { once: true });
  const token = extra?._meta?.progressToken;
  let timer: NodeJS.Timeout | undefined;
  if (token !== undefined && extra) {
    let last = -1;
    const send = () => {
      const { stage, done, total } = job.progress;
      // progress must grow with every notification, even while a stage reports no new units
      const value = Math.max(done, last + 0.001);
      last = value;
      const s = runningStatus(job);
      extra.sendNotification({
        method: 'notifications/progress',
        // total + 1: the last unit is the result itself, so the bar never reads 100% before the answer
        params: { progressToken: token, progress: +value.toFixed(3), ...(total > 0 && { total: total + 1 }), message: `${job.kind} ${stage} ${done}/${total || '?'}${s.eta_s !== null ? `, about ${Math.round(s.eta_s)} s left` : ''}` },
      }).catch(() => {});
    };
    send();
    timer = setInterval(send, 2000);
  }
  try {
    return await awaitJob(job, waitCapS(waitS) * 1000, extra?.signal);
  } finally {
    clearInterval(timer);
    extra?.signal.removeEventListener('abort', onAbort);
  }
}

/**
 * A tool's answer after waiting up to `waitS` in this request: the job's result as JSON text, its error (isError),
 * or {status: 'running', job_id, ...}. Use it to wrap any long tool in startJob; render_status works for every kind.
 */
export async function jobAnswer(job: Job<any>, waitS: number, extra?: RequestContext) {
  const finished = await waitInRequest(job, waitS, extra);
  const text = (o: unknown) => ({ type: 'text' as const, text: JSON.stringify(o, null, 2) });
  if (!finished) return { content: [text(runningStatus(job))] };
  if (job.status === 'error') return { isError: true, content: [{ type: 'text' as const, text: `rigcast error: ${job.error?.message || job.error}` }] };
  return { content: [text(job.result)] };
}

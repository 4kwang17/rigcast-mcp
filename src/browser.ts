import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { createReadStream, existsSync, statSync } from 'node:fs';
import { extname, join, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { chromium, type Browser, type Page } from 'playwright-core';
import { PKG_ROOT } from './paths.js';
import { livlivDistDir, pixiPath } from './runtimes.js';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
  '.atlas': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.skel': 'application/octet-stream',
  '.moc3': 'application/octet-stream', '.bytes': 'application/octet-stream',
  '.mjs': 'text/javascript; charset=utf-8', '.livliv': 'application/zip', '.zip': 'application/zip', '.psd': 'application/octet-stream',
};

/** Pages the stage can open, each with the scripts it is allowed to load from page/. */
const PAGES: Record<string, string[]> = {
  'stage.html': ['stage.html', 'stage.js', 'mascot.js'],
  'livliv.html': ['livliv.html', 'livliv-stage.js'],
};

const GL_ARGS: Record<string, string[]> = {
  gpu: ['--use-gl=angle', '--use-angle=gl-egl', '--ignore-gpu-blocklist', '--enable-gpu'],
  swiftshader: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'],
};

let glChoice: string | null = null; // remembered after the first successful launch

/** Chrome/Chromium binary: RIGCAST_CHROME, then an installed Google Chrome, then Playwright's Chromium. */
export function findChrome(): string | null {
  const env = process.env.RIGCAST_CHROME;
  if (env && existsSync(env)) return env;
  const sys = [
    '/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/opt/google/chrome/chrome',
    '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe',
  ];
  for (const p of sys) if (existsSync(p)) return p;
  try {
    const p = chromium.executablePath();
    if (p && existsSync(p)) return p;
  } catch { /* not installed */ }
  return null;
}

export interface FrameSink { (buf: Buffer, index: number): Promise<void> }

/**
 * One headless page with the stage loaded, plus the tiny local HTTP server that feeds it
 * (page assets, runtimes, the model's folder) and receives frames.
 */
export class Stage {
  browser!: Browser;
  page!: Page;
  server!: Server;
  base = '';
  gpu = '';
  private token = randomBytes(12).toString('hex');
  private files = new Map<string, string>();
  private modelRoot: string | null = null;
  private sink: FrameSink | null = null;
  private upload: ((buf: Buffer, name: string) => Promise<void>) | null = null;
  /** every file the page was served, in order (package-relative for page/ and lib/, absolute otherwise) */
  readonly served: string[] = [];
  log: (m: string) => void;

  constructor(log: (m: string) => void = () => {}) { this.log = log; }

  /** Expose a file to the page at rt/<name>; returns its URL. */
  addFile(name: string, path: string): string {
    this.files.set(name, path);
    return `${this.base}rt/${name}`;
  }

  setModelRoot(dir: string): string {
    this.modelRoot = resolve(dir);
    return `${this.base}m/`;
  }

  setSink(sink: FrameSink | null): void { this.sink = sink; }

  /** Receives files the page POSTs to `upload?name=...` (a PSD imported and packed in the page). */
  setUploadSink(fn: ((buf: Buffer, name: string) => Promise<void>) | null): void { this.upload = fn; }

  private handle(req: IncomingMessage, res: ServerResponse): void {
    const url = new URL(req.url || '/', 'http://x');
    const prefix = `/${this.token}/`;
    if (!url.pathname.startsWith(prefix)) { res.writeHead(404).end(); return; }
    const rel = decodeURIComponent(url.pathname.slice(prefix.length));
    if (req.method === 'POST' && rel === 'frame') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const sink = this.sink;
        const idx = Number(url.searchParams.get('i'));
        if (!sink) { res.writeHead(409).end(); return; }
        sink(Buffer.concat(chunks), idx).then(
          () => res.writeHead(200).end('ok'),
          (e) => { this.log(`frame sink error: ${e?.message || e}`); res.writeHead(500).end(String(e)); },
        );
      });
      return;
    }
    if (req.method === 'POST' && rel === 'upload') {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const up = this.upload;
        if (!up) { res.writeHead(409).end(); return; }
        up(Buffer.concat(chunks), url.searchParams.get('name') || 'upload').then(
          () => res.writeHead(200).end('ok'),
          (e) => { this.log(`upload error: ${e?.message || e}`); res.writeHead(500).end(String(e)); },
        );
      });
      return;
    }
    let file: string | null = null;
    if (Object.values(PAGES).some((l) => l.includes(rel))) file = join(PKG_ROOT, 'page', rel);
    else if (rel === 'lib/pixi.min.js') file = pixiPath();
    else if (rel.startsWith('lib/livliv/')) {
      const dist = livlivDistDir();
      const p = resolve(dist, rel.slice('lib/livliv/'.length));
      if (p.startsWith(dist + sep)) file = p;
    }
    else if (rel.startsWith('rt/')) file = this.files.get(rel.slice(3)) || null;
    else if (rel.startsWith('m/') && this.modelRoot) {
      const p = resolve(this.modelRoot, rel.slice(2));
      if (p === this.modelRoot || p.startsWith(this.modelRoot + sep)) file = p;
    }
    if (!file || !existsSync(file) || !statSync(file).isFile()) { res.writeHead(404).end('not found'); return; }
    this.served.push(rel.startsWith('m/') || rel.startsWith('rt/') ? file : rel);
    res.writeHead(200, { 'content-type': MIME[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' });
    createReadStream(file).pipe(res);
  }

  /** Start the local server and headless Chrome and open a stage page: stage.html (Spine / Live2D, PixiJS) or
   *  livliv.html (LivLiv Player, WebGL2, no PixiJS). */
  async open(page: keyof typeof PAGES = 'stage.html'): Promise<void> {
    this.server = createServer((q, s) => this.handle(q, s));
    await new Promise<void>((ok) => this.server.listen(0, '127.0.0.1', ok));
    const addr = this.server.address();
    if (!addr || typeof addr === 'string') throw new Error('could not start local server');
    this.base = `http://127.0.0.1:${addr.port}/${this.token}/`;

    const exe = findChrome();
    if (!exe) {
      throw new Error('No Chrome/Chromium found. Install Google Chrome, set RIGCAST_CHROME=/path/to/chrome, '
        + 'or run: npx -y github:4kwang17/rigcast-mcp install-browser');
    }
    const order = glChoice ? [glChoice] : (process.env.RIGCAST_GL === 'swiftshader' ? ['swiftshader'] : process.env.RIGCAST_GL === 'gpu' ? ['gpu'] : ['gpu', 'swiftshader']);
    let lastErr: unknown = null;
    for (const mode of order) {
      try {
        this.browser = await chromium.launch({
          executablePath: exe, headless: true,
          args: [...GL_ARGS[mode], '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--no-first-run'],
        });
        this.page = await this.browser.newPage({ viewport: { width: 640, height: 640 } });
        this.page.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') this.log(`[page ${m.type()}] ${m.text()}`); });
        this.page.on('pageerror', (e) => this.log(`[page error] ${e.message}`));
        await this.page.goto(`${this.base}${page}`);
        const ok = await this.page.evaluate((needs2) => {
          const c = document.createElement('canvas');
          return !!(c.getContext('webgl2') || (!needs2 && c.getContext('webgl')));
        }, page === 'livliv.html');
        if (!ok) throw new Error(`no WebGL with ${mode}`);
        glChoice = mode;
        return;
      } catch (e) {
        lastErr = e;
        await this.browser?.close().catch(() => {});
      }
    }
    throw new Error(`could not start headless Chrome with WebGL: ${(lastErr as Error)?.message || lastErr}`);
  }

  async init(width: number, height: number, seed: number, scripts: string[]): Promise<{ webgl: number; gpu: string }> {
    const r = await this.page.evaluate((a) => (window as any).rigcast.init(a), { width, height, seed, scripts });
    this.gpu = r.gpu;
    return r;
  }

  call<T = any>(fn: string, arg?: unknown): Promise<T> {
    return this.page.evaluate(([f, a]) => (window as any).rigcast[f as string](a), [fn, arg] as const) as Promise<T>;
  }

  async close(): Promise<void> {
    await this.browser?.close().catch(() => {});
    await new Promise<void>((ok) => this.server?.close(() => ok()) ?? ok());
  }
}

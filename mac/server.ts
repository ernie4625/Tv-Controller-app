import { timingSafeEqual, createHash } from 'crypto';
import { readFileSync, readdirSync } from 'fs';
import { createServer, type IncomingMessage, type ServerResponse } from 'http';
import { isIP } from 'net';
import { extname, join, relative, sep } from 'path';
import qrcode from 'qrcode-generator';
import { WebSocketServer, type WebSocket } from 'ws';

import { CommandError, explain } from '../src/firetv/errors';
import { KEY_CODES } from '../src/firetv/keys';
import { SETTINGS } from '../src/firetv/settings';
import { isButtonId } from '../src/firetv/shows';
import { TELEVISION_KEYS } from '../src/store/television';
import type { TvStore } from '../src/store/tv';
import {
  LATE_MS,
  METHODS,
  REFUSED,
  type Ask,
  type FromMac,
  type Method,
} from '../src/store/web-protocol';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.ttf': 'font/ttf',
};
/** Remotes open at once, and connections that haven't shown the secret yet. */
const MAX_PAGES = 20;
const IDLE_MS = 15000;
const HEARTBEAT_MS = 30000;
const HELLO_MS = 5000;
/** With nobody using it for this long, the TV link may have died unnoticed. */
const STALE_MS = 60000;

const text = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max;
const app = (v: unknown) =>
  typeof v === 'object' &&
  v !== null &&
  'id' in v &&
  'name' in v &&
  text(v.id, 200) &&
  isButtonId(v.id) &&
  text(v.name, 100);
const id = (v: unknown) => text(v, 200) && isButtonId(v);
const none: ((v: unknown) => boolean)[] = [];

/** What each request must carry. The page is ours, but whatever sent this may not be. */
const ARGS: Record<Method, ((v: unknown) => boolean)[]> = {
  connect: [(v) => text(v, 40)],
  cancel: none,
  forget: none,
  search: none,
  press: [(v) => typeof v === 'string' && Object.hasOwn(KEY_CODES, v)],
  typeText: [(v) => text(v, 500)],
  launch: [app],
  openSettings: [(v) => typeof v === 'string' && Object.hasOwn(SETTINGS, v)],
  setSleep: [(v) => v === null || (Number.isInteger(v) && Number(v) >= 1 && Number(v) <= 240)],
  currentApp: none,
  refreshApps: none,
  addApp: [app],
  renameApp: [id, (v) => text(v, 100)],
  correctApp: [id, id],
  removeApp: [id],
  moveApp: [id, (v) => v === 1 || v === -1],
  setFinish: [(v) => text(v, 20)],
  pressTelevision: [(v) => (TELEVISION_KEYS as readonly unknown[]).includes(v)],
  findTelevisions: none,
  linkTelevision: [(v) => text(v, 40), (v) => typeof v === 'boolean'],
  unlinkTelevision: none,
};

function parseRequest(m: unknown): Ask | null {
  if (typeof m !== 'object' || m === null) return null;
  const { id, method, args, at } = m as Partial<Ask>;
  if (!Number.isFinite(at)) return null;
  if (!Number.isSafeInteger(id) || !METHODS.includes(method!) || !Array.isArray(args)) return null;
  const checks = ARGS[method!];
  return args.length === checks.length && checks.every((ok, i) => ok(args[i])) ? (m as Ask) : null;
}

export type ServerOptions = {
  store: TvStore;
  secret: string;
  /** The folder with the built page. */
  web: string;
  /** This Mac's name on the home network, such as "Mac-mini.local". */
  name: () => string; // Slow to look up, so only the setup page asks.
  heartbeatMs?: number;
};

/** The built page, read once, so that many requests at once share a single copy. */
function loadFiles(web: string) {
  const files = new Map<string, { type: string; body: Buffer }>();
  for (const f of readdirSync(web, { recursive: true, withFileTypes: true })) {
    const full = join(f.parentPath, f.name);
    const type = TYPES[extname(full)];
    if (f.isFile() && type) {
      files.set(encodeURI(`/${relative(web, full).split(sep).join('/')}`), {
        type,
        body: readFileSync(full),
      });
    }
  }
  return files;
}

const hostOf = (req: IncomingMessage) =>
  (req.headers.host ?? '').replace(/:\d+$/, '').toLowerCase();

/** Makes room by dropping the longest-open connection, so nobody can lock a new phone out. */
function makeRoom(open: Set<WebSocket>) {
  const [oldest] = open;
  if (open.size >= MAX_PAGES) {
    open.delete(oldest);
    oldest.terminate();
  }
}

export function createRemoteServer({
  store,
  secret,
  web,
  name,
  heartbeatMs = HEARTBEAT_MS,
}: ServerOptions) {
  const digest = (s: string) => createHash('sha256').update(s).digest();
  const isSecret = (s: unknown) =>
    typeof s === 'string' && timingSafeEqual(digest(s), digest(secret));

  const files = loadFiles(web);
  const index = readFileSync(join(web, 'index.html'), 'utf8');
  /** A website can point its own name at this Mac, but not a home name or a bare address. */
  const isOurs = (req: IncomingMessage) => {
    const host = hostOf(req);
    return (
      host === 'localhost' || host.endsWith('.local') || isIP(host.replace(/^\[|\]$/g, '')) > 0
    );
  };

  const pages = new Set<WebSocket>();
  const waiting = new Set<WebSocket>();
  const alive = new WeakSet<WebSocket>();
  let lastUse = Date.now();
  const send = (page: WebSocket, m: FromMac) => {
    if (page.readyState === page.OPEN) page.send(JSON.stringify(m));
  };
  const stopWatching = store.subscribe(() => {
    const state = store.get();
    pages.forEach((p) => send(p, { state, now: Date.now() }));
  });

  const answer = async (page: WebSocket, r: Ask) => {
    lastUse = Date.now();
    try {
      if (
        ['press', 'pressTelevision', 'launch', 'typeText', 'openSettings'].includes(r.method) &&
        Date.now() - r.at > LATE_MS
      ) {
        throw new CommandError('That took too long to reach your Mac, so it was skipped.');
      }
      const run = store[r.method] as (...a: unknown[]) => unknown;
      const result = await run(...r.args);
      send(page, { id: r.id, result });
    } catch (e) {
      send(page, { id: r.id, error: explain(e, 'Mac') });
    }
  };

  /** Someone picked up a phone: make sure the TV link is really alive before they press anything. */
  const wake = () => {
    const alone = pages.size === 1;
    if (alone && store.get().status === 'connected' && Date.now() - lastUse > STALE_MS)
      store.pause();
    lastUse = Date.now();
    void store.resume();
  };

  const sockets = new WebSocketServer({ noServer: true, maxPayload: 8192 });
  sockets.on('connection', (page) => {
    makeRoom(waiting);
    waiting.add(page);
    alive.add(page);
    page.on('pong', () => alive.add(page));
    const late = setTimeout(() => page.terminate(), HELLO_MS);
    page.on('error', () => page.terminate());
    page.on('close', () => {
      clearTimeout(late);
      pages.delete(page);
      waiting.delete(page);
    });
    page.on('message', (data) => {
      if (page.readyState !== page.OPEN) return;
      let m: unknown;
      try {
        m = JSON.parse(data.toString());
      } catch {
        page.close(REFUSED);
        return;
      }
      if (!pages.has(page)) {
        if (!isSecret((m as { hello?: unknown } | null)?.hello)) {
          page.close(REFUSED);
          return;
        }
        clearTimeout(late);
        waiting.delete(page);
        makeRoom(pages);
        pages.add(page);
        send(page, { state: store.get(), now: Date.now() });
        wake();
        return;
      }
      if (typeof m === 'object' && m !== null && 'ping' in m) {
        send(page, { pong: true, now: Date.now() });
        return;
      }
      const request = parseRequest(m);
      if (request) void answer(page, request);
      else page.close(1008);
    });
  });

  // A phone that left without a word would otherwise count as open forever.
  const heartbeat = setInterval(() => {
    pages.forEach((page) => {
      if (alive.delete(page)) page.ping();
      else page.terminate();
    });
  }, heartbeatMs);

  const http = createServer((req, res) => {
    try {
      handle(req, res);
    } catch {
      res.writeHead(500).end();
    }
  });

  const handle = (req: IncomingMessage, res: ServerResponse) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405).end();
      return;
    }
    if (!isOurs(req)) {
      res.writeHead(403).end();
      return;
    }
    const url = new URL(req.url ?? '/', 'http://mac');
    const key = url.searchParams.get('k');
    if (url.pathname === '/health') {
      res.end('couchpilot');
    } else if (url.pathname === '/setup') {
      setup(req, res);
    } else if (url.pathname === '/manifest.json') {
      // iPhones open the icon at `start_url`, so it has to carry the secret the page was opened with.
      const start = isSecret(key) ? `/?k=${secret}` : '/';
      res.setHeader('Content-Type', 'application/manifest+json');
      res.end(
        JSON.stringify({
          name: 'CouchPilot',
          short_name: 'CouchPilot',
          start_url: start,
          scope: '/',
          display: 'standalone',
          background_color: '#0b0a09',
          theme_color: '#0b0a09',
          icons: [{ src: '/icon.png', sizes: '1024x1024', type: 'image/png' }],
        }),
      );
    } else if (url.pathname === '/') {
      res.setHeader('Content-Type', TYPES['.html']);
      res.setHeader('Cache-Control', 'no-store');
      res.end(
        isSecret(key) ? index.replace('/manifest.json', `/manifest.json?k=${secret}`) : index,
      );
    } else {
      file(url.pathname, res);
    }
  };

  const file = (path: string, res: ServerResponse) => {
    const found = files.get(path);
    if (!found) {
      res.writeHead(404).end('Not found');
      return;
    }
    res.setHeader('Content-Type', found.type);
    // Built files carry their own fingerprint in the name; the rest may change with an update.
    res.setHeader(
      'Cache-Control',
      path.startsWith('/_expo/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    );
    res.end(found.body);
  };

  /** Shows the code to scan, only on the Mac's own screen: it holds the secret. */
  const setup = (req: IncomingMessage, res: ServerResponse) => {
    const from = req.socket.remoteAddress ?? '';
    const local = ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(from);
    // The name check stops another website from reaching this page through the Mac's own browser.
    if (!local || !['localhost', '127.0.0.1'].includes(hostOf(req))) {
      res.writeHead(403).end('Open this page on the Mac itself.');
      return;
    }
    const link = `http://${name()}:${port()}/?k=${secret}`;
    const code = qrcode(0, 'M');
    code.addData(link);
    code.make();
    res.setHeader('Content-Type', TYPES['.html']);
    res.setHeader('Cache-Control', 'no-store');
    res.end(setupPage(code.createSvgTag({ cellSize: 7, margin: 28 }), link));
  };

  http.on('upgrade', (req, socket, head) => {
    socket.on('error', () => socket.destroy());
    const origin = req.headers.origin;
    const sameSite = !origin || origin === `http://${req.headers.host}`;
    if (req.url !== '/ws' || !sameSite || !isOurs(req)) {
      socket.destroy();
      return;
    }
    sockets.handleUpgrade(req, socket, head, (page) => sockets.emit('connection', page));
  });
  http.maxConnections = 200;
  // Drops anyone who stops reading. Open remotes are exempt: `ws` turns this off for them.
  http.setTimeout(IDLE_MS, (socket) => socket.destroy());

  const port = () => {
    const a = http.address();
    return typeof a === 'object' && a ? a.port : 0;
  };

  return {
    port,
    listen: (at: number, host?: string) =>
      new Promise<void>((resolve, reject) => {
        http.once('error', reject);
        http.listen(at, host, () => resolve());
      }),
    async close() {
      stopWatching();
      clearInterval(heartbeat);
      sockets.clients.forEach((c) => c.terminate());
      http.closeAllConnections();
      await new Promise((r) => http.close(r));
    },
  };
}

const setupPage = (code: string, link: string) => `<!doctype html>
<html lang="en"><meta charset="utf-8"><title>Set up CouchPilot</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#1a1613;color:#f3ecdb;font:18px/1.5 -apple-system,system-ui,sans-serif}
main{max-width:640px;padding:32px;display:grid;gap:20px;justify-items:center;text-align:center}
h1{margin:0;font-size:32px}.code{background:#fff;border-radius:24px;line-height:0;overflow:hidden}
ol{text-align:left;margin:0;padding-left:24px}small{color:#c0b9a9;word-break:break-all}
</style>
<main><h1>Put CouchPilot on your iPhone</h1><div class="code">${code}</div>
<ol><li>With the iPhone on your home Wi-Fi, scan this code with the Camera and open the link in Safari.</li>
<li>Tap <b>Share</b>, then <b>Add to Home Screen</b>.</li>
<li>Open CouchPilot from the new icon. Do the same on the other iPhone.</li></ol>
<small>Only share this code with people who may control your TV.<br>${link}</small></main></html>`;

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { placement } from './profile';
import { runtimeRoutes, type Owner } from './runtime';
import { pharmacy } from './fixture';

const frameOrigin = 'http://localhost:4174';
const hostOrigin = placement.origin;
const id = () => crypto.randomUUID();
const agentKey = id();
const accounts = new Map<string, Owner>();
const codes = new Map<string, { owner: Owner; expires: number }>();
const sessions = new Map<string, { owner: Owner; expires: number }>();

setInterval(() => {
  for (const store of [codes, sessions]) {
    for (const [k, v] of store) if (v.expires <= Date.now()) store.delete(k);
  }
}, 60_000).unref();

function app(origin: string, framing: string) {
  const server = new Hono<{ Variables: { owner: Owner } }>();
  server.use('*', async (c, next) => {
    if (c.req.header('host') !== new URL(origin).host) return c.body(null, 403);
    if (c.req.method === 'POST' && c.req.header('origin') !== origin) return c.body(null, 403);
    c.header('Cache-Control', 'no-store');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Content-Security-Policy', `default-src 'self'; base-uri 'none'; object-src 'none'; ${framing}`);
    await next();
  });
  server.use('*', bodyLimit({ maxSize: 64 * 1024 }));
  return server;
}

// Synthetic sign-in on first visit. A browser profile gets its own isolated demo member.
const host = app(hostOrigin, `frame-src ${frameOrigin}; frame-ancestors 'none'`);
host.get('/', async (c, next) => {
  if (!accounts.has(getCookie(c, 'member') ?? '')) {
    const cookie = id();
    accounts.set(cookie, { id: id(), threads: new Map() });
    setCookie(c, 'member', cookie, { httpOnly: true, sameSite: 'Strict', path: '/' });
  }
  await next();
});
host.post('/chat/session', async (c) => {
  const owner = accounts.get(getCookie(c, 'member') ?? '');
  if (!owner) return c.body(null, 401);
  const request = await c.req.json().catch(() => null);
  if (request?.placement !== placement.placement) return c.body(null, 403);
  // In-process stand-in for authenticated server-to-server minting.
  const code = id();
  codes.set(code, { owner, expires: Date.now() + 30_000 });
  return c.json({ code });
});
host.post('/logout', (c) => {
  const key = getCookie(c, 'member') ?? '';
  const owner = accounts.get(key);
  for (const store of [codes, sessions]) {
    for (const [k, v] of store) if (v.owner === owner) store.delete(k);
  }
  accounts.delete(key);
  deleteCookie(c, 'member', { path: '/' });
  return c.body(null, 204);
});
host.get('/support', serveStatic({ path: './host/support.html' }));
host.use('*', serveStatic({ root: './host' }));

const frame = app(frameOrigin, `frame-ancestors ${hostOrigin}`);
frame.post('/v1/sessions/exchange', async (c) => {
  const code = (await c.req.json().catch(() => null))?.code;
  const grant = codes.get(code);
  codes.delete(code);
  if (!grant || grant.expires <= Date.now()) return c.body(null, 401);
  const token = id();
  const expires = Date.now() + 15 * 60_000;
  sessions.set(token, { owner: grant.owner, expires });
  return c.json({ token, expires, title: placement.title, supportUrl: placement.supportUrl });
});
frame.use('/api/*', async (c, next) => {
  const auth = c.req.header('authorization');
  const session = auth?.startsWith('Bearer ') ? sessions.get(auth.slice(7)) : undefined;
  if (!session || session.expires <= Date.now()) return c.body(null, 401);
  c.set('owner', session.owner);
  await next();
});
frame.post('/api/chats', (c) => {
  const threadId = id();
  c.var.owner.threads.set(threadId, Date.now());
  return c.json({ threadId });
});
frame.get('/api/chats', (c) =>
  c.json(
    [...c.var.owner.threads]
      .map(([threadId, updated]) => ({ threadId, updated }))
      .sort((a, b) => b.updated - a.updated),
  ),
);
frame.route('/api', runtimeRoutes('http://127.0.0.1:4175/agent', agentKey));
frame.use('*', serveStatic({ root: './web/dist' }));

for (const [port, server] of [
  [4175, pharmacy(agentKey)],
  [4174, frame],
  [4173, host],
] as const) {
  serve({ hostname: '127.0.0.1', port, fetch: server.fetch });
}
console.info(`Synthetic member portal: ${hostOrigin}`);

import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { experiences, exposureManifest, type Experience } from './experience';
import { runtimeRoutes, type Owner } from './runtime';
import { fixture } from './fixture';

import { readLocal } from './local';
const local = process.argv.includes('--intelligence') ? readLocal() : undefined;
const mode = local ? 'local-intelligence' : 'memory';
console.info(`History: ${mode}`);
const id = () => crypto.randomUUID();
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

function start(placement: Experience) {
  const store = placement.app === 'store-web';
  const hostOrigin = placement.origin;
  const port = Number(new URL(hostOrigin).port);
  const frameOrigin = `http://localhost:${port + 1}`;
  const agentKey = id();
  // Each registered app has its own session namespace, credentials and Runtime.
  const accounts = new Map<string, Owner>();
  const codes = new Map<string, { owner: Owner; expires: number }>();
  const sessions = new Map<string, { owner: Owner; expires: number }>();
  setInterval(() => {
    for (const records of [codes, sessions]) {
      for (const [k, v] of records) if (v.expires <= Date.now()) records.delete(k);
    }
  }, 60_000).unref();

  const host = app(hostOrigin, `frame-src ${frameOrigin}; frame-ancestors 'none'`);
  host.get(
    '/',
    async (c, next) => {
      if (!accounts.has(getCookie(c, 'member') ?? '')) {
        const cookie = id();
        accounts.set(cookie, { id: id(), threads: new Map() });
        setCookie(c, 'member', cookie, { httpOnly: true, sameSite: 'Strict', path: '/' });
      }
      await next();
    },
    serveStatic({ path: store ? './host/orders.html' : './host/index.html' }),
  );
  host.post('/chat/session', async (c) => {
    const owner = accounts.get(getCookie(c, 'member') ?? '');
    if (!owner) return c.body(null, 401);
    const request = await c.req.json().catch(() => null);
    if (request?.placement !== placement.placement) return c.body(null, 403);
    const code = id();
    codes.set(code, { owner, expires: Date.now() + 30_000 });
    return c.json({ code });
  });
  host.post('/logout', (c) => {
    const key = getCookie(c, 'member') ?? '';
    const owner = accounts.get(key);
    for (const records of [codes, sessions]) {
      for (const [k, v] of records) if (v.owner === owner) records.delete(k);
    }
    accounts.delete(key);
    deleteCookie(c, 'member', { path: '/' });
    return c.body(null, 204);
  });
  host.get('/exposure.json', (c) => c.json(exposureManifest(placement, mode)));
  host.get('/support', serveStatic({ path: store ? './host/orders-support.html' : './host/support.html' }));
  for (const asset of ['embed.js', 'member.js', 'member.css'])
    host.get('/' + asset, serveStatic({ root: './host' }));

  const connections = local ? `; connect-src 'self' ${local.wsUrl}` : '';
  const frame = app(frameOrigin, `frame-ancestors ${hostOrigin}${connections}`);
  frame.onError((_err, c) => c.body(null, 502));
  frame.post('/v1/sessions/exchange', async (c) => {
    const code = (await c.req.json().catch(() => null))?.code;
    const grant = codes.get(code);
    codes.delete(code);
    if (!grant || grant.expires <= Date.now()) return c.body(null, 401);
    const token = id();
    const expires = Date.now() + 15 * 60_000;
    sessions.set(token, { owner: grant.owner, expires });
    const { title, supportUrl, presentation, activities } = placement;
    return c.json({ token, expires, title, supportUrl, presentation, activities, mode });
  });
  frame.use('/api/*', async (c, next) => {
    const auth = c.req.header('authorization');
    const session = auth?.startsWith('Bearer ') ? sessions.get(auth.slice(7)) : undefined;
    if (!session || session.expires <= Date.now()) return c.body(null, 401);
    c.set('owner', session.owner);
    await next();
  });
  frame.route('/api', runtimeRoutes(`http://127.0.0.1:${port + 2}/agent`, agentKey, placement, local));
  frame.use('*', serveStatic({ root: './web/dist' }));
  for (const [offset, server] of [host, frame, fixture(agentKey, placement.agent)].entries()) {
    serve({ hostname: '127.0.0.1', port: port + offset, fetch: server.fetch });
  }
  console.info(`${placement.title}: ${hostOrigin}`);
}
experiences.forEach(start);

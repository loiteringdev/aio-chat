import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getCookie, setCookie, deleteCookie } from 'hono/cookie';
import { experiences, exposureManifest, type Experience } from './experience';
import { authorizedRuntime } from './runtime';
import { Access, database } from './access';
import { fixture } from './fixture';

import { readLocal } from './local';
const local = process.argv.includes('--intelligence') ? readLocal() : undefined;
const mode = local ? 'local-intelligence' : 'memory';
console.info(`History: ${mode}`);
const db = database(local);
function app(origin: string, framing: string) {
  const server = new Hono();
  server.use('*', async (c, next) => {
    if (c.req.header('host') !== new URL(origin).host) return c.body(null, 403);
    if (!['GET', 'HEAD'].includes(c.req.method) && c.req.header('origin') !== origin)
      return c.body(null, 403);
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
  const agentKey = crypto.randomUUID();
  const access = new Access(db, placement);
  if (placement === experiences[0]) setInterval(() => access.prune(), 60_000).unref();
  const options = { httpOnly: true, sameSite: 'Strict', path: '/' } as const;
  const host = app(hostOrigin, `frame-src ${frameOrigin}; frame-ancestors 'none'`);
  host.get(
    '/',
    async (c, next) => {
      const previous = getCookie(c, 'member') ?? '';
      if (!access.signedIn(previous)) setCookie(c, 'member', access.login(previous)!, options);
      await next();
    },
    serveStatic({ path: store ? './host/orders.html' : './host/index.html' }),
  );
  host.post('/chat/session', async (c) => {
    const request = await c.req.json().catch(() => null);
    if (request?.placement !== placement.placement) return c.body(null, 403);
    const code = access.mint(getCookie(c, 'member') ?? '');
    return code ? c.json({ code }) : c.body(null, 401);
  });
  host.post('/demo/key', (c) => {
    const key = access.issueKey(getCookie(c, 'member') ?? '');
    return key ? c.json({ key }) : c.body(null, 401);
  });
  host.post('/demo/login', async (c) => {
    const key = (await c.req.json().catch(() => null))?.key;
    if (typeof key !== 'string') return c.body(null, 401);
    const cookie = access.login(getCookie(c, 'member') ?? '', key);
    if (!cookie) return c.body(null, 401);
    setCookie(c, 'member', cookie, options);
    return c.body(null, 204);
  });
  host.post('/logout', (c) => {
    access.logout(getCookie(c, 'member') ?? '');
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
    const session = typeof code === 'string' && access.exchange(code);
    if (!session) return c.body(null, 401);
    const { title, supportUrl, presentation, activities } = placement;
    return c.json({ ...session, title, supportUrl, presentation, activities, mode });
  });
  frame.route(
    '/api',
    authorizedRuntime(access, `http://127.0.0.1:${port + 2}/agent`, agentKey, placement, local),
  );
  frame.use('*', serveStatic({ root: './web/dist' }));
  for (const [offset, server] of [host, frame, fixture(agentKey, placement.agent)].entries()) {
    serve({ hostname: '127.0.0.1', port: port + offset, fetch: server.fetch });
  }
  console.info(`${placement.title}: ${hostOrigin}`);
}
experiences.forEach(start);

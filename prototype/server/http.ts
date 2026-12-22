import { Hono } from 'hono';
import { serveStatic } from '@hono/node-server/serve-static';
import { bodyLimit } from 'hono/body-limit';
import type { Access } from './access';
import type { Experience } from './experience';
import type { LocalConfig } from './local';
import type { authorizedRuntime } from './runtime';

export function app(origin: string, framing: string) {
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

export function chatFrame(
  placement: Experience,
  frameOrigin: string,
  access: Access,
  local: LocalConfig | undefined,
  routes: ReturnType<typeof authorizedRuntime>,
) {
  const hostOrigin = placement.origin;
  const mode = local ? 'local-intelligence' : 'memory';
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
  frame.route('/api', routes);
  frame.use('*', serveStatic({ root: './web/dist' }));
  return frame;
}

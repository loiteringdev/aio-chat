// Separate sandbox ingress for a registered *external* app. No synthetic login routes.
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { serveStatic } from '@hono/node-server/serve-static';
import { importPKCS8, SignJWT } from 'jose';
import { z } from 'zod';
import { Access, database } from './access';
import { exposureManifest, spec, waypoint } from './experience';
import { chatFrame } from './http';
import { readLocal } from './local';
import { authorizedRuntime } from './runtime';

const key = z.string().min(32);
const hostKey = key.parse(process.env.HOST_KEY);
const agentKey = key.parse(process.env.AGENT_KEY);
const signer = await importPKCS8(key.parse(process.env.SIGNING_KEY), 'RS256');
const placement = spec.parse({
  ...waypoint,
  exposure: { ...waypoint.exposure, model: process.env.LOCAL_MODEL === '1' ? 'local-intent' : 'none' },
});
const local = process.argv.includes('--intelligence') ? readLocal() : undefined;
const access = new Access(database(local), placement);
setInterval(() => access.prune(), 60_000).unref();
const service = new Hono();
service.use('*', bodyLimit({ maxSize: 4096 }));
service.use('*', async (c, next) => {
  c.header('Cache-Control', 'no-store');
  if (
    c.req.header('host') !== '127.0.0.1:4184' ||
    c.req.header('origin') ||
    c.req.header('authorization') !== `Bearer ${hostKey}`
  )
    return c.body(null, 401);
  await next();
});
const contract = z.strictObject({
  placement: z.literal(placement.placement),
  origin: z.literal(placement.origin),
  subject: z.string().regex(/^[a-z0-9-]{1,64}$/),
  expires: z.int().positive(),
  previous: z.uuid().optional(),
});
service.post('/v1/sessions', async (c) => {
  const body = contract.safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.body(null, 403);
  const { subject, expires, previous } = body.data;
  try {
    return c.json(access.bootstrap(subject, expires, previous));
  } catch {
    return c.body(null, 403);
  }
});
service.post('/v1/logout', async (c) => {
  const body = z.strictObject({ reference: z.uuid() }).safeParse(await c.req.json().catch(() => null));
  if (!body.success) return c.body(null, 400);
  access.logout(body.data.reference);
  return c.body(null, 204);
});
const agentURL = 'http://127.0.0.1:4182/agent';
const routes = authorizedRuntime(access, agentURL, agentKey, placement, local, async (url, init) => {
  if (url !== agentURL || typeof init.body !== 'string') throw new Error('Unexpected agent route');
  const { threadId, runId } = JSON.parse(init.body);
  const assertion = await new SignJWT({ scope: 'devices:read:self', run: runId })
    .setProtectedHeader({ alg: 'RS256' })
    .setSubject(access.activeSubject(threadId))
    .setIssuer('aio-chat:waypoint')
    .setAudience('waypoint-inventory')
    .setIssuedAt()
    .setExpirationTime('30s')
    .sign(signer);
  // Only on the final HTTP hop. Never add a credential to AG-UI input or stored events.
  const headers = new Headers(init.headers);
  headers.set('X-Inventory-Assertion', assertion);
  return fetch(url, { ...init, headers, redirect: 'error' });
});
const frame = chatFrame(placement, 'http://localhost:4181', access, local, routes);
// Deliver the same framework-neutral loader to the customer origin.
const web = new Hono();
web.get(
  '/embed.js',
  async (c, next) => {
    c.header('Access-Control-Allow-Origin', placement.origin);
    await next();
  },
  serveStatic({ path: './host/embed.js' }),
);
web.get('/exposure.json', (c) =>
  c.json(exposureManifest(placement, local ? 'local-intelligence' : 'memory')),
);
web.route('/', frame);
serve({ hostname: '127.0.0.1', port: 4184, fetch: service.fetch });
serve({ hostname: '127.0.0.1', port: 4181, fetch: web.fetch });

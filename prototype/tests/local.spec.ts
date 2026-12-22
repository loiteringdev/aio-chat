import { test, expect } from '@playwright/test';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { once } from 'node:events';
import { parseLocal } from '../server/local';
import { exposureManifest, refill } from '../server/experience';
import { runtimeRoutes } from '../server/runtime';
import type { Owner } from '../server/access';
import { account } from './account';

const env = `CPK_INTELLIGENCE_API_KEY=cpk-fixture
INTELLIGENCE_API_URL=http://localhost:19001
INTELLIGENCE_GATEWAY_WS_URL=ws://localhost:19002
SL_ENABLED=true`;

test('local preview never selects a cloud default, mixed endpoints or URL credentials', () => {
  const config = parseLocal(env);
  expect(Object.keys(config).sort()).toEqual(['apiKey', 'apiUrl', 'wsUrl']);
  for (const value of [
    env.replace('cpk-fixture', ''),
    env.replace('http://localhost:19001', ''),
    env.replace('ws://localhost:19002', ''),
    env.replace('ws://localhost', 'ws://localhost.example.org'),
    env.replace('http://localhost', 'http://user@localhost'),
    env.replace('19002', '19002/client'),
    env.replace('ws://', 'wss://'),
    env.replace('19001', '99999'),
  ])
    expect(() => parseLocal(value)).toThrow();
  expect(exposureManifest(refill, 'local-intelligence').history.transport).toBe('direct-websocket');
});

test('real Intelligence SDK against a loopback HTTP fixture: owner grants, messages and join metadata', async () => {
  const provider = new Hono();
  const owner = account(refill);
  const messageId = crypto.randomUUID();
  let created = '';
  let outage = false;
  let missing = false;
  let deletes = 0;
  const scopes: string[] = [];
  provider.use('*', async (c, next) => {
    if (c.req.header('authorization') !== 'Bearer cpk-fixture') return c.body(null, 403);
    await next();
  });
  provider.post('/api/threads', async (c) => {
    const body = await c.req.json();
    scopes.push(body.userId);
    created = body.threadId;
    return c.json({ thread: { id: created } });
  });
  provider.get('/api/threads', (c) => {
    scopes.push(c.req.query('userId')!);
    if (outage) return c.body(null, 503);
    if (!c.req.query('cursor'))
      return c.json({ threads: [{ id: 'not-granted' }], nextCursor: 'next', joinCode: 'list-secret' });
    return c.json({ threads: missing ? [] : [{ id: created }] });
  });
  provider.post('/api/threads/:id/connect', async (c) => {
    scopes.push((await c.req.json()).userId);
    return c.json({ threadId: c.req.param('id'), joinToken: 'demo-join' });
  });
  provider.delete('/api/threads/:id', async (c) => {
    const { userId } = await c.req.json();
    if (userId !== owner.id || c.req.param('id') !== created) return c.body(null, 403);
    deletes++;
    if (deletes === 1) return c.body(null, 503);
    if (deletes === 2) missing = true; // Committed, but ack lost.
    return c.body(null, deletes === 2 ? 502 : 404);
  });
  provider.get('/api/threads/:id/messages', (c) => {
    if (missing) return c.body(null, 404);
    scopes.push(c.req.query('userId')!);
    return c.json({ messages: [{ id: messageId, role: 'user', content: 'existing' }] });
  });
  const server = serve({ hostname: '127.0.0.1', port: 0, fetch: provider.fetch });
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    const config = parseLocal(env.replace('localhost:19001', `127.0.0.1:${address.port}`));
    const app = new Hono<{ Variables: { owner: Owner } }>();
    app.use('*', async (c, next) => {
      c.set('owner', owner);
      await next();
    });
    app.route('/api', runtimeRoutes(`${config.apiUrl}/unused`, 'unused', refill, config));
    const create = await app.request('/api/chats', { method: 'POST' });
    expect(await create.json()).toEqual({ threadId: created });
    const list = await app.request('/api/chats');
    expect(await list.json()).toEqual([{ threadId: created, updated: expect.any(Number) }]);
    const body = {
      threadId: created,
      runId: crypto.randomUUID(),
      state: {},
      context: [],
      tools: [],
      forwardedProps: {},
      messages: [],
    };
    const post = (action: string, data: object) =>
      app.request('/api/agent/default/' + action, {
        method: 'POST',
        body: JSON.stringify({ ...body, ...data }),
      });
    const join = await post('connect', { lastSeenEventId: null });
    const metadata = await join.json();
    expect(JSON.stringify(metadata)).not.toContain('cpk-fixture');
    expect(metadata).toMatchObject({
      threadId: created,
      joinToken: 'demo-join',
      realtime: { clientUrl: `${config.wsUrl}/client` },
    });
    const run = await post('run', { messages: [{ id: messageId, role: 'user', content: 'duplicate' }] });
    expect(run.status).toBe(409);
    expect(scopes).toEqual(Array(5).fill(owner.id));
    expect((await post('connect', { threadId: crypto.randomUUID() })).status).toBe(404);
    expect((await post('run', { lastSeenEventId: null })).status).toBe(400);
    outage = true;
    expect((await app.request('/api/chats')).status).toBe(502);
    outage = false;
    missing = true;
    expect((await app.request('/api/chats')).status).toBe(502);
    missing = false;
    const remove = () => app.request(`/api/chats/${created}`, { method: 'DELETE' });
    expect((await remove()).status).toBe(502);
    expect(await (await app.request('/api/chats')).json()).toEqual([
      { threadId: created, updated: expect.any(Number), pending: true },
    ]);
    for (const action of ['run', 'connect', `stop/${created}`])
      expect((await post(action, {})).status).toBe(404);
    expect((await remove()).status).toBe(502);
    expect(owner.threads.has(created)).toBe(false);
    expect((await remove()).status).toBe(204);
    expect(owner.threads.list()).toEqual([]);
    expect(deletes).toBe(3);
    // The stand-in deliberately has no entitlement endpoint. Do not infer a working live stack.
  } finally {
    server.close();
  }
});

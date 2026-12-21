import { test, expect } from '@playwright/test';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { once } from 'node:events';
import { runtimeRoutes, type Owner } from '../server/runtime';
import { pharmacy } from '../server/fixture';

test('only scoped text and service credentials reach the agent; replay makes no call', async () => {
  const key = crypto.randomUUID();
  const agent = pharmacy(key);
  const calls: Request[] = [];
  const server = serve({
    hostname: '127.0.0.1',
    port: 0,
    fetch: (request) => {
      calls.push(request.clone());
      return agent.fetch(request);
    },
  });
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('No port');
    const threadId = crypto.randomUUID();
    const app = new Hono<{ Variables: { owner: Owner } }>();
    app.use('*', async (c, next) => {
      c.set('owner', { id: 'synthetic-owner', threads: new Map([[threadId, Date.now()]]) });
      await next();
    });
    app.route('/api', runtimeRoutes(`http://127.0.0.1:${address.port}/agent`, key));
    async function send(question?: string) {
      const messages = question ? [{ role: 'user', id: crypto.randomUUID(), content: question }] : [];
      const result = await app.request(`/api/agent/default/${question ? 'run' : 'connect'}`, {
        method: 'POST',
        headers: {
          Authorization: 'Bearer browser',
          Cookie: 'session=browser',
          'x-aio-request-id': 'browser',
        },
        body: JSON.stringify({
          threadId,
          runId: crypto.randomUUID(),
          messages,
          context: [],
          state: {},
          tools: [],
          forwardedProps: {},
        }),
      });
      expect(await result.text()).toContain('ACTIVITY_SNAPSHOT');
    }
    await send('Ready?');
    await send();
    expect(calls).toHaveLength(1);
    await send('Check refill again');
    expect(calls).toHaveLength(2);
    for (const { headers } of calls) {
      expect(headers.get('authorization')).toBe(`Bearer ${key}`);
      expect(headers.get('cookie')).toBeNull();
      expect(headers.get('x-aio-owner')).toBeNull();
      expect(headers.get('x-aio-request-id')).toMatch(/^[a-f0-9-]{36}$/);
    }
    const data = await calls[1].json();
    expect(data.messages.map((m: { content: string }) => m.content)).toEqual([
      'Ready?',
      'Your refill is ready for pickup at Juniper Pharmacy.',
      'Check refill again',
    ]);
    expect(data).toMatchObject({ threadId, tools: [], context: [], state: {}, forwardedProps: {} });
  } finally {
    server.close();
  }
});

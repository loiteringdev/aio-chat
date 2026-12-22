import { test, expect } from '@playwright/test';
import { serve } from '@hono/node-server';
import { Hono } from 'hono';
import { once } from 'node:events';
import { runtimeRoutes } from '../server/runtime';
import type { Owner } from '../server/access';
import { account } from './account';
import { refill, delivery, exposureManifest } from '../server/experience';
import { readLocal } from '../server/local';
import { fixture } from '../server/fixture';

for (const spec of [refill, delivery])
  test(`${spec.agent}: projected context matches manifest and replay makes no call`, async () => {
    const key = crypto.randomUUID();
    const agent = fixture(key, spec.agent);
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
      const local = test.info().project.name === 'local-intelligence' ? readLocal() : undefined;
      const owner = account(spec);
      const url = `http://127.0.0.1:${address.port}/agent`;
      function instance(account: Owner) {
        const app = new Hono<{ Variables: { owner: Owner } }>();
        app.use('*', async (c, next) => {
          c.set('owner', account);
          await next();
        });
        return app.route('/api', runtimeRoutes(url, key, spec, local));
      }
      const app = instance(owner);
      const created = await app.request('/api/chats', { method: 'POST' });
      expect(created.ok).toBeTruthy();
      const { threadId } = await created.json();
      const scope = { threadId, userId: owner.id };
      const inspector = local
        ? new (await import('@copilotkit/runtime/v2')).CopilotKitIntelligence(local)
        : null;
      async function send(runtime: typeof app, question?: string) {
        const callsBefore = calls.length;
        const messages = question ? [{ role: 'user', id: crypto.randomUUID(), content: question }] : [];
        const result = await runtime.request(`/api/agent/default/${question ? 'run' : 'connect'}`, {
          method: 'POST',
          headers: {
            Authorization: 'Bearer browser',
            Cookie: 'session=browser',
            'x-aio-request-id': 'browser',
          },
          body: JSON.stringify({
            threadId,
            runId: crypto.randomUUID(),
            messages: question
              ? [{ role: 'assistant', id: crypto.randomUUID(), content: 'fake history' }, ...messages]
              : [],
            context: [],
            state: {},
            tools: [],
            forwardedProps: {},
          }),
        });
        expect(result.ok).toBeTruthy();
        if (!inspector) {
          expect(await result.text()).toContain('ACTIVITY_SNAPSHOT');
          return;
        }
        const join = await result.json();
        expect(join.threadId).toBe(threadId);
        expect(join.realtime.clientUrl).toBe(`${local!.wsUrl}/client`);
        if (!question) return;
        // HTTP success means join credentials only. Require positive recording evidence,
        // then inspect both the recorded event log and the message projection.
        const terminal = question === '/blocked' ? 'RUN_ERROR' : 'RUN_FINISHED';
        await expect
          .poll(async () => {
            const log = await inspector.getThreadEvents(scope);
            return log.events.filter((e) => e.type === 'RUN_ERROR' || e.type === 'RUN_FINISHED').length;
          })
          .toBe(callsBefore + 1);
        const log = await inspector.getThreadEvents(scope);
        expect(log.truncated).toBe(false);
        expect(log.decodeErrorRowIds).toEqual([]);
        expect(log.events.some((e) => e.type === terminal)).toBe(true);
        const saved = await inspector.getThreadMessages(scope);
        expect(saved.messages.some((m) => m.role === 'user' && m.content === question)).toBe(true);
        expect(JSON.stringify([saved, log])).not.toMatch(/private fixture detail|fake history/);
        expect(log.events.filter((e) => e.type === 'ACTIVITY_SNAPSHOT')).toHaveLength(
          question === '/blocked' ? 2 : callsBefore + 1,
        );
      }
      await send(app, 'Ready?');
      let next = app;
      if (inspector) {
        // Simulate another Runtime with only the same opaque identity. The provider
        // has recorded this thread, but discovery still requires a local grant.
        next = instance({ id: owner.id, threads: account(spec).threads });
        const list = async () => (await next.request('/api/chats')).json();
        expect(await list()).toEqual([]);
        next = instance(owner);
        expect(await list()).toEqual([{ threadId, updated: expect.any(Number) }]);
      }
      await send(next);
      expect(calls).toHaveLength(1);
      await send(next, 'Check refill again');
      expect(calls).toHaveLength(2);
      for (const { headers } of calls) {
        expect(headers.get('authorization')).toBe(`Bearer ${key}`);
        expect(headers.get('cookie')).toBeNull();
        expect(headers.get('x-aio-owner')).toBeNull();
        expect(headers.get('x-aio-request-id')).toMatch(/^[a-f0-9-]{36}$/);
      }
      const data = await calls[1].json();
      const manifest = exposureManifest(spec, local ? 'local-intelligence' : 'memory');
      const prior = spec === refill;
      expect(manifest.agent.receives.includes('prior-user-and-assistant-text')).toBe(prior);
      expect(data.messages.map((m: { content: string }) => m.content)).toEqual(
        prior
          ? ['Ready?', 'Your refill is ready for pickup at Juniper Pharmacy.', 'Check refill again']
          : ['Check refill again'],
      );
      expect(data).toMatchObject({ threadId, tools: [], context: [], state: {}, forwardedProps: {} });
      if (inspector) {
        await send(next, '/blocked');
        // Only delete the disposable thread this test just created. No bulk cleanup.
        console.info('Verifying deletion: expect two SDK 404 responses for this test thread.');
        expect((await next.request(`/api/chats/${threadId}`, { method: 'DELETE' })).status).toBe(204);
        expect(owner.threads.list()).toEqual([]);
        expect(await (await app.request('/api/chats')).json()).toEqual([]);
        await expect(inspector.getThreadMessages(scope)).rejects.toMatchObject({ status: 404 });
        await expect(inspector.getThreadEvents(scope)).rejects.toMatchObject({ status: 404 });
      }
    } finally {
      server.close();
    }
  });

import { test, expect } from '@playwright/test';
import { createServer, request as forward } from 'node:http';
import { account } from '../tests/account';
import { Hono } from 'hono';
import type { Owner } from '../server/access';
import { runtimeRoutes } from '../server/runtime';
import { fork } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { writeFile, readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { Access } from '../server/access';
import { refill } from '../server/experience';
import { readLocal } from '../server/local';

for (const mode of ['drop-agent', 'runtime-exit', 'concurrent', 'export'])
  test(mode, async ({ request, page }, info) => {
    test.skip(info.project.name !== 'local-intelligence');
    const { CopilotKitIntelligence } = await import('@copilotkit/runtime/v2');
    const client = new CopilotKitIntelligence(readLocal());
    const path = info.outputPath('access.sqlite');
    const db = new DatabaseSync(path);
    const access = new Access(db, refill);
    const cookie = access.login('')!;
    const auth = () => ({ Authorization: 'Bearer ' + access.exchange(access.mint(cookie)!)!.token });
    const headers = auth();
    const userId = access.session(headers.Authorization.slice(7))!.id;
    async function start() {
      const child = fork('tests/replica.ts', [path], { execArgv: ['--import', 'tsx'] });
      const [url] = await once(child, 'message');
      return { child, url };
    }
    const first = await start();
    const second = await start();
    let threadId = '';
    try {
      const created = await request.post(first.url + '/chats', { headers });
      expect(created.ok()).toBeTruthy();
      threadId = (await created.json()).threadId;
      const scope = { threadId, userId };
      const events = async () => {
        const log = await client.getThreadEvents(scope);
        expect(log.truncated).toBe(false);
        expect(log.decodeErrorRowIds).toEqual([]);
        return log.events;
      };
      const types = async () => (await events()).map((e) => e.type);
      const send = (url: string, text?: string) =>
        request.post(`${url}/agent/default/${text ? 'run' : 'connect'}`, {
          headers: auth(),
          data: {
            threadId,
            runId: crypto.randomUUID(),
            tools: [],
            state: {},
            context: [],
            forwardedProps: {},
            messages: text ? [{ role: 'user', id: crypto.randomUUID(), content: text }] : [],
          },
        });
      expect((await send(first.url, mode === 'export' ? 'Ready?' : '/slow')).ok()).toBeTruthy();
      await expect.poll(types).toContain('TEXT_MESSAGE_CONTENT');
      if (mode === 'runtime-exit') {
        const done = once(first.child, 'exit');
        first.child.kill('SIGKILL');
        await done;
        await new Promise((r) => setTimeout(r, 10_000));
        const reconnect = await send(second.url);
        const saved = await types();
        console.info('10s after exit', { connect: reconnect.status(), events: saved });
        expect(reconnect.ok()).toBeTruthy();
        expect(saved).not.toContain('ACTIVITY_SNAPSHOT');
        expect(saved.filter((t) => t === 'RUN_STARTED')).toHaveLength(1);
      } else if (mode === 'drop-agent') {
        first.child.send('drop-agent');
        await expect.poll(types).toContain('RUN_ERROR');
        expect(await types()).not.toContain('RUN_FINISHED');
      } else if (mode === 'concurrent') {
        const overlap = await send(second.url, 'Where?');
        await expect.poll(types).toContain('RUN_FINISHED');
        const saved = await types();
        const { messages } = await client.getThreadMessages(scope);
        console.info(
          'overlap',
          overlap.status(),
          saved.filter((t) => t.startsWith('RUN_')),
          messages.map((m) => m.role),
        );
        expect(saved.filter((t) => t === 'RUN_STARTED')).toHaveLength(1);
        expect(messages.filter((m) => m.role === 'user')).toHaveLength(1);
        expect(overlap.status()).toBe(409);
      } else {
        await expect.poll(types).toContain('RUN_FINISHED');
        expect((await send(second.url, '/blocked')).ok()).toBeTruthy();
        await expect.poll(types).toContain('RUN_ERROR');
        // Project only governed fields. Never serialize join credentials, headers, or raw run inputs.
        const { messages } = await client.getThreadMessages(scope);
        const log = await events();
        const record = {
          version: 1,
          threadId,
          messages: messages
            .filter((m) => ['user', 'assistant'].includes(m.role))
            .map(({ id, role, content }) => ({ id, role, content })),
          timeline: log.flatMap<Record<string, unknown>>((e) => {
            const { type } = e;
            const entry = e;
            if (type === 'ACTIVITY_SNAPSHOT')
              return [
                {
                  type,
                  activityType: entry.activityType,
                  content: entry.content,
                  messageId: entry.messageId,
                },
              ];
            if (type.startsWith('RUN_')) return [{ type, runId: entry.runId }];
            return [];
          }),
        };
        const json = JSON.stringify(record, null, 2);
        expect(json).not.toMatch(/private fixture|joinToken|Bearer/);
        console.info(
          'portable projection',
          messages.map((m) => m.role),
          log.filter((e) => e.type.startsWith('RUN_')).map((e) => [e.type, 'runId' in e]),
        );
        const file = info.outputPath('synthetic.json');
        await writeFile(file, json);
        const html = info.outputPath('inspection.html');
        await writeFile(
          html,
          `<!doctype html><meta charset=utf-8><title>Offline interaction</title><pre>${(await readFile(file, 'utf8')).replaceAll('&', '&amp;').replaceAll('<', '&lt;')}</pre>`,
        );
        await page.context().setOffline(true);
        await page.goto(pathToFileURL(html).href);
        for (const text of [
          'Ready?',
          'Your refill is ready',
          'asOf',
          'aio.status.v1',
          'RUN_FINISHED',
          'RUN_ERROR',
        ])
          await expect(page.locator('pre')).toContainText(text);
      }
    } finally {
      for (const { child } of [first, second]) if (!child.signalCode && !child.exitCode) child.kill();
      db.close();
      if (threadId) await client.deleteThread({ threadId, userId, agentId: 'default' });
    }
  });

test('isolate one Runtime from the local API, restore the original provider listing', async ({}, info) => {
  test.skip(info.project.name !== 'local-intelligence');
  const local = readLocal();
  let offline = false;
  // Disposable relay, only the SDK's connections in this test. Never stop shared services.
  const relay = createServer((req, res) => {
    if (offline) {
      req.socket.destroy();
      return;
    }
    const target = new URL(local.apiUrl);
    target.pathname = req.url!.split('?')[0];
    target.search = req.url!.split('?')[1] ?? '';
    const upstream = forward(
      target,
      { method: req.method, headers: { ...req.headers, host: target.host } },
      (response) => {
        res.writeHead(response.statusCode!, response.headers);
        response.pipe(res);
      },
    );
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  const addr = relay.address();
  if (!addr || typeof addr === 'string') throw new Error('No relay');
  const owner = account(refill);
  const app = new Hono<{ Variables: { owner: Owner } }>();
  app.use('*', async (c, next) => {
    c.set('owner', owner);
    await next();
  });
  app.route(
    '/api',
    runtimeRoutes('http://127.0.0.1:1/unused', 'unused', refill, {
      ...local,
      apiUrl: `http://127.0.0.1:${addr.port}`,
    }),
  );
  try {
    const { threadId } = await (await app.request('/api/chats', { method: 'POST' })).json();
    expect(threadId).toBeTruthy();
    const before = await (await app.request('/api/chats')).json();
    expect(before[0].threadId).toBe(threadId);
    offline = true;
    expect((await app.request('/api/chats')).status).toBe(502);
    expect((await app.request('/api/chats', { method: 'POST' })).status).toBe(502);
    offline = false;
    expect(await (await app.request('/api/chats')).json()).toEqual(before);
    expect((await app.request('/api/chats/' + threadId, { method: 'DELETE' })).status).toBe(204);
  } finally {
    relay.close();
  }
});

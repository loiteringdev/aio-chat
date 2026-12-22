import { expect, test } from '@playwright/test';
import { fork, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { Access } from '../server/access';
import { refill, delivery } from '../server/experience';
import { readLocal } from '../server/local';

test('verified host subject is stable within a placement only', () => {
  const db = new DatabaseSync(':memory:');
  function identify(placement: typeof refill) {
    const access = new Access(db, placement);
    const login = access.signInSubject('', 'fixture-1');
    const grant = access.exchange(access.mint(login)!)!;
    return access.session(grant.token)!.id;
  }
  const original = identify(refill);
  expect(original).not.toBe('fixture-1');
  expect(identify(refill)).toBe(original);
  expect(identify(delivery)).not.toBe(original);
  expect(identify({ ...refill, experience: 'another' })).not.toBe(original);
  db.close();
});

test('credentials are scoped, expire and never double as login keys', () => {
  const db = new DatabaseSync(':memory:');
  const a = new Access(db, refill);
  const b = new Access(db, delivery);
  const login = a.login('')!;
  const old = a.issueKey(login)!;
  const key = a.issueKey(login)!;
  expect(a.login('', old)).toBeUndefined();
  expect(b.login('', key)).toBeUndefined();
  expect(b.mint(login)).toBeUndefined();
  const code = a.mint(login)!;
  expect(b.exchange(code)).toBeUndefined();
  const { token } = a.exchange(code)!;
  expect(a.login('', token)).toBeUndefined();
  expect(a.login('', a.session(token)!.id)).toBeUndefined();
  expect(b.session(token)).toBeUndefined();
  const pending = a.mint(login)!;
  db.exec('UPDATE credentials SET expires=0');
  expect(a.exchange(pending)).toBeUndefined();
  expect(a.session(token)).toBeUndefined();
  const second = a.login('', key)!;
  const newToken = a.exchange(a.mint(second)!)!.token;
  expect(a.session(newToken)).toBeTruthy();
  db.exec('UPDATE logins SET expires=0');
  expect(a.session(newToken)).toBeUndefined();
  a.prune();
  expect(db.prepare('SELECT * FROM credentials').all()).toEqual([]);
  db.close();
});

test('shared grants survive a cold restart; two Runtime processes observe logout and revocation', async ({
  request,
}, info) => {
  test.skip(info.project.name !== 'local-intelligence', 'OSS runner history is process-local');
  const file = info.outputPath('access.sqlite');
  const children = new Set<ChildProcess>();
  async function start() {
    const child = fork('tests/replica.ts', [file], { execArgv: ['--import', 'tsx'] });
    children.add(child);
    const [url] = await Promise.race([
      once(child, 'message'),
      once(child, 'exit').then(() => {
        throw new Error('Replica exited');
      }),
    ]);
    return { url, child };
  }
  async function stop(child: ChildProcess) {
    children.delete(child);
    if (child.exitCode !== null || child.signalCode) return;
    const done = once(child, 'exit');
    child.kill();
    await done;
  }
  let db = new DatabaseSync(file);
  try {
    let access = new Access(db, refill);
    const login = access.login('')!;
    const key = access.issueKey(login)!;
    const auth = (cookie: string) => ({
      Authorization: `Bearer ${access.exchange(access.mint(cookie)!)!.token}`,
    });
    const headers = auth(login);
    const first = await start();
    const { threadId } = await (await request.post(first.url + '/chats', { headers })).json();
    const owner = access.session(headers.Authorization.slice(7))!;
    const { CopilotKitIntelligence } = await import('@copilotkit/runtime/v2');
    const inspector = new CopilotKitIntelligence(readLocal());
    const scope = { userId: owner.id, threadId };
    expect(typeof threadId).toBe('string');
    const turn = (url: string, action: string, text?: string) =>
      request.post(`${url}/agent/default/${action}`, {
        headers,
        data: {
          threadId,
          runId: crypto.randomUUID(),
          context: [],
          state: {},
          tools: [],
          forwardedProps: {},
          messages: text ? [{ role: 'user', content: text, id: crypto.randomUUID() }] : [],
        },
      });
    const replies = async () =>
      (await inspector.getThreadMessages(scope)).messages
        .filter((m) => m.role === 'assistant')
        .map((m) => m.content);
    expect((await turn(first.url, 'run', 'Ready?')).ok()).toBeTruthy();
    await expect.poll(replies).toEqual(['Your refill is ready for pickup at Juniper Pharmacy.']);
    await stop(first.child);
    db.close();
    // No DB handles, JS maps or Runtime processes survive this boundary.
    db = new DatabaseSync(file);
    access = new Access(db, refill);
    const [a, b] = await Promise.all([start(), start()]);
    const other = auth(access.login('', key)!);
    const list = async (url: string, h = headers) =>
      (await request.get(url + '/chats', { headers: h })).json();
    expect(await list(a.url)).toEqual([{ threadId, updated: expect.any(Number) }]);
    expect(await list(b.url, other)).toEqual(await list(a.url));
    expect((await turn(a.url, 'connect')).ok()).toBeTruthy();
    expect((await turn(b.url, 'run', 'Where?')).ok()).toBeTruthy();
    await expect.poll(replies).toEqual([expect.any(String), expect.stringMatching(/^For this refill/)]);
    access.logout(login);
    for (const { url } of [a, b]) expect((await request.get(url + '/chats', { headers })).status()).toBe(401);
    const current = access.session(other.Authorization.slice(7))!;
    expect(current.id).toBe(owner.id);
    expect(new Access(db, delivery).revoke(threadId)).toBe(false);
    expect(access.revoke(threadId)).toBe(true);
    for (const { url } of [a, b]) {
      expect(await list(url, other)).toEqual([]);
      for (const action of ['connect', 'run', `stop/${threadId}`]) {
        const denied = await request.post(`${url}/agent/default/${action}`, {
          headers: other,
          data: {
            threadId,
            runId: crypto.randomUUID(),
            messages: [],
            tools: [],
            state: {},
            context: [],
            forwardedProps: {},
          },
        });
        expect(denied.status()).toBe(404);
      }
      expect((await request.delete(`${url}/chats/${threadId}`, { headers: other })).status()).toBe(404);
    }
    expect(await replies()).toHaveLength(2);
    await inspector.deleteThread({ ...scope, agentId: 'default' });
  } finally {
    await Promise.all([...children].map(stop));
    db.close();
  }
});

test('external host lifetime caps all frames and the reference cannot switch principals', () => {
  const db = new DatabaseSync(':memory:');
  const access = new Access(db, refill);
  const expires = Date.now() + 45_000;
  expect(() => access.bootstrap('external', Date.now() - 10)).toThrow();
  const first = access.bootstrap('external', expires);
  const token = access.exchange(first.code)!;
  expect(token.expires).toBe(expires);
  expect(() => access.bootstrap('different', expires, first.reference)).toThrow();
  const shorter = expires - 10_000;
  const shortened = access.bootstrap('external', shorter, first.reference);
  expect(access.exchange(shortened.code)!.expires).toBe(shorter);
  const second = access.bootstrap('external', expires, first.reference);
  expect(db.prepare('SELECT max(expires) AS latest FROM credentials').get()!.latest).toBe(shorter);
  expect(second.reference).toBe(first.reference);
  expect(access.session(token.token)).toBeTruthy();
  access.logout(second.reference);
  expect(access.exchange(second.code)).toBeUndefined();
  expect(access.session(token.token)).toBeUndefined();
  db.close();
});

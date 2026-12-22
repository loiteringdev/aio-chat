import { test, expect, type APIRequestContext } from '@playwright/test';

const host = 'http://127.0.0.1:4173';
const frame = 'http://localhost:4174';
const mint = async (client: APIRequestContext) => {
  await client.get(host);
  const r = await client.post(`${host}/chat/session`, {
    headers: { Origin: host },
    data: { placement: 'refill-sandbox' },
  });
  expect(r.ok()).toBeTruthy();
  return r.json();
};
const redeem = (client: APIRequestContext, data: unknown) =>
  client.post(`${frame}/v1/sessions/exchange`, {
    headers: { Origin: frame },
    data,
  });
const access = async (client: APIRequestContext) => {
  const { token } = await (await redeem(client, await mint(client))).json();
  return { Origin: frame, Authorization: `Bearer ${token}` };
};

test('single-use bootstrap, origin check, revocation including pending codes', async ({ request }) => {
  const code = await mint(request);
  const r = await redeem(request, code);
  const headers = { Authorization: `Bearer ${(await r.json()).token}` };
  expect((await redeem(request, code)).status()).toBe(401);
  expect((await request.get(`${frame}/api/info`)).status()).toBe(401);
  expect((await request.get(`${frame}/api/info`, { headers })).status()).toBe(200);
  expect((await request.get(`${frame}/api/threads`, { headers })).status()).toBe(404);
  const pending = await mint(request);
  expect((await request.post(`${host}/logout`, { headers: { Origin: frame } })).status()).toBe(403);
  expect((await request.post(`${host}/logout`, { headers: { Origin: host } })).ok()).toBeTruthy();
  expect((await redeem(request, pending)).status()).toBe(401);
  expect((await request.get(`${frame}/api/info`, { headers })).status()).toBe(401);
});

test('server scopes all thread routes to the account, not knowledge of a UUID', async ({
  request,
  playwright,
}) => {
  const other = await playwright.request.newContext();
  try {
    const a = await access(request);
    const b = await access(other);
    const { threadId } = await (await request.post(`${frame}/api/chats`, { headers: a })).json();
    expect(await (await other.get(`${frame}/api/chats`, { headers: b })).json()).toEqual([]);
    const base = {
      threadId,
      runId: crypto.randomUUID(),
      messages: [],
      tools: [],
      context: [],
      state: {},
      forwardedProps: {},
    };
    if (test.info().project.name === 'local-intelligence') {
      expect((await other.delete(`${frame}/api/chats/${threadId}`, { headers: b })).status()).toBe(404);
      expect(
        (
          await request.delete(`${frame}/api/chats/${threadId}`, { headers: { ...a, Origin: host } })
        ).status(),
      ).toBe(403);
    }
    const endpoint = `${frame}/api/agent/default`;
    for (const action of ['run', 'connect', `stop/${threadId}`]) {
      const r = await other.post(`${endpoint}/${action}`, { headers: b, data: base });
      expect(r.status()).toBe(404);
    }
    const messages = [{ id: crypto.randomUUID(), role: 'user', content: 'Where?' }];
    for (const extra of [
      { tools: [{ name: 'submit' }] },
      { state: { id: 'other' } },
      { forwardedProps: { token: 'no' } },
      { context: ['no'] },
    ]) {
      const r = await request.post(`${endpoint}/run`, { headers: a, data: { ...base, messages, ...extra } });
      expect(r.status()).toBe(400);
    }
    const r = await request.post(`${endpoint}/run`, {
      headers: a,
      data: {
        ...base,
        messages: [{ id: 'made-up', role: 'assistant', content: 'fake history' }, ...messages],
      },
    });
    const events = await r.text();
    const live = test.info().project.name === 'local-intelligence';
    expect(events).toContain(live ? 'joinToken' : 'RUN_FINISHED');
    expect(events).not.toContain('fake history');
    const renewed = await access(request);
    const replay = await request.post(`${endpoint}/connect`, { headers: renewed, data: base });
    expect(await replay.text()).toContain(live ? 'joinToken' : 'Willow Lane');
  } finally {
    await other.dispose();
  }
});

test('switch invalidates old bearer and unredeemed code; wrong key cannot switch', async ({
  request,
  playwright,
}) => {
  const other = await playwright.request.newContext();
  try {
    const headers = await access(request);
    const pending = await mint(request);
    await other.get(host);
    const origin = { Origin: host };
    const { key } = await (await other.post(host + '/demo/key', { headers: origin })).json();
    const login = (key: string) => request.post(host + '/demo/login', { headers: origin, data: { key } });
    expect((await login(crypto.randomUUID())).status()).toBe(401);
    expect((await request.get(frame + '/api/info', { headers })).status()).toBe(200);
    expect((await login(key)).status()).toBe(204);
    expect((await request.get(frame + '/api/info', { headers })).status()).toBe(401);
    expect((await redeem(request, pending)).status()).toBe(401);
  } finally {
    await other.dispose();
  }
});

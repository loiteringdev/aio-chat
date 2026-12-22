import { test, expect, type Page } from '@playwright/test';
import { database } from '../server/access';
import { readLocal } from '../server/local';

const frame = 'http://localhost:4181';
async function signIn(page: Page, name: string) {
  await page.goto('/');
  await page.getByText(/Sign in to Waypoint/).click();
  await page.getByRole('button', { name }).click();
  await expect(page.locator('#member')).toHaveText(name);
}
async function start(page: Page) {
  const grant = page.waitForResponse((r) => r.url().endsWith('/chat/session'));
  const bearer = page.waitForResponse((r) => r.url().endsWith('/sessions/exchange'));
  await page.locator('#launch').click();
  expect(Object.keys(await (await grant).json())).toEqual(['code']);
  const chat = page.frameLocator('iframe');
  await expect(chat.getByLabel('Message')).toBeEnabled();
  const { mode, token } = await (await bearer).json();
  return { chat, mode, headers: { Authorization: `Bearer ${token}`, Origin: frame } };
}

test('host, agent and inventory require separate credentials', async ({ request }) => {
  expect(
    (
      await request.post('/chat/session', {
        headers: { Origin: 'http://waypoint.localhost:4180' },
        data: { subject: 'employee-101' },
      })
    ).status(),
  ).toBe(401);
  expect(
    (await request.post('http://127.0.0.1:4184/v1/sessions', { data: { subject: 'employee-101' } })).status(),
  ).toBe(401);
  expect((await request.get('http://127.0.0.1:4183/devices')).status()).toBe(401);
  const input = {
    threadId: crypto.randomUUID(),
    runId: crypto.randomUUID(),
    messages: [],
    tools: [],
    state: {},
    context: [],
    forwardedProps: {},
  };
  expect((await request.post('http://127.0.0.1:4182/agent', { data: input })).status()).toBe(401);
  const manifest = await (await request.get(frame + '/exposure.json')).json();
  expect(manifest.agent.context).toBe('question-only');
  expect(manifest.agent.receivesHostIdentity).toBe(true);
  console.info('Waypoint:', manifest.history.provider, manifest.agent.model);
});

test('two OIDC employees, authorized cards, provider inspection, logout and replay', async ({
  page,
  browser,
  request,
}) => {
  const sam = await browser.newPage();
  async function inventory(target: Page, name: string) {
    await signIn(target, name);
    const session = await start(target);
    const { chat } = session;
    const created = target.waitForResponse(
      (r) => r.url().endsWith('/chats') && r.request().method() === 'POST',
    );
    await chat.getByLabel('New chat').click();
    const { threadId } = await (await created).json();
    await chat.getByText('Show my assigned devices').click();
    await expect(chat.locator('time')).toBeVisible();
    return { ...session, threadId, stamp: await chat.locator('time').getAttribute('datetime') };
  }
  try {
    const alex = await inventory(page, 'Alex Morgan');
    const other = await inventory(sam, 'Sam Rivera');
    const input = other.chat.getByLabel('Message');
    await input.fill('When does my warranty expire?');
    await input.press('Enter');
    await expect(other.chat.locator('time')).toHaveCount(2);
    await expect(alex.chat.locator('.status')).toContainText('LAP-10482');
    await expect(other.chat.locator('.status').last()).toContainText('LAP-35109');
    await expect(other.chat.locator('main')).not.toContainText('LAP-10482');
    const listing = async (headers: Record<string, string>) => request.get(frame + '/api/chats', { headers });
    const rows = await (await listing(other.headers)).json();
    expect(JSON.stringify(rows)).not.toContain(alex.threadId);
    expect(
      (
        await request.post(frame + '/api/agent/default/connect', {
          headers: other.headers,
          data: {
            threadId: alex.threadId,
            runId: crypto.randomUUID(),
            messages: [],
            tools: [],
            context: [],
            state: {},
            forwardedProps: {},
          },
        })
      ).status(),
    ).toBe(404);
    if (alex.mode === 'local-intelligence') {
      const local = readLocal();
      const db = database(local);
      const userId = String(db.prepare('SELECT owner FROM grants WHERE thread=?').get(alex.threadId)!.owner);
      db.close();
      const { CopilotKitIntelligence } = await import('@copilotkit/runtime/v2');
      const provider = new CopilotKitIntelligence(local);
      const scope = { userId, threadId: alex.threadId };
      const log = await provider.getThreadEvents(scope);
      expect(log.truncated).toBe(false);
      expect(log.decodeErrorRowIds).toEqual([]);
      const saved = JSON.stringify([log, await provider.getThreadMessages(scope)]);
      expect(saved.includes('LAP-10482')).toBe(true);
      expect(
        /employee-101|Alex Morgan|LAP-35109|[Bb]earer |[Ii]nventory-[Aa]ssertion|eyJ[A-Za-z0-9_-]{16,}\./.test(
          saved,
        ),
      ).toBe(false);
    }
    await page.locator('#close').click();
    await page.locator('#logout').click();
    await expect(page.locator('#signin')).toBeVisible();
    expect((await listing(alex.headers)).status()).toBe(401);
    expect((await listing(other.headers)).ok()).toBeTruthy();
    await signIn(page, 'Alex Morgan');
    const returned = await start(page);
    await expect(returned.chat.locator('time')).toHaveAttribute('datetime', alex.stamp!);
    if (alex.mode === 'local-intelligence')
      for (const session of [other, { ...returned, threadId: alex.threadId }]) {
        expect(
          (
            await request.delete(frame + '/api/chats/' + session.threadId, { headers: session.headers })
          ).status(),
        ).toBe(204);
      }
  } finally {
    await sam.close();
  }
});

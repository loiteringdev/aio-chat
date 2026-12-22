import { expect, test, type Page } from '@playwright/test';
import { readLocal } from '../server/local';
const live = () => test.info().project.name === 'local-intelligence';

async function open(page: Page) {
  await page.getByRole('button', { name: 'Ask Juniper' }).click();
  return page.frameLocator('iframe');
}
async function send(page: Page, text: string) {
  const input = page.frameLocator('iframe').getByLabel('Message');
  await input.fill(text);
  await input.press('Enter');
}

for (const width of [1280, 375]) {
  test(`two turns, replay, keyboard, history and support at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 720 });
    const calls: string[] = [];
    page.on('request', (r) => {
      if (r.url().endsWith('/run')) calls.push(r.url());
    });
    await page.goto('/');
    await expect(page.locator('iframe')).toHaveCount(0);
    const chat = await open(page);
    await expect(chat.locator('footer')).toContainText(live() ? 'Local Intelligence' : 'In memory');
    await chat.getByText('Is my refill ready?').click();
    await expect(chat.locator('time')).toBeVisible();
    const checked = await chat.locator('time').getAttribute('datetime');
    await chat.getByLabel('Message').press('Escape');
    await expect(page.locator('#launch')).toBeFocused();
    await open(page);
    await expect(chat.locator('time')).toHaveAttribute('datetime', checked!);
    await send(page, 'Where?');
    await expect(chat.getByText(/For this refill, visit.*photo ID/)).toBeVisible();
    await chat.getByLabel('New chat').click();
    await expect(chat.getByText('How can I help?')).toBeVisible();
    await expect(chat.locator('time')).toHaveCount(0);
    await chat.getByLabel('Chat history').click();
    await chat.getByText(/^Chat 1 ·/).click();
    await expect(chat.locator('main > p, main > section')).toHaveText([
      /Is my refill ready/,
      /Your refill is ready/,
      /Last checked/,
      /Where/,
      /For this refill/,
    ]);
    expect(calls).toHaveLength(2);
    expect(await chat.locator('body').evaluate((e) => e.scrollWidth <= e.clientWidth)).toBeTruthy();
    const support = page.waitForEvent('popup');
    await chat.getByText('Contact support').click();
    await expect((await support).getByText(/No transcript was shared/)).toBeVisible();
  });
}

test('stop a slow answer without retrying', async ({ page }) => {
  await page.goto('/');
  const chat = await open(page);
  await send(page, '/slow');
  await expect(chat.locator('.assistant')).toContainText('Your');
  const stopped = live() ? null : page.waitForResponse((r) => r.url().includes('/stop/'));
  await chat.getByLabel('Stop response').click();
  if (stopped) expect((await stopped).ok()).toBeTruthy();
  await expect(chat.getByRole('status')).toContainText('stopped');
  await expect(chat.locator('time')).toHaveCount(0);
  await page.locator('#close').click();
  await open(page);
  await expect(chat.getByRole('status')).toContainText(/stopped|interrupted/);
});

test('closing during delivery reattaches instead of resubmitting', async ({ page }) => {
  let runs = 0;
  page.on('request', (r) => {
    if (r.url().endsWith('/run')) runs++;
  });
  await page.goto('/');
  const chat = await open(page);
  await send(page, '/slow');
  await expect(chat.locator('.assistant')).toContainText('Your');
  await page.locator('#close').click();
  await open(page);
  await expect(chat.locator('time')).toBeVisible();
  expect(runs).toBe(1);
});

test('governance excludes a disallowed card from live delivery and replay', async ({ page }) => {
  const sockets: string[] = [];
  const frames: string[] = [];
  page.on('websocket', (socket) => {
    sockets.push(new URL(socket.url()).origin);
    socket.on('framereceived', ({ payload }) => frames.push(String(payload)));
  });
  await page.goto('/');
  const chat = await open(page);
  const run = page.waitForResponse((r) => r.url().endsWith('/run'));
  await send(page, '/blocked');
  const stream = await (await run).text();
  await expect(chat.getByRole('status')).toContainText('interrupted');
  const verify = (response: string) => {
    const record = live() ? frames.join('') : response;
    expect(record).not.toMatch(/private fixture detail|ACTIVITY_SNAPSHOT/);
    expect(record).toContain('RUN_ERROR');
    if (live()) {
      expect(sockets.length).toBeGreaterThan(0);
      expect(sockets.every((origin) => origin === readLocal().wsUrl)).toBe(true);
      expect(response).toContain('joinToken');
    }
  };
  verify(stream);
  await page.locator('#close').click();
  frames.length = 0;
  const replay = page.waitForResponse((r) => r.url().endsWith('/connect'));
  await open(page);
  const events = await (await replay).text();
  await expect(chat.getByRole('status')).toContainText('interrupted');
  await expect(chat.locator('.user')).toContainText('/blocked');
  verify(events);
});

test('an upstream error stays generic and does not disable the support path', async ({ page }) => {
  await page.goto('/');
  const chat = await open(page);
  const run = page.waitForResponse((r) => r.url().endsWith('/run'));
  await send(page, '/error');
  const events = await (await run).text();
  expect(events).not.toContain('private fixture detail');
  await expect(chat.getByRole('status')).toContainText('interrupted');
  await expect(chat.getByText('Contact support')).toBeVisible();
});

test('the portal still offers support when the embed cannot start', async ({ page }) => {
  await page.route('**/chat/session', (r) => r.fulfill({ status: 503 }));
  await page.goto('/');
  await open(page);
  await expect(page.locator('#assistant')).toContainText('Chat unavailable');
  await page.locator('#close').click();
  await page.getByRole('link', { name: 'Contact support' }).click();
  await expect(page.getByText(/No transcript was shared/)).toBeVisible();
});

test('sign-out in a second host tab tears down an active chat and its transport', async ({
  page,
  context,
}) => {
  await page.goto('/');
  const other = await context.newPage();
  await other.goto('/');
  const chat = await open(page);
  await expect(chat.getByLabel('Message')).toBeEnabled();
  // The initial connect is complete. Observe the socket for this run only.
  const socket = live() ? page.waitForEvent('websocket') : null;
  await send(page, '/slow');
  const stream = socket && (await socket);
  await expect(chat.locator('.assistant')).toContainText('Your');
  if (stream) expect(stream.isClosed()).toBe(false);
  await other.locator('#logout').click();
  await expect(other.getByText(/Signed out/)).toBeVisible();
  await expect(page.locator('iframe')).toHaveCount(0, { timeout: 2500 });
  await expect(page.locator('#launch')).toBeDisabled();
  if (stream) await expect.poll(() => stream.isClosed(), { timeout: 2500 }).toBe(true);
});

test('independent browser login, account switch, logout and return with original card', async ({
  page,
  browser,
}) => {
  const other = await browser.newPage();
  async function signIn(target: Page, key: string) {
    const details = target.locator('#account');
    if ((await details.getAttribute('open')) === null) await details.locator('summary').click();
    await details.getByLabel('Sign-in key').fill(key);
    await Promise.all([target.waitForEvent('load'), details.getByText('Switch account').click()]);
  }
  try {
    await page.goto('/');
    await page.locator('summary').click();
    await page.getByText('Generate sign-in key').click();
    await expect(page.locator('output')).toHaveText(/.+/);
    const key = await page.locator('output').innerText();
    const chat = await open(page);
    await send(page, 'Refill ready?');
    await expect(chat.locator('time')).toBeVisible();
    const stamp = await chat.locator('time').getAttribute('datetime');
    await page.reload();
    await open(page);
    await expect(chat.locator('time')).toHaveAttribute('datetime', stamp!);
    await page.locator('#close').click();
    await other.goto('/');
    const second = await open(other);
    await expect(second.getByText('How can I help?')).toBeVisible();
    await other.locator('#close').click();
    await signIn(other, key);
    await open(other);
    await expect(second.locator('time')).toHaveAttribute('datetime', stamp!);
    await page.locator('#logout').click();
    await expect(page.getByText(/Signed out/)).toBeVisible();
    await send(other, 'Where?');
    await expect(second.locator('.assistant').last()).toContainText('For this refill');
    await page.reload();
    await open(page);
    await expect(chat.getByText('How can I help?')).toBeVisible();
    await page.locator('#close').click();
    await signIn(page, key);
    await open(page);
    await expect(chat.locator('time')).toHaveAttribute('datetime', stamp!);
    await expect(chat.locator('.user')).toHaveCount(2);
    await chat.getByLabel('Chat history').click();
    if (live()) {
      await chat.getByRole('button', { name: 'Delete chat 1' }).click();
      await chat.getByText('Confirm deletion').click();
      await expect(chat.getByRole('status')).toHaveText('Conversation deleted.');
      await second.getByLabel('Chat history').click();
      await expect(second.getByText(/No conversations/)).toBeVisible();
    } else await expect(chat.getByText(/Available while/)).toBeVisible();
  } finally {
    await other.close();
  }
});

test('history outage does not auto-create another conversation', async ({ page }) => {
  const methods: string[] = [];
  await page.route('**/api/chats', (route) => {
    methods.push(route.request().method());
    return route.fulfill({ status: 502 });
  });
  await page.goto('/');
  const chat = await open(page);
  await expect(chat.getByRole('alert')).toContainText('Chat unavailable');
  expect(methods).toEqual(['GET']);
});

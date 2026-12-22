import { test, expect, type Page } from '@playwright/test';
import { Access, database } from '../server/access';
import { refill } from '../server/experience';
import { readLocal } from '../server/local';

async function open(page: Page) {
  await page.locator('#launch').click();
  const chat = page.frameLocator('iframe');
  await expect(chat.getByLabel('Message')).toBeEnabled();
  return chat;
}
async function send(page: Page, text: string) {
  const input = page.frameLocator('iframe').getByLabel('Message');
  await input.fill(text);
  await input.press('Enter');
}

test('timings: fresh browser context, first text and 1 vs 3 turn replay', async ({ browser }, info) => {
  const live = info.project.name === 'local-intelligence';
  for (let sample = 1; sample <= 3; sample++) {
    const page = await browser.newPage();
    const timings: Record<string, number> = { sample };
    const starts = new Map<string, number>();
    page.on('request', (r) => starts.set(r.url(), Date.now()));
    page.on('response', (r) => {
      if (r.url().endsWith('/exchange')) timings.exchange = Date.now() - starts.get(r.url())!;
      if (r.url().endsWith('/chats') && r.request().method() === 'POST')
        timings.create = Date.now() - starts.get(r.url())!;
    });
    try {
      await page.goto('/');
      const start = Date.now();
      const chat = await open(page);
      timings.open = Date.now() - start;
      const asked = Date.now();
      await send(page, 'Ready?');
      await chat.locator('.assistant').waitFor();
      timings.firstText = Date.now() - asked;
      for (const count of [1, 3]) {
        if (count === 3)
          for (let n = 2; n <= 3; n++) {
            await send(page, `Refill ${n}?`);
            await chat
              .locator('time')
              .nth(n - 1)
              .waitFor();
          }
        await chat
          .locator('time')
          .nth(count - 1)
          .waitFor();
        await page.locator('#close').click();
        const again = Date.now();
        await open(page);
        await chat
          .locator('time')
          .nth(count - 1)
          .waitFor();
        timings['replay' + count] = Date.now() - again;
      }
      console.info(info.project.name, 'ms', JSON.stringify(timings));
      if (live) {
        await chat.getByLabel('Chat history').click();
        await chat.getByText('Delete chat 1').click();
        await chat.getByText('Confirm deletion').click();
        await chat.getByText('Conversation deleted.').waitFor();
      }
    } finally {
      await page.close();
    }
  }
});

test('operator revocation during delivery: observe existing socket separately from new HTTP access', async ({
  page,
}) => {
  await page.goto('/');
  const created = page.waitForResponse((r) => r.url().endsWith('/chats') && r.request().method() === 'POST');
  const chat = await open(page);
  const { threadId } = await (await created).json();
  const local = readLocal();
  const db = database(local);
  const access = new Access(db, refill);
  const userId = String(db.prepare('SELECT owner FROM grants WHERE thread=?').get(threadId)!.owner);
  try {
    await send(page, '/slow');
    await expect(chat.locator('.assistant')).toContainText('Your');
    const before = await chat.locator('.assistant').innerText();
    expect(access.revoke(threadId)).toBe(true);
    const start = Date.now();
    await chat
      .locator('time')
      .waitFor({ timeout: 8500 })
      .catch(() => {});
    console.info('after revocation', {
      ms: Date.now() - start,
      additionalText: (await chat.locator('.assistant').innerText()).length - before.length,
      card: await chat.locator('time').count(),
    });
    await chat.getByLabel('Chat history').click();
    await expect(chat.getByText(/No conversations/)).toBeVisible();
  } finally {
    db.close();
    const { CopilotKitIntelligence } = await import('@copilotkit/runtime/v2');
    await new CopilotKitIntelligence(local).deleteThread({ threadId, userId, agentId: 'default' });
  }
});

test('browser gateway interruption: reopen without resubmission', async ({ page }) => {
  await page.goto('/');
  const chat = await open(page);
  let runs = 0,
    cut = false;
  page.on('request', (r) => {
    if (r.url().endsWith('/run')) runs++;
  });
  await page.routeWebSocket(`${readLocal().wsUrl}/**`, (ws) => {
    const socket = ws.connectToServer();
    socket.onMessage((data) => {
      if (!cut && String(data).includes('TEXT_MESSAGE_CONTENT')) {
        cut = true;
        ws.close({ code: 1011 });
        socket.close();
      } else ws.send(data);
    });
  });
  await send(page, '/slow');
  await expect.poll(() => cut).toBeTruthy();
  await page.locator('#close').click();
  await open(page);
  await chat.locator('time').waitFor();
  expect(runs).toBe(1);
  await expect(chat.locator('.user')).toHaveCount(1);
});

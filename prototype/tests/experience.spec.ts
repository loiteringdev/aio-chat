import { expect, test } from '@playwright/test';
import { delivery, refill, spec } from '../server/experience';

test('registry rejects expanded grants, activity swaps, unknown fields and off-site support', () => {
  for (const change of [
    { exposure: refill.exposure },
    { activities: refill.activities },
    { agent: refill.agent },
    { supportUrl: 'https://example.org/support' },
    { endpoint: 'https://example.org' },
    { exposure: { ...delivery.exposure, model: 'any' } },
    { presentation: { ...delivery.presentation, html: 'untrusted' } },
  ])
    expect(spec.safeParse({ ...delivery, ...change }).success).toBe(false);
});

test('same browser, separate histories, delivery replay and independent sign-out', async ({ page }) => {
  const chat = page.frameLocator('iframe');
  await page.goto('/');
  await page.locator('#launch').click();
  await chat.getByText('Is my refill ready?').click();
  await expect(chat.locator('time')).toBeVisible();
  await page.goto(delivery.origin);
  const manifest = await page.evaluate(async () => (await fetch('/exposure.json')).json());
  expect(manifest.agent.context).toBe('question-only');
  expect(manifest.history.activities).toEqual(['aio.delivery.v1']);
  await page.getByText('Ask Parcel').click();
  await chat.getByText('Where is my order?').click();
  await expect(chat.locator('.status')).toContainText('2 days to delivery');
  const stamp = await chat.locator('time').getAttribute('datetime');
  const input = chat.getByLabel('Message');
  await input.fill('Do I need to sign?');
  await input.press('Enter');
  await expect(chat.locator('.assistant').last()).toContainText('No signature is required for this order.');
  await page.locator('#close').click();
  await page.locator('#launch').click();
  await expect(chat.locator('time')).toHaveAttribute('datetime', stamp!);
  await expect(chat.locator('.user')).toHaveCount(2);
  await expect(chat.locator('body')).not.toContainText('refill');
  await expect(chat.getByText('Contact support')).toHaveAttribute('href', delivery.supportUrl);
  await input.fill('/wrong-card');
  await input.press('Enter');
  await expect(chat.getByRole('status')).toContainText('interrupted');
  await expect(chat.locator('.status')).toHaveCount(1);
  await page.locator('#close').click();
  await page.locator('#logout').click();
  await expect(page.getByText(/Signed out/)).toBeVisible();
  await page.goto('/');
  await page.locator('#launch').click();
  await expect(chat.getByText('Ready for pickup', { exact: true })).toBeVisible();
  await expect(chat.locator('body')).not.toContainText('delivery');
});

test('a placement, unused code and redeemed token cannot be used at another app', async ({ request }) => {
  await request.get('/');
  const mint = (placement: string) =>
    request.post('/chat/session', { headers: { Origin: refill.origin }, data: { placement } });
  expect((await mint(delivery.placement)).status()).toBe(403);
  const code = await (await mint(refill.placement)).json();
  const redeem = (origin: string) =>
    request.post(`${origin}/v1/sessions/exchange`, { headers: { Origin: origin }, data: code });
  expect((await redeem('http://localhost:4177')).status()).toBe(401);
  const { token } = await (await redeem('http://localhost:4174')).json();
  expect(
    (
      await request.get('http://localhost:4177/api/chats', { headers: { Authorization: `Bearer ${token}` } })
    ).status(),
  ).toBe(401);
});

import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import type { RunAgentInput } from '@ag-ui/core';

// A separate HTTP endpoint with no model, checkpoint, database or business access.
export function pharmacy(secret: string) {
  const api = new Hono();
  let calls = 0;
  api.post('/agent', async (c) => {
    if (
      c.req.header('authorization') !== `Bearer ${secret}` ||
      c.req.header('cookie') ||
      c.req.header('x-aio-owner')
    )
      return c.body(null, 403);
    const { threadId, runId, messages }: RunAgentInput = await c.req.json();
    const input = String(messages.at(-1)?.content).toLowerCase();
    const questions = messages.filter((m) => m.role === 'user').length;
    console.info(`Fixture call ${++calls}: ${questions} question(s) in context`);
    return streamSSE(c, async (stream) => {
      const send = (type: string, data: object) =>
        stream.writeSSE({ data: JSON.stringify({ type, ...data }) });
      const ids = { threadId, runId };
      const messageId = crypto.randomUUID();
      await send('RUN_STARTED', { ...ids, protocolVersion: '1.0' });
      if (input === '/error') return send('RUN_ERROR', { message: 'private fixture detail' });
      const pickup = /where|location|address/.test(input);
      const ready = !pickup && /ready|status|refill|\/slow|\/blocked/.test(input);
      const text = pickup
        ? (questions > 1 ? 'For this refill, visit' : 'Visit') +
          ' Juniper Pharmacy at 14 Willow Lane. Bring a photo ID.'
        : ready
          ? 'Your refill is ready for pickup at Juniper Pharmacy.'
          : 'I can check a refill or show the pickup location. For anything else, please contact support.';
      await send('TEXT_MESSAGE_START', { messageId, role: 'assistant' });
      for (const delta of text.match(/\S+\s*/g)!) {
        if (stream.aborted) return;
        await stream.sleep(input === '/slow' ? 700 : 110);
        await send('TEXT_MESSAGE_CONTENT', { messageId, delta });
      }
      await send('TEXT_MESSAGE_END', { messageId });
      if (ready)
        await send('ACTIVITY_SNAPSHOT', {
          messageId: crypto.randomUUID(),
          activityType: 'aio.status.v1',
          content: {
            status: 'ready',
            source: 'pharmacy',
            asOf: new Date().toISOString(),
            ...(input === '/blocked' ? { internal: 'private fixture detail' } : {}),
          },
        });
      await send('RUN_FINISHED', ids);
    });
  });
  return api;
}

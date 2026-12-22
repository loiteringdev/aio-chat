import type { Experience } from './experience';
import { HttpAgent } from '@ag-ui/client';
import { Hono } from 'hono';
import { z } from 'zod';
import { envelope, govern, question } from './profile';

process.env.COPILOTKIT_TELEMETRY_DISABLED = 'true';
const { CopilotRuntime, InMemoryAgentRunner, createCopilotRuntimeHandler } = await import(
  '@copilotkit/runtime/v2'
);

export type Owner = { id: string; threads: Map<string, number> };
export function runtimeRoutes(url: string, secret: string, placement: Experience) {
  const agent = new HttpAgent({ url, headers: { Authorization: `Bearer ${secret}` } });
  agent.use(govern(placement));
  const runner = new InMemoryAgentRunner();
  const runtime = new CopilotRuntime({
    agents: { default: agent },
    runner,
    identifyUser: async (request) => ({ id: request.headers.get('x-aio-owner')!, name: 'Demo member' }),
    forwardHeaders: { allow: ['x-aio-request-id'] },
  });
  const handler = createCopilotRuntimeHandler({ runtime, basePath: '/api' });
  const api = new Hono<{ Variables: { owner: Owner } }>();

  // This is the only entry into Runtime. Never clone a browser request here.
  const invoke = (signal: AbortSignal, owner: Owner, path: string, body?: unknown) =>
    handler(
      new Request(`http://runtime/api/${path}`, {
        signal,
        method: body ? 'POST' : 'GET',
        body: JSON.stringify(body),
        headers: {
          'Content-Type': 'application/json',
          Accept: body ? 'text/event-stream' : 'application/json',
          'x-aio-owner': owner.id,
          'x-aio-request-id': crypto.randomUUID(),
        },
      }),
    );
  api.post('/chats', (c) => {
    const threadId = crypto.randomUUID();
    c.var.owner.threads.set(threadId, Date.now());
    return c.json({ threadId });
  });
  api.get('/chats', (c) =>
    c.json(
      [...c.var.owner.threads]
        .map(([threadId, updated]) => ({ threadId, updated }))
        .sort((a, b) => b.updated - a.updated),
    ),
  );
  api.get('/info', (c) => invoke(c.req.raw.signal, c.var.owner, 'info'));
  api.post('/agent/default/stop/:id', async (c) => {
    const { owner } = c.var;
    const id = c.req.param('id');
    if (!owner.threads.has(id)) return c.body(null, 404);
    const scope = z
      .strictObject({ runId: z.uuid().optional() })
      .safeParse(await c.req.json().catch(() => null));
    if (!scope.success) return c.body(null, 400);
    return invoke(c.req.raw.signal, owner, `agent/default/stop/${id}`, scope.data);
  });
  api.post('/agent/default/:action', async (c) => {
    const { owner } = c.var;
    const action = c.req.param('action');
    if (action !== 'run' && action !== 'connect') return c.body(null, 404);
    const parsed = envelope.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return c.body(null, 400);
    const { threadId, runId, messages } = parsed.data;
    if (!owner.threads.has(threadId)) return c.body(null, 404);
    const base = {
      threadId,
      runId,
      protocolVersion: '1.0',
      context: [],
      tools: [],
      state: {},
      forwardedProps: {},
    };
    if (action === 'connect')
      return invoke(c.req.raw.signal, owner, 'agent/default/connect', { ...base, messages: [] });
    const last = question.safeParse(messages.at(-1));
    if (!last.success) return c.body(null, 400);
    const history = runner.getThreadMessages(threadId, { ownerId: owner.id });
    // Rehydrate text only; activity payloads are for replay, not model context.
    if (history.some((m) => m.id === last.data.id)) return c.body(null, 409);
    const text = history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map(({ id, role, content }) => ({ id, role, content }));
    if (text.filter((m) => m.role === 'user').length >= 12) return c.body(null, 422);
    owner.threads.set(threadId, Date.now());
    return invoke(c.req.raw.signal, owner, 'agent/default/run', { ...base, messages: [...text, last.data] });
  });
  return api;
}

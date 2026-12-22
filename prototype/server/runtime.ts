import type { LocalConfig } from './local';
import type { Experience } from './experience';
import { HttpAgent } from '@ag-ui/client';
import { Hono } from 'hono';
import { z } from 'zod';
import { envelope, govern, question } from './profile';

process.env.COPILOTKIT_TELEMETRY_DISABLED = 'true';
const { CopilotKitIntelligence, CopilotRuntime, InMemoryAgentRunner, createCopilotRuntimeHandler } =
  await import('@copilotkit/runtime/v2');

export type Owner = { id: string; threads: Map<string, number> };
export function runtimeRoutes(url: string, secret: string, placement: Experience, local?: LocalConfig) {
  const agent = new HttpAgent({ url, headers: { Authorization: `Bearer ${secret}` } });
  agent.use(govern(placement));
  const common = {
    agents: { default: agent },
    identifyUser: async (request: Request) => ({
      id: request.headers.get('x-aio-owner')!,
      name: 'Demo member',
    }),
    forwardHeaders: { allow: ['x-aio-request-id'] },
  };
  const provider = local ? new CopilotKitIntelligence(local) : new InMemoryAgentRunner();
  const runtime =
    provider instanceof InMemoryAgentRunner
      ? new CopilotRuntime({ ...common, runner: provider })
      : new CopilotRuntime({ ...common, intelligence: provider, generateThreadNames: false });
  const handler = createCopilotRuntimeHandler({ runtime, basePath: '/api' });
  const api = new Hono<{ Variables: { owner: Owner } }>();

  // Provider errors must not cross the frame boundary. Do not fall back to another transcript.
  api.onError((_err, c) => c.body(null, 502));
  // This is the only entry into Runtime. Never clone a browser request here.
  const invoke = async (signal: AbortSignal, owner: Owner, path: string, body?: unknown) => {
    const response = await handler(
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
    return response.ok ? response : new Response(null, { status: response.status });
  };
  api.post('/chats', async (c) => {
    const threadId = crypto.randomUUID();
    if (provider instanceof CopilotKitIntelligence) {
      const thread = await provider.createThread({ threadId, userId: c.var.owner.id, agentId: 'default' });
      if (thread.id !== threadId) return c.body(null, 502);
    }
    c.var.owner.threads.set(threadId, Date.now());
    return c.json({ threadId });
  });
  api.get('/chats', async (c) => {
    const { owner } = c.var;
    // The process-local owner map is a grant, never imported from a provider response.
    let ids = [...owner.threads.keys()];
    if (provider instanceof CopilotKitIntelligence) {
      const { threads } = await provider.listThreads({ userId: owner.id, agentId: 'default' });
      ids = threads.map((t) => t.id).filter((id) => owner.threads.has(id));
    }
    return c.json(
      ids
        .map((threadId) => ({ threadId, updated: owner.threads.get(threadId)! }))
        .sort((a, b) => b.updated - a.updated),
    );
  });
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
    // The SDK sends this cursor in HTTP and uses it for its direct socket join.
    // It is not an agent input or an authorization grant.
    const schema =
      local && action === 'connect'
        ? envelope.extend({ lastSeenEventId: z.string().max(256).nullish() })
        : envelope;
    const parsed = schema.safeParse(await c.req.json().catch(() => null));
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
    const history =
      provider instanceof InMemoryAgentRunner
        ? provider.getThreadMessages(threadId, { ownerId: owner.id })
        : (await provider.getThreadMessages({ threadId, userId: owner.id })).messages;
    // Rehydrate text only; activity payloads are for replay, not model context.
    if (history.some((m) => m.id === last.data.id)) return c.body(null, 409);
    const text = history
      .filter((m) => m.role === 'user' || m.role === 'assistant')
      .map(({ id, role, content }) => ({ id, role, content }));
    if (text.some((m) => typeof m.content !== 'string' || !z.uuid().safeParse(m.id).success))
      return c.body(null, 502);
    if (text.filter((m) => m.role === 'user').length >= 12) return c.body(null, 422);
    owner.threads.set(threadId, Date.now());
    return invoke(c.req.raw.signal, owner, 'agent/default/run', { ...base, messages: [...text, last.data] });
  });
  return api;
}

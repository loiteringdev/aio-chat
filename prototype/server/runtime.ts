import type { Access, Owner } from './access';
import type { LocalConfig } from './local';
import type { Experience } from './experience';
import { HttpAgent, type HttpAgentFetchFn } from '@ag-ui/client';
import { Hono } from 'hono';
import { z } from 'zod';
import { envelope, govern, question } from './profile';

process.env.COPILOTKIT_TELEMETRY_DISABLED = 'true';
const { CopilotKitIntelligence, CopilotRuntime, InMemoryAgentRunner, createCopilotRuntimeHandler } =
  await import('@copilotkit/runtime/v2');

function notFound(error: unknown) {
  return error instanceof Error && 'status' in error && error.status === 404;
}

export function authorizedRuntime(access: Access, ...config: Parameters<typeof runtimeRoutes>) {
  const routes = new Hono<{ Variables: { owner: Owner } }>();
  routes.use('*', async (c, next) => {
    const auth = c.req.header('authorization');
    const owner = auth?.startsWith('Bearer ') ? access.session(auth.slice(7)) : undefined;
    if (!owner) return c.body(null, 401);
    c.set('owner', owner);
    await next();
  });
  return routes.route('/', runtimeRoutes(...config));
}
export function runtimeRoutes(
  url: string,
  secret: string,
  placement: Experience,
  local?: LocalConfig,
  transport?: HttpAgentFetchFn,
) {
  if (placement.app === 'waypoint-web' && !transport) throw new Error('Missing delegated transport');
  const agent = new HttpAgent({ url, fetch: transport, headers: { Authorization: `Bearer ${secret}` } });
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
    c.var.owner.threads.add(threadId);
    return c.json({ threadId });
  });
  api.get('/chats', async (c) => {
    const { owner } = c.var;
    if (provider instanceof InMemoryAgentRunner) return c.json(owner.threads.list());
    // Never interpret an incomplete or unavailable provider listing as a new account.
    const visible = new Set<string>();
    let cursor: string | undefined;
    const cursors = new Set<string>();
    do {
      const page = await provider.listThreads({ userId: owner.id, agentId: 'default', cursor });
      for (const thread of page.threads) visible.add(thread.id);
      cursor = page.nextCursor ?? undefined;
      if (cursor && cursors.has(cursor)) return c.body(null, 502);
      if (cursor) cursors.add(cursor);
    } while (cursor);
    const chats = owner.threads.list();
    if (chats.some((chat) => !chat.pending && !visible.has(chat.threadId))) return c.body(null, 502);
    return c.json(chats);
  });
  api.delete('/chats/:id', async (c) => {
    if (!(provider instanceof CopilotKitIntelligence)) return c.body(null, 405);
    const { owner } = c.var;
    const threadId = c.req.param('id');
    if (!owner.threads.beginDelete(threadId)) return c.body(null, 404);
    // Commit the denial before the network call. On failure retain only a retryable tombstone.
    try {
      await provider.deleteThread({ threadId, userId: owner.id, agentId: 'default' });
    } catch (error) {
      if (!notFound(error)) return c.body(null, 502);
      // A previous DELETE may have succeeded but lost its acknowledgement. Verify absence.
      try {
        await provider.getThreadMessages({ threadId, userId: owner.id });
        return c.body(null, 502);
      } catch (check) {
        if (!notFound(check)) return c.body(null, 502);
      }
    }
    owner.threads.finishDelete(threadId);
    return c.body(null, 204);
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
    if (!owner.threads.touch(threadId)) return c.body(null, 404);
    return invoke(c.req.raw.signal, owner, 'agent/default/run', { ...base, messages: [...text, last.data] });
  });
  return api;
}

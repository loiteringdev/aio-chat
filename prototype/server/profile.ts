import type { MiddlewareFunction } from '@ag-ui/client';
import { EventType, type BaseEvent } from '@ag-ui/core';
import { catchError, concatWith, defer, map, of, timeout } from 'rxjs';
import { z } from 'zod';
import spec from '../experience.json' with { type: 'json' };

// One registered sandbox. Fail closed rather than treating config as an arbitrary URL router.
export const placement = z
  .strictObject({
    app: z.literal('member-web'),
    experience: z.literal('refill-status'),
    environment: z.literal('sandbox'),
    placement: z.literal('refill-sandbox'),
    origin: z.literal('http://127.0.0.1:4173'),
    agent: z.literal('pharmacy-status-v1'),
    activities: z.array(z.literal('aio.status.v1')).max(1),
    title: z.string().min(1).max(40),
    supportUrl: z.literal(`${spec.origin}/support`),
    owner: z.string().min(1),
  })
  .parse(spec);

// Only the final question crosses this boundary. Older browser messages are discarded.
export const envelope = z.strictObject({
  threadId: z.uuid(),
  runId: z.uuid(),
  protocolVersion: z.literal('1.0').optional(),
  messages: z.array(z.unknown()).max(64),
  tools: z.tuple([]),
  context: z.tuple([]),
  state: z.strictObject({}),
  forwardedProps: z.strictObject({}),
});
export const question = z.strictObject({
  id: z.uuid(),
  role: z.literal('user'),
  content: z.string().trim().min(1).max(500),
});
const status = z.strictObject({
  status: z.literal('ready'),
  source: z.literal('pharmacy'),
  asOf: z.iso.datetime(),
});

// HttpAgent middleware sits upstream of the OSS runner, not in a browser renderer.
// Reconstruct allowed fields so extra metadata never enters recorded events.
export const govern: MiddlewareFunction = (input, next) => {
  const ids = { threadId: input.threadId, runId: input.runId };
  const used = new Set(input.messages.map((m) => m.id));
  let phase: 'start' | 'message' | 'text' | 'card' | 'finish' | 'done' = 'start';
  let messageId = '';
  let length = 0;
  function check(ok: boolean) {
    if (!ok) throw new Error('Unsupported response');
  }
  function project(event: BaseEvent): BaseEvent {
    const e = event as BaseEvent & Record<string, unknown>;
    const type = e.type;
    switch (type) {
      case EventType.RUN_STARTED:
        check(phase === 'start' && e.threadId === ids.threadId && e.runId === ids.runId);
        phase = 'message';
        return { type, ...ids, protocolVersion: '1.0' };
      case EventType.TEXT_MESSAGE_START:
        messageId = z.uuid().parse(e.messageId);
        check(phase === 'message' && e.role === 'assistant' && !used.has(messageId));
        used.add(messageId);
        phase = 'text';
        return { type, messageId, role: 'assistant' };
      case EventType.TEXT_MESSAGE_CONTENT: {
        const delta = z.string().min(1).max(2000).parse(e.delta);
        length += delta.length;
        check(phase === 'text' && e.messageId === messageId && length <= 2000);
        return { type, messageId, delta };
      }
      case EventType.TEXT_MESSAGE_END:
        check(phase === 'text' && length > 0 && e.messageId === messageId);
        phase = 'card';
        return { type, messageId };
      case EventType.ACTIVITY_SNAPSHOT: {
        const id = z.uuid().parse(e.messageId);
        check(
          phase === 'card' &&
            !used.has(id) &&
            placement.activities.includes('aio.status.v1') &&
            e.activityType === 'aio.status.v1',
        );
        phase = 'finish';
        return { type, messageId: id, activityType: 'aio.status.v1', content: status.parse(e.content) };
      }
      case EventType.RUN_FINISHED:
        check(
          (phase === 'finish' || phase === 'card') && e.threadId === ids.threadId && e.runId === ids.runId,
        );
        check(
          !e.interrupts &&
            (!e.outcome || z.strictObject({ type: z.literal('success') }).safeParse(e.outcome).success),
        );
        phase = 'done';
        return { type, ...ids };
      default:
        throw new Error('Unsupported event');
    }
  }
  const failure = { type: EventType.RUN_ERROR, message: 'Answer interrupted.' };
  return next.run(input).pipe(
    timeout(8000),
    map(project),
    concatWith(defer(() => (phase === 'done' ? of() : of(failure)))),
    catchError(() => of(failure)),
  );
};

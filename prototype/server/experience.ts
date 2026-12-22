import { z } from 'zod';
import pharmacy from '../experience.json' with { type: 'json' };
import orders from '../orders.json' with { type: 'json' };

// Registration is trusted deployment configuration; a spec cannot choose arbitrary origins,
// expand its context grant, register a URL or add code to the renderer catalog.
const label = z.string().trim().min(1).max(80);
const common = {
  environment: z.literal('sandbox'),
  experience: label,
  title: label,
  owner: label,
  supportUrl: z.url(),
  exposure: z.strictObject({
    agentContext: z.enum(['prior-text', 'question-only']),
    model: z.literal('none'),
    history: z.literal('text-and-approved-activities'),
  }),
  presentation: z.strictObject({
    theme: z.enum(['forest', 'indigo']),
    intro: label,
    prompts: z.array(label).min(1).max(3),
    placeholder: label,
  }),
};
export const spec = z
  .discriminatedUnion('app', [
    z.strictObject({
      ...common,
      app: z.literal('member-web'),
      origin: z.literal('http://127.0.0.1:4173'),
      placement: z.literal('refill-sandbox'),
      agent: z.literal('pharmacy-status-v1'),
      activities: z.tuple([z.literal('aio.status.v1')]),
    }),
    z.strictObject({
      ...common,
      app: z.literal('store-web'),
      origin: z.literal('http://store.localhost:4176'),
      placement: z.literal('orders-sandbox'),
      agent: z.literal('shipping-v1'),
      activities: z.tuple([z.literal('aio.delivery.v1')]),
    }),
  ])
  .refine((s) => s.supportUrl === `${s.origin}/support`, 'Unregistered support destination')
  .refine(
    (s) => s.agent !== 'shipping-v1' || s.exposure.agentContext === 'question-only',
    'No history grant for shipping',
  );
export type Experience = z.infer<typeof spec>;
export const refill = spec.parse(pharmacy);
export const delivery = spec.parse(orders);
export const experiences = [refill, delivery];
export type HistoryMode = 'memory' | 'local-intelligence';

// This is an owner-facing projection of enforced sandbox settings, not an audit log.
export function exposureManifest(s: Experience, mode: HistoryMode) {
  return {
    version: 1,
    app: s.app,
    placement: s.placement,
    experience: s.experience,
    environment: s.environment,
    owner: s.owner,
    host: { origin: s.origin, receives: ['bootstrap-code', 'panel-lifecycle'], transcriptCallback: false },
    access: {
      store: mode === 'memory' ? 'process-memory' : 'local-sqlite',
      metadata: [
        'scoped-owner',
        'opaque-host-subject',
        'credential-digests',
        'expiry',
        'thread-grant',
        'status',
        'last-update',
      ],
      transcript: false,
      deletion: mode === 'memory' ? 'not-supported' : 'block-then-provider-delete',
    },
    service: {
      receives: ['session-bearer', 'browser-message-list', 'raw-agent-response'],
      acceptedInput: 'one-user-question',
      browserHistoryTrusted: false,
      maxQuestions: 12,
    },
    agent: {
      registration: s.agent,
      context: s.exposure.agentContext,
      receives: [
        'thread-run-message-ids',
        'request-id',
        'service-credential',
        'user-question',
        ...(s.exposure.agentContext === 'prior-text' ? ['prior-user-and-assistant-text'] : []),
      ],
      receivesActivities: false,
      receivesHostIdentity: false,
      model: s.exposure.model,
    },
    history: {
      provider: mode,
      evidence: mode === 'memory' ? 'synthetic-replay-tested' : 'local-preview-synthetic-replay-tested',
      content: s.exposure.history,
      activities: s.activities,
      identity: 'placement-scoped-opaque-id',
      transport: mode === 'memory' ? 'runtime-sse' : 'direct-websocket',
      retention: mode === 'memory' ? 'bounded-process-memory' : 'provider-managed-review-required',
    },
    support: { destination: s.supportUrl, transfersTranscript: false },
    limitations: [
      'Text is not redacted.',
      'A rejected event cannot retract earlier streamed text.',
      'Host sign-out closes cooperating tabs, not independently held streams.',
    ],
  };
}

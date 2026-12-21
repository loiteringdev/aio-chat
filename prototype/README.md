# Juniper · open-source web pilot

A local application-owner walkthrough of [the managed chat design](../docs/design.md). No CopilotKit account, model, real identity, pharmacy API or external agent required. **Synthetic data only. Do not deploy.** This is a deterministic fixture, not a medical assistant.

## Run

Tested with Node 26.15 and npm 11.21. From `prototype/`:

```sh
npm ci --ignore-scripts
npm run build
npm start
```

Open **http://127.0.0.1:4173** (not `localhost`). Keep ports 4173–4175 free. The host uses `127.0.0.1`, the chat uses `localhost:4174` and the agent listens at `127.0.0.1:4175`. All bind to IPv4 loopback. Keep the hostnames distinct so host cookies don't go to the frame. Rebuild after editing the React frame. Stop with Ctrl+C.

### Show an application owner

1. Select **Ask Juniper** → **Is my refill ready?** Note the timestamp and terminal's fixture call count.
2. Close the panel, reopen and ask **Where?** Reopening redeems a *new session*, reconnects to the *same conversation*, and does **not** call the agent. The next question starts a new *run*. The terminal shows two questions in context. The fixture has no agent-side session to recover.
3. Start a **New chat**, then select the earlier conversation from **Chat history**. A replayed card retains its original timestamp. Reopening the panel defaults to the most recently created or submitted thread.
4. Send `/slow`. Close mid-answer, then reopen to reattach. Separately try **Stop response**. Closing is not cancellation; stopping is not rollback.
5. Send `/blocked` to inject a prohibited field into a card, or `/error` for a private upstream error. Inspect the frame's `run` and `connect` responses in browser developer tools: neither should contain `private fixture detail`. An interrupted turn can still contain text streamed before rejection.
6. **Contact support** opens the host's independent support page. It doesn't send history, open a ticket or transfer the user. Signing out revokes future requests and unused codes. Reload after sign-out to start as another synthetic member.

### Verify

Stop the demo first. After building, run:

```sh
npx playwright install chromium --only-shell
npm test
```

Playwright starts its own server. [Browser journeys](tests/embed.spec.ts) exercise real Chromium with desktop and narrow viewports. [HTTP tests](tests/access.spec.ts) exercise scope checks and session lifecycle. [Agent boundary test](tests/agent.spec.ts) observes actual requests to a separate fixture listener and counts invocations. These are not real-device or screen-reader certifications.

## What crosses each boundary?

One Node process simulates three parties. [The placement](experience.json) is checked at startup against a single approved sandbox. It cannot select an arbitrary agent URL. The host has no React or CopilotKit dependency.

| Stage | What it receives and what happens | Control point |
|---|---|---|
| Host → session | A demo member cookie and placement. The host mints a 30-second code in process instead of calling a separate identity service. The loader sends it to the exact frame window and origin. | [Host mount](host/member.js), [loader](host/embed.js), [session routes](server/index.ts) |
| Frame → aio-chat | The frame exchanges the code once for a 15-minute bearer held in memory. Requests carry this bearer. The SDK can send its current message list, including old cards, to **our service**. It is not trusted history. | [React frame](web/main.tsx), [session and owner guard](server/index.ts) |
| Before Runtime | Allow only required endpoints. Verify thread ownership. Reject nonempty tools, context, state and forwarded properties. Keep the last validated user question (500 characters); rebuild prior text from the owner-scoped runner, up to 12 questions. No browser request headers are copied. | [Runtime routes](server/runtime.ts) |
| Runtime → agent | One registered `HttpAgent` receives conversation and run IDs, message IDs and text, empty protocol fields, a service secret and server request ID. No card history, member cookie, browser bearer or owner ID. The fake pharmacy needs **no subject**. A real agent requires independent domain authorization. | [Agent test](tests/agent.spec.ts), [fixture](server/fixture.ts) |
| Agent → OSS history | `HttpAgent.use` checks event order, identifiers, allowed fields and activity schema before the runner receives the events. The service has already received raw upstream data. Errors are replaced with a generic interruption. A field rejected here is absent from both the live stream and subsequent replay in this test. | [Governance middleware](server/profile.ts) |
| Replay → frame | `connect` replays owner-scoped events; it does not repeat a question. Render plain text and one reviewed component. Preserve the Runtime snapshot order because this SDK combination can move activities ahead of earlier text on replay. | [Frame](web/main.tsx), [ordering test](tests/embed.spec.ts) |

**What this doesn't protect:** the application can initiate sessions. A malicious host is not excluded by the iframe. An approved text delta can still contain sensitive or false claims; structural checks cannot detect them or retract text already delivered. The user's question, prior text and allowed output are sensitive wherever they travel. A recorded `RUN_STARTED` can itself contain input. The middleware is not a substitute for authorizing the agent, minimizing free text, reviewing logs or enforcing provider retention.

## Limits and next experiment

- The member cookie is a synthetic login. Accounts, mappings and thread IDs are process-local. The bounded OSS runner stores the only history; it can evict a conversation while its demo metadata remains. Restart loses everything. Revocation prevents new HTTP access, not delivery already in flight in another tab. Session expiry requires reopening. No durability, automatic network recovery, cross-device, deletion or audit guarantees.
- Use only on a trusted development machine. No TLS, real tenant controls, hardened abuse limits, production observability or security review. `npm audit` reports transitive advisories including Zod, KaTeX and the Runtime's nested Node adapter. Resolve or assess reachability before deployment. The frame bundle is loaded on demand; measure first-open cost before embedding in a production application.
- **Intelligence is not enabled.** This is not a flag flip: the prototype reads text from the OSS runner and exposes local metadata routes. For the [managed comparison](../docs/research/copilotkit-and-ag-ui.md#what-would-change-the-decision), replace these with provider-scoped history, verify user and project scoping, inspect stored events and direct WebSocket delivery for the same blocked fixture, then repeat on two instances and devices. Do not infer vendor recording behavior from the OSS result.

# Juniper and Parcel · managed chat pilot

A local application-owner walkthrough of [the managed chat design](../docs/design.md). By default, no CopilotKit account, model, real identity, pharmacy API or external agent required. **Synthetic data only. Do not deploy.** This is a deterministic fixture, not a medical assistant.

## Run

Tested with Node 26.15 and npm 11.21. From `prototype/`:

```sh
npm ci --ignore-scripts
npm run build
npm start
```

Open **http://127.0.0.1:4173** (not `localhost`). Also open **http://store.localhost:4176** in Chromium (resolves `*.localhost` to loopback). Keep ports 4173–4178 free. Parcel uses the second group of three ports in the same order. The host uses `127.0.0.1`, the chat uses `localhost:4174` and the agent listens at `127.0.0.1:4175`. All bind to IPv4 loopback. Keep the hostnames distinct so host cookies don't go to the frame. Rebuild after editing the React frame. Stop with Ctrl+C.

### Show an application owner

1. Select **Ask Juniper** → **Is my refill ready?** Note the timestamp and terminal's fixture call count.
2. Close the panel, reopen and ask **Where?** Reopening redeems a *new session*, reconnects to the *same conversation*, and does **not** call the agent. The next question starts a new *run*. The terminal shows two questions in context. The fixture has no agent-side session to recover.
3. Start a **New chat**, then select the earlier conversation from **Chat history**. A replayed card retains its original timestamp. Reopening the panel defaults to the most recently created or submitted thread.
4. Send `/slow`. Close mid-answer, then reopen to reattach. Separately try **Stop response**. Closing is not cancellation; stopping is not rollback.
5. Send `/blocked` to inject a prohibited field into a card, or `/error` for a private upstream error. Inspect the frame's `run` and `connect` responses in browser developer tools: neither should contain `private fixture detail`. An interrupted turn can still contain text streamed before rejection.
6. **Contact support** opens the host's independent support page. It doesn't send history, open a ticket or transfer the user. Signing out revokes future requests and unused codes. Reload after sign-out to start as another synthetic member.

### Return to a conversation

1. Open **Demo account → Generate sign-in key** on either host. Save it privately **before** signing out. Anyone with this key can sign in to that synthetic account on that placement. Generating another key replaces the old key, not existing sign-ins. Don't send a key in chat.
2. Ask a question, close the panel and reload. Reopen it. In another browser profile, open the **same** portal, expand **Demo account**, paste the key and select **Switch account**. Check the original card time. Sign out in one profile: the other can still ask a follow-up. To return after sign-out, enter the saved key; without it a reload starts a new synthetic account.
3. In [Local Intelligence mode](INTELLIGENCE.md), stop **the Node server**, not Podman. Run `npm run start:intelligence` again from `prototype/`. Open a fresh browser profile and sign back in with the key. The next question uses the placement's configured context, not a recovered agent session. In **OSS mode** both history and identity are process-local; restarting loses them.
4. With Intelligence, **Chat history → Delete → Confirm deletion** blocks future thread access and requests provider deletion. If the provider fails, reopen history and use **Retry deletion**; a pending entry cannot be opened. No claim of erasure from backups or agents. The OSS runner only exposes bulk clear, so there's no misleading single-chat delete in that mode.

**Operator exercise (local Intelligence only):** use a disposable conversation. Take its `threadId` from the frame's `/api/chats` response (don't copy authorization headers). Run `npm run revoke:intelligence -- refill-sandbox <thread-uuid>` with the actual UUID, or `orders-sandbox` for Parcel. This permanently revokes its one local grant, **not** the account or the provider history. There is no browser admin route or undo. Reopen the panel: other chats remain, or a fresh one opens if none remain. Existing messages on screen, in-flight requests and direct sockets aren't remotely cleared.

### Compare the two contracts

Open **Ask Parcel** in the same browser. Ask **Where is my order?** and then **Do I need to sign?** Close and reopen. Both turns and the original delivery timestamp return. Compare the terminal: Parcel receives **one** question per call, even on turn two. Juniper receives **two** on turn two. Both agents see a stable thread ID, so question-only is **not** unlinkability or a promise that an external agent forgets earlier calls. Neither fixture uses a model.

| Host and contract | Agent context | Allowed activity | Owner view |
| --- | --- | --- | --- |
| [Juniper](experience.json) | Previous text and current question | `aio.status.v1` | [Exposure JSON](http://127.0.0.1:4173/exposure.json) |
| [Parcel](orders.json) | Current question, no previous text | `aio.delivery.v1` | [Exposure JSON](http://store.localhost:4176/exposure.json) |

**Data exposure** on each host links to a machine-readable projection of validated config, not a capture or proof of vendor behavior. Use `/wrong-card` to return a valid card for the *other* placement: it must be interrupted. Each placement has a separate origin, session namespace, Runtime, agent service secret and component grant. Shared code: loader, frame, policy pipeline and protocol. Adding a new agent or card requires a reviewed [registration](server/experience.ts), validator, renderer and tests; this is not open registration or a tenant isolation guarantee. The metadata endpoint assumes public sandbox configuration, not production ACLs.

### Verify

Stop the demo first. After building, run:

```sh
npx playwright install chromium --only-shell
npm test
```

Playwright starts its own server. [Browser journeys](tests/embed.spec.ts) exercise real Chromium with desktop and narrow viewports. [HTTP tests](tests/access.spec.ts) exercise scope checks and session lifecycle. [Agent boundary test](tests/agent.spec.ts) observes actual requests to a separate fixture listener and counts invocations. These are not real-device or screen-reader certifications.

## What crosses each boundary?

One Node process simulates three parties per app. Both placements are checked at startup against a strict registry. It cannot select an arbitrary agent URL. The host has no React or CopilotKit dependency.

| Stage | What it receives and what happens | Control point |
|---|---|---|
| Host → session | A demo member cookie and placement. The host mints a single-use 30-second code against a verified demo login. A [scoped subject mapping](server/access.ts) supplies the random provider identity; the host-only sign-in key is not sent to the frame. The loader sends it to the exact frame window and origin. | [Host mount](host/member.js), [loader](host/embed.js), [session routes](server/index.ts) |
| Frame → aio-chat | The frame exchanges the code once for a bearer held in memory for up to 15 minutes (capped by login expiry). Requests carry this bearer. The SDK can send its current message list, including old cards, to **our service**. It is not trusted history. | [React frame](web/main.tsx), [session and owner guard](server/index.ts) |
| Before Runtime | Allow only required endpoints. Verify thread ownership. Reject nonempty tools, context, state and forwarded properties. Keep the last validated user question (500 characters); rebuild history from the owner-scoped runner, up to 12 questions. The outbound middleware narrows agent context independently of replay. No browser request headers are copied. | [Runtime routes](server/runtime.ts) |
| Runtime → agent | One registered `HttpAgent` receives conversation and run IDs, message IDs and text, empty protocol fields, a service secret and server request ID. No card history, member cookie, browser bearer or owner ID. Each fixture needs **no subject**. A real agent requires independent domain authorization. | [Agent test](tests/agent.spec.ts), [fixture](server/fixture.ts) |
| Agent → history | `HttpAgent.use` checks event order, identifiers, allowed fields and activity schema before the runner receives the events. The service has already received raw upstream data. Errors are replaced with a generic interruption. A field rejected here is absent from both the live stream and subsequent replay in this test. | [Governance middleware](server/profile.ts) |
| Replay → frame | `connect` replays owner-scoped events; it does not repeat a question. Render plain text and the placement’s reviewed component. Preserve the Runtime snapshot order because this SDK combination can move activities ahead of earlier text on replay. | [Frame](web/main.tsx), [ordering test](tests/embed.spec.ts) |

**What this doesn't protect:** the application can initiate sessions. A malicious host is not excluded by the iframe. An approved text delta can still contain sensitive or false claims; structural checks cannot detect them or retract text already delivered. The user's question, prior text and allowed output are sensitive wherever they travel. A recorded `RUN_STARTED` can itself contain input. The middleware is not a substitute for authorizing the agent, minimizing free text, reviewing logs or enforcing provider retention.

## Limits and next experiment

- The host is a synthetic identity fixture, not an identity provider. Replace the demo login/key routes with the application's verified session and a stable opaque subject supplied server-side to `signInSubject`. The eight-hour login is a session cookie; sign-out or account switch revokes its unused codes and tokens, not independent logins. Cooperating same-origin tabs destroy their frames via `BroadcastChannel`. Expiry requires reopening. No provider-side revocation, automatic network recovery or audit guarantee.
- Default mode uses SQLite **in memory** for metadata. The OSS runner can evict a conversation while demo metadata remains. Opt-in Intelligence mode uses a private, Git-ignored `.data/` directory for SQLite and sidecar files; [limitations and recovery](INTELLIGENCE.md#local-access-metadata) apply. Local access data is sensitive even without messages.
- Use only on a trusted development machine. No TLS, real tenant controls, hardened abuse limits, production observability or security review. `npm audit` reports transitive advisories including Zod, KaTeX and the Runtime's nested Node adapter. Resolve or assess reachability before deployment. The frame bundle is loaded on demand; measure first-open cost before embedding in a production application.
- **Local Intelligence is opt-in.** [Setup, tests and remaining evidence](INTELLIGENCE.md). The preview needs a CopilotKit account. See the guide for CLI 5.1.0’s Podman option and the documented Docker Desktop path. The default demo never reads the local project file. Both grants and provider records can persist after logout and process restart.

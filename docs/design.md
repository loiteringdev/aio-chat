# A conversation platform, designed from the ground up

- **Status:** Clean-slate proposal, 2026-12-18. It deliberately ignores what exists today.
- **Premise:** a product that lets any team put an AI assistant, built on CopilotKit and AG-UI, in front of any person, on any surface. The runtime is hosted by the platform or by the team, with the same behaviour either way.
- **Scope:** architecture, protocols, identity, data governance, surfaces, developer experience, operations and the self-hosting model. It does not cover building agents themselves: an agent is anything that speaks AG-UI.

---

## 0. The five bets

Everything below follows from five decisions. If you disagree with one, the design changes there, and the rest mostly holds.

1. **The conversation is the product, and it is a log.**
   - Every conversation is an append-only, encrypted stream of events.
   - Every surface (web, app, Teams, voice, a human agent's console) is a live view of that stream.
   - Every runtime is a writer to it.
   - Continuity across devices, resuming after a reload, handoff, audit, replay and evaluation all come from that one structure, not from features bolted on later.
2. **Runtimes are workers that connect outward.**
   - A runtime doesn't serve browsers. It opens an outbound connection to the platform and takes runs, like a CI runner or a Temporal worker.
   - The managed runtime and a team's self-hosted runtime are the same binary.
   - A team can run workers inside a private network that admits no inbound traffic, with no ingress, no DNS and no CORS.
3. **Apps vouch for people, and the platform issues sessions. Agents never touch credentials.**
   - The host app's server tells the platform who the person is, once, and gets a short-lived session for the client (the Stripe `client_secret` pattern).
   - Downstream, a credential broker injects the right credential at the moment of the outbound call.
   - Identifiers are tokenized before the model sees them.
4. **Isolated by default.**
   - The chat runs in a frame that the host page's scripts can't read. Analytics, session replay and a compromised dependency on the host page never see a member's conversation.
   - Running inline in the host page is an explicit opt-in for trusted first-party hosts.
5. **Everything is a typed, versioned release.**
   - An experience is code: agent, tools, data contract, policy, UI. It compiles into a typed SDK for the host.
   - It deploys to preview environments, promotes through canaries, and can be replayed against any production conversation before it ships.

---

## 1. Who it serves

| Persona | The job | What "exceptional" means to them |
|---|---|---|
| **Host app team** (owns a website or app) | Put an assistant in their product | Ten lines of code. No security review surprises. It looks native. It never breaks their page. |
| **Agent team** (owns an agent) | Get their agent in front of people safely | Typed inputs, no credential plumbing, real traffic in a preview the same day, regression gates before release |
| **End user** (member, colleague, partner user) | Get something done | Instant open, streaming that never loses its place, history on every device, a human when needed, nothing creepy |
| **Human agent** (contact center, pharmacist) | Take over or assist | Full conversation context, AI-suggested replies, a clean handback |
| **Security and compliance** | Prove nothing leaks | One policy, one audit trail, no raw credentials or identifiers anywhere they don't belong, deletion that actually deletes |
| **Platform operators** | Run it for many tenants | Isolation between tenants, quotas, SLOs per experience, instant rollback |

## 2. Requirements

**Functional**

- F1. Deliver one experience to the web (isolated and inline), native iOS and Android, collaboration channels, voice, and server-side callers, from one definition.
- F2. Agents from any framework, called over AG-UI. Platform-provided tools (MCP, OpenAPI), client tools the host page implements, subagent delegation, generative UI, human approval.
- F3. A conversation survives reloads, network loss, device switches, worker restarts and waits of days for an approval or a human.
- F4. Identity for colleagues, members, partner users and guests, with a guest-to-signed-in upgrade in the middle of a conversation.
- F5. Agents act for the person at downstream APIs without holding that person's long-lived credential.
- F6. A live human can join, take over and hand back.
- F7. Teams can self-host any part of the runtime, from a worker up to the whole stack, with the same behaviour.

**Non-functional**

- N1. The platform adds ≤ 100 ms p95 to an agent's time to first token.
- N2. Opening the chat feels instant: the panel is interactive on first click because it was prepared in advance.
- N3. Data classes (public, internal, confidential, PHI) are enforced on every field, in transit, at rest and in logs.
- N4. Tenant isolation, per-region data residency, crypto-shredding for retention and deletion.
- N5. WCAG 2.2 AA on every surface. Localization and right-to-left scripts from day one.
- N6. Protocol and SDK stability: semver, and a published compatibility window for skew between clients, workers and the platform.

---

## 3. Object model

```
Org ─┬─ App                      a host property (website, mobile app, Teams tenant); holds keys and origins
     ├─ Agent                    an AG-UI endpoint, or in-worker agent code, with its own workload identity
     ├─ Connector                a downstream API or MCP server, plus how credentials for it are obtained
     └─ Experience               "the refill assistant": the unit teams build and ship
          ├─ Release (immutable)  agent version + tools + contract + policy + UI + prompts, content-addressed
          ├─ Environment          dev · preview/<branch> · staging · prod; each points at a release
          └─ Placement            Experience × App × Surface kind: where it may appear
Session                          one person, one surface, minted by an App, bounded in time
Conversation                     a durable event log; owned by a subject, viewable from many sessions
  └─ Run                         one agent turn (and its tool loop), written by one worker under a lease
Worker                           a runtime process attached to a worker pool; managed or self-hosted
Policy                           Cedar policies, versioned inside a release
Grant                            a credential handle a session carries (deposited, federated or a user connection)
```

The design rests on two separations:

- **Experience versus App.** One experience appears in many apps, and one app hosts many experiences. A placement joins them and holds the per-app settings: origins, theme, and which surfaces.
- **Session versus Conversation.** A session is a client's authenticated presence. A conversation is the durable thing. One conversation outlives many sessions: the phone, then the laptop, then a Teams message.

---

## 4. Architecture

```
                         ┌──────────────────────────── CONTROL PLANE (global, managed or sovereign) ───────────────────────────┐
                         │ Registry (orgs, apps, experiences, releases, environments) · Identity config · Policy store          │
                         │ Key management (KMS refs) · Usage & quotas · Console & CLI API · Eval service · Release orchestrator │
                         └──────────────▲──────────────────────────────── config, keys, policy bundles ────────────▲────────────┘
                                        │                                                                            │
 ┌──────────── CLIENTS ─────────────┐   │   ┌────────────────────── DATA PLANE CELL (per region; managed or team-hosted) ──────────────┐
 │ Frame surface (web, isolated)    │   │   │                                                                                           │
 │ Inline surface (web, trusted)    │──────►│  Conversation Gateway ── sessions, sync protocol (SSE/WS), commands, snapshots, fan-out   │
 │ Native SDKs (iOS, Android)       │ sync  │        │                                                                                  │
 │ Channel adapters (Teams, SMS)    │       │  Conversation Store ── per-conversation event streams, envelope-encrypted, snapshots      │
 │ Voice adapter                    │       │        │                                                                                  │
 │ Server API                       │       │  Run Scheduler ── leases, queues per pool, durable waits, retries                         │
 └──────────────────────────────────┘       │        │  ▲ outbound worker connections (Run Protocol)                                   │
       ▲                                    │        ▼  │                                                                              │
 App server ── POST /sessions ──────────────►  Policy Decision Point (Cedar, embedded everywhere) · Credential Broker · Token Vault     │
                                            └───────────┬───────────────────────────────────────────────────────────────▲───────────┘
                                                        │ Run Protocol (worker dials out)                               │
                                     ┌──────────────────▼──────────────┐                              ┌─────────────────┴──────────┐
                                     │ Managed worker pool             │                              │ Team worker pool           │
                                     │ (multi-tenant, sandboxed)       │                              │ (team's network, same binary)│
                                     │ CopilotKit agent adapters,      │                              │ private APIs reachable;    │
                                     │ tool loop, guardrails           │                              │ no inbound exposure        │
                                     └──────────────┬──────────────────┘                              └─────────────┬──────────────┘
                                                    │ AG-UI · MCP · egress via Credential Broker                     │
                                                    ▼                                                                ▼
                                           Agents (any framework) · MCP servers · Connectors (team and third-party APIs)
```

### 4.1 Components

| Component | Responsibility | Holds state? |
|---|---|---|
| **Conversation Gateway** | The only thing clients talk to: session verification, the sync protocol, commands, snapshots, rate limits, presence | No (stateless; scales horizontally) |
| **Conversation Store** | One ordered event stream per conversation, with snapshots for fast load. Envelope encryption with a data key per conversation, wrapped by the tenant's KMS key. | Yes |
| **Run Scheduler** | Turns a "user sent a message" command into a run. Leases it to a worker in the right pool, tracks heartbeats, parks runs that wait, resumes them on any worker. | Yes (small) |
| **Worker** | Executes a run: assembles input, applies policy and tokenization, calls the agent over AG-UI or runs in-process agent code, runs the platform tool loop, applies output guardrails, appends events | No (checkpoints go to the store) |
| **Policy Decision Point** | Cedar evaluation, embedded as a library in the gateway, scheduler, worker and broker, so decisions are local and fast. Every decision is loggable. | No |
| **Credential Broker** | Obtains and injects credentials for outbound calls: token exchange, deposited grants, user connections. The only component that ever handles a downstream credential. | Token Vault |
| **Token Vault** | Encrypted storage for grants, connection refresh tokens and the identifier token map | Yes |
| **Control Plane** | The source of truth for configuration. Publishes signed config and policy bundles to cells. Never on the hot path. | Yes |

### 4.2 Why a log, a gateway and workers, and not "the client calls the runtime"

| Concern | Client → runtime (the usual design) | Client → gateway → log ← worker |
|---|---|---|
| Reload or network drop mid-stream | Lost, or needs sticky sessions | Reconnect with a cursor; the log replays |
| Same conversation on two devices | Not possible | Both subscribe |
| A human joins | A separate system | Another participant on the same log |
| An approval that waits two days | The connection or the pod must stay alive | The run parks; any worker resumes it |
| Self-hosting the runtime | Expose it to the internet: ingress, TLS, CORS, auth | The worker dials out; nothing is exposed |
| Audit, replay, evals | Rebuilt from logs, if at all | The log is the record |
| Scaling | Long-lived HTTP streams pin runtime pods | The gateway fans out; workers only do compute |
| Cost | — | One extra in-region hop, about 5-20 ms, and a store to run |

### 4.3 Where CopilotKit fits

CopilotKit is used where it's strongest, and the platform owns what a multi-tenant product must own.

| Concern | Owner |
|---|---|
| Chat UI components, hooks, generative UI rendering, human-in-the-loop UI | **CopilotKit** (inside our surfaces) |
| Calling AG-UI agents, agent framework adapters, AG-UI middleware | **CopilotKit and AG-UI SDKs** (inside the worker) |
| Transport, persistence, sessions, identity, policy, credentials, tenancy | **The platform** |

Two adapters wire CopilotKit in:

- **Client side:** CopilotKit's core talks to the Conversation Gateway through a custom agent/transport implementation. CopilotKit sees an agent whose events arrive from our sync stream.
- **Worker side:** CopilotKit's runtime is embedded as a library, with our store behind its runner abstraction, so threads and run state live in the log.

Hosts never import CopilotKit directly. Our SDKs pin it, so a CopilotKit release is an internal upgrade.

---

## 5. The conversation log and the sync protocol

### 5.1 Events

Every entry has an envelope, and the payload is an AG-UI event or a platform event:

```jsonc
{
  "seq": 1842,                       // monotonic per conversation; the cursor
  "at": "2026-12-18T15:04:05.123Z",
  "run": "run_7Hq…",                 // absent for non-run events
  "actor": { "kind": "agent", "id": "agt_refill" },   // user | agent | worker | human | system
  "type": "TEXT_MESSAGE_CONTENT",    // AG-UI event type, or a platform type below
  "data": { "messageId": "m_…", "delta": "Your refill for ⟦RX:3k9⟧ is ready" },
  "class": "phi"                     // highest data class in the payload; drives redaction and retention
}
```

Platform event types:

- `participant.joined` / `participant.left` (a device, a human agent);
- `run.queued` / `run.parked` / `run.resumed`;
- `policy.decision` (only in debug-visible streams);
- `handoff.*`;
- `session.upgraded`;
- `conversation.redacted`.

### 5.2 Protocol

The client side is deliberately boring HTTP. It works through corporate proxies and in every runtime.

| Operation | Shape |
|---|---|
| Open or create | `POST /v1/conversations` `{experience, placement}` → `{id}`. Or resume the most recent: `GET /v1/conversations?latest=1`. |
| Snapshot | `GET /v1/conversations/{id}` → compacted messages, agent state, open interrupts, cursor. Fast first paint. |
| Tail | `GET /v1/conversations/{id}/events?after=<seq>`: SSE, with `Last-Event-ID` = seq. WebSocket is an option on the same semantics. |
| Command | `POST /v1/conversations/{id}/commands` `{ id: <idempotency key>, type, … }` |

Command types:

- `message.send`
- `tool.result` (for a client tool)
- `interrupt.resolve` (approvals, forms)
- `run.cancel`
- `context.put` / `context.delete`
- `state.patch`
- `handoff.request`

**Ordering and concurrency.** The run lease makes one writer per conversation at a time. Commands are serialized per conversation, and a `message.send` during a run is queued, or interrupts it, by experience policy. Idempotency keys make retries safe. A client never has to decide whether a POST "went through".

**Client tools across devices.** When a run calls a client tool, the event names the surface that started the run (`surfaceId`). Only that surface executes it and posts `tool.result`. Other subscribed devices see "working on your other device". If the originating surface disappears, a deadline converts the call into a recoverable tool error the agent can explain.

### 5.3 Storage

- **Hot tier:** an ordered, partitioned log, one stream per conversation (Postgres partitioned tables or a log store, behind one interface).
- **Snapshots:** every N events and at run end, so a 500-message conversation opens from one read.
- **Cold tier:** compacted archives in object storage.
- **Encryption:**
  - each conversation has its own data key, wrapped by the tenant's KMS key (BYOK in hybrid deployments);
  - deleting the data key deletes the conversation everywhere, archives and backups included (crypto-shredding);
  - retention is a policy that schedules key deletion.

---

## 6. Runs and workers

### 6.1 The Run Protocol (worker ⇄ data plane)

A worker opens one multiplexed outbound connection (HTTP/2 or WebSocket) and authenticates with its workload identity (mTLS/SPIFFE or a signed workload JWT).

```
worker → hello        { pools: ["org-cvs/refill-prod"], capacity: 32, version: "3.4.1", features: [...] }
sched  → offer        { runId, conversationId, releaseId, cursor, inputRef, grants: [handles], deadline }
worker → accept       { runId }
worker → append       { runId, events: [...] }            // batched; the store assigns seq
worker → heartbeat    { runId, progress }
worker → park         { runId, reason: "awaiting_tool" | "awaiting_approval" | "awaiting_human", checkpoint }
sched  → resume       { runId, cursor, resolution }       // offered to ANY worker in the pool
worker → complete     { runId, usage } | fail { runId, code, retryable }
```

- **Leases.** A lost heartbeat lets the lease expire. The scheduler retries if the release marks the agent idempotent at that step, and otherwise appends a recoverable `RUN_ERROR` that the UI shows as "something interrupted this answer: retry?".
- **Parking.** A run waiting on a person holds no connection, pod or memory. That is what lets an approval wait for days and a deploy roll workers mid-conversation.
- **The checkpoint is mostly the log.** AG-UI agents take full input per run (messages, state, `resume[]`), so resuming means building a new `RunAgentInput` from the log plus the resolution. In-process agents that need more add opaque checkpoint blobs to the store.

### 6.2 Inside a worker: the run pipeline

```
assemble input (from snapshot + tail; release config; session context)
  → policy: may this subject run this release now? (Cedar)
  → data: drop fields above the session's class ceiling; tokenize identifiers (§9.3)
  → agent call (AG-UI client via CopilotKit adapters, or in-process agent)
      ↺ tool loop: platform tools (MCP/OpenAPI via the Credential Broker), subagents, generative UI
        each tool call: policy check (args, subject, approval needed?) → maybe park for approval
  → output guardrails (PHI leakage, prompt-injection echoes, external image URLs)
  → append events
```

Stages are a published, typed middleware interface. Platform stages are always on and can't be reordered. Team stages are allowed only in team-hosted workers, and only between `data` and `agent call`.

### 6.3 Pools, isolation and scaling

- **Pools.** A release names a worker pool. Managed pools are multi-tenant, with sandboxed execution for in-process agent code (gVisor or Firecracker class). Team pools are whatever the team runs.
- **Autoscaling** is on queued and active runs per pool. The gateway's streams don't count, which is the point of separating them.
- **Placement constraints** on a pool: region, data class allowed (a PHI-cleared pool), egress allowlist.

---

## 7. Identity and trust

### 7.1 Principals

| Principal | Identified by | Example |
|---|---|---|
| End user | A pseudonymous subject, namespaced by the app that vouched: `sub = H(tenantKey, appId, appSubject)` | a Caremark member |
| App | Registered keys (`private_key_jwt`) or mTLS; a public publishable key for guest sessions | caremark.com's server |
| Agent | Workload identity, issued by the platform or federated | the refill agent |
| Worker | Workload identity, bound to a pool | a team's self-hosted worker |
| Human agent | The organization's workforce IdP | a pharmacist in the console |

### 7.2 Minting a session (three ways, one result)

**1. App-vouched (the default; works for every identity provider in the world).**

```http
POST /v1/sessions
Authorization: Bearer <client assertion signed with the app's registered key>   # RFC 7523 private_key_jwt

{ "experience": "exp_refill", "environment": "prod",
  "subject":   { "id": "member-8812", "attributes": { "eligible": true, "plan": "PBM-A" } },
  "surface":   { "kind": "web", "origin": "https://www.caremark.com", "jkt": "<page's DPoP key thumbprint>" },
  "grants":    [ { "connector": "member-api", "token": "<token the app already holds, aud=member-api>" } ],
  "locale": "en-US", "maxAge": "4h" }

→ { "clientSecret": "cs_…", "session": "ses_…", "expiresAt": "…", "dataPlane": "https://us-east.chat.example" }
```

- **The subject is the app's own id.** It is namespaced, so an app can only ever speak for its own users. That is the property that makes "trust the app" safe at scale.
- **`attributes`** feed policy, such as entitlement. They are asserted by a party the platform authenticated, and recorded.
- **`grants`** are deposited credentials (§7.5). They go into the vault and never come back out to a client.

**2. Federated.** For apps with no server, such as single-page apps and internal tools.

- The app registers its identity provider's trust once (issuer, audience, subject claim).
- The client posts the IdP token to `POST /v1/sessions:exchange` (RFC 8693) and gets the same session.
- The IdP token is used once and never again.

**3. Guest.**

- `POST /v1/sessions:guest` with the app's publishable key, origin-bound and rate-limited, plus a bot challenge.
- Guests get the experience's guest policy: no grants, the `public` data class, and a short history.

**The client secret.**

- Sender-constrained by DPoP: the key is a non-extractable WebCrypto key or a Secure Enclave or Keystore key.
- Ten minutes long, with the audience set to the data plane.
- Refreshed with a DPoP-bound refresh call, up to the session's `maxAge`, without returning to the app.
- The app can revoke a session, or every session of a subject, at any time.

**Upgrade in the middle of a conversation.**

1. A guest asks something that needs sign-in. The agent renders a `sign_in` component.
2. The host signs the person in and mints an authenticated session with `claim: <guest session>`.
3. The guest's conversation moves to the authenticated subject and continues. No "please start over".

### 7.3 Device continuity

Conversations belong to the subject. Any session for the same subject, through the same app or another app the org has explicitly linked, can open them.

- Linking across apps is **off by default**. A person on caremark.com and the same person in the CVS app are two subjects unless the org enables linking and both apps vouch with a shared, verified identifier.

### 7.4 What tokens exist

| Token | Audience | Held by | Lifetime | Seen by the model |
|---|---|---|---|---|
| App client assertion | `/v1/sessions` | the app server | 1 min | never |
| Client secret (DPoP-bound) | the data plane | a client | 10 min | never |
| Worker workload token | the Run Protocol | a worker | minutes | never |
| Agent call token | one agent | sent by a worker to that agent | 5 min, one run | never |
| Downstream token | one connector | the Credential Broker; never an agent unless the agent is the API's caller (§7.5) | minutes | never |
| Deposited grant / connection refresh token | one connector | the Token Vault, encrypted | the session's / until revoked | never |

### 7.5 Acting as the person downstream: the Credential Broker

**The rule: agent code doesn't handle credentials.** There are two ways to call out.

1. **Brokered tools (preferred).**
   - Tools bound to a Connector (OpenAPI, MCP, GraphQL) are executed by the worker's tool loop through the broker.
   - The broker picks the credential source, obtains a token for that one connector, injects it, and detokenizes identifiers in the request (§9.3).
   - The agent asked for `get_refill_status(rx: ⟦RX:3k9⟧)`. It never saw a token or a raw Rx number.
2. **Agent-held, audience-bound (for agents that call their own APIs in code).**
   - The agent receives an **agent call token**: `aud` is the agent, `sub` is the pseudonymous user, `act` is the worker.
   - The agent exchanges it at the broker's token endpoint (RFC 8693) for a downstream token for one connector, minutes long.
   - It's a narrower blast radius than any token in today's typical systems, but it's still a credential in agent memory, so policy can forbid this mode per connector.

**Where downstream tokens come from**, configured per connector:

| Source | When | How |
|---|---|---|
| **Deposited grant** | The app already has a token for its API (the member case) | Passed at session mint, held in the vault, refreshed by the app through a webhook when it expires |
| **Federation exchange** | The connector's IdP trusts the platform as an assertion issuer | RFC 8693 or OBO, RFC 7523 jwt-bearer, or ID-JAG for cross-domain |
| **User connection** | A third-party service needs the person's consent (calendar, email) | The agent renders a `connect` component; OAuth runs in a popup; the vault keeps the refresh token per subject |
| **Service identity** | No person is involved | The agent's or worker's own workload identity |

---

## 8. Policy

One language, one engine, evaluated at every decision point, versioned inside the release. **Cedar** is the recommendation: it is analyzable (you can prove a policy never permits X), fast, embeddable in every component's language, and readable by security reviewers.

```cedar
// Who may start a conversation with this experience
permit (principal is User, action == Action::"conversation.start", resource is Experience)
when { resource.id == "exp_refill" && principal.app in resource.placements
       && principal.attributes.eligible == true };

// A write tool needs the person's explicit confirmation in this turn
forbid (principal, action == Action::"tool.call", resource == Tool::"refill.submit")
unless { context.confirmation == "user_confirmed" };

// PHI never goes to a pool that isn't cleared for it
forbid (principal, action == Action::"run.place", resource is WorkerPool)
when { context.dataClass == "phi" && !resource.phiCleared };

// Guests get chat only
forbid (principal is Guest, action == Action::"tool.call", resource)
unless { resource.classification == "public" };
```

| Enforcement point | Decides |
|---|---|
| Session mint | Entitlement, data class ceiling, which grants are allowed |
| Gateway command | Rate, abuse, command type for this subject and surface |
| Run placement | Pool eligibility (region, data class) |
| Worker tool loop | Each tool call: subject, arguments (Cedar context), approval needed |
| Broker egress | Connector allowed for this subject, agent, release and purpose |
| Output | Guardrail outcomes, such as blocking a response that would reveal a raw identifier |

**Explainability.** Every deny carries `{policyId, reason}`. In debug-visible sessions (§11.5) it appears in the inspector as "tool `refill.submit` blocked by `confirm-writes`: no confirmation this turn". Security can run policy analysis in CI: "can any principal ever call `refill.submit` without confirmation?"

---

## 9. Data governance

### 9.1 Classes on the schema, not in prose

Every field in an experience's contract carries a class:

```ts
context: {
  selection: z.object({ rxIds: z.array(rxId) }).meta({ class: "phi" }),
  page:      z.object({ route: z.string() }).meta({ class: "internal" }),
}
```

The class travels with the value into the event envelope (§5.1). Every component acts on it.

### 9.2 Who can read what

| Party | Isolated frame surface | Inline surface | Notes |
|---|---|---|---|
| The host page's scripts (analytics, session replay, a compromised dependency) | **Nothing** | Everything the chat shows | The reason isolation is the default |
| The model provider | Tokenized content only | Tokenized content only | §9.3 |
| The agent team | What their agent receives (tokenized), plus their own API's responses | same | |
| Platform operators | Ciphertext. Plaintext only through audited break-glass with the tenant's KMS grant. | same | |
| Logs and traces | Classes and sizes for `confidential` and `phi`, never values | same | |
| Evals and replay | Tokenized logs. Detokenization is never available to the eval service. | same | |

### 9.3 Tokenizing identifiers

PHI identifiers are the most dangerous thing to leak into a model, prompts, logs and third-party processors, and the most useless thing for a model to see.

- **Declaration.** Connectors and contracts declare identifier types: member id, Rx number, date of birth, phone.
- **Model input.** Before the model, the worker replaces each value with a stable per-conversation token, `⟦RX:3k9⟧`. The mapping lives in the vault, keyed by conversation.
- **Egress.** The broker detokenizes arguments on the way out, and tokenizes declared fields in responses on the way back.
- **Display.** The client's renderer resolves tokens for display through a gateway call authorized by the session. The person sees their Rx number. The log, the model and the traces never hold it.
- **Free text.** A recognizer (pattern plus model-based) catches identifiers the user types, and tokenizes them before they're stored.

### 9.4 Residency, retention, deletion

- **Residency.** A cell lives in one region, and a placement pins an experience's conversations to a cell.
- **Retention** is policy per experience and class, carried out by scheduled key deletion.
- **Deletion by subject:** delete the subject's conversation keys and vault entries. Done, including backups.
- **Legal hold** suspends key deletion for named subjects.

---

## 10. Surfaces

### 10.1 The SDK family

| Package | Surface | Runs in | For |
|---|---|---|---|
| `@chat/embed` | **Frame (default)** | A frame on the platform's embed origin; a launcher in the host page | Any web host, first or third party |
| `@chat/inline` | Inline | The host page (web component and React) | Trusted first-party hosts that need custom renderers in their own DOM |
| `@chat/react`, `@chat/angular`, `@chat/vue` | Thin bindings | Either | Idiomatic wrappers over embed and inline |
| `@chat/headless` | None | Anywhere JavaScript runs | Teams building their own UI; servers; tests |
| `ChatKit` (Swift), `chat-android` (Kotlin) | Native | The app | Native UI and native generative-UI renderers |
| Channel adapters | Teams, Slack, SMS, email | Platform servers | Subscribe to the log, post to the channel; inbound messages become commands |
| Voice adapter | Phone, in-app voice | Platform servers | Realtime speech in and out over the same log |

`@chat/*` is a placeholder scope.

**One host API across embed, inline, native and headless:**

```ts
import { Chat } from "@chat/embed";

const chat = Chat.mount("#assistant", {
  experience: "exp_refill",
  session: () => fetch("/chat/session", { method: "POST" }).then((r) => r.json()), // the app's mint route
  theme: tokens,                        // design tokens (DTCG JSON), applied inside the frame
});

chat.context.put("selection", { rxIds });                  // typed by the generated contract (§11.2)
chat.tools.implement("open_rx_details", ({ rxId }) => ui.openRx(rxId));
chat.on("handoff", (e) => analytics.track("chat_handoff", { state: e.state }));
```

Switching to inline means changing `@chat/embed` to `@chat/inline`. Nothing else changes, except that inline also allows `chat.renderers.component(...)` for components drawn in the host's own DOM.

### 10.2 Making the frame feel native

Isolation by default only works if the frame is indistinguishable from inline. This is where the engineering effort goes.

| Problem | Answer |
|---|---|
| The open feels slow | The loader (≤ 10 KB) prerenders the frame hidden at idle, mints the session in parallel, and fetches the conversation snapshot. A click only reveals it. |
| Sizing and layout | A `ResizeObserver` protocol drives the frame's size. Popup, sidebar, inline-in-flow and full-screen are layouts the loader manages in the host DOM. |
| Theming | Design tokens are passed at init and on change. Fonts load from allowlisted URLs. A visual regression suite renders each layout with sample tokens. |
| Focus and keyboard | The launcher lives in the host DOM. Focus moves into the frame on open and returns to the launcher on close. Escape and the host's shortcuts are relayed. |
| Screen readers | The frame is one landmark with a name. Live regions announce at sentence or message boundaries, not per token. Tested with VoiceOver, NVDA and TalkBack. |
| Host data and tools | Typed RPC over `postMessage` with exact origin checks and a versioned protocol. Host tool handlers run in the host. Only the declared fields cross. |
| Mobile web | "Pop out" opens the conversation full-page on the embed origin, using a one-time handoff code minted for the same session. |
| Browsers blocking cookies in frames | No cookies at all. Auth is the DPoP-bound client secret, so third-party cookie blocking doesn't apply. |
| CSP on strict host pages | Two entries: `script-src` for the loader origin, `frame-src` for the embed origin. Nothing inline. |

### 10.3 Generative UI that works on every surface

- **A semantic component catalog**, versioned, each with a JSON Schema. It is rendered natively by each surface.

  | Group | Components |
  |---|---|
  | Content | card, list, table, chart, citation, media |
  | Input | form, choice, date picker |
  | Flow | confirmation, status timeline, progress, receipt |
  | Session | `sign_in`, `connect` (OAuth consent), handoff banner |
- **Negotiation.** At session start, a surface declares the components and versions it renders. The worker gives the agent that list as context, and downgrades anything unsupported to its **mandatory accessible text fallback**, which every component must define. A Teams surface gets Adaptive Cards. Voice gets spoken summaries and confirmations. The agent writes one response.
- **Custom components.** An app may register its own, on inline and native surfaces only, with a schema in the contract. A frame can't render host DOM, and the contract says so at compile time.
- **Sandboxed open-ended UI** (agent-authored HTML, MCP Apps) runs in a nested sandboxed frame with no network beyond an allowlist. It is off unless the release enables it.

### 10.4 Performance budgets

| Metric | Budget |
|---|---|
| Loader | ≤ 10 KB gzipped, no blocking work at page load |
| Panel interactive on first open (prerendered) | ≤ 100 ms after click |
| Conversation snapshot, 100 messages | ≤ 300 ms p75 |
| Platform overhead on time to first token | ≤ 100 ms p95 |
| Reconnect after a network drop, back in place | ≤ 1 s |
| Frame UI bundle | ≤ 250 KB gzipped for the core, components on demand |

They are enforced in CI (size limits, synthetic journeys) and measured in production (RUM, per experience).

### 10.5 Experience details that compound

- **Notifications.** Because the conversation is durable, a long task or a human reply can reach the person by push notification, and tapping it opens the conversation where it stands.
- **Human handoff.** A human agent joins as a participant. The person sees who they're talking to. The AI keeps drafting suggested replies in the human's console. The human hands back with a summary event.
- **Feedback** on every answer flows into the eval service with the run's full, tokenized context.
- **Trust signals.** An AI disclosure, sources for factual claims, and a visible confirmation step for every action. External images in model output are blocked by default, because rendering them can exfiltrate data.

---

## 11. Developer experience

### 11.1 The experience as code

```ts
// experience.ts — the whole definition of the refill assistant
import { defineExperience, connector, z, classes as c } from "@chat/define";

export default defineExperience({
  id: "exp_refill",
  agent: { endpoint: "https://refill-agent.internal/agui", identity: "agt_refill" },   // or { code: "./agent" } in-worker
  pool: "org-cvs/phi-pool",

  context: {
    selection: z.object({ rxIds: z.array(c.rxId()) }).meta({ class: "phi", required: true }),
    page:      z.object({ route: z.string() }).meta({ class: "internal" }),
  },

  clientTools: {
    open_rx_details: { args: z.object({ rxId: c.rxId() }), surfaces: ["embed", "inline", "native"] },
  },

  tools: [
    connector("member-api", { openapi: "./member-api.yaml", credentials: "deposited", write: ["submitRefill"] }),
    connector("formulary", { mcp: "https://formulary.internal/mcp", credentials: "federated" }),
  ],

  ui: { components: ["card", "list", "confirmation", "status_timeline"], greeting: "copy/greeting.md" },
  policy: "./policy/*.cedar",
  data: { retention: { phi: "30d", default: "90d" }, region: "us-east" },
  placements: [{ app: "app_caremark_web", surfaces: ["embed"] }, { app: "app_cvs_ios", surfaces: ["native"] }],
});
```

- **Validated at build.** Schemas, policy (Cedar validation against the schema), connector specs, and which client tools are possible on which surfaces.
- **Compiled into an immutable release**, addressed by its content hash.

### 11.2 Generated, typed host SDKs

`chat gen` produces a typed binding per placement:

- TypeScript for web hosts;
- Swift and Kotlin for apps;
- a JSON Schema for anything else.

```ts
import { refill } from "./generated/chat";       // types from experience.ts
const chat = refill.mount("#assistant", { session });
chat.context.put("selection", { rxIds: ["1"] }); // ✔ typed
chat.context.put("selection", { rx: "1" });      // ✘ compile error
// ✘ compile error: client tool "open_rx_details" declared for "embed" has no implementation
```

**Contract tests in both directions, Pact-style:**

- the host's CI proves it supplies every required context field and implements every client tool;
- the agent's CI proves it accepts the contract.

A breaking change in either fails the other's pipeline before production.

### 11.3 The CLI and the local loop

| Command | Does |
|---|---|
| `npm create chat@latest` | Scaffolds an experience, plus host integration for Next.js, Angular, plain HTML, iOS or Android |
| `chat dev` | Runs a **complete local data plane in one binary**: the gateway, a SQLite store and a worker. Same code as production, with a local console and inspector. It serves a harness page with the surface, context and tool editors, and **personas**. |
| `chat dev --attach staging` | Runs only a local worker attached to the staging data plane. Debug an agent against real surfaces with breakpoints; nothing to expose. |
| `chat test` | Scripted conversations against recorded agent fixtures; contract tests; policy tests |
| `chat eval` | Runs the experience's eval suites against a release candidate |
| `chat deploy --preview` | Builds a release and creates `preview/<branch>`, with a URL, a QR code for phones, a persona picker and threaded comments |
| `chat promote staging prod --canary 5%` | Canary by session share, with automatic rollback on SLO or eval regression |
| `chat replay <conversation> --release <candidate>` | Replays a production conversation (tokenized) against a new release and diffs the outcomes |

**Personas** are synthetic subjects with synthetic data behind mock connectors: "member with three active prescriptions, one needing prior auth". Every non-production environment has them. Nobody needs a real account or real PHI to build, test or demo.

### 11.4 The inspector

Available in `chat dev`, in previews, and in production for an authorized developer's own debug session.

- An event timeline per run, with state diffs.
- Tool calls with tokenized arguments and timings.
- A waterfall: gateway → scheduler → worker → agent → model → connector.
- **Policy decisions with reasons.**
- **Contract diagnostics:** "agent expected `selection`: not sent", "client tool `print_card` not implemented on this surface".
- Token and cost per run.
- "Copy as test": turns this conversation into a `chat test` fixture.

### 11.5 Debug visibility in production

A developer can open the inspector against their **own** session in production: their persona or their own employee account, never a member's. The session carries a `debug` capability that only an org role grants. A member's conversation is never debuggable live. It is reachable only as a tokenized log through audited access.

---

## 12. Operating it

- **Releases and environments.**
  - Promotion is a pointer move, so rollback is instant.
  - Canaries split by session.
  - A promotion gate is any combination of: evals pass, replayed conversations don't regress, SLOs hold during the canary, and a human approves.
- **Observability.**
  - OpenTelemetry with the GenAI semantic conventions.
  - One trace per run, linked to the conversation and the session.
  - Per-experience dashboards: conversations, completion rate, handoff rate, time to first token, tool errors, policy denials, cost.
- **SLOs per experience.** Availability of the gateway, platform-added latency, run success rate. Error budgets drive canary decisions.
- **Multi-tenancy.**
  - Cells per region. Tenant quotas on runs, tokens and storage.
  - Noisy-neighbour protection at the scheduler (fair queuing per tenant).
  - Guest abuse controls at the gateway.
- **Cost controls.** Budgets per experience with alerts and hard stops, a cost per conversation, and model-tier routing as a policy option.
- **Ops console for humans.** A handoff queue, live takeover, conversation search by subject (audited), and redaction requests.

---

## 13. Self-hosting as a first-class product

### 13.1 Four ways to run it

| Tier | Platform runs | Team runs | Conversation data lives | For |
|---|---|---|---|---|
| **Managed** | everything | nothing | platform cell | Most teams |
| **Bring your own worker** | control plane, gateway, store, broker | **workers** (their agent code, their network) | platform cell | Agents that need private-network APIs, special hardware, or a team's own CopilotKit runtime customizations. No inbound exposure. |
| **Hybrid data plane** | control plane | **a whole data plane cell**: gateway, store, scheduler, broker, workers (Helm chart) | **the team's infrastructure and keys** | Data-residency or PHI-isolation mandates. The control plane sees only config and metrics. |
| **Sovereign** | nothing | everything, control plane included | team's | Air-gapped or regulated environments |

All four use the same binaries, protocols, policy engine and conformance suite. A team can move from Managed to Hybrid without changing host or agent code. Only the session's `dataPlane` URL changes.

### 13.2 What is open

- **Published as open specifications:** the Sync Protocol, the Run Protocol, the experience contract schema and the generative UI catalog.
- **Open source:** the worker, `chat dev`, the SDKs and the conformance suite. That's what drives adoption across teams.
- **Licensed, or managed only:** the control plane and the operational tooling.

### 13.3 Conformance and compatibility

- `chat conformance --target <data plane | worker>` runs the same suite the managed service runs in CI:
  - protocol semantics;
  - policy enforcement points;
  - no credential in run input;
  - tokenization on egress;
  - crypto-shredding;
  - the guardrail stages present and unreordered.
- A hybrid cell or a worker pool must pass it to receive production traffic.
- **Version skew:** workers and cells may be up to N-2 minor versions behind the control plane. Clients negotiate the protocol version at session start.

---

## 14. Alternatives considered and rejected

| Alternative | Rejected because |
|---|---|
| Clients call the runtime directly; the runtime keeps threads | No multi-device, fragile resume, self-hosting needs inbound exposure, and long waits pin pods (§4.2) |
| The browser presents the IdP's token on every request | It works only for providers the platform trusts, puts a broad token on every request, and leaves members, partners and guests with no path. App vouching works for everyone. |
| Inline web component as the default | Every script on the host page can read the conversation. In healthcare, session replay tools alone make this unacceptable. |
| Pass the user's token to the agent | Token passthrough. Every hop becomes as powerful as the user's session, and logs and memory hold it. |
| Masking PHI in the agent, by convention | One team forgets. Tokenization in the worker and broker is structural. |
| A custom policy DSL, or policy in code | Unreviewable by security and unanalyzable. Cedar is both. |
| Each team runs its own runtime as a server, and the platform is a proxy in front | Rebuilds identity, policy, persistence and tenancy per team, and they drift. Workers give teams control of compute without fragmenting the product. |
| Build our own chat UI from scratch | CopilotKit's UI and agent adapters are good, and they keep improving. Own the platform seams, not the widgets. |

## 15. Risks and hard problems

| Risk | Why it's hard | Mitigation |
|---|---|---|
| **Frame UX parity** | Theming, focus, sizing and accessibility across a frame boundary are where most embedded widgets feel cheap | Budget real engineering for it: a visual and accessibility regression suite per layout, and a design-system partnership. Stripe and Plaid prove it can be excellent. |
| **CopilotKit coupling** | Using CopilotKit's client against our gateway, and its runtime inside workers, relies on its transport and runner extension points staying usable | Pin versions inside SDKs. Contribute the adapters upstream. Keep the platform's protocols independent of CopilotKit, so we could swap the UI kit. |
| **Log store at scale** | Many small ordered streams, low-latency tail, cheap long retention | One interface with two backends (partitioned Postgres to start, a log store later), snapshots, and tiering to object storage |
| **Tokenization recall** | A free-text identifier the recognizer misses reaches the model | Defence in depth: declared fields (exact), recognizers (probabilistic), output guardrails, and an eval suite of adversarial identifiers |
| **Deposited grants expire mid-conversation** | The app's token has its own lifetime | A refresh webhook to the app, and a clean "please sign in again" component when it fails |
| **Durable runs with non-idempotent agents** | Retrying a half-finished turn could repeat a side effect | Writes go through brokered tools with idempotency keys. A non-idempotent step is marked, and fails rather than retries. |
| **Adoption cost of "experience as code"** | Some teams want a console, not a repository | The console edits the same definition and exports it. Code is the source of truth only when the team chooses it. |
| **One more hop** | Gateway → worker adds latency | It is in-region on one multiplexed connection. The 100 ms platform budget is measured, not assumed. |

## 16. Build order

| Stage | Ships | Proves |
|---|---|---|
| **1. Foundation** | Control plane basics; one managed cell with gateway, store, scheduler and managed workers; app-vouched sessions; the frame surface and headless core; remote AG-UI agents; contract v1 with codegen; `chat dev` single binary; inspector | The log model, the 100 ms budget, a frame that feels native |
| **2. Trust** | Cedar everywhere; the Credential Broker with deposited grants and federation; DPoP; guest sessions and the upgrade; tokenization for declared fields; crypto-shredding | A member-facing experience can pass security review |
| **3. Reach** | Bring your own worker; native SDKs with the generative UI catalog; inline surface; React, Angular and Vue bindings; push notifications | The same experience on web, iOS and Android, with an agent in a private network |
| **4. Quality loop** | Releases, previews, canaries, evals, replay gates, contract tests, personas | Teams ship weekly without regressions |
| **5. Everywhere** | The hybrid data plane; Teams and SMS adapters; voice; human handoff console; user connections | Regulated tenants, channels, the contact center |
| **6. Sovereign** | Self-hosted control plane; conformance certification | Air-gapped deployments |

The order puts the two hardest bets first: the log and worker model, and the isolated frame. If either fails, the rest of the design should change before anything is built on it.

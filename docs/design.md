# A conversation platform, designed from the ground up

- **Status:** Clean-slate proposal, 2026-12-18. It deliberately ignores what exists today.
- **Premise:** a product that lets any team put an AI assistant, built on CopilotKit and AG-UI, in front of any person, on any surface. The runtime can be hosted by the platform or by the team. Either way the protocols, the policy enforcement, the data handling and what the person sees are identical. Only two things differ: who operates the machines, and where the data is stored.
- **Scope:** architecture, protocols, identity, data governance, surfaces, developer experience, operations and the self-hosting model.
- **Out of scope:** how to build an agent, and which models to use. To this platform an agent is one of two things: a remote HTTP endpoint that speaks AG-UI, or agent code that a worker loads in-process through AG-UI's `AbstractAgent` interface.

---

## Terms and conventions

### Conventions

- **"Must" and "never"** state requirements of the design. **"Should"** and **"by default"** mark a default that an org or a release can change.
- **Numbers are proposed defaults.** Every lifetime, timeout, budget and size in this document is a starting value, stated so that the design is concrete. Each is configurable per org or per release unless the text says it is fixed.
- **Formats.** Durations in APIs are ISO 8601 (`PT10M`, `P3D`). Timestamps are RFC 3339, in UTC, with milliseconds. Payloads are JSON.
- **Placeholder names.** `@chat/*`, the `chat` CLI, `ChatKit`, `chat-android` and the `*.chat.example` hosts stand for names not yet chosen.
- **Examples** use a pharmacy refill assistant ("the refill assistant") placed on caremark.com and in the CVS iOS app. Example ids are readable (`exp_refill`). Real ids are the prefix followed by a random string.

### Glossary

| Term | Meaning in this document |
|---|---|
| **Platform** | The product described here: one control plane and one or more data plane cells. |
| **Org** | A customer of the platform, and the unit of tenancy: keys, quotas, policy and billing are per org. "Tenant" means the same thing; this document says org. |
| **Control plane** | The service that holds configuration (orgs, apps, connectors, experiences, releases, policies) and publishes it to cells. It holds no conversation data. |
| **Cell** | A data plane deployment in one region: gateway, store, scheduler, broker, vault, and optionally managed worker pools. Every conversation lives in exactly one cell. |
| **App** | A host property registered with the platform: a website, a mobile app, a Teams tenant. It holds the keys its server uses to vouch for people, its publishable key and its allowed origins. |
| **Host** | The page or app process in which a surface is shown, and the team that owns it. |
| **Surface kind** | A type of client, from the fixed list in [Surface kinds](#surface-kinds). |
| **Surface instance** | One running client: one browser tab, one app install, one Teams chat. Each session belongs to exactly one surface instance, so a session id also identifies the instance. |
| **Session** | One subject's authenticated presence on one surface instance. It is minted through one app, for one experience and environment, and is bounded in time. |
| **Subject** | Who a session acts for: a person or, for `server` sessions, a service. It is identified by a pseudonymous id, `sub` (§7.1). |
| **Experience** | One assistant, such as the refill assistant. The unit that teams build and ship. |
| **Release** | An immutable, content-addressed build of an experience (§11.1). |
| **Environment** | A named pointer from an experience to a release: `dev`, `preview/<branch>`, `staging` or `prod`. |
| **Placement** | Permission for an experience to appear in one app, on named surface kinds, served from one cell. |
| **Conversation** | A durable, append-only event log. It is owned by one subject and bound to one experience, one environment and one cell. |
| **Event** | One entry in a conversation's log (§5.1). |
| **Run** | One agent turn and its tool loop, from the command that starts it to its terminal state (§6.1). |
| **Agent** | Always the AI agent, never a person. |
| **Human agent** | A person, such as a contact-center representative or a pharmacist, who joins a conversation from the ops console. |
| **Worker** | A runtime process that executes runs. The managed worker and the self-hosted worker are the same binary. |
| **Pool** | A named group of workers that executes the releases assigned to it. The platform operates managed pools; one org operates each team pool. |
| **Connector** | A registered downstream API or MCP server: its operations, its identifier fields, and the rule for how credentials for it are obtained. |
| **Brokered tool** | An operation of a connector, offered to the agent as a tool and executed by the worker's tool loop through the Credential Broker. |
| **Client tool** | A tool the host implements, such as "open this prescription's details page". |
| **UI component** | A generative UI element from the platform's catalog (§10.3), offered to the agent as a tool. |
| **Grant** | A credential held in the vault that a session or a subject can use for one connector (§7.5). |
| **Interrupt** | A point where a run needs a person's input: an approval, a form, a sign-in. It follows AG-UI's interrupt-aware run lifecycle. |
| **Data class** | The sensitivity of a value, from the ordered list in [Data classes](#data-classes). |
| **Persona** | A synthetic subject with synthetic data behind mock connectors, for building and testing without real people's data (§11.3). |

### Surface kinds

| Kind | Client | Where its DPoP key lives |
|---|---|---|
| `embed` | Web, inside a cross-origin frame. The default for the web. | A non-extractable WebCrypto key in the embed origin's IndexedDB |
| `inline` | Web, inside the host page's DOM | A non-extractable WebCrypto key in the host origin's IndexedDB |
| `ios` | A native iOS app | The Secure Enclave |
| `android` | A native Android app | The Android Keystore, hardware-backed where the device supports it |
| `teams`, `slack` | A collaboration channel, through a platform adapter | The adapter's server key |
| `sms`, `email` | A messaging channel, through a platform adapter | The adapter's server key |
| `voice` | Phone or in-app voice, through the voice adapter | The adapter's server key |
| `server` | A backend that calls the platform with no UI | The calling server's key |

### Data classes

Classes are ordered from least to most sensitive. Every value has exactly one class.

| Class | Meaning | Examples |
|---|---|---|
| `public` | May be shown to anyone, guests included | published drug information |
| `internal` | Belongs to the org, and is not about a person | the page route, a feature flag |
| `confidential` | About a person, but not health information | name, email address, plan code |
| `phi` | Protected health information, and identifiers that can be linked to it | member ids, prescription numbers, medications |

### Identifier prefixes

| Prefix | Object | Prefix | Object |
|---|---|---|---|
| `org_` | org | `cnv_` | conversation |
| `app_` | app | `run_` | run |
| `exp_` | experience | `agt_` | agent |
| `rel_` | release | `con_` | connector |
| `ses_` | session | `grt_` | grant |
| `cs_` | client secret | `pk_` | publishable key |

Pools have names, not prefixed ids: `<org slug>/<pool>` for team pools (`org-cvs/refill-prod`) and `managed/<region>/<pool>` for managed pools (`managed/us-east/phi`).

---

## 0. The five bets

Everything below follows from five decisions. If you reject one, the sections that depend on it change, and the rest mostly holds.

1. **The conversation is the product, and it is a log.**
   - Every conversation is one append-only stream of events, encrypted at rest under keys of its own (§5.3).
   - Every surface instance shows a live view of that stream by subscribing to it (§5.2). That includes a browser tab, a phone, a Teams chat and a human agent's console.
   - Three kinds of component write to the stream:
     - the gateway, which appends the person's commands;
     - a worker that holds a run's lease, which appends that run's output;
     - platform services, which append participant, policy and handoff events.
   - Several things all read this one structure, and none of them is a separate feature with its own storage: resuming after a reload, continuing on another device, handing off to a human, audit, replay and evaluation.
2. **Runtimes are workers that connect outward.**
   - A worker never accepts a connection from a browser or any other client. It opens one outbound connection to its cell and takes runs from a queue, the way a CI runner or a Temporal worker does (§6.1).
   - The managed runtime and a team's self-hosted runtime are the same binary, at the same version. They differ only in configuration.
   - A team can run workers in a private network that admits no inbound traffic. A worker needs two kinds of network access: outbound HTTPS on port 443 to its cell, and whatever egress its agents and APIs need. There is no ingress, no public DNS name and no CORS to configure.
3. **Apps vouch for people, and the platform issues sessions. Agents don't handle credentials.**
   - The host app's server already knows who the person is. Once per session, it tells the platform, and receives a client secret to hand to the client. This is the pattern of Stripe's `client_secret` (§7.2).
   - The client secret lasts 10 minutes and is bound to a key that only that client holds. It can be refreshed until the session's `maxAge` runs out: 1 hour by default, 12 hours at most.
   - When a run calls a downstream API, the Credential Broker obtains a credential and injects it at the moment of the call (§7.5). Agent code never receives the person's own credentials. The single exception, a token of at most 5 minutes for one API, is off unless that API's connector enables it.
   - Before any model sees an identifier the experience declares sensitive, such as a member id or a prescription number, the identifier is replaced with a token (§9.3).
4. **Isolated by default.**
   - On the web, the chat runs in a cross-origin frame served from the platform's embed origin. The browser's same-origin policy stops the host page's scripts from reading the frame's DOM, storage or network traffic. So analytics, session replay tools and a compromised dependency on the host page never see the conversation.
   - The host page can observe only three things: the frame's size, the host events it subscribes to, which carry no message content, and the arguments of the client tools it implements (§10.1).
   - Running inline in the host page's DOM is an explicit opt-in, for first-party hosts that the org trusts with the conversation.
5. **Everything is a typed, versioned release.**
   - An experience is code: the agent, tools, data contract, policy and UI (§11.1). Building it produces an immutable release, and a typed SDK for each host.
   - A release deploys to a preview environment and is promoted through a canary. Before it ships, it can be replayed against recorded production conversations, with every side effect stubbed (§11.3).

---

## 1. Who it serves

| Persona | The job | What "exceptional" means to them |
|---|---|---|
| **Host app team** (owns a website or app) | Put an assistant in their product | **Small:** about ten lines of host code and one server route. **No surprises:** nothing for a security review to discover late. **Native:** it takes the host's design tokens, so it looks like part of the product. **Safe:** it can't break the page, because it adds no global CSS or scripts and no long tasks at page load, and its launcher stays hidden if the platform is unreachable. |
| **Agent team** (owns an agent) | Get their agent in front of people safely | Typed inputs. No credential handling. Their agent on real surfaces, in a preview, on the first day. Regression gates before each release. |
| **End user** (member, colleague, partner user, guest) | Get something done | **Fast:** the chat opens instantly, and a streaming answer never loses its place. **Continuous:** history follows them to every device they sign in on, and a human is reachable when needed. **No surprises with their data:** the assistant uses only what it says it can see, and never brings in data from another app unless the org linked the two. |
| **Human agent** (contact center, pharmacist) | Take over or assist | The whole conversation, AI-drafted replies they can edit before sending, and a clean hand back to the AI |
| **Security and compliance** | Prove nothing leaks | **One policy and one audit:** one policy language and one audit trail. **No exposure:** no raw credentials or identifiers where they don't belong. **Real deletion:** data is removed from live systems at once and from backups within 7 days. |
| **Operators** (whoever runs a cell: the platform team for managed cells, a team for its own) | Run it for many orgs | Isolation between orgs, quotas, SLOs per experience, and rollback in one command |

## 2. Requirements

**Functional**

- **F1. One definition, every surface.** One experience definition delivers to every surface kind: web (`embed` and `inline`), `ios`, `android`, collaboration and messaging channels, `voice`, and `server` callers, which are backends that send messages and read answers with no UI.
- **F2. Any agent framework.** The platform calls agents over AG-UI, whatever framework built them. A run can use all of these:
  - brokered tools (MCP and OpenAPI connectors);
  - client tools the host implements;
  - delegation to subagents;
  - UI components;
  - interrupts for human approval and input.
- **F3. Durable conversations.** A conversation, and any run in it, survives a page reload, a network loss, a switch of device and a worker restart. It also survives waiting for an approval or a human: 3 days by default and 30 days at most.
- **F4. Every kind of person.** Sessions for four kinds of person: colleagues (the org's workforce), members (the org's customers), partner users (people at another organization the app serves) and guests (anonymous). A guest can sign in in the middle of a conversation and keep it.
- **F5. Acting for the person without their credential.** Agents can act for the person at downstream APIs. Agent code never receives the person's own token, or any credential that lasts longer than 5 minutes. By default it receives no downstream credential at all.
- **F6. Human handoff.** A human agent can join a conversation, take it over from the AI, and hand it back.
- **F7. Self-hosting at any layer.** A team can self-host only workers, a whole cell, or the whole platform, with identical behaviour (§13).

**Non-functional**

- **N1. Latency.** The platform adds at most 100 ms, at p95, to an agent's time to first token.
  - The total runs from the gateway receiving a `message.send` command to the gateway delivering the run's first text event to a subscribed client.
  - Platform overhead is that total minus the agent's own time: from receiving its input to emitting that first event.
  - It is measured in-region, with a warm worker.
- **N2. Instant open.** On the web, the panel accepts input within 100 ms of the click when its session was prefetched, and within 800 ms at p75 when it wasn't (§10.2, §10.4).
- **N3. Data classes are enforced on every field.**
  - A value above a session's class ceiling never reaches that session, or a run that session started.
  - Values classed `confidential` or `phi` never appear in logs or traces.
  - Each class of each conversation is stored under its own key (§9).
- **N4. Isolation and residency.** Orgs are isolated from each other. Each conversation stays in one region's cell. Retention and deletion work by destroying keys, known as crypto-shredding (§5.3).
- **N5. Accessibility and language.** WCAG 2.2 Level AA on every surface. Localization and right-to-left scripts from the first release.
- **N6. Stability.** Protocols and SDKs follow semver. Workers and cells may run up to two minor versions behind the control plane. Each protocol major version stays supported for at least 12 months after its successor ships (§13.3).

---

## 3. Object model

```
Org ─┬─ App                      a host property: vouching keys (JWKS), publishable key, allowed origins, webhook URLs
     ├─ Agent                    a remote AG-UI endpoint or in-worker agent code, with its own workload identity
     ├─ Connector                a downstream API or MCP server: operations, identifier fields, credential source
     ├─ Pool                     a team pool owned by this org (managed pools belong to the platform)
     ├─ Policy                   org policies: Cedar, owned by the org's security team, applied to every release
     └─ Experience               "the refill assistant": the unit teams build and ship
          ├─ Release             immutable, content-addressed: everything listed in §11.1
          ├─ Environment         dev · preview/<branch> · staging · prod; points at one release, plus an optional canary
          └─ Placement           experience × app × surface kinds × cell: where the experience may appear
Session                          one subject on one surface instance, for one experience and environment, minted through one app
Conversation                     a durable event log, owned by one subject, bound to one experience, environment and cell
  └─ Run                         one agent turn and its tool loop; executes one release; written by one worker at a time
Worker                           a runtime process serving one or more pools that all have the same owner
Grant                            a vault-held credential for one connector: deposited (per session) or a connection (per subject)
```

The model implies these rules:

- **Experience versus app.** One experience appears in many apps, and one app hosts many experiences. A placement joins them and holds the per-app settings: allowed origins, theme, surface kinds and cell.
- **Session versus conversation.** A session is a client's authenticated presence, and lasts hours. A conversation is the durable thing. One conversation outlives many sessions: the phone, then the laptop, then a Teams message.
- **Who can open a conversation.** Any session with the same subject, experience and environment, in the same cell (§7.3).
- **Which release runs a turn.**
  - A run executes the release its environment points to when the run is created. It finishes on that release, even if it parks for days and the environment moves to a newer release in the meantime.
  - Releases are kept for at least 30 days, the longest allowed wait, so a parked run's release always exists.
  - During a canary, a conversation is assigned to the canary or to the baseline by a hash of its id. Every run in that conversation uses the same side until the canary is promoted or rolled back.
- **What a release can pin.**
  - For in-worker agents, the agent code is inside the release.
  - For a remote agent, the release pins only the endpoint URL. The platform can't control what code runs behind it. So agent teams should put the version in the URL (`/v3/agui`) and change the URL when the agent's contract changes.

---

## 4. Architecture

```
 CLIENTS (surface instances)                    APP SERVERS
 embed · inline · ios · android                 mint sessions, refresh grants,
 channel and voice adapters · server callers    receive webhooks
        │ Sync Protocol: HTTPS and SSE                  │ POST /v1/sessions
        ▼                                               ▼
┌─ DATA PLANE CELL: one region, operated by the platform or by a team ──────────┐
│                                                                               │
│  Conversation Gateway    sessions · snapshots · event streams · commands      │
│  Conversation Store      one event stream per conversation · snapshots        │
│  Run Scheduler           queues per pool · leases · parked runs · retries     │
│  Credential Broker       token service · broker proxy                         │
│  Token Vault             grants · connections · token maps · wrapped keys     │
│  Model Gateway           optional: metered model calls, budgets, routing      │
│  Policy Decision Point   a Cedar library inside every component above         │
│                                                                               │
└──────────────▲───────────────────────────────────────────────▲────────────────┘
               │ Run Protocol: WebSocket over TLS on port 443, │
               │ always opened by the worker                   │
┌──────────────┴──────────────┐                 ┌──────────────┴──────────────┐
│ Managed worker pool         │                 │ Team worker pool            │
│ multi-tenant, sandboxed     │                 │ the team's network, same    │
│ broker egress module inside │                 │ binary, no inbound traffic  │
└──────────────┬──────────────┘                 └──────────────┬──────────────┘
               │ AG-UI to agents · MCP and HTTP to connectors  │
               ▼                                               ▼
        Agents (any framework) · MCP servers · Connectors (team and third-party APIs)

┌─ CONTROL PLANE: one per deployment ───────────────────────────────────────────┐
│  registry · identity config · org policies · KMS references · quotas · usage  │
│  console and CLI API · eval service · release orchestrator · contracts        │
│  publishes signed bundles that cells pull; never on a request's path          │
└───────────────────────────────────────────────────────────────────────────────┘
```

### 4.1 Components

| Component | Responsibility | State |
|---|---|---|
| **Conversation Gateway** | The only data plane endpoint that clients and app servers call. It mints and refreshes sessions, and verifies client secrets and DPoP proofs. It serves snapshots, the event stream and commands, and resolves tokens for display. It enforces rate limits and tracks presence (which sessions are subscribed to each conversation). | None. It is stateless and scales horizontally. |
| **Conversation Store** | One ordered event stream per conversation, with snapshots and archives. It assigns each event its `seq`. It encrypts each data class of each conversation under its own data key. | The cell's database and object storage |
| **Run Scheduler** | Creates a run when a command needs one, and queues it on its pool. Offers it to workers, holds leases and tracks heartbeats. Records parked runs and what will wake them. Resumes and retries runs. | Run, lease and park records in the cell's database |
| **Worker** | Executes a run through the pipeline in §6.2: calls the agent over AG-UI or runs in-process agent code, runs the tool loop, and appends events. It contains the broker's egress module. | None. Everything durable goes to the store. |
| **Policy Decision Point** | Evaluates Cedar. It is a library inside the gateway, scheduler, worker and broker, not a network service, so a decision takes microseconds and never needs a network call. | The current signed policy bundle, in memory |
| **Credential Broker** | The only component that handles downstream credentials. It has two parts (§7.5). The **token service** in the cell obtains tokens. The **egress module**, which runs in every worker and in the broker proxy, injects them on outbound calls and detokenizes identifiers. | None of its own. It reads and writes the Token Vault. |
| **Token Vault** | Encrypted storage for grants, connection refresh tokens, identifier token maps, the mapping from `sub` to the app's subject id, and conversations' wrapped data keys | Yes |
| **Model Gateway** (optional) | A model endpoint in the cell, compatible with the OpenAI and Anthropic APIs, that agents may call models through. It meters tokens exactly, enforces budgets, and routes between model tiers when policy says to. | Usage counters |
| **Control Plane** | The source of truth for configuration: orgs, apps, connectors, pools, experiences, releases, environments, org policies, key references, quotas and the contract registry (§11.2) | Yes |

**The control plane is never on a request's path.** No client, app server or worker request waits on it. Cells pull signed configuration and policy bundles every 30 seconds, and also whenever the control plane notifies them of a change. If the control plane is unreachable, cells keep serving with the last bundle they verified. Only changes wait: new releases, promotions and new apps.

**One base URL per cell**, such as `https://us-east.chat.example`. App servers call it to mint sessions. Clients call the URL that the session response returns as `dataPlane`, which is the same cell.

### 4.2 Why a log, a gateway and workers, and not "the client calls the runtime"

| Concern | Client → runtime (the usual design) | Client → gateway → log ← worker |
|---|---|---|
| Reload or network drop mid-stream | The answer is lost, or the design needs sticky sessions | The client reconnects with its cursor, and the log replays from there |
| Same conversation on two devices | Needs a separate sync service | Both devices subscribe to the same log |
| A human joins | A separate system | Another participant on the same log |
| An approval that waits two days | The connection or the pod must stay alive | The run parks, and any worker resumes it |
| Self-hosting the runtime | Expose it to the internet: ingress, TLS, CORS, auth | The worker dials out, and nothing is exposed |
| Audit, replay, evals | Rebuilt from logs, if at all | The log is the record |
| Scaling | Long-lived HTTP streams pin runtime pods | The gateway fans out to clients, and workers only do compute |
| Cost | — | One extra in-region network hop on the first-token path, estimated at 5-20 ms, and a store to operate |

### 4.3 Where CopilotKit fits

CopilotKit is used where it's strongest, and the platform owns what a multi-org product must own.

| Concern | Owner |
|---|---|
| Chat UI components, hooks, generative UI rendering, human-in-the-loop UI | **CopilotKit**, inside our surfaces |
| Calling AG-UI agents, agent framework adapters, AG-UI middleware | **CopilotKit and the AG-UI SDKs**, inside the worker |
| Transport, persistence, sessions, identity, policy, credentials, tenancy | **The platform** |

Two adapters wire CopilotKit in:

- **Client side.** We implement a `GatewayAgent`, a subclass of AG-UI's `AbstractAgent`. Running it sends a `message.send` command. Its events come from the conversation's sync stream, converted back to AG-UI events. CopilotKit's core and UI components use it like any other agent.
- **Worker side.** The worker uses AG-UI's `HttpAgent` to call remote agents, and CopilotKit's agent classes and middleware to run in-process agent code. When a team brings an existing CopilotKit runtime configuration, the worker hosts it with our store behind CopilotKit's `AgentRunner` interface (`run`, `connect`, `isRunning`, `stop`), so threads and run state live in the log. The CopilotKit runtime's own HTTP endpoints are never exposed.

Hosts never import CopilotKit directly. Our SDKs pin its version, so a CopilotKit upgrade is an internal change that hosts don't see.

---

## 5. The conversation log and the sync protocol

### 5.1 Events

Every entry has an envelope. The payload is an AG-UI event or a platform event.

```jsonc
{
  "seq": 1842,                        // starts at 1, rises by exactly 1 per event; assigned by the store; the cursor
  "at": "2026-12-18T15:04:05.123Z",   // assigned by the store when the event is appended
  "run": "run_7Hq…",                  // the run that produced the event; absent outside a run
  "actor": { "kind": "agent", "id": "agt_refill" },
  "type": "TEXT_MESSAGE_CONTENT",     // an AG-UI event type, or a platform event type (below)
  "data": { "messageId": "m_…", "delta": "Your refill for ⟦RX:3k9⟧ is ready" },
  "class": "phi",                     // the highest data class of anything in `data`
  "visibility": "all",                // "all", or "staff" for events only human agents may see
  "command": "c_01J…"                 // the idempotency key of the command that produced it; absent otherwise
}
```

**`seq`.** It is gap-free, so a client that sees a jump knows it missed events, and reads again from the last `seq` it has.

**Actors.**

| `actor.kind` | Who | `actor.id` |
|---|---|---|
| `user` | The subject, through one of their sessions. The envelope also carries `actor.session`. | the subject's `sub` |
| `agent` | The AI agent | the agent id |
| `worker` | The worker's pipeline itself: guardrail findings, tool results, run errors | the worker id |
| `human` | A human agent | their workforce subject |
| `system` | Platform services: the gateway, the scheduler, retention | the component's name |

**Who assigns `class`.**

- **The gateway, for commands.** Context and state values take the class their schema declares. Text the person types takes the experience's `textClass` (`confidential` by default). The gateway raises it to `phi` when the recognizer (§9.3) finds an identifier in it.
- **The worker, for run output.** An event's class is the highest class of anything the run had read when it emitted the event: its input, context and tool results. Within a run, classes only rise. Nothing an agent writes can lower them.

**Visibility.** Events marked `staff`, such as AI-drafted replies for a human agent, are never delivered to the subject's own sessions.

**Streaming deltas are stored individually.** In the hot tier, each `TEXT_MESSAGE_CONTENT` delta is its own event, so a client that reconnects in the middle of an answer resumes at the exact character. Snapshots and archives fold a finished message's deltas into one message.

**AG-UI events.** Events the agent emits are stored with their AG-UI type and payload unchanged, after the worker's guardrails and tokenization (§6.2).

**Platform events.**

| Type | Appended by | Means | `data` |
|---|---|---|---|
| `message.user` | gateway | The person sent a message | `{messageId, text, attachments}` |
| `context.updated` | gateway | A session put or deleted a context entry | `{session, key, value}`; no `value` means deleted |
| `interrupt.resolved` | gateway | Someone answered an interrupt | `{interruptId, status, payload}`; `status` is `resolved` or `cancelled` |
| `feedback.submitted` | gateway | The person rated an answer | `{messageId, rating, comment}` |
| `participant.joined`, `participant.left` | gateway | A session started or stopped following the conversation | `{session, kind, surface}`; `kind` is `subject` or `human_agent` |
| `run.queued` | scheduler | A run was created and waits for a worker | `{trigger, release}` |
| `run.parked` | scheduler | A run released its worker to wait | `{reason, wakeBy}` |
| `run.resumed` | scheduler | A parked run was offered to a worker again | `{resolution}` |
| `run.cancelled` | scheduler | A run was stopped before it finished | `{by}` |
| `policy.decision` | gateway, scheduler, worker, broker | A policy decided something | `{action, resource, decision, policyIds, reason}` |
| `handoff.requested`, `handoff.accepted`, `handoff.returned` | gateway, ops console | Who answers the person moved between the AI and a human agent | `{by, humanAgent, summary}` |
| `session.upgraded` | gateway | A guest's conversation moved to a signed-in subject | `{fromSub, toSub}` |
| `conversation.redacted` | system | The payloads of named earlier events were destroyed | `{seqs, reason}` |

`policy.decision` events are written for every deny. They are written for allows only when the run was started by a session with the `debug` capability (§11.5).

### 5.2 The Sync Protocol

The client side is deliberately boring HTTP, so it works through corporate proxies and in every runtime.

**Authentication.** Every request carries `Authorization: DPoP <client secret>` and a `DPoP` proof header (RFC 9449) signed by the session's key. Every request also sends `Chat-Protocol: <major>.<minor>` (§13.3).

| Operation | Request | Response |
|---|---|---|
| Create | `POST /v1/conversations` `{title}` (optional) | `201 {id, cursor: 0}`. The conversation takes its experience, environment, cell and owner from the session. |
| List | `GET /v1/conversations?limit=20&before=<id>` | The subject's conversations in this experience and environment, newest first: `{items: [{id, title, updatedAt, status}], next}` |
| Resume the latest | `GET /v1/conversations?latest=1` | The most recently updated conversation, or `404` if there is none |
| Snapshot | `GET /v1/conversations/{id}` | `{messages, state, openInterrupts, activeRun, participants, cursor}`. `messages` are AG-UI messages. `state` is the agent state after applying every state event up to `cursor`. `cursor` is the `seq` of the last event folded in. |
| Tail | `GET /v1/conversations/{id}/events?after=<seq>`, with `Accept: text/event-stream` | Server-sent events (SSE). The rules for this stream are below the table. |
| Command | `POST /v1/conversations/{id}/commands` `{id, type, …}` | `202 {seq}`: the `seq` of the event the command appended. Other responses are below. |
| Detokenize | `POST /v1/conversations/{id}/detokenize` `{tokens}` | `{values}` (§9.3) |
| Declare surface capabilities | `PUT /v1/sessions/{id}/surface` `{catalog, components, locale, viewport}` | `204` (§10.3) |

The tail's stream rules:

- **Cursor.** Each event's SSE `id` is its `seq`. On reconnect, the client sends `Last-Event-ID: <seq>`, which takes precedence over `after`.
- **Keep-alive.** The gateway sends a comment line every 15 seconds so that proxies don't close an idle stream.
- **Recycling.** The gateway closes every stream after 30 minutes, so clients reconnect to fresh gateway instances.
- **WebSocket.** A WebSocket at `/v1/conversations/{id}/ws` carries the same events, under the same cursor rules.

**Command responses.**

| Status | When |
|---|---|
| `202 {seq}` | The command was appended |
| `200 {seq}` | A retry of a command id used in the last 24 hours, with the same body. Nothing is appended again, and the original `seq` is returned. |
| `409 idempotency_conflict` | The command id was used before, with a different body |
| `403 policy_denied {policyId, message}` | Policy forbids it. `message` is safe to show the person (§8). |
| `422 invalid_command` | The body doesn't match the command's schema, or the contract, for example an undeclared context field. `422 context_missing` means a required context field is absent (§11.1). |
| `429 rate_limited` | A rate limit was hit. `Retry-After` says when to try again. |

**Commands.**

| Command | Body | Who may send it | Appends | Effect on runs |
|---|---|---|---|---|
| `message.send` | `{text, attachments}` | The subject's sessions; the human agent who holds the conversation | `message.user` | Starts a run, unless a human agent holds the conversation |
| `tool.result` | `{toolCallId, result}` or `{toolCallId, error}` | Only the run's target session (below) | AG-UI `TOOL_CALL_RESULT` | Resumes the run if it parked for the result |
| `interrupt.resolve` | `{interruptId, status, payload}` | The subject's sessions; a human agent, for interrupts addressed to staff | `interrupt.resolved` | Resumes the parked run |
| `run.cancel` | `{runId}` | The subject's sessions; a human agent | `run.cancelled` | Stops the run |
| `run.retry` | `{runId}` | The subject's sessions | `run.queued` | Starts a new run with the same input as a run that ended in a recoverable error |
| `context.put`, `context.delete` | `{key, value}` or `{key}` | Any session. It applies only to the session that sent it. | `context.updated` | None |
| `state.patch` | `{patch}`, a JSON Patch (RFC 6902) | The subject's sessions, if the release allows clients to write state | AG-UI `STATE_DELTA` | None |
| `handoff.request` | `{reason}` | The subject's sessions | `handoff.requested` | None |
| `feedback.submit` | `{messageId, rating, comment}` | The subject's sessions | `feedback.submitted` | None |

**Ordering and concurrency.**

- The store appends a conversation's events one at a time, so every reader sees them in the same order. The person's commands and the active run's output are interleaved in that order.
- A conversation has at most one active run, meaning a run that is queued, running or parked.
- When a `message.send` arrives while the active run is **running**, the release's `runs.concurrency` setting decides what happens:
  - `queue` (the default) starts the next run when the current one ends;
  - `interrupt` cancels the current run and starts a new one, whose input contains both messages.
- When a `message.send` arrives while the active run is **parked on an interrupt**, the person has moved on. The run resumes with every open interrupt answered as `cancelled`, and its input also carries the new message.
- Every command carries a client-generated id, a UUIDv7 or ULID, which is its idempotency key. A client retries with the same id until it gets a response, and the command is appended at most once. A client never has to guess whether a POST went through.

**What a session receives.** The gateway filters each event before delivering it.

- **Withheld events.** The gateway replaces an event with `{seq, type: "withheld"}` in two cases: its `class` is above the session's class ceiling, or its `visibility` is `staff` and the session isn't a staff session. The cursor stays gap-free.
- **Policy decisions.** `policy.decision` events are delivered only to sessions with the `debug` capability.

**Client tools across devices.** When a run calls a client tool:

- **Routing.** The tool call event carries `targetSession`. That is the session whose command started the run, or, after a resume, the session that resolved the wait.
- **Who executes.** Only the target session executes the tool and posts `tool.result`. A `tool.result` from any other session is rejected with `403`.
- **Other devices.** The subject's other sessions show "Working on your other device".
- **Waiting.** The worker holds the run for up to 10 seconds waiting for the result, then parks it as `awaiting_tool`.
- **Deadline.** The tool's deadline is 60 seconds by default and is set per tool in the contract. If no result arrives by then, the run resumes with a `TOOL_CALL_RESULT` carrying the error `client_unavailable`, so the agent can explain.

### 5.3 Storage

- **Hot tier.** An ordered, partitioned log with one stream per conversation, behind one storage interface. The first backend is partitioned Postgres. A dedicated log store can replace it without changing any other component.
- **Snapshots.** Written every 200 events and at the end of every run. Opening a conversation reads one snapshot plus at most 200 events after it, however long the conversation is.
- **Cold tier.** A conversation with no new events for 30 days is compacted, which folds its deltas, and moved to object storage. Opening it again restores it to the hot tier, which takes up to a few seconds.
- **Encryption.**
  - **Keys.** Each conversation has one data key per data class it contains. A key is created when the first event of its class is appended.
  - **What is encrypted.** Each event's `data` is encrypted with AES-256-GCM under the key of the event's class. The other envelope fields are not encrypted, so the store can order, filter and route events without decrypting them. They contain no content: only ids, types, classes and times.
  - **Wrapping.** Data keys are wrapped by the org's key-encryption key in a key management service (KMS). In managed cells, an org may bring its own key in its own cloud KMS. In hybrid and sovereign deployments, it always does.
  - **Where keys live.** Wrapped data keys are kept in the vault's key table, apart from the encrypted payloads.
- **Backups.** Every backup in a cell is kept for at most 7 days. Restoring any backup first replays the key-deletion journal, so a restore never brings back a deleted key.
- **Crypto-shredding.** Deleting a data key makes every copy of the data it encrypted unreadable, in the hot tier, the archives and the backups.
  - **Live systems.** The data is unreadable immediately.
  - **Backups.** The last backup copy of the key expires within 7 days.
  - Retention and deletion (§9.4) both work this way.
- **Redaction** removes one specific message, on request. It overwrites the payloads of the named events with a tombstone in the hot and cold tiers, and appends `conversation.redacted`. Copies in backups expire within 7 days. Apart from redaction, events are never changed.

---

## 6. Runs and workers

### 6.1 Runs and the Run Protocol

**What starts a run.** A `message.send` command, unless a human agent holds the conversation, and a `run.retry`.

**Run states.**

| State | Meaning | Moves to |
|---|---|---|
| `queued` | Waiting for a worker in its pool | `running`, when a worker accepts it |
| `running` | A worker holds its lease | `completed`, `failed`, `cancelled`, `parked`; or back to `queued` when its lease expires and it may be retried |
| `parked` | Waiting for a person, a client tool or a timer. No worker holds it. | `queued`, when the wait is satisfied or expires; `cancelled` |
| `completed`, `failed`, `cancelled` | Terminal | Nothing |

**One platform run, several AG-UI runs.**

- **Each offer is one AG-UI run.** Each time a platform run is offered to a worker, the worker starts one AG-UI run. It has a new AG-UI `runId` and the same `threadId`, which is the conversation id.
- **Pausing.** When an agent needs input, it ends its AG-UI run with `RUN_FINISHED` and `outcome: {type: "interrupt"}`. The platform run then parks.
- **Resuming.** The worker starts a new AG-UI run whose `RunAgentInput.resume[]` answers every open interrupt.

**Transport.** A worker opens one WebSocket connection over TLS, on port 443, to its cell's `/v1/workers` endpoint, and multiplexes all its runs over it. WebSocket was chosen over gRPC because it passes through corporate forward proxies.

**Worker authentication.** A worker authenticates when it connects, and again every 10 minutes over the same connection.

- **Managed workers** authenticate with an X.509 SPIFFE identity (mTLS).
- **Team workers** authenticate in one of two ways: a JWT signed by a key registered to their pool, or a workload token their own platform issues that the pool is configured to trust, such as a Kubernetes service account token or a cloud workload identity.
- **Pool binding.** A worker identity is bound to the pools in its registration. Those pools are either all managed or all owned by one org.

**Messages.**

| Direction | Message | Fields | Meaning |
|---|---|---|---|
| worker → cell | `hello` | `pools, capacity, version, features` | Start serving. `capacity` is the most runs the worker will execute at once; parked runs don't count. `features` lists optional capabilities, such as `code-agents` or `mcp-apps`. |
| cell → worker | `offer` | `runId, conversationId, releaseId, lease, grants, deadline, resume` | A run to execute. `lease` is `{epoch, expiresAt}`. `grants` are opaque handles (§7.5). `deadline` is when the run must complete or park: by default, 10 minutes of running time. `resume` is present on a resume, and carries the resolution. |
| worker → cell | `accept`, `decline` | `runId` | Take the run, or hand it back at once, for example for lack of capacity or a missing feature |
| worker → cell | `read` | `conversationId, after` | Read the snapshot and the events the run needs. The cell answers with `events`. |
| worker → cell | `release` | `releaseId` | Fetch a release bundle. Bundles are content-addressed, so workers can cache them indefinitely. |
| worker → cell | `append` | `runId, epoch, events` | Append events. Workers batch for up to 50 ms or 32 events. The cell answers with the assigned `seq`s, or with `lease_lost` if `epoch` is stale, in which case the worker must stop the run at once. |
| worker → cell | `heartbeat` | `runId, epoch` | Every 5 seconds for each running run. A lease expires 15 seconds after its last heartbeat. |
| worker → cell | `park` | `runId, epoch, reason, wakeBy, checkpoint` | Release the run to wait. `reason` is `awaiting_tool`, `awaiting_approval`, `awaiting_input` or `awaiting_human`. `checkpoint` is optional. |
| cell → worker | `cancel` | `runId` | Stop the run: abort the agent call, then acknowledge. The scheduler appends `run.cancelled`. |
| worker → cell | `complete` | `runId, epoch, usage` | The run finished. `usage` lists model tokens per model, tool calls and durations. Each figure is marked as metered or self-reported (§12). |
| worker → cell | `fail` | `runId, epoch, code, retryable` | The run failed |
| worker → cell | `drain` | — | The worker is shutting down. The cell sends it no more offers. The worker completes or parks its running runs within 30 seconds; after that, their leases expire normally. |

**Leases and fencing.** Each offer, including each resume, comes with a lease that has a new `epoch`. The store rejects any `append`, `park`, `complete` or `fail` that carries an older epoch. So a worker that lost its network, and doesn't know it lost its lease, can never write after another worker has taken the run over.

**Retries after a lost lease.**

- **Nothing appended.** If the run had appended nothing since it was last offered, the scheduler offers it again automatically. Nothing visible happened, and no brokered write ran, because the worker appends a tool call's `TOOL_CALL_END` event before it executes a brokered tool.
- **Events appended.** If the run had appended events, the scheduler retries it only if the release declares `agent.retry: "safe"`, meaning the agent tolerates repeating its turn.
- **Write protection.** Brokered write tools are protected either way. Each write carries an idempotency key derived from the run id and the tool call id, and connectors that support idempotency keys deduplicate it.
- **No retry.** Otherwise the scheduler appends a recoverable `RUN_ERROR` with the code `interrupted`. The UI shows "Something interrupted this answer. Retry?", and the retry button sends `run.retry`.
- **Limit.** There are at most 2 automatic retries per run.

**Parking.**

- **What a parked run holds.** Nothing: no connection, no worker memory, no lease. The scheduler keeps a park record with the reason, what will wake the run, and `wakeBy`.
- **How long it can wait.**
  - `awaiting_tool`: the client tool's deadline, 60 seconds by default;
  - `awaiting_approval`, `awaiting_input` and `awaiting_human`: 3 days by default;
  - 30 days at most for any reason.
- **When a wait expires**, the run resumes with a timeout resolution, and the agent can explain what happened. An interrupt resolves as `cancelled`; a client tool returns the error `client_unavailable`.
- **Why it matters.** Parking is what lets an approval wait for days, and lets a deploy replace every worker while conversations are mid-turn.

**The checkpoint is mostly the log.**

- **Rebuilt each time.** An AG-UI agent receives its whole input on every run: messages, state, tools, context, and `resume[]` on a resume. So a worker rebuilds the `RunAgentInput` from the log.
- **Extra state.** In-process agents that keep state beyond that can attach an opaque checkpoint, of up to 1 MB, to `park`. It is stored encrypted under the run's highest data class.

### 6.2 Inside a worker: the run pipeline

```
1. assemble    the snapshot and later events; the release; the context of the run's target session
2. authorize   may this subject run this release, now, from this surface?          (Cedar: run.start)
3. data        drop values above the session's class ceiling;
               check that no declared identifier is left untokenized (§9.3)
4. team stages team pools only (below)
5. agent       an AG-UI call through CopilotKit's agent adapters, or in-process agent code
                 tool loop, for each tool call the agent makes:
                   authorize                                                       (Cedar: tool.call)
                   if the tool needs approval: append an interrupt, and park
                   brokered tool: execute it through the egress module (§7.5)
                   client tool:   route it to the target session (§5.2)
                   UI component:  append it for surfaces to render (§10.3)
                   subagent:      call it as an AG-UI agent, with its own agent call token
6. guard       output guardrails on everything the agent emits                     (Cedar: output.emit)
7. append      events to the store, under the run's lease
```

**Steps 5 to 7 stream.** Guardrails and appends happen as the agent emits events, not after it finishes.

**Guardrails on a stream.**

- **Buffering.** The worker holds text deltas until a sentence boundary, 80 characters or 200 ms, whichever comes first. It then checks them and appends them.
- **Checks:**
  - an identifier of a declared type that isn't a token;
  - an echo of a prompt injection;
  - an image from an origin that isn't on the release's allowlist;
  - the release's own checks.
- **Outcome.** For each finding, policy (`output.emit`) decides whether to block, redact or allow it.
- **Whole-message checks.** Checks that need the whole message, such as "every factual claim has a citation", run when the message ends. A failure appends a retraction, and surfaces replace the message with "This answer was removed".

**Stages.**

- **Interface.** The pipeline is a published, typed middleware interface.
- **Platform stages.** Platform stages are always on and can't be reordered or removed. They are steps 1, 2, 3, 6 and 7, plus the authorization and broker steps inside step 5.
- **Team stages.** Team stages exist only in team pools. They run only at step 4, and see data only after tokenization.

### 6.3 Pools, isolation and scaling

- **One pool per release.** A release names exactly one pool.
- **Managed pools** are multi-tenant. Every run of in-process agent code executes in a sandbox with its own kernel boundary (gVisor or a Firecracker microVM). The sandbox has no access to the worker's memory, the egress module or other runs. Runs that call a remote agent need no sandbox, because the worker only makes AG-UI calls.
- **Team pools** belong to one org, which runs them wherever it chooses.
- **Constraints on a pool**, checked when a run is placed (Cedar `run.place`):
  - its region;
  - the highest data class it may process (`phi` needs `phiCleared`, which the org's security role sets for team pools);
  - its egress allowlist, which lists the hosts the egress module may call.
- **Autoscaling** is driven by the number of queued and running runs per pool. Parked runs don't count, and neither do the gateway's open streams. That separation is the point of having a gateway.

---

## 7. Identity and trust

### 7.1 Principals

| Principal | Cedar type | Identified by | Example |
|---|---|---|---|
| Signed-in person | `User` | `sub = HMAC-SHA-256(orgKey, appId ‖ appSubject)`, where `orgKey` is a secret per org, held in KMS | a Caremark member |
| Guest | `Guest` | A random `sub`, created when the guest session is minted | an anonymous visitor |
| App | `App` | The public keys (JWKS) it registered for client assertions; its publishable key for guest sessions | caremark.com's server |
| Agent | `Agent` | A workload identity issued by the platform, or a federated workload identity | the refill agent |
| Worker | `Worker` | A workload identity bound to its pools | a team's self-hosted worker |
| Human agent | `HumanAgent` | The org's workforce identity provider, over OIDC | a pharmacist in the console |

About `sub`:

- **Apps are namespaced.** An app can only produce subjects in its own namespace. Two apps that vouch for the same `appSubject` produce different `sub`s. This is what makes trusting apps safe at scale: a compromised app can impersonate only its own users.
- **The way back is protected.** The vault keeps an encrypted mapping from `sub` back to `(appId, appSubject)`. Only two uses read it: the broker, to name the person to downstream APIs, and audited support lookups. Agents, models, logs and traces see only `sub`.
- **Linked apps** (§7.3) use `sub = HMAC-SHA-256(orgKey, linkGroupId ‖ linkId)` instead.

### 7.2 Minting a session

There are five ways to mint a session. All of them produce the same kind of session.

**1. App-vouched (the default).** This works with any identity provider, because the platform never talks to the identity provider. The app's server has already authenticated the person, and vouches for them.

The flow for an `embed` surface:

1. The frame generates a non-extractable DPoP key pair. It passes the key's thumbprint (`jkt`, RFC 7638) to the loader in the host page.
2. The loader calls the host's `session` callback with `{ jkt }` (§10.1). The callback calls the app's own server route.
3. The app's server, which knows its signed-in user, calls `POST /v1/sessions` on the cell of its placement.
4. The platform returns a client secret bound to `jkt`. The app's server returns it to the loader, which passes it to the frame.
5. The host page has seen the client secret, but it can't use it. Every request needs a DPoP proof signed with the frame's key, and that key never leaves the frame.

```http
POST /v1/sessions
Authorization: Bearer <client assertion>
Content-Type: application/json

{
  "experience": "exp_refill",
  "environment": "prod",
  "subject": { "id": "member-8812", "attributes": { "eligible": true, "plan": "PBM-A" } },
  "surface": { "kind": "embed", "origin": "https://www.caremark.com", "jkt": "<thumbprint of the frame's DPoP key>" },
  "grants":  [ { "connector": "con_member_api", "token": "<token the app holds, aud = member-api>", "expiresAt": "…" } ],
  "locale":  "en-US",
  "maxAge":  "PT4H",
  "claim":   "ses_…"
}
```

**The client assertion** is a JWT in the RFC 7523 format, the same one OpenID Connect's `private_key_jwt` client authentication uses:

- `iss` and `sub` are the app's id;
- `aud` is the cell's `/v1/sessions` URL;
- `jti` is unique, and the cell rejects any repeat;
- `exp` is at most 60 seconds after `iat`;
- it is signed with ES256 or RS256, by a key in the app's registered JWKS.

| Field | Rules |
|---|---|
| `subject.id` | The app's own stable identifier for the person. It must never be reassigned to someone else. It should be an opaque id rather than an email address or a phone number, which can change hands. |
| `subject.attributes` | They must match the experience's subject schema (§11.1), and undeclared attributes are rejected. They feed policy, for example eligibility and plan. They are recorded as the app's assertion: the platform verified who sent them, not whether they are true. |
| `surface.kind` | One of the [surface kinds](#surface-kinds). It must be among the placement's surface kinds. |
| `surface.origin` | Required for `embed` and `inline`. It must be one of the placement's allowed origins. |
| `surface.jkt` | The thumbprint of the surface instance's DPoP key. Required. |
| `grants` | Deposited credentials for connectors whose credential source is `deposited` (§7.5). They are stored in the vault for this session only, deleted when the session ends, and never returned to any client. |
| `maxAge` | How long the session can keep being refreshed. `PT1H` by default, `PT12H` at most. |
| `claim` | Optional. The id of a guest session to upgrade (below). |

```json
{
  "session": "ses_…",
  "clientSecret": "cs_…",
  "clientSecretExpiresAt": "2026-12-18T15:14:05.000Z",
  "sessionExpiresAt": "2026-12-18T19:04:05.000Z",
  "dataPlane": "https://us-east.chat.example"
}
```

**2. Federated.** This is for apps with no server of their own, such as single-page apps and internal tools.

- **Registration, once.** The app registers its identity provider's trust:
  - the issuer;
  - the expected audience, which is the platform's client id at that provider;
  - which claim holds the subject (`sub`, `oid` or another);
  - which claims map to attributes.
- **Exchange.** The client calls `POST /v1/sessions:exchange`, a token exchange (RFC 8693). The body carries:
  - `subject_token`, the provider's ID token or access token;
  - its `subject_token_type`;
  - the experience and environment.
  The request also carries a DPoP proof. The cell validates the token against the provider's published keys, and returns the same response as an app-vouched mint.
- **What happens to the provider's token.** By default, it is discarded once validated. It is kept only when the experience uses a connector whose credential source needs it (on-behalf-of or ID-JAG, §7.5). In that case it is kept as a session grant in the vault and deleted when the session ends.

**3. Guest.**

- **The call.** `POST /v1/sessions:guest`, with three things: the app's publishable key (`pk_…`), a DPoP proof, and a bot-challenge token. The token is either a proof of work or a token from the challenge service the app configures.
- **Origin.** The `Origin` header must be one of the placement's allowed origins. That check only stops other websites, because a script can forge the header. So guests are also rate-limited, per IP address and per publishable key, and challenged.
- **What a guest gets.** A guest session gets the experience's guest policy:
  - no grants;
  - a class ceiling of `public`;
  - conversations kept for 24 hours, unless they are upgraded.

**4. Channel and server sessions.**

- **Channel adapters are apps.** The channel adapters (Teams, Slack, SMS, email) and the voice adapter are registered apps themselves. Each adapter verifies the channel's own signed input and vouches with the channel's user id. Examples of signed input are the Bot Framework token on a Teams activity and the provider's signature on an SMS webhook.
- **Weak identities.** Phone numbers and email addresses are weak identities. Their sessions get the guest policy, unless the org links them to a signed-in app (§7.3).
- **Server sessions.** An app server mints a `server` session for itself through the app-vouched call, with `surface.kind: "server"` and the `jkt` of a key the server holds. It acts for the person named in `subject`, or for a service subject.

**5. Staff sessions.**

- **Sign-in.** Human agents sign in to the ops console with the org's workforce identity provider.
- **Who they are to policy.** Their sessions are `HumanAgent` principals, with a class ceiling set by their role.
- **What they can open.** Only conversations routed to them, or conversations their role is allowed to search.

**After minting.**

- **Refresh.** `POST /v1/sessions/{id}:refresh`, with a DPoP proof from the same key, returns a new client secret. It works until `sessionExpiresAt`, without calling the app. This is safe because the key is non-extractable: holding the key is the credential, and the key can't be copied off the device.
- **Revocation.** The app's server can revoke one session with `DELETE /v1/sessions/{id}`, or every session of a person with `POST /v1/subjects:revoke {subject: <appSubject>}`. Within 5 seconds, the gateway closes the sessions' streams, refuses their client secrets, and cancels the runs they started.

**Upgrade in the middle of a conversation.**

1. A guest asks for something that needs sign-in, and the agent renders the `sign_in` component.
2. The person signs in to the host. The host's `session` callback receives the guest session's id as `claim`, and the app's server mints an authenticated session with it.
3. The claim is accepted only if the new session's `jkt` equals the guest session's `jkt`, so only the device that held the guest session can claim it.
4. The guest's conversations move to the authenticated subject, and `session.upgraded` is appended. The guest session is revoked, and the conversation continues where it was.
5. From the next run on, policy evaluates the signed-in subject, so the class ceiling and the grants change.

### 7.3 Device continuity

- **Same subject, same history.** A conversation is visible to any session that has the same subject, experience and environment, in the conversation's cell. So one member on caremark.com shares conversations between their laptop and their phone.
- **Linking across apps is off by default.** A person on caremark.com and the same person in the CVS iOS app are two subjects, with separate conversations.
- **Link groups.** An org can create a link group that contains both apps.
  - In a link group, each app also vouches with a `linkId`: an identifier that both apps have verified, such as an enterprise person id.
  - `sub` is then computed from the link group and the `linkId` (§7.1).
  - Both apps' placements must be in the same cell.

### 7.4 What tokens exist

| Token | Audience | Held by | Lifetime | Seen by agent code | Seen by the model |
|---|---|---|---|---|---|
| App client assertion | the cell's `/v1/sessions` | the app server | at most 60 s; single use | never | never |
| Client secret (DPoP-bound) | the cell | one surface instance | 10 min; refreshable until `maxAge` | never | never |
| Worker workload token | the cell's Run Protocol | a worker | 10 min; renewed over the connection | never | never |
| Agent call token | one agent | a worker, which sends it to that agent with each AG-UI call | 5 min; a new one for every offer, including each resume | yes: it proves the call came from the platform | never |
| Downstream token | one connector | the egress module, in memory; agent code only in mode 3 (§7.5) | as issued; cached for at most 15 min | only in mode 3 | never |
| Deposited grant | one connector | the vault, encrypted | until it expires, or the session ends | never | never |
| Connection refresh token | one third-party service | the vault, encrypted | until the person or the org revokes it | never | never |

### 7.5 Acting as the person downstream: the Credential Broker

**The rule: agent code does not handle credentials.** The broker has two parts.

- **The token service** runs in the cell. It obtains downstream tokens, and it is the only component that reads grants and connection tokens from the vault.
- **The egress module** makes each outbound call. It runs inside every worker, and inside the broker proxy. For each call it:
  1. asks the token service for a token for that one connector;
  2. injects the token;
  3. detokenizes identifiers in the request;
  4. tokenizes declared fields in the response.
- **In team pools**, the egress module runs in the team's network, so calls to private APIs never leave that network. The downstream token passes through the team's worker process. That process is platform code, operated by the team that owns those APIs, and agent code in the worker still can't reach the token.

**Three ways for an agent to call out**, in order of preference:

1. **Brokered tools (the default).**
   - The connector operations that the release binds (OpenAPI, MCP or GraphQL) are offered to the agent as tools.
   - The worker's tool loop executes each call through the egress module.
   - For example, the agent asks for `get_refill_status(rx: "⟦RX:3k9⟧")`. It never sees a token or the raw Rx number.
2. **The broker proxy, for agents that call APIs from their own code.**
   - The agent sends ordinary HTTP requests to `https://<proxy>/c/<connector>/<path>`, authenticated with its agent call token.
   - The proxy checks policy and swaps in the downstream token. It detokenizes `⟦…⟧` tokens in the path, query and body, and tokenizes declared fields in the response.
   - The cell serves the proxy for public APIs. In team pools, the worker also serves it on a private listener, for private APIs.
3. **An agent-held token (the exception; off unless the connector enables `agentHeld`).**
   - The agent exchanges its agent call token at the token service (RFC 8693), authenticating with its own workload identity. The agent call token has `aud` = the agent, `sub` = the person's `sub`, and `act` = the worker.
   - In return it gets a downstream token for one connector, valid for at most 5 minutes.
   - The agent then holds a real credential. To send real identifiers, it must call `detokenize`, which policy may also forbid.
   - Use this mode only when an SDK can't be pointed at the proxy.

**Where downstream tokens come from.** The connector's owner sets this once per connector.

| Source | Use when | How the token service gets a token |
|---|---|---|
| **Deposited grant** | The app already holds a token for its own API (the member case) | It uses the token the app passed at session mint. Before that token expires, it calls the app's grant-refresh webhook with `{session, connector, subject}`, signed by the platform. The app returns a new token, or `404`, in which case the agent renders `sign_in`. |
| **Federation exchange** | The connector's authorization server trusts the platform | **jwt-bearer (RFC 7523), for every session:** the platform signs an assertion with the org's issuer key, naming the person (`appSubject` or `linkId`, read from the vault), and exchanges it. **On-behalf-of (Entra ID) and ID-JAG (cross-domain):** these need the person's own identity provider token, so they work only for federated sessions, or when the app deposits that token. |
| **User connection** | A third-party service needs the person's consent, such as a calendar or email | The agent renders `connect`. OAuth's authorization code flow with PKCE runs in a popup on the embed origin, in `ASWebAuthenticationSession` on iOS, or in Custom Tabs on Android. The vault keeps the refresh token per subject and connector. The person can revoke it in the chat's "Connected apps" panel. |
| **Service identity** | No person is involved | OAuth client credentials, or mTLS, with the agent's or the worker's own workload identity |

**Grants on resume.** A resumed run uses the grants of the session that resolved its wait. It doesn't use the grants of the session that started it, which may have expired days earlier. If the resolving session lacks a grant that a tool needs, the tool call fails with `grant_missing`, and the agent renders `sign_in`.

**Caching.** The egress module caches each downstream token per (subject, connector, scopes), in memory only. A token stays cached until 60 seconds before it expires, and for at most 15 minutes. Tokens are never written to disk or to logs.

---

## 8. Policy

One language and one engine, evaluated at every decision point. **Cedar** is the recommendation, for four reasons:

- **Analyzable:** you can prove properties of a policy set, for example that no policy permits a write without confirmation.
- **Fast:** an evaluation takes microseconds.
- **Embeddable:** it has a Rust core, and Go, Java and JavaScript (WASM) implementations.
- **Readable:** security reviewers can read it.

**Two layers.**

- **Org policies** are written by the org's security team. They are stored in the control plane, versioned separately from releases, and apply to every release in the org.
- **Release policies** are written by the experience team and versioned inside the release.
- **Both are evaluated together.** Cedar denies anything not permitted, and a `forbid` always overrides a `permit`. So no release can bypass an org `forbid`.

**Schema.**

- **Principal types:** `User`, `Guest`, `HumanAgent`, `App`, `Agent`, `Worker`.
- **Resource types:** `Experience`, `Conversation`, `Tool`, `Connector`, `WorkerPool`, `DataClass`.
- **Actions:** listed with their enforcement points below.
- **Validation:** every policy is validated against this schema when the release is built.

```cedar
@id("start-refill")
@reason("Only eligible members of an app the refill assistant is placed in may start it")
permit (principal is User, action == Action::"conversation.start", resource == Experience::"exp_refill")
when { resource.placementApps.contains(principal.app) && principal.attributes.eligible == true };

@id("confirm-writes")
@reason("A write tool needs the person's confirmation in this turn")
@message("I need you to confirm before I do that.")
forbid (principal, action == Action::"tool.call", resource is Tool)
when { resource.isWrite }
unless { context.confirmation == "user_confirmed" };

@id("phi-pools-only")
@reason("PHI is processed only on pools cleared for PHI")
forbid (principal, action == Action::"run.place", resource is WorkerPool)
when { context.dataClass == "phi" && !resource.phiCleared };

@id("guests-public-tools")
@reason("Guests may use only public tools")
forbid (principal is Guest, action == Action::"tool.call", resource is Tool)
unless { resource.classification == "public" };
```

The worker always sets `context.confirmation`. It is `"user_confirmed"` when the person approved a `confirmation` interrupt for this exact tool call, the same tool with the same arguments, in this run. Otherwise it is `"none"`.

| Enforcement point | Cedar action | Decides | Main inputs in `context` |
|---|---|---|---|
| Session mint (gateway) | `session.create`, and `data.read` for each class | Whether the session may exist, its class ceiling, and which grants it may carry | surface, origin, attributes, how the session was minted |
| Conversation start (gateway) | `conversation.start` | Whether this subject may start this experience | placement, attributes |
| Each command (gateway) | `command.<type>` | Whether this subject, on this surface, may send this command | command type, surface |
| Run start (worker) | `run.start` | Whether this subject may run this release now | surface, time |
| Run placement (scheduler) | `run.place` | Whether a pool may execute this run | the run's data class, the pool's region |
| Tool loop (worker) | `tool.call` | Whether each tool call may run, and whether it needs approval | tokenized arguments, confirmation, surface |
| Broker egress | `connector.call` | Whether this subject, agent and release may reach this connector for this purpose | connector, operation, mode (1, 2 or 3) |
| Output (worker) | `output.emit` | What to do with each guardrail finding: block, redact or allow | finding type, data class |

**Not Cedar.** Rate limits and quotas are configured numbers, which the gateway and the scheduler enforce.

**The class ceiling.** Cedar answers only yes or no. So at mint, the gateway asks `data.read` for each class, from `phi` downward, and the ceiling is the highest class permitted. The ceiling is fixed for the session's life. An upgrade mints a new session.

**Failure is closed.** If a policy bundle fails signature verification, or an evaluation errors, the decision is deny.

**Explainability.**

- **What a deny carries.** Every deny carries the ids of the policies that decided it, and their annotations.
- **The person sees** the policy's `@message`, or a generic message if it has none.
- **The inspector and the audit log see** the `@reason`. For example: "tool `refill.submit` blocked by `confirm-writes`: A write tool needs the person's confirmation in this turn".
- **Analysis in CI.** Security can run Cedar's symbolic analysis in CI, to answer questions like "can any principal ever call a write tool without confirmation?"

---

## 9. Data governance

### 9.1 Classes on the schema, not in prose

Every field in an experience's contract must declare a class, and the build fails on any field without one.

```ts
context: {
  selection: z.object({ rxIds: z.array(c.rxId()) }).meta({ class: "phi" }),
  page:      z.object({ route: z.string() }).meta({ class: "internal" }),
}
```

The class travels with the value: into the event envelope (§5.1), the run's input, tool calls and tool results. Each component acts on it.

| Component | What it does with a class |
|---|---|
| Gateway | Rejects context and state values above the sending session's ceiling. Withholds events above a receiving session's ceiling. Classifies the text the person types. |
| Worker | Drops input values above the class ceiling of the run's target session. Computes the class of each event it appends. Asks `run.place` with the run's class. |
| Store | Encrypts each class under its own key, and applies each class's retention |
| Telemetry | Records values only for `public` and `internal` fields. For `confidential` and `phi`, it records only the class and the size. |
| Credential Broker | Detokenizes and tokenizes declared identifiers |

### 9.2 Who can read what

| Party | `embed` surface | `inline` surface |
|---|---|---|
| The host page's scripts (analytics, session replay, a compromised dependency) | **Nothing in the conversation.** They see the frame's size, the host events they subscribe to (§10.1), and the arguments of the client tools the host implements. This is why isolation is the default. | Everything the chat renders, including identifiers resolved for display |
| The model provider | Tokenized content only. Two exceptions: identifiers the free-text recognizer misses (§15), and anything an agent fetches itself with an agent-held token (mode 3, §7.5). | the same |
| The agent team | What their agent receives (tokenized); their own API's responses; the inspector, for their own debug sessions (§11.5); tokenized logs of their experience, through audited access | the same |
| Operators | Ciphertext. Plaintext only through break-glass access, which needs a ticket, approval by two operators, a time-limited KMS grant from the org, and an audit record the org can see. In hybrid and sovereign deployments, the org can refuse the KMS grant. | the same |
| Logs and traces | Values of `public` and `internal` fields. For `confidential` and `phi`, only the class and the size. | the same |
| Evals and replay | Tokenized logs. The eval service has no permission to detokenize. | the same |

### 9.3 Tokenizing identifiers

PHI identifiers are the most dangerous thing to leak into a model, prompts, logs and third-party processors. They are also the least useful thing for a model to see.

- **Declaration.**
  - Connectors and contracts declare which fields hold identifiers, and of which type: member id, Rx number, date of birth, phone number.
  - Each identifier type has a recognizer pattern.
- **The token format.** A token looks like `⟦TYPE:xxx⟧`, where `xxx` is 3 to 8 random base32 characters.
  - **Within one conversation**, the same value always gets the same token, so the model can tell that two mentions are the same prescription.
  - **Across conversations**, the same value gets different tokens, so tokens can't link one conversation to another.
  - **The map** from token to value lives in the vault, per conversation, encrypted under the conversation's `phi` key.
- **Storage.** Identifiers are tokenized before they are stored, so the log holds only tokens.
  - The gateway tokenizes declared identifier fields in commands, and recognized identifiers in the person's text.
  - Workers tokenize tool results.
  - The worker's data step (§6.2, step 3) checks that nothing declared reached a run untokenized.
- **Egress.**
  - The egress module detokenizes tokens in tool arguments on the way out, and tokenizes the declared fields of responses on the way back.
  - A token that isn't in this conversation's map fails the call with `unknown_token`. That covers a token the model made up.
- **Display.** Surfaces show the person the real value.
  - The client calls `POST /v1/conversations/{id}/detokenize` with the tokens on screen.
  - The gateway resolves only tokens of this conversation, and only for a session whose class ceiling covers the token's class. It resolves at most 200 tokens per minute per session.
  - The person sees their Rx number. The log, the model and the traces never hold it.
- **Free text.**
  - A recognizer combines patterns with a named-entity model that runs inside the cell, never in a third-party service.
  - It tokenizes identifiers in what the person types, before it's stored. It also tokenizes undeclared fields of tool results.
- **What the model loses.**
  - A model can't compute an age from a tokenized date of birth.
  - When an agent needs a fact like that, the contract declares a derived field, such as `ageBand` or `daysUntilRefill`. The worker or the connector computes it from the real value.

### 9.4 Residency, retention, deletion

- **Residency.**
  - **Where a conversation lives.** Each placement names one cell, and so one region. A conversation is created in the cell of the placement it was started through.
  - **It doesn't move on its own.** Only an explicit migration by an org admin moves it (§13.1).
  - **What stays in the region.** Its events, archives, backups, vault entries and keys.
- **Retention.**
  - **What is set.** Retention is set per experience and per class, for example 30 days for `phi` and 90 days for everything else.
  - **How it's counted.** From the conversation's last event.
  - **What happens.** When the period ends, the store deletes the conversation's data key for that class.
  - **What the person sees.** A conversation whose `phi` key has been deleted still shows its other events. Its `phi` events show as "Expired".
- **Deleting a subject, on request.**
  - **What is deleted.** Every data key of the subject's conversations, and the subject's vault entries: grants, connections, token maps and the `sub` mapping.
  - **When it takes effect.** The data is unreadable in live systems immediately, and in backups within 7 days (§5.3).
  - **Eval datasets.** They reference conversations instead of copying them, so they lose the data at the same moment.
- **Legal hold.**
  - **Who sets it.** An authorized org role can place a hold on named subjects or conversations.
  - **What it does.** While the hold lasts, neither retention nor deletion destroys their keys.
  - **Audit.** Every hold is audited, and so is every deletion it postponed.

---

## 10. Surfaces

### 10.1 The SDK family

| Package | Surface kind | Runs in | For |
|---|---|---|---|
| `@chat/embed` | `embed` (the default for the web) | A frame on the platform's embed origin, with a launcher in the host page | Any web host, first or third party |
| `@chat/inline` | `inline` | The host page, as a framework-agnostic web component | Trusted first-party hosts that need custom renderers in their own DOM |
| `@chat/react`, `@chat/angular`, `@chat/vue` | `embed` or `inline` | The host page | Idiomatic framework wrappers over `@chat/embed` and `@chat/inline` |
| `@chat/headless` | none | Anywhere JavaScript runs | Teams building their own UI; tests |
| `@chat/server` | `server` | Node.js first; Java, Python and Go later | App servers: minting sessions, verifying webhooks, and calling as `server` |
| `ChatKit` (Swift), `chat-android` (Kotlin) | `ios`, `android` | The app | Native UI and native generative UI renderers |
| Channel adapters | `teams`, `slack`, `sms`, `email` | Platform servers | Each subscribes to the log and posts to the channel; inbound channel messages become commands |
| Voice adapter | `voice` | Platform servers | Realtime speech in and out, over the same log |

**One host API for embed, inline, native and headless.**

```ts
import { Chat } from "@chat/embed";

const chat = Chat.mount("#assistant", {
  experience: "exp_refill",
  // Receives the frame's key thumbprint and, on upgrade, the guest session to claim.
  // Returns the app server's POST /v1/sessions response.
  session: ({ jkt, claim }) =>
    fetch("/chat/session", { method: "POST", body: JSON.stringify({ jkt, claim }) }).then((r) => r.json()),
  tools: { open_rx_details: ({ rxId }) => ui.openRx(rxId) },   // every client tool declared for this surface
  theme: tokens,                                                // design tokens, as DTCG JSON
});

chat.context.put("selection", { rxIds });                       // validated against the contract
chat.on("handoff", (e) => analytics.track("chat_handoff", { state: e.state }));
```

**Host events** are a fixed list:

| Event | Data |
|---|---|
| `ready` | none |
| `open`, `close` | none |
| `unread` | the count of unread messages |
| `handoff` | `{state}` |
| `error` | `{code}` |

None of them carries message text, identifiers or tool data. Client tools are the only path by which conversation data reaches the host: the host receives the arguments the contract declares for the tools it implements.

**Switching to inline** means changing the import from `@chat/embed` to `@chat/inline`. Two other things change:

- **Custom renderers.** Inline also allows `chat.renderers.component(...)`, for components drawn in the host's own DOM.
- **Where the key lives.** The DPoP key lives in the host origin, so the host page's scripts can use the session. That is the trust an inline placement grants.

### 10.2 Making the frame feel native

Isolation by default only works if the frame is indistinguishable from inline. This is where the engineering effort goes.

| Problem | Answer |
|---|---|
| The open feels slow | **Load.** The loader (≤ 10 KB) loads asynchronously. **Prepare at idle.** When the browser is idle, the loader creates the frame hidden and loads the UI into it, with no session yet. **Prefetch on intent.** At the first sign of intent (the pointer over the launcher, keyboard focus on it, or a touch start), it mints the session and fetches the snapshot. **Click.** The click only reveals the frame. **Options.** A page where the chat is the main action can set `prefetch: "idle"` to mint the session at idle instead. `prefetch: "none"` does everything on the click. |
| Sizing and layout | The loader positions four layouts in the host DOM: popup, sidebar, inline-in-flow and full screen. For inline-in-flow, the frame reports its content height over `postMessage`, from a `ResizeObserver`, and the loader sets the frame's height. |
| Theming | The host passes design tokens from a fixed, published set (color, typography, radius, spacing, elevation), at mount and whenever they change. Unknown tokens are ignored, with a console warning. Fonts load only from URLs on the placement's allowlist. A visual regression suite renders every layout with sample token sets. |
| Focus and keyboard | The launcher lives in the host DOM. Focus moves into the frame when it opens, and returns to the launcher when it closes. The frame relays Escape and the host's declared shortcuts to the host. |
| Screen readers | The frame's content is one landmark (`role="region"`), named by the placement. Live regions announce a finished sentence or message, never each token. It is tested with VoiceOver, NVDA and TalkBack. |
| Host data and tools | Typed, versioned RPC over `postMessage`. Each side checks the other's exact origin and window. The frame validates everything the host sends against the contract, and rejects undeclared fields. Client tool handlers run in the host. |
| Mobile web | "Pop out" opens the conversation full page on the embed origin. **The code.** The frame mints a one-time code for its session, valid for 60 seconds. **The exchange.** The new page creates its own DPoP key, and exchanges the code and its `jkt` for a client secret for the same session. |
| Browsers blocking cookies in frames | The frame uses no cookies at all. Authentication is the DPoP-bound client secret, so blocking third-party cookies has no effect. |
| CSP on strict host pages | For `embed`, two entries: `script-src` for the loader's origin, and `frame-src` for the embed origin. For `inline`, `script-src` for the SDK's origin and `connect-src` for the cell. Neither needs inline scripts or styles. |

### 10.3 Generative UI that works on every surface

- **A semantic component catalog.**
  - **What it is.** A versioned list of components (semver).
  - **What each component has.** A JSON Schema for its props, and a required text fallback template.
  - **How it renders.** Each surface renders the components natively.

  | Group | Components |
  |---|---|
  | Content | card, list, table, chart, citation, media |
  | Input | form, choice, date picker |
  | Flow | confirmation, status timeline, progress, receipt |
  | Session | `sign_in`, `connect` (OAuth consent), handoff banner |

- **How an agent renders a component.**
  - **Components are tools.** The worker offers each component that the target session supports as a tool, such as `ui_card` or `ui_confirmation`. The tool's arguments are the component's props. This is the tool-call style of generative UI that CopilotKit renders.
  - **Display components.** A display component's tool call completes at once.
  - **Input components are interrupts.** These are form, choice, date picker, confirmation, `sign_in` and `connect`. The run parks until the person responds.
- **Negotiation.**
  - **Declaring capabilities.** After it obtains its session, a client declares what it can render, with `PUT /v1/sessions/{id}/surface` `{catalog: "1.4", components, locale, viewport}`.
  - **What the agent is offered.** A run offers the agent only the components its target session supports.
- **Fallback.**
  - **Every component event carries its rendered text fallback.** Any surface that can't render a component shows the fallback instead. That includes a second device with an older SDK.
  - **Per channel.** Teams gets components mapped to Adaptive Cards. Voice speaks the fallback, and asks for confirmations aloud.
  - **One response.** The agent writes one response for every surface.
- **Custom components.**
  - **Where they're allowed.** An app may register its own components for `inline`, `ios` and `android` placements, each with a schema and a text fallback in the contract.
  - **Never in a frame.** `embed` sessions are never offered them, because a frame can't render host DOM.
- **Sandboxed open-ended UI.**
  - **What it covers.** HTML the agent writes, and MCP Apps.
  - **Where it renders.** In a nested iframe on a separate sandbox origin. The iframe has the `sandbox` attribute without `allow-same-origin`, and a CSP whose `connect-src` is the release's allowlist.
  - **Off by default.** It is off unless the release enables it.

### 10.4 Performance budgets

| Metric | Budget | How it's measured |
|---|---|---|
| Loader size | ≤ 10 KB gzipped | In CI; the build fails above it |
| Loader cost at page load | No task over 50 ms, and nothing render-blocking | In CI on a mid-tier Android device profile, and in real-user monitoring |
| Panel interactive after a click, session prefetched | ≤ 100 ms p75 | Real-user monitoring: from the click until the input accepts keystrokes and the conversation is rendered |
| Panel interactive after a click, no prefetch | ≤ 800 ms p75 | the same |
| Snapshot of a 100-message conversation | ≤ 300 ms p75 | At the gateway, from the request to the last byte |
| Platform overhead on time to first token | ≤ 100 ms p95 | As defined in N1 |
| Back in place after a network drop | ≤ 1 s p75 after the network returns | Real-user monitoring: from the browser's `online` event until the stream delivers events again |
| Frame UI bundle | ≤ 250 KB gzipped for the core; components load on demand | In CI; the build fails above it |

Synthetic user journeys run against every release candidate. Real-user monitoring reports each metric per experience.

### 10.5 Experience details that compound

- **Notifications.**
  - **When.** A run finishes, or a human agent replies, and none of the subject's sessions is subscribed.
  - **How.** The platform calls the app's notification webhook with `{subject, conversation, kind}`, and no message content. The app sends the push itself, through its own APNs or FCM credentials, because it owns them.
  - **Opening it.** Tapping the notification opens the conversation where it stands, through a deep link the SDK handles.
  - **On the web.** Web surfaces show an unread count on the launcher on the person's next visit.
- **Human handoff.**
  - **Triggers.** The person asks (`handoff.request`), the agent calls its `handoff` tool, or a policy requires it.
  - **Queue.** The conversation enters the org's handoff queue in the ops console.
  - **Acceptance.** When a human agent accepts, `handoff.accepted` is appended, and the person sees the human agent's name and role.
  - **While a human agent holds the conversation:**
    - the person's messages start no AI runs;
    - the AI drafts suggested replies as `staff` events, which only the human agent sees, and can edit and send.
  - **Hand back.** The human agent hands back with a summary, and `handoff.returned` is appended. The person's next message starts AI runs again, with the summary in the agent's input.
- **Feedback.** The person can rate every answer (`feedback.submit`). The rating goes to the eval service with a reference to the run, whose tokenized context the eval service can read.
- **Trust signals.**
  - **AI disclosure.** Each conversation starts with a statement that the person is talking to an AI, and AI messages are labelled.
  - **Sources.** Factual claims cite their sources with the `citation` component.
  - **Confirmation.** Every write tool shows a `confirmation` first, under the `confirm-writes` org policy.
  - **Images.** Images in model output load only from origins on the release's allowlist. Others show as a link. Rendering an arbitrary image URL would let a prompt injection exfiltrate data in the URL.

---

## 11. Developer experience

### 11.1 The experience as code

```ts
// experience.ts: the whole definition of the refill assistant
import { defineExperience, z, classes as c } from "@chat/define";

export default defineExperience({
  id: "exp_refill",
  agent: { endpoint: "https://refill-agent.internal/v3/agui", identity: "agt_refill", retry: "unsafe" },
  // or { code: "./agent", identity: "agt_refill" } for agent code that runs in the worker
  pool: "org-cvs/refill-prod",   // a team pool: the agent's endpoint is on the team's private network

  subject: {
    attributes: z.object({ eligible: z.boolean(), plan: z.string() }).meta({ class: "confidential" }),
  },
  context: {
    selection: z.object({ rxIds: z.array(c.rxId()) }).meta({ class: "phi", required: true }),
    page:      z.object({ route: z.string() }).meta({ class: "internal" }),
  },
  clientTools: {
    open_rx_details: {
      args: z.object({ rxId: c.rxId() }),
      surfaces: ["embed", "inline", "ios", "android"],
      deadline: "PT60S",
    },
  },
  connectors: {
    con_member_api: { operations: ["getRefillStatus", "submitRefill"] },
    con_formulary:  { operations: "*" },
  },

  ui: { components: ["card", "list", "confirmation", "status_timeline"], greeting: "copy/greeting.md" },
  runs: { concurrency: "queue", waits: { approval: "P3D", human: "P3D" } },
  policy: "./policy/*.cedar",
  data: { textClass: "confidential", retention: { phi: "P30D", default: "P90D" } },
  placements: [
    { app: "app_caremark_web", surfaces: ["embed"], cell: "us-east" },
    { app: "app_cvs_ios",      surfaces: ["ios"],   cell: "us-east" },
  ],
});
```

**Connectors are registered once per org, not per experience.**

- **Who registers.** The team that owns the API registers its connector once in the org.
- **What a registration holds:**
  - its spec (OpenAPI or MCP);
  - its credential source;
  - its identifier fields;
  - which of its operations are writes.
- **Which operations are writes, by default:** every OpenAPI operation that isn't GET or HEAD, and every MCP tool that isn't annotated read-only. `submitRefill` above is a write.
- **What an experience does.** It only binds operations.

**Field rules.**

- **`required: true`** on a context field means the gateway rejects a `message.send` with `422 context_missing` when the sending session hasn't put that field.
- **`retry: "unsafe"`** means the agent must not repeat a turn after it has produced output (§6.1).

**Validated at build.** The build checks that:

- every schema compiles, and every field has a class;
- every Cedar policy validates against the schema;
- every bound connector operation exists;
- every client tool's surface kinds are among the placements' surface kinds;
- every component exists in the catalog version;
- retention values are within the org's limits.

**Compiled into a release.**

- **What it contains.** The release is a canonical, hashed bundle:
  - the definition, policies, prompts and copy;
  - a snapshot of the schema of every bound connector operation;
  - for in-worker agents, the agent code.
- **Its id** is `rel_` followed by the SHA-256 of the bundle, so the same input always produces the same release.
- **No secrets.** It contains none, because an experience definition has none.

### 11.2 Generated, typed host SDKs

`chat gen` produces a typed binding for each placement:

- TypeScript for web hosts;
- Swift and Kotlin for native apps;
- JSON Schema for any other language.

```ts
import { refill } from "./generated/chat";      // generated from experience.ts

const chat = refill.mount("#assistant", {
  session,
  tools: { open_rx_details: ({ rxId }) => ui.openRx(rxId) },   // ✘ compile error if this is missing
});
chat.context.put("selection", { rxIds: ["1"] });   // ✔ typed
chat.context.put("selection", { rx: "1" });        // ✘ compile error: "rx" is not a field of "selection"
```

**Contract tests in both directions, Pact-style.**

- **The contract registry.** The control plane keeps the contract of every release, and records which contract version each host and each agent last verified against.
- **The host's CI** runs `chat contract verify --host`. It proves the host supplies every required context field and implements every client tool, against the release in each environment the host deploys to.
- **The agent's CI** runs `chat contract verify --agent`. It sends the agent sample inputs generated from the contract, and checks that the agent accepts them and calls only declared tools and components.
- **Enforcement in both directions:**
  - promoting a release that would break a deployed host fails;
  - deploying a host or an agent that would break a promoted release fails.

### 11.3 The CLI and the local loop

| Command | What it does |
|---|---|
| `npm create chat@latest` | Scaffolds an experience, plus host integration for Next.js, Angular, plain HTML, iOS or Android |
| `chat dev` | **One binary.** Runs a complete cell on the laptop: gateway, store, scheduler, broker and a worker. It is the production code, with three local backends: SQLite in place of Postgres, a local key in place of a KMS, and mock servers, generated from the connectors' specs and filled with persona data, in place of real connectors. **What it serves.** The inspector, and a harness page with a surface preview, context and tool editors, and a persona picker. |
| `chat dev --attach staging` | **Local worker, staging cell.** Runs only a local worker, attached to the staging cell under a personal pool, `dev/<developer>`. **Whose runs reach it.** Only runs from the developer's own debug sessions, so no one else's staging traffic ever reaches a laptop. **What it's for.** Debugging the agent against real surfaces, with breakpoints, with nothing exposed. |
| `chat test` | Runs scripted conversations against recorded agent responses (fixtures), contract tests and Cedar policy tests, all offline |
| `chat eval` | Runs the experience's eval suites against a release candidate |
| `chat deploy --preview` | **The preview.** Builds a release and points `preview/<branch>` at it. **What it gets.** A URL, a QR code for phones, a persona picker and threaded comments. **Who can open it.** Only the org's workforce. **What it calls.** Personas and mock connectors, unless it is configured to use staging connectors. |
| `chat promote staging prod --canary 5%` | **The canary.** Points prod's canary at the staging release, for 5% of conversations, chosen by a hash of the conversation id. **Then.** It widens on a schedule. It rolls back automatically if any of the release's promotion gates fails (§12). |
| `chat replay <conversation> --release <candidate>` | **Input.** Replays a recorded production conversation, tokenized, against a candidate release, sending each of the person's turns in order. **Tool calls.** Calls whose arguments match the recording get the recorded response. Other calls go to the mock connector, and are marked as diverged. **Writes.** No write ever reaches a real connector. **Output.** A diff of text, tool calls, policy decisions and eval scores. |
| `chat debug open --app <app>` | Opens a debug session in production (§11.5) |

**Personas** are synthetic subjects, with synthetic data behind mock connectors. An example: "a member with three active prescriptions, one needing prior authorization". Every non-production environment has them. Nobody needs a real account or real PHI to build, test or demo an experience.

### 11.4 The inspector

The inspector is available in `chat dev`, in previews, and in production for a developer's own debug session. It shows:

- an event timeline for each run, with state diffs;
- tool calls, with their tokenized arguments and timings;
- a waterfall: gateway → scheduler → worker → agent → model → connector;
- **policy decisions, with their reasons**;
- **contract diagnostics**, such as "the agent expected `selection`, which wasn't sent" or "client tool `print_card` isn't implemented on this surface";
- tokens and cost per run;
- "Copy as test", which turns the conversation into a `chat test` fixture.

### 11.5 Debug visibility in production

- **Only your own session.** A developer can open the inspector in production only against their own session.
  - `chat debug open --app <app>` signs the developer in with the org's workforce identity provider.
  - It mints a session for the developer's own workforce subject, through that app's placement.
  - It opens the surface in a browser.
- **Personas in production.** If the org enables personas in production, the developer can choose a persona instead. Persona sessions in production use mock connectors, and are excluded from metrics and evals.
- **Who can debug.** Such a session gets the `debug` capability only if the developer holds the org role that grants it.
- **Members are never debuggable live.** Support can read a member's conversation only as a tokenized log, through the ops console. That needs a ticket reference and a role the org grants. Every access is audited, and visible to the org's security team.

---

## 12. Operating it

- **Releases and environments.**
  - **Promotion** changes which release an environment points to. New runs use the new release from that moment. Runs that have already started finish on their own release (§3).
  - **Rollback** is the same pointer move, back again. It takes effect for the next run, within seconds.
  - **A revoked release.** A release marked revoked, for example for a security fix, can't finish its parked runs. They fail with a recoverable error, and the person retries on the current release.
  - **Canaries** split by conversation (§11.3).
  - **Promotion gates.** Each release sets its own gates, as any combination of:
    - eval suites pass their thresholds;
    - replayed conversations regress no more than a threshold;
    - SLOs hold during the canary;
    - a named person approves.
- **Observability.**
  - **Standard.** OpenTelemetry, with the GenAI semantic conventions.
  - **Traces.** One trace per run, carrying the conversation and session ids as attributes. Span attributes never carry values classed above `internal`.
  - **Dashboards per experience:** conversations, completion rate, handoff rate, time to first token, tool errors, policy denials and cost.
- **SLOs.**

  | SLO | Target | Counted as a failure |
  |---|---|---|
  | Gateway availability | 99.95% per month | `5xx` responses and broken streams caused by the platform |
  | Platform-added latency | ≤ 100 ms p95 | As defined in N1 |
  | Run success | 99.5% of runs per day | Runs that the platform failed or interrupted. Agent errors count toward the experience's own run-success SLO, not the platform's. |

  Error budgets drive canary decisions.
- **Multi-tenancy.**
  - **Cells and quotas.** Cells are per region. Each org has quotas on concurrent runs, model tokens (through the model gateway) and storage.
  - **Fair queuing.** The scheduler queues fairly per org, so one org's burst delays only that org's own runs.
  - **Guests.** The gateway enforces guest abuse controls (§7.2).
- **Cost controls.**
  - **Budgets** are set per experience, per day and per month.
    - **At 80%,** an alert fires.
    - **At 100%,** the scheduler stops creating runs, and the chat shows a fixed "temporarily unavailable" message.
  - **Usage figures.** Model usage is exact when agents call models through the cell's model gateway. Otherwise it is what the agent reports, and dashboards mark it as self-reported.
  - **Model-tier routing** is available only through the model gateway, as a policy. An example is a smaller model for simple turns.
- **The ops console** is for people. It provides the handoff queue, live takeover, conversation search by the app's subject id (audited), redaction and deletion requests, and legal holds.

---

## 13. Self-hosting as a first-class product

### 13.1 Four ways to run it

| Tier | Platform runs | Team runs | Conversation data lives | For |
|---|---|---|---|---|
| **Managed** | everything | nothing | in a platform cell | Most teams |
| **Bring your own worker** | the control plane and the cell (gateway, store, scheduler, broker, vault) | **workers**: their agent code, in their network | in a platform cell | Agents that need private-network APIs, special hardware, or a team's own CopilotKit runtime configuration. Nothing is exposed inbound. |
| **Hybrid data plane** | the control plane | **a whole cell**: gateway, store, scheduler, broker, vault and workers, from a Helm chart on Kubernetes | **in the team's infrastructure, under the team's keys** | Mandates for data residency or PHI isolation. The control plane sees only configuration and aggregate metrics: counts and latencies, with no content, subjects or identifiers. |
| **Sovereign** | nothing | everything, the control plane included | in the team's infrastructure | Air-gapped or regulated environments |

All four tiers use the same binaries, protocols, policy engine and conformance suite.

**Moving between tiers.**

- **No code changes.** Moving from Managed to Hybrid, for example, changes no host or agent code.
- **What does change:**
  - the cell URL that the app server is configured with;
  - the `dataPlane` URL that sessions return.
- **Conversations don't move automatically.** An org admin chooses one of two options:
  - leave existing conversations readable in their old cell until their retention ends;
  - export them and re-import them under the new cell's keys, with `chat migrate`.

### 13.2 What is open

- **Published as open specifications:** the Sync Protocol, the Run Protocol, the experience contract schema and the generative UI catalog.
- **Open source, under Apache 2.0:** the worker, `chat dev`, the SDKs and the conformance suite. Openness drives adoption across teams.
- **Licensed, or managed only:** the control plane and the operational tooling.

### 13.3 Conformance and compatibility

- `chat conformance --target <cell | worker>` runs the same suite that the managed service runs in CI. It checks:
  - protocol semantics;
  - every policy enforcement point;
  - that no credential appears in a run's input;
  - tokenization on egress;
  - crypto-shredding;
  - that the guardrail stages are present and in order.
- **Passing it is required.** A hybrid cell or a team pool must pass it to receive production traffic, and must pass it again on every version upgrade.
- **Version skew.**
  - **Cells and workers.** They may run up to two minor versions behind the control plane (N-2). A cell refuses a worker more than two minor versions behind it.
  - **Clients.** They send `Chat-Protocol: <major>.<minor>`. The gateway serves the current major version and the previous one.

---

## 14. Alternatives considered and rejected

| Alternative | Rejected because |
|---|---|
| Clients call the runtime directly, and the runtime keeps threads | No multi-device continuity, fragile resume, self-hosting needs inbound exposure, and long waits pin pods (§4.2) |
| The browser presents the identity provider's token on every request | It works only for providers the platform trusts, it puts a broad token on every request, and it leaves members, partners and guests with no path. App vouching works for everyone. |
| An inline web component as the default | Every script on the host page could read the conversation. In healthcare, session replay tools alone make this unacceptable. |
| Pass the user's token to the agent | This is token passthrough. Every hop becomes as powerful as the user's session, and logs and agent memory hold the token. |
| Mask PHI in each agent, by convention | One team forgets. Tokenization in the gateway, worker and broker is structural. |
| A custom policy language, or policy in code | Security can't review it, and no one can analyze it. Cedar is both reviewable and analyzable. |
| Each team runs its own runtime as a server, with the platform as a proxy in front | Each team rebuilds identity, policy, persistence and tenancy, and the copies drift apart. Workers give teams control of compute without fragmenting the product. |
| Build our own chat UI from scratch | CopilotKit's UI and agent adapters are good, and they keep improving. Own the platform seams, not the widgets. |

## 15. Risks and hard problems

| Risk | Why it's hard | Mitigation |
|---|---|---|
| **Frame UX parity** | Theming, focus, sizing and accessibility across a frame boundary are where most embedded widgets feel cheap | Budget real engineering for it: a visual and accessibility regression suite for every layout, and a partnership with the design system team. Stripe and Plaid show it can be excellent. |
| **CopilotKit coupling** | Using CopilotKit's client against our gateway, and its runtime inside workers, relies on its `AbstractAgent` and `AgentRunner` extension points staying usable | Pin versions inside our SDKs. Contribute the adapters upstream. Keep the platform's protocols independent of CopilotKit, so that the UI kit could be swapped. |
| **Log store at scale** | Many small ordered streams, a low-latency tail, and cheap long retention | One storage interface with two possible backends (partitioned Postgres first, a log store later), snapshots, and tiering to object storage |
| **Tokenization recall** | A free-text identifier that the recognizer misses reaches the model | Defence in depth: declared fields (exact), recognizers (probabilistic), output guardrails, and an eval suite of adversarial identifiers |
| **Deposited grants expire mid-conversation** | The app's token has its own lifetime | The grant-refresh webhook to the app, and a clean `sign_in` component when the refresh fails |
| **Durable runs with agents that can't safely repeat a turn** | Retrying a half-finished turn could repeat a side effect | The retry rules in §6.1: automatic retry only when nothing was appended, or when the agent is marked `retry: "safe"`. Writes go through brokered tools with idempotency keys. |
| **Self-reported model usage** | Agents that don't use the model gateway report their own token counts | Budgets still stop runs, which the scheduler controls. Dashboards mark the figures self-reported. Managed pools can require the model gateway. |
| **Adoption cost of "experience as code"** | Some teams want a console, not a repository | **One source of truth.** Each experience has exactly one, chosen when it's created: a repository or the console. **Same format.** The console writes the same definition format. **One-way handover.** The console can hand an experience over to a repository, but not back. |
| **One more hop** | Gateway → worker adds latency | The hop is in-region, over one multiplexed connection. The 100 ms platform budget (N1) is measured in CI and production, not assumed. |

## 16. Build order

| Stage | Ships | Proves |
|---|---|---|
| **1. Foundation** | **Platform:** control plane basics; one managed cell (gateway, store, scheduler, managed workers); app-vouched sessions with DPoP. **Surfaces:** `embed` and `@chat/headless`. **Agents:** remote AG-UI agents. **Tooling:** contract v1 with `chat gen`; `chat dev`; the inspector. | The log model, the latency budget (N1), and an `embed` surface that feels native (§10.4) |
| **2. Trust** | **Policy:** org and release Cedar policies at every enforcement point. **Credentials:** the Credential Broker (token service, egress module, broker proxy), with deposited grants and jwt-bearer federation. **Sessions:** guest sessions and the upgrade. **Data:** tokenization of declared fields, and the free-text recognizer; per-class keys and crypto-shredding. | A member-facing experience can pass security review |
| **3. Reach** | **Workers:** team pools (bring your own worker). **Surfaces:** native SDKs with the component catalog; `inline`; React, Angular and Vue bindings. **Engagement:** push notifications through the app webhook. | The same experience on web, iOS and Android, with an agent in a private network |
| **4. Quality loop** | **Delivery:** releases, previews, canaries. **Quality:** evals, replay gates, the contract registry and contract tests, personas. **Cost:** the model gateway. | Teams ship weekly without regressions |
| **5. Everywhere** | **Deployment:** the hybrid cell. **Channels:** Teams, Slack and SMS adapters; voice. **People:** the human handoff console. **Credentials:** user connections; on-behalf-of and ID-JAG federation. | Regulated orgs, channels, the contact center |
| **6. Sovereign** | The self-hosted control plane; conformance certification | Air-gapped deployments |

The order puts the two hardest bets first: the log-and-worker model, and the isolated frame. If either fails, the rest of the design should change before anything is built on top of it.

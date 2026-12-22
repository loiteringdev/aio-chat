# Managed chat inside existing applications

**Proposed design · 2026-12-21 · replaces the [original platform proposal](archive/design.md)**

> A managed, governed conversation experience that enables application teams to deliver AI assistants inside their existing products, using their existing agents, identities, data, and business systems.

## 1. What customers get

A team with a working agent should not have to build an accessible chat panel, secure a new browser-to-agent connection, implement history, support interrupted answers or own another UI release train. They should be able to integrate a supported experience and keep their existing backend.

**First journey.** A signed-in member asks “Is my refill ready?” The existing agent queries the pharmacy system. The member sees a concise answer and a status card with source and time. They close the page while the answer is streaming, sign back in and reopen the conversation. They see the recorded answer or an explicit interruption, never a silent resubmission. If the answer is insufficient, they can reach the existing support flow. Use synthetic data until the production gates in §8 pass.

**Why not install CopilotKit directly?** A single team willing to own its UX, sessions, agent onboarding, retention, upgrades and support should consider doing exactly that. aio-chat is justified when the next team gets those capabilities as an operated service, without adopting React in its application or running a CopilotKit server. Measure the difference on team two.

| Pilot includes | Does not include |
|---|---|
| Authenticated web embed, one region, one existing agent per experience | Guests, linked identities, native SDKs, channels or voice |
| Read-only questions, text, a reviewed status card, stop, new chat, reopen and support link | Writes, agent delegation by aio-chat, arbitrary UI/code, uploads or a contact-center console |
| Server-side access checks, release configuration, synthetic fixtures and operational metrics | General-purpose policy language, identity broker, model gateway or production-content replay lab |
| Restore recorded conversation history; rejoin a live response where supported | Recover an agent process, execute jobs offline, guarantee every partial token or exactly-once effects |

## 2. Use an existing stack, own a small service

```text
Customer application                         aio-chat (operated by us)
  signed-in app server ── session mint ──────► session + placement checks
  host page ── mount / code / logout ───────► isolated frame: CopilotKit React
                                                      │ authenticated HTTPS
                                                      ▼
                                           TypeScript web service
                                           ├─ session and route guard
                                           ├─ CopilotRuntime v2 + HttpAgent ── AG-UI HTTP/SSE ──► existing agent
                                           └─ release config / small DB                               │
                                                      │                                               ▼
                                    Runtime records interactions                           customer APIs / models
                                                      ▼
  isolated frame ◄──── scoped WebSocket ───── CopilotKit Intelligence
                                              (managed pilot candidate)
```

**One deployable web service plus static assets**, not a gateway, a runtime service and an execution cluster. Mount the open-source TypeScript Runtime handler inside our server. Use standard managed secrets, ingress, deployment, database and monitoring. The Runtime is an integration library, not an aio-chat agent host. No customer code is loaded into the process. Use an approved HTTPS path from the service to the remote agent. If the first adopter needs private connectivity, validate existing private networking before considering a new transport.

| Decision | Rationale |
|---|---|
| Use CopilotKit React v2 inside our frame | Compose the chat, thread controls and activity renderers. Hosts integrate a small framework-neutral loader. Keep SDK versions private to the service. |
| Use the open-source TypeScript Runtime and AG-UI `HttpAgent` | Reuse discovery, run, connect, stop and streaming. No custom `GatewayAgent`, worker protocol, agent loop or fork. |
| Pilot **Intelligence AG-UI Streams** for multi-instance history | Buy recorded interactions, replay, thread management and reconnect rather than building an event store. Keep the OSS path for the local loop, not as an invisible production failover. |
| Build only the host and agent integration boundaries | We own app registration, user/session mapping, route and data restrictions, the UX, deployment compatibility, service health and incident response. |
| Leave domain work with the agent owner | They own models, tools, business authorization, knowledge, state, checkpoints and accuracy. Never turn browser fields into grants. |

The [technology decision](research/copilotkit-and-ag-ui.md) covers versions, alternative persistence, licensing and evidence. **The Intelligence decision is conditional.** Self-hosting it is a separate commercial and operational choice, not an open-source switch.

## 3. The application team's contract

### Register once

- **App:** a tenant's host property with verified origins, a server identity and an owner. No shared accounts between apps by default.
- **Experience:** an assistant's approved agent binding, supported response types, branding, copy, limits, support destination and service owner.
- **Placement:** permission for that experience in one app and environment. Pick its history project and data policy at provisioning, never from the browser.
- **Release:** a reviewed version of that configuration, frame build, component schemas and dependency lock. A release references an agent contract version, not an immutable copy of remote code.

Start with validated configuration in Git and a deployment pipeline. No management console, account hierarchy DSL or generated SDKs required. For example, this is **our proposed configuration**, not a CopilotKit API:

```yaml
app: member-web
experience: refill-status
environment: sandbox
origins: ["https://members.example.org"]
agent: pharmacy-status-v1        # registered endpoint + workload identity reference
historyProject: pharmacy-sandbox # server-side configuration reference, not a key
activities: [aio.status.v1]
supportUrl: https://members.example.org/help
owner: member-experience
```

### Integrate one server route and one mount

The host's authenticated `POST /chat/session` verifies its existing user, checks eligibility and CSRF, then calls our `POST /v1/sessions` over authenticated server-to-server HTTPS. The app identity selects allowed placements. Input: `{ placement, subject, origin }` from the server's configuration and signed-in session. Subject is an opaque, non-reassigned app ID. Output: a single-use, short-lived bootstrap code and expiry. The host server keeps the returned session reference for revocation; only the bootstrap goes to the page. No downstream API tokens or vendor keys.

```ts
// Proposed host API, not a published package.
const chat = Chat.mount('#assistant', {
  placement: 'refill-sandbox',
  bootstrap: async () => {
    const r = await app.authenticatedPost('/chat/session');
    if (!r.ok) throw new Error('Chat unavailable');
    return r.json(); // { code, expiresAt }
  },
  theme: { accent: '#14538a' },
});
app.onSignOut(() => chat.destroy()); // server also revokes the session
```

- Serve the launcher asynchronously. Load the isolated frame on intent, not the user's history on page load. Restrict embedding to approved ancestors. Use exact `postMessage` origins and window checks; no codes in URLs. The frame redeems the code once via `POST /v1/sessions/exchange` for an in-memory, short-lived chat credential. Avoid third-party cookie dependence. Renew through the authenticated host route, not an independent long-lived browser login.
- Expose only `ready`, `open`, `close`, `supportRequested` and safe error codes to the host. No transcript, agent objects, arbitrary CSS or callbacks that execute model-selected code. The host can keep its ordinary support entry point even when the embed fails.
- Trust the host to initiate sessions. The frame protects against incidental DOM collection; a compromised host can act through its authenticated session route. A bootstrap code or proof-of-possession alone does not establish a trustworthy host. Require a different, independently authenticated surface if that is the threat model.
- On logout or account switch: revoke server-side, unmount, clear in-memory data and disconnect subscriptions. A new principal gets a fresh frame. Document and test the maximum remaining lifetime of **already-issued** realtime access; denying the next HTTP request alone does not close a vendor socket.

## 4. One conversation, distinct owners

| What | Authority and lifecycle |
|---|---|
| Session and placement | aio-chat. Scope by tenant, app, environment, experience and subject. Verify expiry, revocation and current permissions for each Runtime HTTP request. |
| Conversation | One opaque, stable thread UUID for one owner and placement. Intelligence holds the user-facing interaction history for the proposed pilot. A new session can reopen it; the UUID is not an access credential. |
| Agent context | Existing agent. Use the same ID or an owner-scoped mapping. Its private state is not the displayed history. Choose history handling explicitly (§5). |
| Run | One AG-UI request/response with a distinct run ID. Not a durable job, a business transaction or evidence the user saw the result. |
| Business facts | Customer API via the approved agent. Recorded cards are historical, never fresh lookups on replay. |
| Operational evidence | aio-chat stores release, routing, access decisions, sanitized errors, timing and support references separately. No parallel message log. |

For the pilot, isolate tenants and environments into separate Intelligence projects; give each placement a distinct scoped user namespace within its project. Use a stable random mapping from the verified scope to `identifyUser().id`, not email or a client-supplied ID. Keep mappings stable across compatible releases. Use the configured agent key (e.g. `default`) within a placement-bound handler. Do not expose a global list of customers' agents. Do not use a single mutable Runtime instance whose project or credentials are switched between concurrent requests.

**What happens on a turn:**

1. The frame authenticates to our Runtime routes. Reject unauthorized requests before routing (including `/info`). `identifyUser` then supplies the already verified identity for thread ownership. Allow only required discovery, run/connect/stop and scoped thread operations. Block unused features and admin routes server-side. Scope new thread creation and all subsequent access, including subscribe and stop. Use a fresh thread UUID for new chat; pass an explicit `threadId` for reopen.
2. Validate the browser's run input **before** Runtime processing or recording. Apply input limits and map it to the placement's supported profile. Derive agent routing and permissions on the server. No secrets in messages, metadata, state, tool definitions or `forwardedProps`.
3. The Runtime calls the registered agent with AG-UI. The agent authenticates the service and checks the subject against its own business rules. Use existing workload identity plus a short-lived, audience-restricted subject assertion agreed with the agent team, outside AG-UI content. Never forward the app session or a broad user token. The agent team owns any exchange needed for its APIs.
4. Validate supported output before recording and display. With Intelligence, run/connect return connection information to the frame; the SDK receives AG-UI events directly from Intelligence over a scoped WebSocket. **Not all output traverses our HTTP handler on the way to the browser.** Verify the interception point using the recorded events, not just what renders. If prohibited data cannot be excluded, do not onboard that agent/data class.
5. Reopen by connecting to the same thread, not reissuing a prompt. Replay renders recorded data without running tools or refreshing a status. Fetch a new status only when the user explicitly asks.

## 5. Remote agent compatibility: one read-only profile

**Use AG-UI 1.0, not a second streaming protocol.** A remote endpoint accepts a JSON `RunAgentInput` via POST and responds with `text/event-stream`. See the [synthetic exchange](spikes/copilotkit/status.json). Require the following limited application profile on top of the protocol:

- **Input:** protocol version, stable `threadId`, unique `runId`, ordered messages and a bounded text question. No client tools, uploads, arbitrary state, system instructions, unapproved context or credentials. Treat user-supplied history as untrusted, not proof of consent, identity or prior tool results.
- **History:** start with a stateless agent receiving bounded conversational history. Agree on a limit and offer a new chat when reached. For an agent with existing checkpoints, agree on the new-message subset and mapping instead. Never append the entire transcript to its stored history again. Verify on turn two and after reopening.
- **Events:** support lifecycle and text, plus optional `ACTIVITY_SNAPSHOT` with `activityType: "aio.status.v1"`. Validate IDs, event order, size, field types and allowed sources. Ignore unknown display enhancements safely; an unsupported request for input or a tool action cannot succeed silently. Exclude raw tool payloads, internal state and reasoning from this integration. Require safe text even without the renderer.
- **Termination:** distinguish success, cancellation, `RUN_ERROR` (including before start), unsupported interrupts, timeout and EOF without a terminal event. Do not convert partial output into success. No automatic turn retries. Stop is best effort; it does not undo business actions.
- **Read-only means downstream permissions.** Use an agent deployment with read-only capabilities and least-privileged API access. An empty frontend tool array cannot prevent an agent from executing its own tools. Do not integrate an endpoint with ungoverned write access under this profile.

The status card is a reviewed component, not agent-authored markup. The approved adapter maps a business API result to a status enum, source key and checked-at timestamp. Labels, localization and support link come from the release. The text alternative and card should derive from the same result; a syntactically valid event is not evidence that a model told the truth. Render historical results as “Last checked …”. Never execute actions during hydration. Test an older card after a release change and rollback.

## 6. The experience under failure

| Situation | What the user gets | Service behavior |
|---|---|---|
| Panel cannot start | Host still works; ordinary support link | Time-bound bootstrap, safe error and correlation ID. No broken modal. |
| Send pending, then acknowledgement lost | Visible pending/uncertain state | Reconnect and check recorded history before offering manual resend. No automatic second POST. |
| Another tab already running | “An answer is already in progress” | On conflict, join the existing thread. No hidden queue. |
| Lost connection mid-answer | “Reconnecting” then restored answer or explicit incomplete state | Reopen the same thread. Reconcile by IDs, not raw event count. A dropped socket may need an explicit reconnect. |
| Runtime or agent terminated | Partial answer marked interrupted; ask again or get help | Reopening is not execution recovery. Never pretend a missing terminal event completed. |
| History service or WebSocket unavailable | Explain the interruption and offer support | Do not silently switch to process memory or create an alternate thread. |
| No longer authorized | Clear the chat and prompt sign-in where appropriate | Recheck placement and owner on renewal, replay and connect. Block further access. |
| User needs a person | Clear link to the host's approved support route | No implied live transfer, transcript sharing or fabricated ticket. Measure actual completion only with host confirmation. |

Design and test the launcher, focus return, keyboard navigation, screen-reader announcements, accessible colors, mobile keyboard, zoom, empty states, stop, new conversation and recovery. Announce sentences or completed answers rather than every token. Test the host under restrictive CSP, blocked third-party storage and restricted WebSockets.

## 7. Governance and service ownership

- **Data path:** enumerate what reaches the host, frame, Runtime, Intelligence (including dashboards, generated titles, realtime access, analytics and backups), agent, model and business API. Disable automatic thread naming, do not enable Memory, restrict dashboards and keep Inspector local to synthetic data. Check vendor processing even when a feature is not shown. Log no content, bearer credentials or raw subject IDs. Treat free text and replay data as sensitive even without identifiers.
- **Outbound identity:** Runtime defaults can forward browser headers. Sanitize requests, reconstruct trusted headers, use an explicit nonempty allowlist for server-produced fields and test what actually reaches the endpoint. Keep the project key server-only. Never trust an `x-*` identity from the browser. See [experiment findings](spikes/copilotkit/README.md).
- **Deletion:** block access while a request is processed. Coordinate provider history, agent-owned copies, derived data and mappings. Record confirmation or outstanding failure per owner before closing the request. Archiving is not deletion. Keep identifiers needed to finish deletion until confirmations arrive. Verify export, hold, retention and backup obligations before accepting regulated content.
- **Operations:** aio-chat owns service availability, experience regressions, first-line diagnosis and vendor escalation. The host owns sign-in and support fulfillment; the agent owner owns factual quality, domain access and backend incidents. Publish one incident path with non-content correlation IDs. Rate-limit per app and subject, bound concurrent runs, payloads and deadlines, and give operators a per-placement disable switch.
- **Delivery:** test synthetic journeys on each release. Pin SDKs, record agent contract and renderer versions, retain readers for historical content. Roll back our config and frame independently of agent deployments. A URL does not pin the remote implementation. Recheck compatibility on both teams' changes.

## 8. Invest in order of evidence

| Gate | Pass condition | Current evidence |
|---|---|---|
| 0. Open-source protocol | Remote fixture streams text and activity, same-process reconnect works without another agent call, selected headers only | [Local experiment](spikes/copilotkit/README.md) passed. Not a browser or durability test. |
| 1. Usable embed | One real host integration with synthetic identity; two-turn conversation, accessible status and text, stop, new chat, failure and support on desktop and mobile web | [Local prototype](../prototype/README.md) exercises the synthetic journey in Chromium at two widths. Still need real adopter, device, accessibility and baseline comparisons. |
| 2. Managed continuity | Same journey with Intelligence, two Runtime instances, second device, cross-user/tenant isolation, lost connection, runtime failure, logout during a stream, provider outage and deletion across stores | [Local evaluation](../prototype/INTELLIGENCE.md#local-results) passed synthetic replay, [SQLite grants](../prototype/server/access.ts) across a cold Runtime restart and two processes on one machine, independent browser contexts, cooperating-tab logout, grant revocation and API deletion. [Provider assurance](../prototype/assurance/README.md) tested mid-turn exit, overlap, API path and socket interruption. Active delivery continued after local grant withdrawal. Gate remains open: tenant/device tests, cluster-wide outages, revoking issued realtime access and retention. Follow the [provider decision checklist](research/copilotkit-and-ag-ui.md#what-would-change-the-decision). |
| 3. Limited production | Data and commercial review signed, named on-call owners, synthetic alerts, incident and recovery drills, approved performance/cost targets and rollback demonstrated | No patient data before this gate. |
| 4. Repeatability | A second team onboards a different read-only experience without a code fork or a platform engineer performing its setup | [Parcel](../prototype/orders.json) demonstrates different grants and UI on the same stack, not independent team onboarding. |

[Waypoint](../waypoint/README.md) now demonstrates independent service processes, an OIDC protocol flow with synthetic personas, a Python AG-UI agent and a subject-authorized business API. A model only selects intent. This required platform code for a new activity and registered deployment; it is not yet independent onboarding by another team.

Before the pilot, agree on a baseline and success thresholds with the adopter. Measure time from blank registration to first useful answer, engineering effort through launch, open latency, time to first useful result, reconnect success, incomplete turns, task success verified by the host, support completion and cost per resolved task (including provider, agent and operations). Report end-to-end failures even when another team owns the fix. A finished stream alone is not a completed task.

**Reopen scope only on evidence.** If a buyer needs writes, first design approval bound to an immutable operation, downstream idempotency and reconciliation of unknown results with the domain owner. If private access blocks adoption, solve connectivity. If approved history cannot be purchased, narrow the persistence requirement before building a shared runner. None of these require a general-purpose agent engine by default.

# Decision: CopilotKit for the experience, AG-UI for agents

**Proposed · sources checked 2026-12-21.** [Current design](../design.md) · [Local experiment](../spikes/copilotkit/README.md). Product and plan terms can change. This is not a purchase or compliance approval.

**Decision:** use the MIT TypeScript Runtime and React SDK now. Evaluate CopilotKit Intelligence **AG-UI Streams** (formerly Rich Threads) as the first production history option. Use its supported integration, not a new protocol in front of it. Do not adopt the entire Intelligence suite just to obtain history.

## Three things called “streaming”

| Boundary | What travels | Who owns it |
|---|---|---|
| Runtime → remote agent | [AG-UI 1.0 input](https://docs.ag-ui.com/spec/1.0/basic/run-input) in an [HTTP POST, SSE response](https://docs.ag-ui.com/spec/1.0/basic/transports/http-sse). A thread identifies a conversation; a run identifies one exchange. | Customer's existing agent, via `@ag-ui/client` `HttpAgent` in our Runtime. |
| Frame → OSS Runtime | CopilotKit [HTTP API](https://docs.copilotkit.ai/backend/runtime-endpoints): discovery, run and connect (SSE), stop and supported thread routes. | CopilotKit provider inside our frame. Not a host-app API. |
| Frame → Intelligence-enabled Runtime | Run/connect return JSON connection information when joining a stream. The SDK uses a scoped join token to connect **directly to Intelligence over WebSocket**, including replay and ongoing events. Thread metadata has realtime sync too. | [Intelligence delivery](https://docs.copilotkit.ai/intelligence/threads-explained). Account for browser egress, CSP, token expiry, dashboard access and enterprise proxies. The remote AG-UI contract need not change. |

**Recovery is not execution.** [AG-UI Streams](https://docs.copilotkit.ai/AG-UI-Streams) can replay supported interactions and reconnect to a live run after the browser closes. A dropped active socket can require reopening the thread. A dead Runtime or agent is not restarted from a checkpoint. The agent owner controls that separately. The [AG-UI lifecycle](https://docs.ag-ui.com/spec/1.0/events/lifecycle) distinguishes cancelled, failed and completed turns. Replayed events may be compacted; compare rendered meaning, not byte sequences.

## What we use, buy or decline

| Option | Value | Decision |
|---|---|---|
| [Open-source SDKs and TypeScript Runtime](https://docs.copilotkit.ai/concepts/oss-vs-enterprise) | React chat, hooks, tool and activity rendering, local Inspector and AG-UI adapters. TypeScript supports operation without Intelligence. | **Use.** Keep `@copilotkit/react-core/v2` and `@copilotkit/runtime/v2` inside the product. Host teams do not import these dependencies. |
| [Built-in OSS runners](https://docs.copilotkit.ai/backend/agent-runner) | In-memory is bounded, process-local and lost on restart. File-backed `SqliteAgentRunner` can survive restart on one instance but lacks the local thread read endpoints. | **Local only.** Useful for short experiments, not multi-instance delivery. A framework checkpointer alone does not restore the interactive UI. |
| [Local Intelligence preview](https://docs.copilotkit.ai/intelligence/self-hosting-local) | CLI-managed evaluation stack with saved threads and dashboard. On macOS requires Docker Desktop, not Colima. Developer plan qualifies. | **First synthetic comparison.** [Opt-in setup](../../prototype/INTELLIGENCE.md). Not a production license or evidence of successful recording. |
| [Cloud-hosted Intelligence](https://docs.copilotkit.ai/intelligence/intelligence-platform) | Cross-instance history, reconnect, thread controls and locking without operating those services. Adds a processor, a direct browser connection and a runtime dependency. | **Managed candidate after local evaluation.** Use a dedicated sandbox project. The [quickstart](https://docs.copilotkit.ai/intelligence/quickstart) requires `intelligence` **instead of** `runner`, not both. No dual writes to our own history. |
| [Self-hosted Intelligence](https://docs.copilotkit.ai/intelligence/self-hosting) | Same application APIs, customer-operated dependencies on Kubernetes or [AWS ECS](https://docs.copilotkit.ai/intelligence/self-hosting-ecs). | **Only if required.** Separate terms and operations. Not an MIT distribution of the managed service. |
| Existing history or custom shared `AgentRunner` | Can avoid vendor recording. Existing message snapshots may be enough if users only need completed turns. A custom runner must also solve ownership, reconnect, concurrency, retention and support. | **Fallback decision, not a second build.** If vendor terms fail, prefer an existing authorized history API with a reduced resume promise. Cost a shared runner only if full multi-instance replay is still mandatory. |
| [Memory](https://docs.copilotkit.ai/intelligence/memories), [Analytics](https://docs.copilotkit.ai/intelligence/analytics), [Channels](https://docs.copilotkit.ai/intelligence/channels) | Cross-thread recall, analysis of recorded interactions, Slack/Teams. | **Not required.** Avoid new long-lived personal data, distinguish vendor usage from verified task outcomes and do not add channel identities to the pilot. Verify what analytics is processed by default. |

[Plans](https://docs.copilotkit.ai/intelligence/plans) at review: Developer includes limited usage of Streams and Memory, with trial analytics. Full Product Analytics is Enterprise; production self-hosting requires Team Self-hosted or Enterprise. A free project is useful for evaluation, not evidence of production pricing, regulated-data support or rights to operate a service for others.

## Integration details to preserve

- **Pin compatible dependencies.** The npm metadata for [Runtime 1.93.1](https://registry.npmjs.org/@copilotkit/runtime/1.93.1) and [React Core 1.93.1](https://registry.npmjs.org/@copilotkit/react-core/1.93.1) references AG-UI client/core `1.0.5`. `/v2` is an import path, not the npm major. Use a lockfile in the actual application; review transitive licenses and retest the fixture on upgrades.
- **Identity:** [authenticate every route](https://docs.copilotkit.ai/auth) before dispatch; `identifyUser` scopes threads but isn't called on every route. Check placement independently. The [Runtime](https://docs.copilotkit.ai/backend/copilot-runtime) normally forwards authorization and eligible `x-*` headers. Strip and rebuild trusted headers before dispatch; test a positive allowlist. [Agent middleware](https://docs.copilotkit.ai/agentic-protocols/ag-ui-middleware) is an extension point, not proof of what was recorded.
- **Privacy:** [bringing your own threads](https://docs.copilotkit.ai/intelligence/bring-your-own-thread-system) still creates a **separate** recording of supported messages, tools, state and UI. Deletes are not synchronized. The [thread guide](https://docs.copilotkit.ai/intelligence/threads-explained) documents first-message-derived titles; set `generateThreadNames: false`. [OSS telemetry opt-out](https://docs.copilotkit.ai/telemetry) does not disable Intelligence recording.
- **History:** [explicit thread IDs](https://docs.copilotkit.ai/threads-lifecycle) distinguish reopening a known thread from a fresh mount. [Full message history](https://docs.copilotkit.ai/backend/message-history) is forwarded by default. Test the second turn against the agent's actual state model. [Activities](https://docs.ag-ui.com/spec/1.0/events/activity) carry structured data; the corresponding renderer must still exist on replay.

## What would change the decision

Run the same synthetic scenario before and after enabling Intelligence. Keep the agent, host contract and UI unchanged. Record evidence and owners for these checks before contracting:

1. **Compatibility:** does the frame render the same text and status after a reload, a runtime change and a second-device login? Test two simultaneous sends, interruption, WebSocket blocking, vendor outage and recovery. No duplicate agent call on reconnect.
2. **Security:** test two tenants with colliding app-local IDs and two users per tenant. Verify discovery, list, read, run, stop, replay, subscriptions, logout and account switch. Determine actual expiry/revocation of existing realtime access. Inspect recorded inputs, outputs and dashboards with synthetic markers; verify prohibited fields are absent.
3. **Operations and exit:** obtain evidence for allowed regions, support access, subprocessors, data use, deletion including backups, export fidelity and retention. Demonstrate reopening an exported example or document the accepted loss of rich history. Ask for applicable contractual protections, including a BAA if required. Do not assume eligibility.
4. **Economics:** confirm permitted embedding/resale, project limits, charging unit, overages, support and outage terms. Price expected and burst traffic using measured runs and storage per resolved task. Compare to the cost of operating equivalent history, not just a database bill.

If managed hosting alone fails, evaluate the commercial self-hosted option. If recording itself or the commercial model is unacceptable, return to the OSS history decision above. If only disconnected execution recovery fails, narrow the promise or require an agent with that capability; changing transcript storage won't solve it.

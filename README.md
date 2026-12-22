# aio-chat

A managed, governed conversation experience that enables application teams to deliver AI assistants inside their existing products, using their existing agents, identities, data, and business systems.

**Status: local working web prototype, 2026-12-22.** No hosted service or published SDK. Synthetic data only.

[Try Juniper pharmacy and Parcel order tracking](prototype/README.md) — two independent host portals using the same isolated React frame, CopilotKit Runtime integration and two synthetic AG-UI agents. No API key needed.

```sh
cd prototype
npm ci --ignore-scripts
npm run build
npm start
```

Open http://127.0.0.1:4173 for **Ask Juniper** or http://store.localhost:4176 for **Ask Parcel** in Chromium. Compare **Data exposure** on each page. See [what crosses each boundary](prototype/README.md#what-crosses-each-boundary) for the governance walkthrough.

**Optional:** [Evaluate Intelligence locally](prototype/INTELLIGENCE.md) using the CopilotKit CLI (Docker Desktop or explicit Podman selection). Both experiences passed synthetic recording, replay and WebSocket tests on Podman. [Try account continuity](prototype/README.md#return-to-a-conversation) across logins and Runtime restarts: SQLite stores access metadata, Intelligence stores the conversation. See [results and remaining limits](prototype/INTELLIGENCE.md#local-results).

**Provider decision:** [Milestone 4](prototype/assurance/README.md) supports a constrained synthetic pilot. An already joined stream continued after grant revocation; no immediate-revocation guarantee.

**Independent application:** [Run Waypoint](waypoint/README.md) — a separate FastAPI host, OIDC sandbox, Python AG-UI agent and authorized inventory API. Optional local Qwen inference and local Intelligence. No real employee data.

## The first integration

An application team registers an existing read-only AG-UI agent, adds a server route that vouches for its signed-in user, and mounts a themed web embed. The user can ask a question, reopen the conversation, see when the answer was last checked and reach the application's existing support channel.

- **aio-chat operates the experience:** the isolated embed, session boundary, approved agent routing, accessible components, diagnostics and releases.
- **CopilotKit open source provides** the React chat UI, TypeScript Runtime, AG-UI integration and local Inspector.
- **CopilotKit Intelligence is the proposed managed history provider**, subject to a pilot and data review. It adds replay and reconnect, not agent execution recovery.
- **The application and agent teams retain** sign-in, agent hosting, model choice, domain permissions, tools and business outcomes.

No new agent engine, worker fleet, streaming protocol or parallel transcript store.

## Read next

1. [Managed chat design](docs/design.md) — product boundary, integration contract, data flow and pilot gates.
2. [CopilotKit and AG-UI decision](docs/research/copilotkit-and-ag-ui.md) — source-backed options, limits and commercial questions.
3. [Run the open-source experiment](docs/spikes/copilotkit/README.md) — synthetic remote agent, streamed text, a status card payload and in-process replay. No API key needed.

The [original platform design](docs/archive/design.md), [generative UI directions](docs/archive/generative-ui-directions.md) and [UI research](docs/research/generative-ui-landscape.md) remain available for context. They are not the delivery plan.

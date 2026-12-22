# Compare the open-source Runtime with local CopilotKit Intelligence

**Synthetic evaluation only.** [Local results](#local-results) cover the CLI evaluation release, not the hosted or commercial self-hosted service. No model needed. `npm start` and `npm test` always use in-memory history for the demo, even after local setup. `npm test` also checks the real Intelligence SDK against a small HTTP fixture; that fixture does not run Intelligence, store events or serve WebSockets.

## Local results

2026-12-22 · Apple Silicon · rootful Podman · CLI 5.1.0 · local release 1.1.0 · Runtime/React Core 1.93.1 · AG-UI 1.0.5 · Chromium. One local project, synthetic accounts, two HTTP agents, no model. The CLI installed a k3d cluster inside the VM. No separate cluster setup required. The build passed, as did `npm test` (17 tests) and `npm run test:intelligence` (15 tests). The live suite replaces the two offline-only configuration and stand-in HTTP tests; these are overlapping suites, not 32 distinct scenarios.

| Experiment | Observed | Limit |
| --- | --- | --- |
| [Browser journeys](tests/embed.spec.ts) | Both viewport widths restored the original card time and message order. Reopening during a slow reply completed with one run request. Stop, support fallback and the generic error path worked. | Reattaching to a running response is not recovery of a dead agent. |
| [Recording boundary](tests/agent.spec.ts) | The stored events and messages contained the accepted turns, but neither the rejected field marker nor forged browser history. The blocked turn produced an error, not a third card. No truncated or undecodable inspect rows. Browser socket checks confirmed local delivery and replay of the error. | Evidence for these payloads on these APIs only. The raw response reaches the middleware. Earlier allowed text remains visible. |
| [New Runtime, same identity](tests/agent.spec.ts) | A second Runtime in the same test process listed nothing until supplied the existing owner grant. With only that metadata, reconnect made no agent call. Turn two sent both questions to pharmacy and only the current question to shipping. | Tests independent Runtime objects, **not** durable grants or device login. The demo still loses its authorization map on restart. |
| [Sign-out during `/slow`](tests/embed.spec.ts) | Before the fix, eight more text deltas and a card arrived in another tab after logout. The host now broadcasts sign-out on its own origin. A regression test verifies the frame is removed, launcher disabled and observed run socket closed. | Cooperative client cleanup only. It does not invalidate outstanding join tokens, revoke remote clients or prove backend cancellation. |
| [Deletion](tests/agent.spec.ts) | Deleting each disposable agent-test thread removed it from the list. Both message and event reads subsequently returned 404. Expect SDK error logs for these intentional reads. | Not proof of erasure from logs, backups or other systems. Browser tests create additional synthetic records; the suite does not purge the project. |

**Recommendation:** continue with Intelligence as an opt-in history provider. Next test persistently authorized access across a process restart without duplicating transcripts. Require independent evidence of provider-side revocation, retention and export before using customer data.

## Choose the right installation

- [Local evaluation](https://docs.copilotkit.ai/intelligence/self-hosting-local): the published macOS guide describes **Docker Desktop**, not Colima. CLI 5.1.0 also has an explicit Podman option (see below). A Developer account qualifies for a renewable 30-day evaluation. This preview includes AG-UI Streams and a local dashboard, not User Memory or Product Analytics. Installation, licensing and updates need internet access. The account used for licensing is distinct from the local dashboard login.
- [Team self-hosting](https://docs.copilotkit.ai/intelligence/self-hosting): a separate licensed Kubernetes/Helm deployment with Postgres, Redis, ingress and OIDC. Colima/k3s is **not** an alternative engine for the evaluation CLI. Do not provision a cluster just to try history.

## First run on macOS

Choose **one** engine. The account login, container engine, local Intelligence stack and app connection are separate. A successful `whoami` does not mean a local project exists.

### Podman (CLI 5.1.0)

With the Podman machine running and its Docker-compatible socket available, set this in the terminal you use for **all** `copilotkit local` commands:

```sh
export COPILOTKIT_LOCAL_ENGINE=podman
podman machine list
podman ps
```

On this Mac, the CLI detected the Podman socket and requested that opt-in. With it set, setup reached a check for **4 GiB available to new containers**, not just 4 GiB allocated. A 2 GiB rootful VM with 5 CPUs failed that check. The entire pilot ran on a 6 GiB VM with 5 CPUs and a 100 GiB disk. This is an observed configuration, not a minimum. Skip the resize below if already provisioned. Resizing stops all workloads on the VM; only do this after checking both rootful and rootless connections and coordinating downtime. Record the old allocation first.

```sh
podman machine stop podman-machine-default
podman machine set --memory 6144 podman-machine-default
podman machine start podman-machine-default
```

### Docker Desktop (documented macOS preview)

The published guide specifies **4 CPUs, 12 GiB RAM and 40 GiB free disk** for this path. Unset `COPILOTKIT_LOCAL_ENGINE`, start Docker Desktop and verify that `docker info` resolves to Docker Desktop. No need to change Colima.

### Common setup

Run these from `prototype/` in your own terminal. The CLI requires a person to review and accept the agreement. Declining it leaves the OSS path available.

```sh
npm ci --ignore-scripts
npm run build
npx playwright install chromium --only-shell
npx copilotkit@5.1.0 login
npx copilotkit@5.1.0 local accept-terms
npx copilotkit@5.1.0 local setup
npx copilotkit@5.1.0 local status
npx copilotkit@5.1.0 local connect
# After reviewing the connection preview:
npx copilotkit@5.1.0 local connect --approve-connection
```

Select an evaluation organization. Do not provide a model or import samples. `local connect` with approval writes the app's `.env` (ignored by Git). Never paste its contents into a ticket or chat. Use the CLI's own local project, not a cloud key. [The loader](server/local.ts) reads only `CPK_INTELLIGENCE_API_KEY`, `INTELLIGENCE_API_URL` and `INTELLIGENCE_GATEWAY_WS_URL` from this file, **only on explicit opt-in**. Both URLs must be bare loopback origins (`http://localhost:PORT`, `ws://localhost:PORT` or IPv4 `127.0.0.1` equivalents). Missing or mixed configuration fails startup. This limits configured destinations, not machine-wide egress; trust the local services and inspect traffic before making stronger claims.

```sh
# With the stack healthy and both demo apps stopped:
npm run test:intelligence
# Then explore both apps manually:
npm run start:intelligence
```

Use the [same browser walkthrough](README.md#show-an-application-owner). Confirm **Local Intelligence** in the frame and `local-intelligence` in each host's **Data exposure** view. The test command starts the demo server, **not** the licensed stack. It creates synthetic records that can outlive the process. `npx copilotkit@5.1.0 local login` opens the dashboard. Only approve sign-ins you initiated. Stop the demo with Ctrl+C. `npx copilotkit@5.1.0 local stop` preserves the data; use `local start` to resume. `local cancel` restores CLI-managed connection settings, not data. Do not commit keys, join tokens, traces or dashboard exports.

## What the comparison tests

| Boundary | OSS default | Opt-in evaluation |
| --- | --- | --- |
| Runtime | `InMemoryAgentRunner`, `identifyUser` | `CopilotKitIntelligence` **instead** of a runner, same opaque owner and static display name, generated titles disabled |
| History | Local metadata and owner-scoped messages | `createThread`, `listThreads` filtered against local owner grants, `getThreadMessages` scoped to that owner. Only the first provider list page is shown. No second transcript. |
| Transport | HTTP SSE | HTTP join credentials; Runtime and browser connect to the local gateway separately. Only its configured WS origin is added to frame CSP. Don't record the join response in logs. |
| Evidence | Stream and replay payloads, actual agent request bodies | Same browser journeys plus received socket frames, actual agent requests, and test-only `getThreadEvents` / `getThreadMessages` readback. An HTTP 200 alone cannot pass. |

The [agent tests](tests/agent.spec.ts) require successful cards, then an error for `/blocked`, no leaked private marker or fabricated history, complete inspect results and no extra invocation on reconnect. An unavailable inspect endpoint, incomplete logs or unrecognized payloads are **unresolved evidence**, not a pass. Check the dashboard independently. Inspecting event and message APIs cannot prove absence from provider logs, backups or analytics. The SDK may log provider errors. Never use sensitive input.

**Not a durability or tenant certification.** The two synthetic apps share one evaluation project, not a production tenancy boundary. Account mappings and thread grants are intentionally process-local. Restart or logout loses app access, **not necessarily the stored data**. Reopening within a process is not proof of cross-device identity, active socket revocation or agent recovery. Before adoption verify separate tenant projects, stable identities, two Runtime instances, second device, network loss, revocation while streaming, export/deletion and retention, and commercial terms against the [decision checklist](../docs/research/copilotkit-and-ag-ui.md#what-would-change-the-decision).

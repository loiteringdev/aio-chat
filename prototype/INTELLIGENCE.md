# Compare the open-source Runtime with local CopilotKit Intelligence

**Synthetic evaluation only. Live stack not verified.** No model needed. `npm start` and `npm test` always use in-memory history for the demo, even after local setup. `npm test` also checks the real Intelligence SDK against a small HTTP fixture; that fixture does not run Intelligence, store events or serve WebSockets.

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

On this Mac, the CLI detected the Podman socket and requested that opt-in. With it set, setup reached a check for **4 GiB available to new containers**, not just 4 GiB allocated. A 2 GiB rootful VM with 5 CPUs failed that check. Try 6 GiB with no other workloads, then retry setup. This is a starting allocation, not a verified end-to-end minimum. Resizing stops all workloads on the VM; only do this after checking both rootful and rootless connections and coordinating downtime. Record the old allocation first.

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

# Milestone 4 — provider decision

**Use Intelligence for a local, synthetic, read-only pilot. Do not approve immediate-revocation workloads, unattended work or production data.** No new gateway or execution engine. Evidence: CLI 5.1.0 / local 1.1.0 on Podman, Runtime 1.93.1, Node 26, Chromium. This is not evidence for other deployments.

Stop the demo servers but leave the [connected stack](../INTELLIGENCE.md) running. From `prototype` run `npm run build && npm run assure`. The opt-in suite runs one memory timing journey, then eight local Intelligence experiments. It creates synthetic records and kills only disposable child processes. Some browser records and local grants persist. Expect SDK logs for the deliberate lock conflict; these can include opaque IDs. Keep logs and ignored Playwright output private.

| Experiment | Observation | Implication |
|---|---|---|
| [Grant withdrawal](browser.spec.ts) during `/slow` | History immediately checked after delivery no longer offered the chat. The **already joined** browser received 48 more characters and the card over ~5.8 s. [Two replicas](../tests/continuity.spec.ts) separately deny new connect, run, stop and delete. | HTTP authorization isn't continuous authorization of direct sockets. The observed duration is **not** a maximum. SDK `ThreadConnectionResponse` describes a short-lived join but gives no lifetime. Get contractual TTL, reconnect checks, device/session invalidation and active-disconnect controls from vendor before relying on revocation. No token replay or inspection required. |
| [Gateway interruption](browser.spec.ts) | Cut the browser socket on the first text event. Explicit panel reopen reattached, original card and one user turn, one run submission. | Not transparent recovery, nor a gateway restart. Never automatically retry a user action. |
| [API interruption](process.spec.ts) | Severed one Runtime's local API relay. Listing and creation returned 502, restoring the connection recovered the identical list. | No fallback history. The shared cluster stayed online. |
| Agent connection closed mid-turn | Recorded `RUN_ERROR`, no finish. | Handle as interrupted, not a failed business transaction. |
| Runtime killed after first persisted delta | After 10 s the recorded log still ended at text content, without a terminal event. Another Runtime got HTTP 200 on connect. | A join is not completion. Don't claim recovery of execution or automatic lock release. Need an incomplete-turn UX and measured stale-lock bounds before a real pilot. |
| Two logins and two independent Runtimes, overlapping turns | Second attempt returned 409; one start, one finish, one user message. | Preserve conflict; prompt users to refresh. Not a simultaneous-start or exactly-once guarantee. |
| Offline inspection | [Export experiment](process.spec.ts) saved synthetic text, approved card with original time, IDs and run outcomes (including interruption) and opened escaped HTML offline after checking for incomplete inspection results. | Find `synthetic.json` and `inspection.html` under `test-results` after this suite. Only a projection, not import, backup, byte-for-byte replay, tools, or a supported production export guarantee. Depends on inspection access. |

## Local timings

Three fresh browser contexts per mode, one machine, serial except for the overlap experiment. Medians in ms (first evaluation); fixture emits words 110 ms apart. Open includes iframe load and session setup through enabled input. First text includes browser fill, submit and observation. Replay includes reopen through enabled input and visible card. Exchange/create are individual HTTP response timings; millisecond resolution. Use for orientation only, **not** service latency targets or load capacity.

| Mode | Open | Exchange | Create | First text | Replay 1 turn | Replay 3 turns |
|---|---:|---:|---:|---:|---:|---:|
| Memory |137|1|1|199|85|85|
| Local Intelligence |185|1|6|297|134|140|

A second full run with the Waypoint services resident also observed 48 additional characters and the card after revocation, and the same partial event sequence 10 seconds after Runtime exit. Repeat medians (open / exchange / create / first text / replay 1 / replay 3, ms): memory **135 / 1 / 1 / 197 / 81 / 82**, Intelligence **192 / 2 / 4 / 194 / 134 / 134**. First-text variance alone makes a fixed provider penalty inappropriate. These runs did not measure throughput or sustained concurrency.

# Local check: OSS Runtime → remote AG-UI agent → replay

[Design gate 0](../../design.md#8-invest-in-order-of-evidence) · No API key, model, Intelligence account or patient data. This is an isolated experiment, not application code or a production authentication example.

[status.json](status.json) is a synthetic test fixture. Its `input` is an AG-UI run request. Each item of `events` is one SSE `data:` payload. The enclosing object is test packaging, **not** a new wire format. [check.mjs](check.mjs) starts a loopback HTTP fixture agent, calls the real TypeScript Runtime v2 handler in memory and reconnects to the same thread.

## Run from the repository root

Use a recent Node.js with JSON import attributes (tested on Node 26.15.0). Install only in a fresh temporary directory. Network needed for npm, not the experiment itself.

```sh
scratch=$(mktemp -d)
cp docs/spikes/copilotkit/{check.mjs,status.json} "$scratch/"
(
  cd "$scratch" &&
  npm init -y >/dev/null &&
  npm install --ignore-scripts --no-audit --no-fund --save-exact \
    @copilotkit/runtime@1.93.1 @ag-ui/client@1.0.5 @ag-ui/core@1.0.5 &&
  node check.mjs
)
```

## Observed 2026-12-21

```text
run: received the expected text and status activity
connect: received the expected text and status activity
One agent call; only the selected application header was forwarded.
```

- The original input and six events also passed a separate check against the [official AG-UI 1.0 JSON Schema](https://ag-ui.com/spec/1.0/schema.json) using the `RunAgentInput` definition and root event schema. The script exercises the SDK path, not that external schema check.
- Connect required `threadId`, `runId` and `messages` in this handler. Replay added message snapshots. The Runtime included input in `RUN_STARTED` even though the fixture agent did not. Never place secrets in the run input.
- In the initial local check, `forwardHeaders: { allow: [] }` still forwarded synthetic authorization and a custom test header. The positive allowlist in the script forwarded the selected header without those two. In production, replace caller-provided values with trusted server values before invoking the handler.
- This verifies a completed turn in **one process**. It does not test React rendering, a real identity, persistence across restarts, multi-instance behavior, realtime WebSockets or cloud recording. Those are separate [pilot gates](../../research/copilotkit-and-ag-ui.md#what-would-change-the-decision).

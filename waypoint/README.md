# Waypoint — independent employee IT integration

**Loopback development only. Never use real employee data.** The identity provider runs the OIDC authorization-code flow with PKCE, but its login screen is a **public synthetic persona selector**. Anyone with access to the sandbox can choose either account and see its shared history. Use a trusted local machine, not a shared host, tunnel or public deployment.

## Run

Requires Node 26.15, npm, uv and Python 3.13. From the repository root:

```sh
cd prototype
npm ci --ignore-scripts
npm run build
npx playwright install chromium --only-shell
cd ../waypoint
npm ci --ignore-scripts
uv sync --frozen --python 3.13
node run.mjs
```

Open **http://waypoint.localhost:4180** in Chromium (not `localhost:4180`). The default is model-free: a deterministic intent check, the real HTTP agent, OIDC and business API, and in-memory history. No Juniper/Parcel server needed. Stop this launcher with Ctrl+C before changing modes:

```sh
node run.mjs --intelligence          # existing connected local Intelligence, no model
node run.mjs --model                 # local Qwen, in-memory history
node run.mjs --intelligence --model  # both
```

- `--intelligence` requires the [local CLI project and stack](../prototype/INTELLIGENCE.md). The Node chat service alone loads `prototype/.env`. Both its SQLite access store and provider history persist across launches. Host and issuer sessions do not. No automatic transcript fallback.
- `--model` requires `llama-server` on PATH and the existing `qwen2.5:3b` GGUF in the default `~/.ollama/models` manifest layout. No implicit model download, cloud inference or Ollama daemon. Check license and machine capacity before installing weights. Wait for `http://127.0.0.1:4186/health` to report ready. When enabled, a model failure interrupts the turn; it doesn't switch to keyword matching. Only the current question and fixed classifier instruction go to the model, not device records. Free text may itself contain identifiers.
- The launcher creates ephemeral application, agent and API credentials and signing keys. Each service has a separate process; no container or Kubernetes additions. This is a convenience launcher, not a process supervisor or a secret manager.

## Walkthrough

1. Sign in as **Alex Morgan**, open **Ask Waypoint IT**, choose **New chat** if an old conversation is present, then ask **Show my assigned devices**. Expect `LAP-10482` and `MOB-20641`. Note the time on the card.
2. In a private browser window, choose **Sam Rivera**. Ask the same question. Only `LAP-35109` belongs to Sam. Ask **When does my warranty expire?** The agent gets one current question, not old cards or chat text. It fetches current data again.
3. Sign out of Alex's portal, then sign in as Alex again. The reopened card is historical: the original timestamp is retained. Use a new question for fresh data. Review [Data exposure](http://localhost:4181/exposure.json) and compare it with [the experience spec](../prototype/waypoint.json). Deployment selects the actual model mode in the manifest.

With Waypoint running, from another terminal at the repository root:

```sh
(cd waypoint && uv run --frozen python -m unittest -v)
(cd prototype && npm run test:waypoint)
```

Run Playwright suites sequentially: they share an output directory. Do not rebuild the frame during a run. Tests open new synthetic threads and delete only their own explicit test chats when using Intelligence; automatically created empty threads can persist. No project-wide cleanup.

## What the integration required

| Process | Contract |
|---|---|
| [Issuer](issuer.mjs) · 4185 | `oidc-provider`, one registered redirect, code + S256 PKCE. Synthetic login and first-party consent, no passwords. Development in-memory state. |
| [Portal](portal.py) · 4180 | FastAPI + Authlib. Validate OIDC response via discovery, state and nonce. Store a server-side login behind an HTTP-only cookie. Browser `POST /chat/session` supplies **no identity**. Host checks origin and login, then vouches for its configured origin, placement, subject and absolute expiry. |
| [Chat service](../prototype/server/waypoint.ts) · 4184 | Authenticated `POST /v1/sessions` returns `{reference, code}`. Keep the reference on the host, reuse it on subsequent requests, and revoke it via `POST /v1/logout`. Only a one-use code goes to the page. Host logout is not global IdP logout. |
| [Embed](portal.js) and [frame](../prototype/server/http.ts) · 4181 | Dynamic import of `/embed.js` from the registered frame origin; no React, CopilotKit or AG-UI dependency in the host page. Apply explicit frame/script CSP. Same frame, Runtime authorization, history and middleware as Juniper/Parcel. |
| [Agent](agent.py) · 4182 | Python `ag-ui-protocol` 1.0.0. Service authentication plus a signed inventory assertion on the final HTTP hop only. Validate the current-question-only profile. Return text and `device.inventory.v1` over SSE. No tool execution or agent memory. |
| [Model](run.mjs) · 4186, optional | Local Qwen 2.5 3B with two allowed outputs: `equipment` or `other`. It cannot select a principal, URL or device ID. The response text is templated. |
| [Business API](business.py) · 4183 | Separate service credential **and** 30-second RS256 subject assertion, bound to issuer, API audience, run ID and `devices:read:self`. The inventory endpoint has no caller-selectable employee parameter. It alone chooses the records. |

## Evidence and limits

- [Browser tests](../prototype/integration/waypoint.spec.ts) passed both deterministic/in-memory and local-model/Intelligence paths. Independent contexts got different inventories, Sam couldn't open Alex's thread, logout invalidated Alex's bearer without ending Sam's access, and signing back in restored the original timestamp. The [API tests](test_inventory.py) cover wrong audience, issuer, scope, expiry, run, unknown employee and attempts to supply an employee selector.
- The delegated assertion is **signed, not encrypted**. The agent can read its opaque subject. The model need not see it. The inventory card **is** recorded in Intelligence. Inspected events and messages for the tested input contained the expected asset, not the checked employee name/subject, other account's asset, bearer or JWT markers. Not proof about arbitrary text, logs, other provider surfaces, or backups.
- Revoking a grant or logging out denies subsequent HTTP access. It does not recall already delivered data, issued assertions or joined provider sockets. A historical card can remain after business entitlements change. See [provider assurance](../prototype/assurance/README.md). Require a retention and access-review policy before handling real inventories.
- Not production SSO or delegation: local HTTP, trusted test host, one issuer, two public personas, no MFA, key rotation, global logout, distributed host session storage or replay cache for 30-second assertions. Host failure can lose the server revocation reference before credential expiry. Use workload identity, managed keys, authenticated TLS and your existing authorization server's supported flows in a deployment.
- This demonstrates process and language separation, **not** self-service onboarding by another team. The application integration needed a host backend route, logout hook and one mount. Platform work still included trusted registration, frame-origin mapping, scoped delegation and a reviewed [activity schema](../prototype/inventory.ts) and renderer. Next measure setup effort with a second team using an already approved component. No evidence yet for a one-hour adoption target.

In an additional local-model smoke check, Sam asked for Alex's laptops. The response explicitly described equipment assigned to the signed-in account and showed only Sam's asset. A geography question returned the limited-capability explanation. This checks examples, not general classifier accuracy. Names supplied **in the question** still flow through the model and history; the credential-boundary test deliberately uses a question without names.

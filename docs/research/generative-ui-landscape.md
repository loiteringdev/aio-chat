# Generative UI: the spectrum and what is open source

- **Status:** research note, 2026-12-21. It informed §10.3 of the [archived proposal](../archive/design.md). For current scope see the [managed chat design](../design.md).
- **Method:** claims were checked against primary sources (specs, repositories, release notes, official docs) by direct fetch on 2026-12-21. "Inference" marks judgement rather than a sourced fact. "Unverified" marks a claim that could not be checked.
- **Volatility:** this field moved fast in 2026. A2UI went from v0.8 to a stable v1.0, MCP Apps went from proposal to the standard every major host implements, and three products were deprecated or shut down (below). Re-check versions before relying on them.

---

## 1. The spectrum

Every framework surveyed now uses the same three bands. CopilotKit's docs call them **Controlled, Declarative and Open-Ended** ([CopilotKit overview](https://docs.copilotkit.ai/concepts/generative-ui-overview)), and LangChain's docs use the same words ([LangChain overview](https://docs.langchain.com/oss/javascript/langchain/frontend/generative-ui-overview)).

| Band | Who decides the layout | What the agent sends | What the client runs | Example standards |
|---|---|---|---|---|
| **Controlled** ("static") | The developer, per component | A tool call whose arguments are a component's props | Pre-built components | CopilotKit `useFrontendTool`/`useComponent`, AI SDK tool parts |
| **Declarative** | The agent, from a fixed vocabulary | A JSON description of a component tree, plus data | A renderer for a catalog of components, native per platform | **A2UI**, json-render, Adaptive Cards, OpenUI Lang |
| **Open-ended** | The agent or a tool author, freely | HTML/JS (or code that becomes it) | A sandboxed frame | **MCP Apps**, CopilotKit Open Generative UI, Google's generative UI |

Two refinements matter for a platform:

- **Declarative has two modes.** In **Fixed Schema**, the developer authors the component tree and the agent streams only data into it. In **Dynamic Schema**, the agent (or a secondary model) composes the tree ([CopilotKit A2UI](https://docs.copilotkit.ai/generative-ui/a2ui)). Fixed Schema is reviewable before release; Dynamic Schema is not.
- **Open-ended has two authors.** A **tool author** ships a predeclared HTML template with an MCP server, which can be hashed and reviewed (MCP Apps). A **model** writes fresh code at run time, which can't be reviewed in advance (Google's generative UI, CopilotKit Open Generative UI). The trust models differ even though the sandbox is the same.

## 2. Declarative tier

### A2UI: the anchor spec

- **Owner and license.** Started by Google, now at [a2ui-project/a2ui](https://github.com/a2ui-project/a2ui). Apache-2.0.
- **Maturity.** v1.0 is "current" and the spec calls it stable. It was marked current on 2026-11-06, and future breaking changes go to a new major version ([versions.json](https://github.com/a2ui-project/a2ui/blob/main/specification/versions.json), [v1.0 spec](https://a2ui.org/specification/v1.0-a2ui/)). v0.8 (launched 2025-12-15, [announcement](https://developers.googleblog.com/introducing-a2ui-an-open-project-for-agent-driven-interfaces/)) is deprecated.
- **Messages.**
  - Agent → renderer: `createSurface` (in v1.0 it can carry the initial tree and data model), `updateComponents`, `updateDataModel` (a JSON Pointer path; `null` deletes), `deleteSurface`, `callRendererFunction`, `agentFunctionResponse`.
  - Renderer → agent: `action`, `callAgentFunction`, `rendererFunctionResponse`, `error`.
- **Composition.** A flat adjacency list: each component has an id, children are referenced by id, and one is `root`. A reference that hasn't arrived renders as a placeholder, which is how progressive streaming works.
- **Catalogs.** Components come from a catalog identified by `catalogId` and defined in JSON Schema. A catalog can declare `allowedParents`/`allowedChildren` and carry instructions for the model. Catalogs can be mixed within one surface in v1.0. The Basic Catalog has 18 components.
- **Data binding.** `{"@path": "/x"}` reads the data model, `{"@call": fn}` calls a catalog function, and input components bind two ways. Validation is declared with `@checks`. `sendDataModel: true` attaches the whole data model to every outbound message.
- **Actions.** `action.event {name, userMessage, context}` goes to the agent. Functions declare `allowedCallers` and `requiresUserActivation`, and `openUrl` needs a user gesture.
- **Theming.** v1.0 removed `theme`/`primaryColor`. Branding belongs to the host's native theme.
- **Accessibility.** Label, description, `live` and `hidden` attributes are in the spec.
- **Security.** "Data, not code": schema-validated messages, strict and relaxed validation modes, no code execution, functions only from the catalog, and a catalog `$ref` is never fetched over the network.
- **Transports.** Transport-agnostic, but names AG-UI as "the standard transport binding for Agent–User Interaction". Extension specs exist for A2A and MCP, including rendering inside MCP Apps.
- **Renderers** ([SDKs](https://a2ui.org/concepts/sdks/)):

  | Renderer | Spec versions |
  |---|---|
  | Lit, Angular, React | 0.8, 0.9.1, 1.0 |
  | Flutter, SwiftUI | 0.9.1, 1.0 |
  | Jetpack Compose (`androidx.a2ui.compose`) | **0.9.1 only** |

  Agent SDKs exist for Python, TypeScript and Dart, with ADK and A2A adapters.
- **Flutter GenUI** ([flutter/genui](https://github.com/flutter/genui)) is deprecated in favour of the A2UI Flutter packages.

### How CopilotKit and AG-UI carry A2UI

- **CopilotKit** (MIT, v1.93.1, 2026-12-20) renders A2UI through `@copilotkit/a2ui-renderer`, with catalogs defined in Zod via `createCatalog`. Its default path is A2UI 0.9.
- **Its A2UI 1.0 engine** ("Components and surfaces") is **experimental**. It has React, Angular, React Native and Vue renderers. It doesn't support `callRendererFunction`, `callAgentFunction` or `allowedParents`/`allowedChildren` enforcement. A user action starts a new run ([docs](https://docs.copilotkit.ai/generative-ui/components/from-a2ui)).
- **AG-UI 1.0** (MIT; `@ag-ui/core` 1.0.0 shipped 2026-09-17) carries it two ways. Tool-call arguments stream as `TOOL_CALL_ARGS`. Native operations travel as **activity** events: `ACTIVITY_SNAPSHOT` and `ACTIVITY_DELTA` (RFC 6902), whose `activityType` is an open string that consumers must tolerate ([activity events](https://docs.ag-ui.com/spec/1.0/events/activity)).
- **AG-UI says it is "not a generative UI specification".** It is the transport for A2UI, MCP Apps and others ([AG-UI on gen-UI specs](https://docs.ag-ui.com/concepts/generative-ui-specs)). A draft "Generative User Interfaces" extension proposes a `generateUserInterface` tool fulfilled by a secondary generator ([draft](https://docs.ag-ui.com/drafts/generative-ui)).

### Other declarative work

| Project | Owner, license | Maturity | Wire format | Renderers | Note |
|---|---|---|---|---|---|
| [json-render](https://github.com/vercel-labs/json-render) | Vercel Labs, Apache-2.0 | 0.24.0, 2026-12-09 | Flat id map; JSONL of RFC 6902 patches ("SpecStream") | React, Vue, Svelte, Solid, React Native, PDF, email; `@json-render/chat` for Slack, Teams, Discord, Google Chat | Zod catalog; `catalog.prompt()` writes the system prompt. No A2UI interop. |
| [Adaptive Cards](https://github.com/microsoft/AdaptiveCards) | Microsoft, MIT | Schema 1.6; JS renderer 3.0.6, 2026-04 | Whole JSON card, no streaming | JS, .NET, iOS, Android | **Teams version conflict:** [Teams docs](https://learn.microsoft.com/en-us/microsoftteams/platform/task-modules-and-cards/cards/cards-reference) say 1.6; [Copilot Studio docs](https://learn.microsoft.com/en-us/microsoft-copilot-studio/adaptive-cards-overview) say Teams is limited to 1.5. Copilot Studio warns about stale, re-clickable submits. |
| [OpenUI](https://github.com/thesysdev/openui) (was Crayon) | Thesys, MIT | lang-core 1.3.1, 2026-12-17 | "OpenUI Lang", a non-JSON streaming DSL | React, Vue, Svelte, Angular, SwiftUI, Compose; channel compilers for Slack, Teams, Discord, Telegram, WhatsApp | Has an A2UI v1.0 client. Thesys's hosted C1 API is archived. |
| ChatKit widgets ([chatkit-python](https://github.com/openai/chatkit-python)) | OpenAI, Apache-2.0 | 1.6.6, 2026-12-02 | Whole widget JSON | ChatKit web only | Typed widget tree plus server action handlers. |
| "Open-JSON-UI" | Unverified | Unverified | Unverified | None found | AG-UI docs attribute it to OpenAI, but no OpenAI spec or repo was found. CopilotKit's page for it now serves A2UI. **Treat as non-normative.** |

## 3. Open-ended tier

### MCP Apps: the converged iframe contract

- **Owner and license.** The MCP project, [modelcontextprotocol/ext-apps](https://github.com/modelcontextprotocol/ext-apps). Moving from MIT to Apache-2.0.
- **Maturity.** Spec 2026-01-26 is stable; a draft continues. It was announced on 2026-01-26 as the first official MCP extension, standardizing the MCP-UI and OpenAI Apps SDK patterns ([announcement](https://blog.modelcontextprotocol.io/posts/2026-01-26-mcp-apps/)). `@modelcontextprotocol/ext-apps` 2.2.0 was published 2026-12-16.
- **Resources.** `ui://` URIs with MIME type `text/html;profile=mcp-app`. Tools link to a view through `_meta.ui.resourceUri`. `visibility: ["model", "app"]` controls who can call a tool, so app-only tools stay hidden from the model. `_meta.ui` also declares `csp` (`connectDomains`, `resourceDomains`, `frameDomains`, `baseUriDomains`), `permissions` (camera, microphone, geolocation, clipboard) and `prefersBorder` ([draft spec](https://github.com/modelcontextprotocol/ext-apps/blob/main/specification/draft/apps.mdx)).
- **Sandbox (normative).** A web host MUST render the view in an iframe on a **different origin** with `sandbox="allow-scripts allow-same-origin"`, served by a host-controlled server so the CSP is set in HTTP headers. The double-iframe proxy is no longer normative. A single iframe with a blob-URL shim is allowed and likened to Google's SafeContentFrame.
- **CSP default when none is declared:** `default-src 'none'`, `connect-src 'none'`, `img-src 'self' data:`, `frame-src 'none'`. The host MUST NOT allow undeclared domains.
- **Messages** (JSON-RPC over `postMessage`):
  - View → host: `ui/initialize`, `ui/open-link`, `ui/message`, `ui/update-model-context`, `ui/request-display-mode`, `ui/download-file`, `ui/set-view-state`, plus `tools/call`, `resources/read` and `sampling/createMessage`.
  - Host → view: `ui/notifications/tool-input`, `tool-input-partial` (streaming), `tool-result`, `tool-cancelled`, `size-changed`, `host-context-changed`.
- **Host context.** `theme`, `styles.variables` (standard CSS custom properties), `displayMode` (inline, fullscreen, pip), `containerDimensions`, `locale`, `platform` (`web`, `desktop`, `mobile`) and `safeAreaInsets`.
- **Security section.** The threat model covers malicious HTML, sandbox escape, unauthorized tool calls, exfiltration and phishing. Mitigations: auditable RPC, hashing and review of predeclared templates, user confirmation for app tool calls that aren't read-only, and limits. Saved view state MUST NOT enter model context.
- **Hosts.** Claude (web and desktop), ChatGPT ([OpenAI docs](https://developers.openai.com/apps-sdk/mcp-apps-in-chatgpt)), VS Code GitHub Copilot, Microsoft 365 Copilot, Goose, Postman and others ([client matrix](https://modelcontextprotocol.io/extensions/client-matrix.md)).
- **SDKs.** In the view: the `App` class and React hooks. In the host: the **AppBridge** module. **CopilotKit** ships `MCPAppsMiddleware` and an `MCPAppsActivityRenderer`, carried as AG-UI activity events ([docs](https://docs.copilotkit.ai/generative-ui/mcp-apps)). CopilotKit warns that a stable `serverId` is needed or restoring a thread breaks.
- **Isolation in practice.** Claude serves views from `{sha256(serverUrl)[:32]}.claudemcpcontent.com` ([docs](https://claude.com/docs/connectors/building/mcp-apps)). OpenAI uses `mcp-endpoint-<hash>.web-sandbox.oaiusercontent.com`. Google uses per-content hashed origins under `usercontent.goog` (SafeContentFrame, [post](https://bughunters.google.com/blog/beyond-sandbox-domains-rendering-untrusted-web-content-with-safecontentframe)). An MIT port, [`safe-content-frame`](https://www.npmjs.com/package/safe-content-frame), exists.
- **Native.** The spec gives no WebView guidance. Claude's design guidelines cover mobile inline cards and full screen with safe areas ([guidelines](https://claude.com/docs/connectors/building/mcp-apps/design-guidelines.md)).

### Around MCP Apps

- **MCP-UI** ([MCP-UI-Org/mcp-ui](https://github.com/MCP-UI-Org/mcp-ui), Apache-2.0) is now an SDK that implements MCP Apps. `@mcp-ui/client` is "the recommended SDK for MCP Apps Hosts". Its legacy resource types (`rawHtml`, `externalUrl`, `remoteDom`) still exist, and its legacy examples post with `'*'`, a pattern to avoid. No native SDK.
- **OpenAI Apps SDK** runs widgets through the MCP Apps bridge. `window.openai` survives as compatibility aliases plus extensions such as `setWidgetState` and `requestCheckout` ([docs](https://developers.openai.com/apps-sdk/build/chatgpt-ui)).
- **CopilotKit Open Generative UI** streams CSS, then HTML, then JS into a sandboxed iframe with no same-origin access, and lets it call "sandbox functions" the host registers ([docs](https://docs.copilotkit.ai/generative-ui/open-generative-ui)).
- **Shopify Remote DOM** ([repo](https://github.com/Shopify/remote-dom), MIT, 1.12.1) runs code in a hidden iframe or Web Worker and mirrors an allowlisted tree of custom elements into the host. It is the only route from sandboxed code to *host-native* components, but needs an on-device JS sandbox for native apps (inference).

### Google's generative UI

- **Research.** "Generative UI: LLMs are Effective UI Generators" ([arXiv:2604.09577](https://arxiv.org/abs/2604.09577)), with the [blog post](https://research.google/blog/generative-ui-a-rich-custom-visual-interactive-user-experience-for-any-prompt/) of 2025-11-18 covering Gemini's dynamic view and AI Mode.
  - **Architecture:** Gemini 3 Pro, a tool server (image generation, image search, web search), long system instructions, and nine post-processors. The post-processors fix JS parse errors and CSS directives, report client-side JS errors, escape attributes and strip citations.
  - **Output:** a single HTML file using the Tailwind CDN. The prompt forbids `window.parent`, `window.top` and web storage.
  - **Latency:** "a minute or two"; streaming roughly halves it.
  - **Openness:** the PAGEN dataset is released; the system prompt and code are not ([project page](https://generativeui.github.io/)).
- **Production (our own teardown of an AI Mode widget, not publicly documented).** The production widget is a hardened successor to the paper's approach:
  - model-written React, compiled on the server;
  - a pinned kit (React, Radix primitives, cva, clsx, tailwind-merge) from `widgetlibs.static.usercontent.goog`;
  - Tailwind CSS inlined, with theme tokens that fall back to host variables;
  - runtime `className` sanitizers that strip hardcoded colours, sizes and padding from kit components;
  - an `<iframe credentialless>` with the document shipped as data.
  - **Gaps seen:** the sanitizers don't cover raw SVG (hardcoded colours broke dark mode), and a sign bug in a physics readout shipped, which shows nothing checks whether the generated logic is correct.

## 4. Frameworks across the spectrum

| Framework | Controlled | Declarative | Open-ended | Web | Native | License | Watch |
|---|---|---|---|---|---|---|---|
| [CopilotKit](https://github.com/CopilotKit/CopilotKit) 1.93 | Yes | A2UI 0.9; 1.0 experimental | MCP Apps, Open Generative UI | React, Angular (0.x), Vue | React Native only; **no Swift or Kotlin** | MIT; threads and Slack/Teams Channels use paid "Intelligence" features | Angular is 0.x |
| [AG-UI](https://docs.ag-ui.com) 1.0 | transport | transport | transport | TS, Python, .NET first-party | Kotlin Multiplatform (community, 0.2.3); **Swift targets pre-1.0** | MIT | Native clients are community-maintained |
| [Vercel AI SDK](https://ai-sdk.dev) 7 | Typed tool parts | json-render | MCP Apps host helpers | Yes | via json-render React Native | Apache-2.0 | RSC `streamUI` is experimental and Vercel advises migrating off it |
| [assistant-ui](https://www.assistant-ui.com) | Tool UIs | A2UI over AG-UI activity; spec mode | Sandboxed widget frame | React, Vue | React Native | MIT | Converts specs to Block Kit and Adaptive Cards |
| [Tambo](https://docs.tambo.co) | Zod-registered components | Partial | No | React | Expo example | MIT | **Tambo Cloud shut down on 2026-10-31**; needs its own backend; no AG-UI, A2UI or MCP Apps |
| [LangGraph UI](https://docs.langchain.com/langsmith/generative-ui-react) | Yes | json-render, A2UI (via CopilotKit) | Server-shipped JS loaded into shadow DOM; MCP Apps | React | No | MIT | Shadow DOM isolates styles, not trust |
| [Hashbrown](https://github.com/liveloveapp/hashbrown) 0.10 | Yes | Own "Skillet" schema | JS sandbox (engine unverified) | Angular, React | No | MIT | Speaks AG-UI |
| [Microsoft Agent Framework](https://learn.microsoft.com/en-us/agent-framework/integrations/ag-ui/) | AG-UI hosting | — | MCP Apps compatible | — | — | MIT | Recommends CopilotKit as the frontend |

**Patterns that hold across them:**

- **Progressive rendering.** Arguments stream (`TOOL_CALL_ARGS`, AI SDK `input-streaming`, CopilotKit `inProgress`), so every component must render partial or undefined props.
- **Two human-in-the-loop models.** Either the model calls a tool and waits for a response (CopilotKit `useHumanInTheLoop`), or the agent raises a durable interrupt and a new run resumes it. AG-UI 1.0 interrupts end a run with `outcome.type: "interrupt"`, and the next run carries `resume: [{interruptId, status, payload}]` ([interrupts](https://docs.ag-ui.com/concepts/interrupts)).
- **Shared state.** AG-UI `STATE_SNAPSHOT`/`STATE_DELTA` with JSON Patch.
- **Registration.** Zod plus descriptions dominates. The description is what the model reads to choose a component.
- **Fallbacks.** Without a wildcard renderer, CopilotKit tool calls are invisible. A2UI drops unknown components as rejected operations.
- **Accessibility.** Every vendor says it can't be enforced for open-ended HTML.

## 5. Security notes for sandboxed UI

- **`allow-scripts allow-same-origin` is safe only on a different origin.** On the same origin it lets the document remove its own sandbox ([MDN iframe](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/iframe)).
- **Without `allow-same-origin`, the origin is opaque and `event.origin` is `"null"`.** Validate `event.source === iframe.contentWindow`, and never post with `'*'` ([MDN postMessage](https://developer.mozilla.org/en-US/docs/Web/API/Window/postMessage)).
- **Omit** `allow-top-navigation`, `allow-popups-to-escape-sandbox`, `allow-forms` and `allow-downloads`. Route links and downloads through host RPC with confirmation.
- **`credentialless`** gives an ephemeral context with no cookies or storage. It is Chromium-only, so it is defence in depth, not a control ([MDN](https://developer.mozilla.org/en-US/docs/Web/Security/IFrame_credentialless)).
- **Exfiltration.** A CSP without `default-src` can't stop prefetch-style exfiltration, and a wildcard `img-src` reopens it ([CSP spec](https://w3c.github.io/webappsec-csp/#exfiltration)). Image and markdown exfiltration through injected prompts is documented ([example](https://embracethered.com/blog/posts/2023/chatgpt-webpilot-data-exfil-via-markdown-injection/)). Private data, untrusted content and an exfiltration channel together are the "lethal trifecta" ([Willison](https://simonwillison.net/2025/Jun/16/the-lethal-trifecta/)). See also [OWASP LLM05:2025](https://genai.owasp.org/llmrisk/llm052025-improper-output-handling/).
- **Phishing inside chat** is named in the MCP Apps threat model. Inference: draw host chrome around every view, never let a view render credential or payment inputs, and treat `ui/message` and `ui/update-model-context` as untrusted input.

## 6. Conclusions for the design (inference)

1. **Make A2UI v1.0 the canonical UI model, and the platform catalog an A2UI catalog.** It is the only stable, vendor-neutral spec with native renderers, AG-UI as its named transport, and support in CopilotKit, assistant-ui, OpenUI and ADK. Controlled components become single-component A2UI surfaces, so one renderer stack serves both tiers.
2. **Store A2UI and MCP Apps payloads in the log, not framework-specific ones.** CopilotKit, json-render and OpenUI become renderers behind adapters.
3. **Compile to channels on the server.** A2UI to Adaptive Cards (1.5 until the Teams version conflict is resolved), Block Kit, numbered text for SMS and speech for voice. The pattern is proven by json-render, assistant-ui and OpenUI.
4. **Adopt MCP Apps as the contract for every sandboxed view,** including widgets the platform generates itself. Isolate the way Claude, OpenAI and Google converged: per-content hashed origins on a separate registrable domain, CSP in HTTP headers, minimal sandbox flags.
5. **Keep Google's additions for generated code:** a pinned kit, host theme tokens and sanitizers. Close its gaps with a compile-time lint and a rule that numbers the person acts on come from tool results, not from generated logic.
6. **Own the native clients.** CopilotKit has no Swift or Kotlin SDK, AG-UI's Swift SDK targets pre-1.0, and A2UI's Compose renderer lags at 0.9.1.
7. **Expect churn.** Tambo Cloud, Thesys C1, Flutter GenUI and RSC `streamUI` were all deprecated or shut down within a year. Keep adapters thin and run a conformance suite per renderer.

## 7. Not verified

- The origin and spec of Open-JSON-UI.
- Hashbrown's sandbox engine.
- Adaptive Cards features after 1.6, and which version Teams actually renders (the two Microsoft sources conflict).
- Whether CopilotKit's `voice` package and Open-JSON-UI support still ship.
- Browser support for the CSP `webrtc` directive.
- How ChatGPT renders MCP Apps on mobile.

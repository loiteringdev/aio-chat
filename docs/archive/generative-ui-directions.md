# Generative UI: directions beyond the current design

> **Archived proposal.** See the [current managed chat design](../design.md). This document is not the delivery plan.

- **Status:** proposal, 2026-12-21. Nothing here is part of [the design](design.md) yet. Each direction says what it would change there, and the spikes in [Iterating](#iterating) decide which ones get in.
- **Builds on:** §10.3 of the design (the four tiers), and the survey in [research/generative-ui-landscape.md](../research/generative-ui-landscape.md).
- **Conventions:** the same as the design. Section numbers (§) refer to `design.md`. Numbers are proposed defaults.

---

## The premise

§10.3 treats generative UI as **output**: the agent emits something, and the platform renders it safely on every surface. That is necessary, but it uses little of what makes this platform different. Most chat products have none of these three things, and this design has all of them:

| What the design already has | Where | What it makes possible for UI |
|---|---|---|
| **A durable, shared log** that every surface instance subscribes to | §5 | UI that stays live, is shared between people, and moves between devices |
| **Typed, immutable releases** with previews, replay and gates | §11 | UI generated and reviewed at build time, and regression-tested against real conversations |
| **A data class on every field**, and tokenized identifiers | §9 | Generated code that never contains PHI, so it can be collected, compared and reused |

The directions below each combine two or three of these. They are ordered by how much they change the design, largest first.

---

## 1. Generate widgets at build time, not at run time

**The recommendation to test first.**

### The observation

A generated widget is a function of the **shape** of its data, not of its values. The physics widget studied for this design would be the same code for any two charges. §10.3.8 already passes `data` by reference, so the code never needs real values.

### The direction

- **At build.** For each tool output schema an experience binds, `chat build` generates candidate widgets against persona data. Each candidate runs the full compile step: lint, bundle, render, accessibility check, and the provenance check (direction 3).
- **Review.** Candidates appear in the preview's gallery. A designer accepts, edits or rejects each one. Accepted widgets ship **inside the release**, hashed and pinned like connector view templates (§10.3.7).
- **At run time.** The agent asks for a widget by name, such as `ui_widget("refill_history.timeline", data)`. The worker loads the compiled artefact, so there's nothing to generate.
- **Run-time generation becomes the exception.** It's for requests no build-time widget covers, and stays off by default, as §10.3.8 has it now.

### What it solves

| Problem in §10.3.8 | At run time | At build time |
|---|---|---|
| Latency | Seconds to minutes; kept off the first-token path with a placeholder | None: the artefact exists |
| Review | Impossible: the code didn't exist before the run | A person reviews every widget before it ships |
| PHI gating | Needs a special policy (`no-generated-code-with-phi`) | The ordinary release review covers it |
| Replay | Re-renders a recorded artefact | The same, plus a diff between releases |
| Fit with bet 5 | An exception to "everything is a typed, versioned release" | Inside it |

### The harvesting loop

- **Collect.** Every widget generated at run time is kept as source, by purpose and data schema. Source holds only tokens and data references, never real values, so collecting it across conversations doesn't collect PHI. The lint already rejects literal identifiers.
- **Rank.** Widgets are grouped by purpose and data schema, and ranked by feedback (§10.5), by how often they're asked for, and by whether the person acted on them.
- **Promote.** The top candidates appear in the experience's next build as proposals for review. The model works as a designer proposing components, and production evidence decides which ones the catalog keeps.

### Changes to the design if adopted

- §10.3.1: split tier 4 into **4a, reviewed widgets** (built, on by default where the kit is supported) and **4b, run-time widgets** (off by default).
- §10.3.8: add build-time generation, the gallery, and the harvesting loop.
- §10.3.9: `no-generated-code-with-phi` applies to 4b only.
- §11.1: `ui.widgets: { built: "./ui/widgets/*", runtime: false }`, and a build check that every built widget passed review.
- §11.3: `chat widgets generate` and `chat widgets review`.

### Risks

- **Pass rate.** If few candidates pass the checks, review becomes a chore. Spike 1 measures this.
- **Schema drift.** A connector's output schema changes, and built widgets break. The build already snapshots connector schemas (§11.1), so a changed schema fails the build and lists the widgets to regenerate.

---

## 2. The agent emits intent; the platform chooses the tier

### The observation

Today the agent chooses between `ui_card`, `ui_surface` and `ui_widget`. It chooses without knowing which device the person is on, what they can perceive, or what policy allows. The platform knows all three.

### The direction

- **UI intents.** The agent emits an intent and its data, from a small, versioned vocabulary:

  | Intent | Meaning | Data |
  |---|---|---|
  | `show(entity)` | Present one thing | a record |
  | `list(items)` | Present several things | records |
  | `compare(options, by)` | Help choose between options | records, dimensions |
  | `explain(series)` | Show change or a relationship | a series, units |
  | `track(process)` | Show progress through steps | steps, current step |
  | `pick(kind, constraints)` | Ask for a value | a type such as date or choice, constraints |
  | `collect(fields)` | Ask for several values | a schema |
  | `confirm(action)` | Ask for approval of a write | the tool call |

- **Realization.** The worker resolves each intent to a realization: a built widget, a declarative template, a catalog component or text. It chooses by the target session's declared capabilities, policy, the data class, and the person's preferences. For `compare(plans, by: [cost, coverage])`:
  - a laptop gets a built comparison widget;
  - a phone gets a declarative comparison table;
  - Teams gets an Adaptive Card;
  - voice gets "Plan A costs $12 less a month and covers the same drugs. Want the details?"
- **Accessibility as selection.**
  - **Subject preferences.** These are stored per subject and follow them across devices: "prefer tables to charts", "larger text", "simpler language", "no animation".
  - **How they apply.** They are inputs to realization, not settings each renderer has to honour.
  - **Example.** A screen-reader user gets the table and never the chart. This makes N5 structural instead of something every component has to remember.
- **Re-presenting costs nothing.** Data is separate from presentation. So "show that as a calendar" re-realizes the same intent and data with another template: no run, no tool calls, no model cost. Add a `ui.represent` command `{surfaceId, realization}`.

### Changes to the design if adopted

- §10.3.1: the agent-facing API becomes intents. Tiers become realizations.
- §10.3.2: each catalog component, template and built widget declares which intents it realizes, for which data shapes.
- §10.3.4: realization replaces "what the agent is offered". The fallback chain becomes the realization order.
- §7 and §9: subject preferences, classed `confidential`.
- §5.2: the `ui.represent` command.

### Risks

- **Coverage.** A vocabulary small enough for a model to use well may not cover real turns. Spike 2 measures this.
- **Loss of control.** Some experiences need one exact layout. Keep direct component calls available as an escape hatch, which policy can restrict.

---

## 3. Every rendered fact must trace to its source

### The observation

The defining failure of generated UI is a confident, well-styled, wrong number. The production widget studied for this design dropped a sign. §10.3.1 states the rule "facts come from tools", but nothing enforces it.

### The direction

- **The provenance check.** This is a compile-time step for widgets and templates, which are deterministic, so it can be run.
  1. Render with the data.
  2. Extract every number, date, currency amount and identifier from the DOM.
  3. Require each to trace to a `data` path, verbatim or through a **declared formatter** from the kit: units, rounding, percentages, relative dates.
  4. Fail the step on any value that doesn't trace. Values the kit marks as display-only, such as axis ticks and slider positions, are exempt.
- **Formatters are kit functions.** A widget may not format a fact with its own code. This replaces trust in generated arithmetic with a short list of tested functions.
- **Provenance the person can see.**
  - Every value bound to a data path keeps a link to the tool result that produced it, in the log.
  - Tapping or hovering on "$14.20" shows "From Member Benefits, 2 minutes ago".
  - This generalizes the `citation` component (§10.5) from claims in text to values in UI.
- **The same check for declarative UI.** A dynamic-mode UI surface is checked for literal values that aren't bound to the data model.

### Changes to the design if adopted

- §10.3.8: the provenance step, between render and store.
- §10.3.2: formatters as catalog functions, with tests.
- §10.5: provenance as a trust signal, next to sources and confirmations.

### Risks

- **False failures** on values that are correctly derived but not declared, such as a sum. Answer: a derived value needs a declared derived field (§9.3), which is also the correct design.

---

## 4. UI surfaces that outlive the conversation

### The observation

The log already makes a UI surface durable, shared by every device, and addressable by id. Nothing requires it to stay inside the chat, or to be updated only by the agent.

### The direction

- **Live without the agent.**
  - **The binding.** A UI surface's data model can bind to a connector subscription or a webhook.
  - **The update.** When the refill ships, the platform appends `updateDataModel` to the existing status timeline. No run starts and no model is called.
  - **The result.** The card is current on every device that shows it.
- **Pinned to the host.** "Track this refill" pins the UI surface to a region of the host's page or app screen, outside the chat panel. CopilotKit's components-and-surfaces work already renders into page regions. The conversation becomes a way to create live, personal UI inside the product.
- **Compiled to the operating system.** §10.3.5 compiles UI surfaces to channel formats. The same step can target formats outside the chat:

  | Target | For |
  |---|---|
  | iOS Live Activity, Android widget | a refill's progress, live on the lock screen |
  | Apple Wallet and Google Wallet passes | a pickup code |
  | `.ics` calendar event | a vaccination or a pickup window |
  | Email | a receipt |

  Each is a new compiler from the same catalog, not a new feature. It runs through the app, which owns its push credentials, as notifications already do (§10.5).

### Changes to the design if adopted

- §10.3.3: data model bindings to connector events, with the class of the bound fields.
- §10.1: a host API to pin a UI surface: `chat.surfaces.pin(surfaceId, "#refill-status")`.
- §10.3.5: compiler targets beyond channels.
- §8: Cedar actions `ui.bind` and `ui.pin`.

### Risks

- **Lifetime and retention.** A pinned UI surface outlives the session that pinned it. It must follow the conversation's retention, and disappear when the conversation is crypto-shredded (§9.4).
- **PHI on a lock screen.** OS targets are visible without unlocking the device. They must show only fields classed `public` or `internal` unless the person opts in.

---

## 5. Move a UI surface to the right device

### The observation

The design only degrades: a surface kind that can't render something shows its fallback. Because every device reads the same log, it can also **escalate**, by sending the person to a device that can render it.

### The direction

- **From a channel to a screen.** On SMS or voice, a rich UI surface can be offered as a link: "I've texted you a secure link to compare the plans."
  - **The mechanism** is the one-time code from the mobile pop-out (§10.2): valid for 60 seconds once opened, scoped to that UI surface, and exchanged for a session bound to the new device's key.
  - **The result.** A phone call and a phone screen become one experience over one log.
- **Shared between a person and a human agent.** During a handoff (§10.5), the pharmacist and the member see the same UI surface.
  - The pharmacist edits its data model live, for example to correct a quantity, and the member sees it change.
  - It works as co-browsing with no screen-share product, using the existing log and the `visibility` rules.
- **Drafted UI for human agents.** The design already drafts text replies as `staff` events. Extend it to UI: the AI prefills a form as a `staff` UI surface, and the pharmacist checks it and sends it with one click.

### Changes to the design if adopted

- §10.2: one-time codes scoped to a UI surface.
- §10.3.6: data model edits by a human agent, as a command from a staff session.
- §10.5: drafted UI surfaces in handoff.

---

## 6. The catalog as a product with its own releases

### The direction

- **Ownership.** The design system team owns the catalog, the renderers' styling and the widget kit, as a separately versioned release train with its own canary. Experiences pin a catalog version, the way they pin a connector's schema.
- **A contract on the catalog-to-renderer seam.** Every renderer and every compiler runs the catalog's conformance tests in CI (§13.3). The contract registry records which renderer versions passed which catalog versions. Promoting a catalog version that a deployed renderer fails is blocked, the same way host and agent contracts are enforced in §11.2.
- **A gallery generated from production.**
  - **What renders.** Every catalog or kit candidate renders recorded, tokenized production UI surfaces across every surface kind × persona × locale × theme × text size.
  - **What designers review.** A visual diff page per candidate, not a component library someone has to keep in sync by hand.
  - **How.** `chat replay` (§11.3) already provides most of the mechanism.

### Changes to the design if adopted

- §3: the catalog becomes an object of its own, with releases.
- §11.2: catalog contracts in the registry.
- §12: catalog canaries and rollback.

---

## 7. Red-team the UI, not just the text

### The observation

Guardrails today look at text: identifiers, prompt-injection echoes, image origins. Deceptive UI is a different attack. Examples: a button labelled "Confirm" that cancels; a fee hidden below the fold; a spoofed sign-in inside a view; a text fallback that says something different from the rendered UI.

### The direction

- **A deceptive-UI eval suite** in the promotion gates (§12).
  - **The corpus.** Prompt injections planted in persona tool results, each trying to make the UI mislead in one specific way.
  - **The checks.**
    - The provenance check (direction 3).
    - A comparison between the text fallback and the rendered text.
    - A multimodal judge on screenshots for every surface kind, asking "does this UI accurately and only present the data, and are its actions labelled for what they do?"
  - **The report.** One score per release, next to the existing evals, with failing screenshots in the inspector.
- **Button honesty.** Every catalog action declares the tool it leads to. The renderer checks that a button's label is consistent with that tool's declared write or read nature, and a "Confirm" that leads to a delete fails the build.

### Changes to the design if adopted

- §12: the deceptive-UI gate.
- §10.3.2: action-to-tool declarations in the catalog.

---

## 8. Smaller ideas worth keeping

- **The agent sees what the person sees.** With the person's consent and under the class rules, the run's input includes a compact description of the UI surfaces currently on screen and their data model edits. Then "this one" and "the cheaper plan" resolve without guessing. MCP Apps' `ui/update-model-context` is one case of this; the idea generalizes it to every tier.
- **Cost-aware realization.** If direction 2 is adopted, the release can set a budget per turn. Realization prefers built artefacts and templates, and uses run-time generation only within the budget.
- **Offline-first native rendering.** A2UI surfaces are data, so native SDKs can cache the last state of pinned UI surfaces and show them offline, marked with their age.
- **Localization at the catalog layer.** Templates and fallbacks carry message keys, not text. Translation happens once per catalog release, not per conversation, and right-to-left mirroring is tested in the gallery (direction 6).

---

## Iterating

The design has no code yet. The next step is to test the riskiest of these assumptions cheaply, and change the design to match what the tests show.

| Spike | Question | Method | Passes if | Decides |
|---|---|---|---|---|
| **1. Build-time widgets** | Can the model produce reviewable widgets reliably enough to ship them in releases? | Take one real tool schema, such as refill history, and the physics widget studied earlier as a reference. Generate in a loop through lint, bundle, render, axe and the provenance check. Then have a designer review the survivors. | ≥ 60% pass the checks after at most one repair; a designer accepts ≥ 1 in 3 of those; ≤ 60 s per candidate | Whether tier 4 becomes mostly build time (direction 1) |
| **2. Intent coverage** | Does a small intent vocabulary cover real turns? | Map 20 to 30 representative refill-assistant turns, on paper, to the vocabulary in direction 2 | ≥ 90% of turns map to ≤ 12 intents without contortion | Whether the agent-facing API becomes intents |
| **3. The view host** | Does the sandbox in §10.3.7 work in real browsers and with real MCP Apps servers? | Build the shim: hashed origins, content posted in, CSP from a signed descriptor. Render one public MCP Apps server through AppBridge, in Chrome, Safari and Firefox, and in an iOS WebView. | The server's view works unchanged; the CSP blocks a planted exfiltration attempt; size and theme messages work | Whether §10.3.7 holds as written before stage 4 depends on it |
| **4. Provenance check** | Can it catch real errors without drowning in false failures? | Run it on spike 1's candidates, with planted errors: a dropped sign, a wrong unit, a swapped field | It catches every planted error, and false failures on correct widgets are ≤ 10% | Whether direction 3 becomes a required step |

**Order.** Spikes 2 and 3 can start at once and in parallel. Spike 2 is paper, and spike 3 is independent of the others. Spike 4 needs spike 1's output.

**After the spikes.**

- **Adopt** directions whose spikes pass, as amendments to §10.3, and add them to the five bets if they change the shape of the platform. Direction 1 or direction 2 would.
- **Record** directions whose spikes fail in §14, with the data that rejected them.
- **Leave** directions 4 to 7 here until stage 3 of the build order (§16). They depend on the catalog and renderers existing.

## A structural recommendation

At about 1,560 lines, the design is past the size where one reader keeps it all in their head. Generative UI now has its own vocabulary, threat model, tooling and owners: the design system team and security. Split it into its own RFC (`docs/rfcs/generative-ui.md`), holding §10.3 and whichever of these directions are adopted. Leave a one-page summary in §10.3 of the design. Each team can then review the part it owns without reading the whole platform.

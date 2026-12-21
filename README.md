# artemis-chat

A clean-slate design for a conversation platform. It lets any team put an AI assistant, built on CopilotKit and AG-UI, in front of any person, on any surface. The platform can host the runtime, or the team can host it, and it behaves the same either way.

- **Status:** design proposal, 2026-12-18. No code yet.
- **Design:** [docs/design.md](docs/design.md).

## The five bets

1. **The conversation is a log.** Each conversation is one append-only, encrypted event stream. Every surface is a live view of it, and every runtime writes to it.
2. **Runtimes are workers that connect outward.** Managed and self-hosted runtimes are the same binary. A worker dials out to the platform, so a team can run one in a private network with nothing exposed.
3. **Apps vouch for people, and agents don't handle credentials.**
   - The host app's server mints a session. The client gets a 10-minute secret bound to a key only it holds.
   - A credential broker injects credentials on outbound calls. Agent code never receives the person's credentials.
   - Declared identifiers, such as member ids, are tokenized before any model sees them.
4. **Isolated by default.** On the web, the chat runs in a cross-origin frame that the host page's scripts can't read. Running inline in the host page is an opt-in for trusted first-party hosts.
5. **Everything is a typed, versioned release.** An experience is code. It generates typed host SDKs, deploys to previews, promotes through canaries, and can be replayed against production conversations.

## Ways to run it

| Tier | Team runs | Conversation data lives |
|---|---|---|
| Managed | nothing | in the platform |
| Bring your own worker | workers | in the platform |
| Hybrid data plane | a whole data plane cell | in the team's infrastructure, under its keys |
| Sovereign | everything, control plane included | in the team's infrastructure |

## Reading the design

| Section | Covers |
|---|---|
| Terms | Conventions, glossary, surface kinds, data classes, id prefixes |
| §0-3 | The bets, personas, requirements, object model |
| §4-6 | Architecture, the conversation log and sync protocol, runs and workers |
| §7-9 | Identity, policy (Cedar), data governance and tokenization |
| §10 | Surfaces: frame, inline, native, channels, voice, generative UI across four tiers (survey: [docs/research/generative-ui-landscape.md](docs/research/generative-ui-landscape.md)), performance |
| §11 | Developer experience: experience as code, typed SDKs, CLI, inspector |
| §12-13 | Operations; self-hosting as a product |
| §14-16 | Rejected alternatives, risks, build order |

# webpaint: project handoff

Specs for a browser-based rewrite of ItsPaint
(https://github.com/joshlin2201/itspaint, MIT), ready for a coding-agent session.
No code yet: this repository holds the plan.

## How to use

1. Open your coding agent in this repository.
2. Paste the contents of `KICKOFF_PROMPT.md` as the first message.

## What's here

| File | Purpose |
|---|---|
| `AGENTS.md` | Project summary, hard rules, stack, commands. Point your agent's instruction file at it |
| `KICKOFF_PROMPT.md` | The first message to send |
| `docs/SPEC.md` | Every feature, tool by tool, with web-specific changes marked [WEB] |
| `docs/ARCHITECTURE.md` | Structure, pixel format, data flow, text approach, I/O boundary, performance budgets |
| `docs/PLAN.md` | Milestones M0–M9 with acceptance criteria and user checkpoints |
| `docs/TESTING.md` | Test suites, porting the reference's 377 engine tests, the hard-rule tests |
| `docs/SERVER_AND_DEPLOY.md` | The Go static server, Docker image, CDN setup, the release pipeline for both |
| `docs/DECISIONS.md` | Defaults chosen, allowed dependencies, what's out of scope (⚑ = confirm first) |

## The hard requirements

- The app makes no network requests besides loading its own files.
- Every save and export downloads to the user's machine.
- The server serves only files embedded at build time, accepts only GET/HEAD,
  runs read-only as non-root, and cannot reach the container's disk.
- Released two ways from one build: a signed Docker image and a CDN deployment,
  both verified to serve identical files with identical security headers.

## License

MIT. See `LICENSE`. The drawing engine is ported from
[ItsPaint](https://github.com/joshlin2201/itspaint) (MIT). Its notice, and those
of everything else that ships, are in `THIRD_PARTY_NOTICES.md`.

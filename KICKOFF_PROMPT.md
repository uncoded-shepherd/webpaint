# Kickoff prompt

Paste this as the first message in your coding-agent session, in the repo that
contains these files.

---

You're building **webpaint**, a browser-based rewrite of the macOS paint and
screenshot-markup app ItsPaint. Everything you need is in this repo:

1. Read `AGENTS.md`, then every file in `docs/`, in the order `AGENTS.md` lists them.
2. Clone the reference implementation into `reference/itspaint` at commit
   `28cd7dd`, as `AGENTS.md` describes, and skim its `docs/FEATURES.md`,
   `docs/ARCHITECTURE.md` and `docs/TESTING.md`.
3. Before writing code, reply with: (a) anything in the docs that contradicts
   the reference or itself, (b) the ⚑ decisions in `docs/DECISIONS.md` you
   need confirmed, and (c) your task breakdown for M0 and M1.
4. Once I confirm, work through `docs/PLAN.md` milestone by milestone. At each
   milestone: port the tests first, make them pass, run the full suite in all
   three browsers, update `docs/PARITY.md`, and commit. Stop at every
   **Checkpoint** in the plan and tell me exactly what to try.

The non-negotiables are listed in `AGENTS.md` under "Hard rules": no network
from the app, every save is a browser download, the server is read-only and
serves only embedded files, and the engine stays pure. If any task seems to
need breaking one of them, stop and ask; don't work around it.

When you're unsure how a tool should behave, the reference source and its tests
are the answer. Don't guess.

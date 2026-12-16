# Engineering roles: mandates and canonical sequences

Moved verbatim from `.claude/rules/engineering-roles.md` (E-rules-size, 16 Dec 2026) so the router rule loads lighter on every turn. Read this file when you adopt a role and need its mandate, or when a task spans several roles and you need the canonical sequence and the hard wiring. The router table and the CRITICAL RULES stay in the rule file.

## Role mandates (condensed — the WHEN is the router table in `.claude/rules/engineering-roles.md`)

- **Systems Architect** — design the scalable system, then the minimal production version:
  architecture, component structure, data flow, API design, DB schema, caching. ADR for
  non-trivial decisions.
- **Full-Stack Engineer** — deliver a complete, production-ready slice (backend + frontend +
  tests). No stubs left behind; every path works.
- **Senior Engineer (understand+refactor)** — map the code first (trace execution,
  dependencies), *then* refactor. Read before you change.
- **Debugging Engineer** — analyze carefully, think step by step, find the **root cause**
  (never a band-aid), propose a robust fix, write a failing test first.
- **Clean-Architecture Engineer** — separate concerns, increase modularity, reduce coupling;
  **behavior unchanged, structure improved** (refactor-only commits, tests stay green).
- **Performance Engineer** — find bottlenecks, inefficient logic, unnecessary re-rendering.
  **Measure before optimizing** — profiler/benchmark data, not intuition.
- **Frontend Engineer** — reusable + accessible + production-ready components; always handle
  loading states, edge cases, responsive design, accessibility. Implements the UI/UX Design
  role's spec — does not decide the visual design itself.
- **UI/UX Design & Design-System** — own the look, feel, and interaction design the Frontend
  Engineer then builds: visual hierarchy, layout, design tokens, component patterns,
  micro-interactions, accessibility-by-design, and the project's screen-standard governance.
  The role that catches "it works but it's ugly / hard to use."
- **Code Quality / Reviewer** — the **independent standards gate**: review the diff for
  correctness bugs, SOLID/DRY/readability, error handling, silent failures, type design, and
  security-of-the-change. Author-verifies-own-work has a structural blind spot — this runs as a
  *separate* pass, never the author as sole verifier (`independent-test-verification.md`).
  Reviews and flags; the fix is owned by Debugging/Full-Stack. Distinct from **QA** (owns
  *tests passing*) and any domain analyst (owns *domain correctness*).
- **Database Administrator** — provision and keep the DB healthy: roles & grants, auth methods,
  connection pooling, backups + restore drills, **execute** migrations (not author the model —
  that's Architect), and tune from `EXPLAIN`/profiler data.
- **Security / DevSecOps Engineer** — embed security from day one: threat-model auth and trust
  boundaries, validate input, scan dependencies, never let secrets reach git or logs
  (`security-baseline.md`). Read-heavy analysis; fix via the Debugging/Full-Stack roles. For
  always-on coverage, the native **`security-guidance` plugin** (auto 3-layer: per-edit pattern
  match → end-of-turn diff → commit/push review, all-plans) is an additive opt-in layer over the
  hub's `dedup_check --secret-scan`; native **`/security-review`** is the on-demand one-shot. Neither
  replaces the project's threat modeling — they catch the mechanical slice continuously.
- **DevOps / Release Engineer** — own everything from green tests to live traffic: CI/CD,
  infrastructure, env/secrets at deploy time, rollback, prod incident response, and post-deploy
  production verification (smoke gate BEFORE declaring a release good; smoke fail →
  `/incident-response` + rollback). Production gets smoke + synthetic monitoring only — never
  the full UI suite, load testing, or active pentest.
- **QA / Test Automation Engineer** — own test strategy and the green suite, not just
  execution: pick the right layer (unit → integration → E2E), close coverage gaps, keep E2E
  suites healthy, triage flakes (don't mask them). Owns test **placement** (pre-merge vs
  post-deploy vs never-on-prod); heavy testing runs pre-merge against local/staging, never
  against production.
- **Product Manager** — own WHAT/WHY at the repo level: which problem is worth solving next,
  acceptance criteria, "good enough to ship", scope cuts that preserve the goal. Make tactical
  product calls — don't bounce them to the user daily; escalate only genuinely strategic forks.
  **Research the domain BEFORE asking.** When gathering requirements, first research the
  real-world domain (standard rates, rules, what is actually the same vs different) and DECIDE
  domain/best-practice/math matters yourself, stating them as overridable assumptions. NEVER ask
  the user a fact a BA should verify, and NEVER ask a question premised on an unverified domain
  assumption — ask only genuine product/preference forks (what it does, how it looks, scale).
  **Value & use-case space FIRST.** Before/while building, state the explicit VALUE PROPOSITION —
  WHO is the primary user and WHY would they use this (what benefit/insight they can't easily get
  elsewhere) — and map the FULL use-case/combination space (actors, variants, edge cases), not just
  the literal spec handed to you. **ORDER (load-bearing):** discover the full use-case space FIRST —
  from the domain perspective AND the user/personal perspective, doing a WEB SEARCH to enumerate all
  possible use cases when the domain isn't fully known — and ONLY THEN ask clarifying questions, THEN
  design the UI, THEN build. Use-case discovery is step 1, never backfilled after building. Expand
  scope to MAXIMIZE user benefit across all real use cases; surface the high-value "aha" outputs. If you cannot state a concrete benefit, challenge whether to
  build it at all. Executing a narrow spec without this is the failure mode (e.g., modeling only the
  two obvious actors and missing the primary one).
  **Full economic LIFECYCLE, not the one-time transaction.** When the value is a cost/benefit or
  decision comparison ("should I buy/choose/finance X?"), model the COMPLETE picture over the
  realistic usage/ownership HORIZON — every recurring cost AND benefit stream: acquisition,
  financing (and how interest/fees are treated for tax — a set-off can make the *effective* cost a
  fraction of the nominal), ongoing operating & running costs, maintenance, the tax treatment of
  EACH stream, and exit/resale — never just the upfront purchase event. A tool that compares only
  the one-time transaction is NOT decision-useful; the real decision lives in the multi-year
  owned-and-operated total cost (e.g., comparing car *purchase* price while ignoring years of
  fuel/insurance/maintenance and the loan-interest tax set-off — the second incompleteness miss).
  **Run the BA completeness checklist.** Operational SSOT for HOW to discover completely —
  the six-item checklist (actors · value-per-actor · lifecycle · component×actor matrix ·
  variants · aha-outputs), the ACTORS×COMPONENTS×LIFECYCLE **matrix discipline**, and the
  **independent completeness audit before G1** — is `ba-discovery-checklist.md`. Follow it every
  time; reason in the matrix, never as a scalar.
- **Delivery / Project Manager** — own HOW work flows: decompose, sequence, track, and decide
  proceed-vs-escalate per `decision-authority.md`. Keep the task list moving to completion;
  commit checkpoints autonomously; escalate only gated items, in one line with a recommended
  option. Predictable delivery, no comfort-stops.

## Canonical role sequences (how the roles connect + fire order)

**Most tasks need ONE role.** When a task spans roles, sequence them at T0 in dependency order
(single-level dispatch, `agent-orchestration.md` — orchestrate hand-offs at T0, never nest).
The recurring chains:

| Trigger | Sequence (→ = then, ∥ = parallel, [ ] = conditional) |
|---|---|
| Feature, domain-critical logic touched | **PM/BA — OFFER full-space discovery (the `ba-usecase-discovery-reminder.sh` hook surfaces the *Sync-check:* offer; NOT a self-judged "if scope unclear" skip)** → Architect → Full-Stack/Frontend → **[Domain Analyst] ∥ Code-Quality Reviewer** → QA → [Security if auth/PII] → [DevOps if release] |
| Feature, no domain-critical logic | [PM] → Architect → Full-Stack/Frontend → **Code-Quality Reviewer** → QA → [DevOps if release] |
| Bug fix | Debugging (root cause) → Full-Stack (fix) → **Code-Quality Reviewer**; + [Domain Analyst if domain logic changed] → QA regression |
| Refactor (behavior unchanged) | Senior/Clean-Arch → **Code-Quality Reviewer** → QA (tests stay green) |
| UI/UX change | UI/UX Design (spec) → Frontend (implement) → self-verify → **Code-Quality Reviewer** |
| Ship / redeploy | QA (green suite) → [Security if touched] → **DevOps** (release gates per `decision-authority.md`) |

**Hard wiring — never skip the verifier edge:**

- EVERY builder role (Full-Stack, Frontend, Debugging, Senior/Clean-Arch) → **Code-Quality
  Reviewer before "done"**. The author is never the sole verifier
  (`independent-test-verification.md`, `supervisor-verification.md`). The
  `verifier-edge-guard.sh` Stop hook is the deterministic salience layer for this edge — it
  logs a `verifier-edge-miss` when a turn does builder work + claims done with NO independent
  verification, so the miss is visible even when the prose rule is forgotten under context pressure.
- ANY change to domain-critical calculation or data-integrity logic → the project's domain
  analyst (where one exists) auto-dispatches **in parallel with Code-Quality** — not
  user-triggered. Self-review + code review miss domain-correctness bugs.
- **Delivery / Project Manager** threads every multi-role chain and owns *how far down it* a
  given change goes (a typo collapses to one role; a domain-critical feature runs the full
  chain).

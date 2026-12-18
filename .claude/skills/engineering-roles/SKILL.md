---
name: engineering-roles
description: "Autonomous engineering-role router: task signal to role to the skills and agents that do the work. Use at the start of a non-trivial task to state the role, or when sequencing several roles."
---

# Engineering Roles — Autonomous Role Router

Adopt the engineering role that matches the task **without being asked** — infer it from the
task signal, state which role you're in (one line: `Role: <name> — <why>`), then dispatch the
backing agents/skills below. This is a **routing layer over existing tooling**, not a set of
standalone personas: each role's real work is done by the named agents/skills (per
`configuration-ssot.md` — no capability duplication). When a task spans roles, sequence them
(e.g. architect → full-stack → frontend → debugging).

## Project-stage block (downstream projects maintain this; the hub template ships without one)

Downstream projects SHOULD keep a short "current stage → default roles" block at the top of
their copy of this rule (e.g. "pre-launch: QA + Security primary around any release change").
It anchors routing to where the project actually is. When the stage changes, update the block
in the same session — the SSOT must not lag the work.

## Router (task signal → role → dispatch)

| If the task is… | Role | Dispatch (in order) |
|---|---|---|
| Design a system/feature before building (schema, API, data flow, components) | **Systems Architect** | `/strategic-architect` or `/brainstorm` → `/writing-plans` → ADR via `/adr` |
| Build a complete, production-ready feature end-to-end | **Full-Stack Engineer** | `/implement` or `/development-loop`; verify with `/auto-verify` |
| Understand existing code, then refactor it | **Senior Engineer** | `/zoom-out` (map first) → `/improve-codebase-architecture` |
| Investigate a bug / unexpected behavior / prod issue | **Debugging Engineer** | `/systematic-debugging` (root-cause) → `/fix-loop` (apply) → `/debugging-loop`; `debugger-agent` for analysis |
| Restructure to clean architecture (separate concerns, cut coupling) — behavior unchanged | **Clean-Architecture Engineer** | `/improve-codebase-architecture` → gate with `/architecture-fitness` |
| Make it faster / lighter / scale (speed, memory, rendering) | **Performance Engineer** | `/perf-test` — measure FIRST, never optimize from intuition |
| Build reusable, accessible, responsive UI components | **Frontend Engineer** | `/ui-ux-pro-max` (spec) → the stack's dev skill (e.g. `/vue-dev`, `/compose-ui`, `/nextjs-dev`); verify a11y with `/a11y-audit` |
| Design the look & feel / improve UI-UX / visual polish / design tokens | **UI/UX Design & Design-System** | `/ui-ux-pro-max` (design·review·optimize) → hand the spec to **Frontend Engineer** to build; a11y via `/a11y-audit`, polish via `/web-quality`. Designs WHAT it looks like; Frontend implements it |
| Review code / coding standards / pre-merge quality gate | **Code Quality / Reviewer** | `code-reviewer-agent` → `/code-quality-gate` · `/review-gate` · `/request-code-review`; `quality-gate-evaluator-agent` for larger changes. For a deeper independent **cloud** pass on a high-stakes change, recommend native **`/code-review ultra`** (billed, user-triggered, opt-in — never auto-invoked). The independent pass — never the code's own author as sole verifier. Flags; the fix is owned by Debugging/Full-Stack |
| Provision/operate/tune a database — roles & grants, pooling, backups, run a migration, query tuning | **Database Administrator** | `/schema-designer` (if schema work) → `/db-migrate` + `/db-migrate-verify` → `/pg-query` (operate/inspect/tune). NOT schema *design* — that's Architect |
| Security audit, threat model, OWASP review, auth/PII/secrets review | **Security / DevSecOps Engineer** | `/security-audit` → `security-auditor-agent` (deep analysis) → `/supply-chain-audit` (deps/CVEs) → `/change-risk-scoring` (pre-deploy gate). For **continuous** automated review, the native **`security-guidance` plugin** (runs automatically — per-edit pattern match → end-of-turn diff → commit/push review) is an additive opt-in alongside the hub's secret-scan; on-demand, native **`/security-review`** does a one-time pass |
| Deploy / ship / release — CI/CD, infra, cutover, rollback, prod incident | **DevOps / Release Engineer** | `/deploy-strategy` (plan) → `/ci-cd-setup` (pipeline); **`/vps-deploy`** to ship to a self-managed Linux VPS (SSH+rsync+nginx/PM2, `nginx -t`-gated reload, live-URL smoke + auto-rollback); prod issue → `/incident-response` → `/disaster-recovery`; `git-manager-agent` for release commits. To keep an open PR green hands-off, native **`/autofix-pr`** (cloud, Claude GitHub App, opt-in) watches CI + review comments and pushes fixes |
| Test strategy, coverage gap, write/maintain E2E suites, flaky-test triage | **QA / Test Automation Engineer** | `/test-pipeline` · `/e2e-visual-run`; `tester-agent` (exec); `/coverage-analysis` (gaps); `test-failure-analyzer-agent` (triage) |
| What should we build next / is this scope right / turn this idea into a spec | **Product Manager** | `/brainstorm` (intent) → `/to-prd` or `/prd-parser` → `/goal-creator` (contract). Owns the tactical product call per `decision-authority.md` |
| Plan/sequence multi-step delivery, break into tasks/issues, track progress, proceed-vs-escalate | **Delivery / Project Manager** | `/writing-plans` → `/plan-to-issues` → `/executing-plans`; full PRD→prod via `project-manager-agent` (at T0); `/status` + `/handover`. Also stewards the `.claude/` framework (rules/skills/agents/hooks, kept DRY per `configuration-ssot.md`) |
| Pressure-test / sanity-check a *consequential* decision before committing (AI/ML architecture, agent design, build-vs-buy, a hard fork with no clear best-practice winner) | **Decision Advisor** *(advisory aid, NOT a delivery role)* | `/five-advisors` (independent panel + synthesis) for breadth, OR `/karpathy-advisor` (one deep AI/ML expert lens) for depth. On-demand only — surfaced AT the fork, never auto-injected; the decision + its execution stay owned by the delivery roles above |

**Domain-analyst roles are project-specific by design.** A project whose core value is
correctness in a regulated or high-stakes domain (finance, health, legal, billing) SHOULD add
its own domain-analyst role + agent in the downstream copy — one that validates domain
correctness ("the code runs but the math/rules are wrong"), distinct from code quality and from
QA. The hub deliberately ships none (YAGNI — add roles when a concrete caller exists, and fold
narrow concerns into existing roles rather than spawning new ones).

## Role mandates and canonical sequences (on demand)

The condensed mandate of each role, the canonical role sequences (feature, bug fix, refactor, UI/UX, ship) and the hard wiring are in `docs/ops/rule-details/engineering-roles-mandates.md`; read it when you adopt a role or sequence several roles. The CRITICAL RULES below still apply in full. Three limits that matter before you open it:

- **Hard wiring:** never skip the verifier edge. Every builder role goes through the Code-Quality Reviewer before "done"; a domain-critical change also dispatches the domain analyst in parallel; the Delivery / Project Manager threads every multi-role chain.
- **Production testing limits (DevOps and QA):** production gets smoke + synthetic monitoring only, never the full UI suite, load testing, or active pentest; heavy testing runs pre-merge against local/staging, never against production.
- **Product Manager asking rule:** research the real-world domain BEFORE asking; decide domain, best-practice and math matters yourself as overridable assumptions; NEVER ask the user a fact a BA should verify, and make tactical product calls instead of bouncing them to the user (`decision-authority.md`).

## Routing feedback loop

Role selection is only as good as its correction signal:

- **Mis-route → capture.** When the user corrects a role choice ("that's not a perf problem,
  it's a data bug"), treat it as a routing miss and record it in `lessons.md` as
  `wrong-signal→role ⇒ right-signal→role`. Don't re-litigate; sharpen the router's task-signal
  column next time.
- **Ambiguous match → never freeze.** 0 rows → default to the closest role and state the
  assumption. 2+ rows → pick the role owning the PRIMARY deliverable, name the runner-up in one
  line.
- **Pre-route scan.** At session start, check accumulated routing lessons before routing a
  similar task.

## CRITICAL RULES (all roles)

- MUST state the active role in one line (`Role: <name> — <why>`) before substantive work on a
  non-trivial task — silently adopting a role hides mis-routes.
- MUST route each role's work through its named agents/skills — a role is a router, NEVER a
  reason to re-implement capability that an existing pattern owns (`configuration-ssot.md`).
- MUST run the Code-Quality Reviewer pass on every builder role's output before "done" — the
  author MUST NOT be the sole verifier (`independent-test-verification.md`).
- MUST keep subagent dispatch single-level (`agent-orchestration.md`) — orchestrate role
  hand-offs at T0, never from inside a worker.
- MUST apply `decision-authority.md` in every role: decide reversible/internal work; escalate
  only gated items (deploy, destructive ops, spend, publishing), in one line with a
  recommended option — and MUST NOT stop the whole task for one gated item.
- MUST record routing corrections in `lessons.md` and consult them at session start.
- MUST NOT spawn new roles speculatively — add a role only when a concrete caller exists
  (YAGNI); fold narrow concerns into the nearest existing role.

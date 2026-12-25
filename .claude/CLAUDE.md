# NeoBoard

Open-source dashboarding tool for hybrid database architectures (Neo4j + PostgreSQL).

## Tech Stack

Next.js 16 (App Router), React 19, TypeScript, shadcn/ui, Tailwind CSS, ECharts, Neo4j NVL, Leaflet, Zustand, TanStack Query, Auth.js v5, Drizzle ORM, Vitest, Playwright, Testcontainers. Monorepo managed via npm workspaces.

## Architecture — Three Packages (STRICT boundaries)

- `app/` — Next.js application. API routes, stores, hooks, pages. Orchestrates the other two.
- `component/` — React UI library. **NO business logic. NO API calls. NO stores. NO imports from app/.**
- `connection/` — DB connector library. **NO UI. NO React. NO imports from app/ or component/.**

Before editing any file, check which package it belongs to and respect its boundary.

## Commands

All commands run from the repo root unless noted.

```bash
npm run verify                       # Local CI mirror: typecheck + lint + all unit suites
npm run sonar:local                  # Scan the current branch against SonarCloud (real gate)
npm run review:local                 # CodeRabbit review of committed changes vs the active release branch
npm run dev                          # Dev server (Turbopack, proxies to app/)
npm run build                        # Production build (webpack) + type-check
npm run lint                         # ESLint every package (root flat config)
npm run lint -- --fix                # Auto-fix lint errors in every package
npm -w app run test                  # App Vitest unit tests (API routes, hooks, stores)
npm -w component run test            # Component Vitest unit tests
npm -w connection run test           # Connection integration tests (needs Docker)
npm run test:e2e                     # Playwright E2E (requires Docker)
npm run storybook                    # Component library viewer
npm run build --prefix docs          # Docs site build (docs/ is not a workspace: npm -w docs fails)
graphify explain "<symbol>"          # Code graph: importers, callers (optional; .claude/rules/codebase-graph.md)
npm run db:migrate                   # Drizzle migrations
npm run db:generate                  # Generate migration from schema
docker compose up                    # Start Neo4j + PostgreSQL dev containers
```

## TDD Workflow (mandatory)

Follow Red → Green → Refactor on every change:

1. **Red** — Write a failing test that describes the expected behavior. Do not write implementation yet.
2. **Green** — Write the minimum code to make the test pass. No gold-plating.
3. **Refactor** — Clean up without breaking tests.

Rules:

- Write the test **before** the implementation. No exceptions.
- Run the relevant test suite before and after every change to confirm Red → Green.
- Every new behavior, bug fix, and edge case gets a test.
- Tests live in `__tests__/` next to the file under test, same package.

## Working Rules

**Code quality:**

- TypeScript strict. No `any` without a comment explaining why.
- Prettier and `eslint --fix` run after every TypeScript edit (PostToolUse hook), which reports back anything ESLint could not fix. Fix those before moving on.
- Run `npm run lint` from the repo root to lint every package. This genuinely
  covers all of them as of #1547 — `component/`, `connection/` and
  `connector-sdk/` were globally ignored before that and had never been linted,
  which is how the #1546 stale-dependency bug shipped. Ignores that remain
  (`**/e2e`, `docs`, vendored `cypher-lang`) each carry their reason in
  `eslint.config.js`.
- Run `npm run build` before committing to catch type errors.
- Use `npm`, not `pnpm` or `yarn`.
- Topic rules live in `.claude/rules/` and load when you open a matching file: testing boundaries for tests, chart rules for charts.

**Agents and models (#2180):**

- Delegate an issue's implementation to the `implementer` agent (Sonnet) and its pre-merge review to `adversarial-reviewer` (Opus). Every other agent runs on the model its frontmatter declares, and anything that names none defaults to Sonnet (`CLAUDE_CODE_SUBAGENT_MODEL` in `.claude/settings.json`).
- Review findings go to a **fresh** `implementer` in the same worktree (spawned without `isolation`, given its path), briefed with the findings and the branch diff, not the original implementer resumed: its 300–450k-token context is re-read every turn. Resume the original only when a finding needs its reasoning (owner decision on #2180, 2026-10-18).
- A Workflow `agent()` call always passes `agentType` or `model`, so no stage runs on whatever default happens to apply; review stages pass `agentType: 'adversarial-reviewer'`.

**Requirements drill (every issue, before branching; the policy is also in the `drill` skill):**

- A bug with a reproduction gets the minimal drill. The justification round (does it need to exist, what already exists, root cause or symptom) is answered in the issue, and the issue's `Fix (default; the owner can override in a comment)` section stands in for question rounds. The implementer records it in the PR's `## Drill (minimal)`.
- A feature, a UX change, or a change touching auth, tenancy, query safety or credentials gets the full `/drill <issue-number>` with the owner before anyone branches.
- Anything else (a chore, a docs, test or tooling change, a refactor, or a bug without a reproduction) gets the minimal drill.
- The drill output is the source of truth for what to build and how to verify it.

**Git & PRs:**

- Conventional Commits: `type(scope): description`.
- Branch from `dev`: `feat/issue-<N>-<slug>`, `fix/issue-<N>-<slug>`, `chore/`, etc.
- **Exception**: when a `release/X.Y` branch is active, branch from and target the one the issue's milestone names instead of `dev` (`npm run -s base -- <N>`, #2234).
- PRs target `dev` (integration) before merging to `main`.
- Do not push if tests are failing.
- PRs need labels: type + package + area. See `/github-workflow` skill.
- After finishing: PR targeting the same base, correct milestone/labels, link issue via `Closes #N`.
- File issues with the `issue` skill, and open and merge PRs with the `pr` skill. `pr` carries the merge bar, including the scan for E2E tests that passed only on retry.

**PR reviews:**

- Read its conversation when resuming work on an existing PR: `gh pr view <number> --json comments,reviews`, plus `gh api repos/alfredo1996/neoboard/pulls/<number>/comments` for inline comments. Without `--json`, `gh … view` fails on this repo.
- Address all CodeRabbit suggestions or dismiss with justification.
- SonarCloud quality gate must pass (coverage, duplications, code smells).

## Query Safety — DO NOT VIOLATE

- NEVER modify or wrap user queries. Safety is enforced at the driver/transaction level.
- ALWAYS use parameterized queries. NEVER interpolate user input into query strings.
  Exception (#2837): only a connector's query builder may write a typed value into query text, after checking its type and quoting it itself.
- PostgreSQL read-only: `BEGIN READ ONLY` transactions for non-Form widgets.
- Neo4j read-only: session access modes.
- Row limits: cursor/stream consumption with MAX_ROWS+1 pattern. Never add LIMIT to user queries.
- Timeouts: enforced at the driver/transaction level — PostgreSQL via `SET LOCAL statement_timeout` inside the transaction; Neo4j via the managed-transaction `timeout`. Default 30s.
- Backstop: the connector enforces row caps and timeouts first; the query executor (`app/src/lib/query/query-executor.ts`) backstops both for a connector that ignores them (#2060), acting on the result or the deadline, never the query.
- Concurrency: a bespoke per-connector priority **scheduler** (`app/src/lib/query/scheduler.ts`, one per connectionId via `scheduler-registry.ts`) — **not** the `p-queue` npm package. Priority tiers (1=interactive > 2=load > 3=refresh, with P3 shed under load), per-user round-robin fairness, `maxConcurrent`/`maxPerUser` caps, backpressure (queue-full → 503) and queue timeouts; tuned via `QUERY_*` env vars. The drivers' own connection pools (node-pg `Pool`, Neo4j driver pool) sit underneath.
- `can_write` permission: ALWAYS enforced server-side in the API route, not just UI, for a user's own write queries.
  Exception (#1831): a form widget submit is not gated by `can_write`. Anyone who can open the dashboard (owner, shares, admins, and on a public dashboard any user in the tenant) can submit it; the server runs only the form's saved query with the form's field parameters on its saved connection and database, never query text from the request.
  Adding or changing a form's query, connection or database requires access to that connection (`usableConnection`).

## Credentials — DO NOT VIOLATE

- NEVER log decrypted credentials.
- NEVER store encryption keys in the database.
- Encryption uses AES-256-GCM with the `ENCRYPTION_KEY` (a 64-character hex string = 32 bytes) as the key directly — no HKDF derivation, no envelope/data-key wrapping. Ciphertext format is `iv:authTag:ciphertext` (base64). Key rotation is supported via `ENCRYPTION_KEY_OLD` (decrypt-with-old, re-encrypt-with-new).
- Lost ENCRYPTION_KEY = all credentials unrecoverable. Always warn users about this.

## Connector Agnosticism — DO NOT VIOLATE

- NeoBoard is one dashboard where many systems collaborate; Neo4j and PostgreSQL are the first two connectors, not the product. `app/` and `component/` may know THAT connectors exist — NEVER which.
- The review test: **would this line change when connector N+1 is added?** If yes, it is a bug — a type comparison, a label, a URI scheme, a driver option key, a two-key map, product copy.
- Connector facts (type, label, protocols, fields, capabilities, query language) come from the connector itself: the registry in `connection/` (`getAllConnectors()`, `getConnector(type)`), read on the server and handed to the browser as data. `component/` receives them as props.
- Allowed: query-language names (`cypher`, `sql` — a language is not a connector), **shape** checks that read the SDK's `$type` tag, the app's own metadata database under `app/src/lib/db/`, dev-only helpers under `app/src/lib/dev/` (#1905), and library package names (`@neo4j-nvl/*`, `@neo4j-cypher/*`).
- Where the shape guards come from depends on who bundles the file. Server-only code takes `isGraphNode` / `isGraphRelationship` / `isGraphPath` from `@neoboard/connection`. Anything the browser bundles takes them from `@neoboard/components/row-shapes` — that barrel pulls the drivers, and a client component importing it fails the build on `fs`, `net` and `tls`. The two are kept identical by `app/src/lib/__tests__/row-shape-mirror.test.ts` (#1925); import the subpath, never the `@neoboard/components` barrel, which pulls every chart.
- NOT allowed: duck-typing a value by its keys (#1925). `"labels" in v && "properties" in v` is a guess about one driver's output that a `jsonb` column also satisfies — read the tag.
- Enforced by two guards in `app/src/lib/__tests__/connector-agnostic.test.ts` (#1894): a name guard over `app/src` and `component/src`, and an export-surface guard over the `connection` and `connector-sdk` entry points. Both derive the forbidden names from the registry, so a new connector is covered from birth. **Both are at zero**: the baseline they ratcheted down from (297 names in 71 files, 10 exports) was driven out by epic #1893 and deleted in #1905. What remains is the permanent allowlist at the top of that file — each entry with the reason it is not connector knowledge, and mirrored in `.claude/hooks/check-boundaries.sh`, which must stay in step. Widen it only for a name that genuinely is not a connector fact, never to get a change through; the fix for a failing guard is to read the fact off the connector.

## Multi-Tenancy

- `tenant_id` column on ALL tables. Every DB query MUST include an explicit tenant filter — `eq(table.tenantId, session.tenantId)` — written **per query, in the route**. There is no ORM-level or middleware-level enforcement today (`app/src/lib/db/index.ts` is a plain Drizzle client), so a forgotten filter is a cross-tenant leak that the ORM will not catch. A test-time ratchet (`app/src/lib/db/__tests__/tenant-scope.test.ts`, #1226) fails the build on any unscoped query against a tenant table — it is a safety net, not runtime enforcement, so the per-query filter is still mandatory.
- Take `tenantId` from `requireSession()`, NEVER from the request body.
- JWT tokens include `tenantId` claim. Validate before ANY DB or API access.
- SaaS vs on-prem: env vars only, never code branches.

## Enterprise Features

Gated by the `NEOBOARD_EDITION` env var, not code branches. Must fall back gracefully in the community edition.

`app/src/lib/features/registry.ts` lists only features that exist, which today is **SSO alone**. Custom roles, user groups, connector labels and aliases, the environment selector, bulk import, dashboard sharing links, impersonation, session management and AST completion were ids in that list with no code behind them; they came out in #1845. Add an id back in the release its feature ships in.

**1.5 ships without the enterprise edition** (#1845): the switch and the `OIDC_*` variables are out of both example env files and both production compose files, and the docs no longer document SSO. The SSO code stays and is dormant — it runs only for an operator who sets the variable by hand, and it is unfinished (no sign-in button, Enforce SSO never enforced, a first sign-in that ignores claim role mapping). Enterprise resumes in v1.11, the Security release (numbered v1.8 until 2026-12-02).

## Migrations

Forward-only. Write them to be idempotent — nothing checks that mechanically. #1872 deleted the migration-lint script that claimed to: no workflow, hook or test ever ran it, and it exited 1 on drizzle-kit's own output. An advisory lock prevents concurrent runs.
Test version-skip paths. Boot migrations are controlled by `MIGRATE_ON_START` (`1`/`true` to run; set `0` to skip for emergency debugging) — there is no `--skip-migrations` CLI flag.

## Automated Guardrails (Hooks)

Package import boundaries are enforced by ESLint `no-restricted-imports` in `eslint.config.js` (#1879), so the CI `ESLint` job fails on one; the hook below is the early warning for agents. PreToolUse hooks block cross-package imports, an edit that adds a connector name under `app/src` or `component/src`, query interpolation, credential logging, barrel ECharts imports, chart components without `ssr: false`, edits on `main`, unapproved dependency installs, and `git commit` while UI files are waiting on Playwright. PostToolUse hooks run Prettier and `eslint --fix` on every TypeScript edit and report what they cannot fix. What each hook actually does is pinned by `scripts/__tests__/claude-hooks.node-test.mjs`.

## Compact instructions

When compacting, keep: the issue and PR numbers in play, the branch and its base, every file changed, which test commands ran and their results, and any decision the user made.

## Dev Notes

Durable notes — plans, drills, decisions, reviews — live in the Obsidian vault at `~/Desktop/neoboard-vault`, filed under its branch (`roadmap/`, `security/`, `product/`, …) and linked from the branch hub. The vault is its own git repo: commit there with a conventional message. `claude_code_docs/` (gitignored) is agent scratch only — the browser agents dump mid-run findings there and nothing in it is expected to survive. `scripts/__tests__/dev-notes-convention.test.mjs` fails if any other `.claude/` definition points at it. A lesson about the owner (how they decide, what they ask for every time) goes to `~/.claude/rules/`, the user-level layer loaded in every repo; a lesson about this repo stays here.

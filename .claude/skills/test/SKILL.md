---
name: test
description: Run the NeoBoard test suites for what changed, against the active base branch, with the gotchas that make local runs lie.
model: haiku
disable-model-invocation: true
allowed-tools: Bash(npm *), Bash(npx *), Bash(git *), Bash(cd *), Bash(node *)
---

# Test — NeoBoard

## State

- Branch: !`git branch --show-current`
- Base: !`npm --prefix "$(git rev-parse --show-toplevel)" run -s base`

## 1. What changed

```bash
BASE=$(npm --prefix "$(git rev-parse --show-toplevel)" run -s base)
git fetch -q origin "$BASE"
git diff --name-only "origin/$BASE...HEAD"
```

## 2. Before the first run in a fresh worktree

Run `npm ci`. Nothing else: app tests and `npm run typecheck` resolve connector-sdk and connection from `src/` (#1878), so no build is needed. Never symlink `node_modules` into a worktree.

## 3. Run, per package

| Changed                                                                      | Run                                                                                                                                                                                      |
| ---------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `app/`                                                                       | `npm -w app run test`, and `npm -w app exec tsc -- --noEmit -p tsconfig.typecheck.json`                                                                                                  |
| `component/`                                                                 | `npm -w component run test`                                                                                                                                                              |
| `connector-sdk/`                                                             | `npm -w connector-sdk run test` (Jest), then the `connection` row. `npm run verify` runs this suite.                                                                                     |
| `connection/`                                                                | `npm -w connection run test`. It needs Docker, and `npm run verify` does NOT run it.                                                                                                     |
| `cli/`                                                                       | `npm -w cli run test`                                                                                                                                                                    |
| `scripts/` or `.claude/`                                                     | `npm run test:scripts`. To run one file: `npx vitest run scripts/__tests__/<file> --exclude '**/.claude/**'`, because a path filter also matches the copies inside `.claude/worktrees/`. |
| UI (`app/src/app`, `app/src/components`, `app/src/plugins`, `component/src`) | the affected E2E spec, below                                                                                                                                                             |

**E2E:** run only the affected spec, with exactly one `cd` per command, or the commit hook's E2E gate can't see the run.

```bash
cd app && npx playwright test e2e/<spec>.spec.ts --workers=2 --retries=0 --reporter=dot
```

- Leave `TEST_SERVER_PORT` unset: the run picks a free port (and a free CDP port, +6130) itself, so concurrent worktrees do not collide (#1880). Set it only to pin a port; a busy one fails setup at once, naming it.
- After a Playwright version bump, run `npx playwright install chromium` once.
- CI's five shards run everything.

## 4. Always

```bash
npm run lint
```

- `npm run build` before a PR that touches `app/`.
- Read a Docker failure as a full disk first. The errors never say disk (`Log stream ended`, `409 container … is not running`, slow logins): run `docker system df` before calling anything a flake.
- `npm run verify` runs typecheck, lint, every unit suite except `connection/` and the script tests. It needs Docker (app's migration test starts PostgreSQL); `connection/` is skipped because that suite is container-heavy. CI also checks the CLI integration tests (`.github/workflows/cli-integration.yml`, on the paths it lists), coverage floors, story smoke tests, the build, E2E and the SonarCloud gate.

## 5. Report

Report which suites ran and their pass and fail counts, read from both halves of any combined run (`test:scripts` prints Vitest totals, then `node --test` `ℹ fail` totals). Then list any failures to fix.

- `$ARGUMENTS` contains "coverage": also run `npm run test:coverage` in the affected packages.
- `$ARGUMENTS` contains "all": run every suite regardless of changes.

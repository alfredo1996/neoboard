# Contributing to NeoBoard Enterprise

NeoBoard ships as two pieces:

- This **public** repo (`alfredo1996/neoboard`) — the OSS core.
- A **private** sibling (`alfredo1996/neoboard-enterprise`) — commercial features. SSO today; further features resume in v1.11, and the other ids were removed in #1845.

You only need this guide if you're building or dogfooding enterprise features locally. OSS contributors can ignore the rest of this file — `npm run dev` works without any enterprise checkout.

## Why two repos, not a submodule or monorepo

- **Submodules** would force every OSS contributor through a private-repo auth wall on clone, conflate licensing, and add operational friction every time the commercial repo moves.
- **One monorepo with edition branches** would leak commercial code into the OSS history and complicate license boundaries.

Two repos with a runtime-resolved npm package mirrors the pattern used by Sentry, Mattermost, and (historically) GitLab. The public app does an _optional dynamic import_:

```ts
// app/src/lib/extensions/bootstrap.ts
const pkg = "@neoboard/enterprise";
try {
  const ent = await import(pkg);
  // wire in enterprise hooks
} catch {
  // community edition — nothing to do
}
```

The edition is decided only by the `NEOBOARD_EDITION` environment variable (`app/src/lib/features/registry.ts`). When it is `enterprise`, the app reports the enterprise edition and turns on the enterprise feature flags (today only `sso`), whether or not `@neoboard/enterprise` is installed. `app/src/lib/extensions/bootstrap.ts` has a loader, `bootstrapExtensions()`, that dynamically imports the package only in the enterprise edition, calls its `register()` to wire in the extension hooks, and returns quietly if the package is missing. On this branch nothing calls that loader at startup (`app/src/instrumentation.ts` doesn't call it), so the package's hooks are not loaded yet. The core query middleware in `app/src/lib/query/middleware/bootstrap.ts` (scheduler, audit) is separate from the enterprise wiring and registers at startup in both editions.

## Local setup (one command)

Place both checkouts side-by-side:

```
~/code/
├── neoboard/                 # this repo
└── neoboard-enterprise/      # private sibling
```

Then from `neoboard/`:

```bash
npm run setup:enterprise
# or, to chain into the dev server in one go:
npm run dev:enterprise
```

The script:

1. Clones the sibling into `../neoboard-enterprise` if it isn't there yet (uses `gh repo clone` so it picks up your existing `gh auth` — no SSH-key gymnastics).
2. Runs `npm install` + `npm run build` in the sibling.
3. `npm link`s the sibling globally, then `npm link @neoboard/enterprise` from `app/`.
4. Prints the env vars to add and a restart hint.

If the sibling already exists, the script reuses it as-is — it never runs `git pull` on your enterprise working tree.

### Prerequisites

- **GitHub CLI** (`gh`) — install from https://cli.github.com, then `gh auth login`. The script uses `gh repo clone` because it works without configuring SSH keys for the private repo.
- **Write access** to `alfredo1996/neoboard-enterprise`. Without it the clone step fails with an authentication error.
- **Node 20+** (already required by the public app).

### Dry-run

`npm run setup:enterprise -- --dry-run` (or `bash scripts/setup-enterprise.sh --dry-run`) prints each step without touching disk. Use it to inspect the flow on a fresh machine or in CI.

## Env vars

Add to `app/.env.local`:

```
NEOBOARD_EDITION=enterprise

# SSO (optional — only if you're working on /settings/authentication)
OIDC_ISSUER=http://localhost:8080/realms/neoboard
OIDC_CLIENT_ID=neoboard
OIDC_CLIENT_SECRET=<from your IdP>
```

Then restart `npm run dev` and visit `/settings/authentication`.

The repository does not ship a Keycloak compose file. Point `OIDC_ISSUER` at an identity provider you run yourself, for example a local Keycloak container with a `neoboard` realm and a `neoboard` client.

## Version pin

`app/package.json` declares no dependency on `@neoboard/enterprise`. The package is private and is linked from the sibling repo with `scripts/setup-enterprise.sh` (`npm link`), so a declared dependency would only make every `npm install` look it up on the public registry, where the name is unclaimed. A guard test (`scripts/__tests__/lockfile-workspace-links.test.mjs`) fails if the lockfile resolves any package under our own scope to anything but a workspace link. A later `npm install` or `npm ci` removes the linked package as extraneous, so re-run `scripts/setup-enterprise.sh` after either.

When the enterprise package cuts a major release, check that the public app still loads it; there is no version pin to bump.

## Where to file issues

| Surface                                                   | Repo                               |
| --------------------------------------------------------- | ---------------------------------- |
| Public app bug, OSS feature, docs, deployment             | `alfredo1996/neoboard`             |
| Enterprise-only feature, SSO/OIDC bug, license-tier logic | `alfredo1996/neoboard-enterprise`  |
| Setup script itself (`scripts/setup-enterprise.sh`)       | `alfredo1996/neoboard` (this repo) |

## Shipping (post-v1)

Customers will receive enterprise via a separate Docker image — `neoboard/enterprise:1.x` — built by a private CI job that has access to both repos. The public `neoboard/community:1.x` image will never contain `@neoboard/enterprise`. No license keys; the gating is at the image boundary.

## Troubleshooting

- **`gh: command not found`** — install the GitHub CLI from https://cli.github.com.
- **`gh repo clone` fails with 404** — your `gh` account doesn't have access to the private repo. Ask for an invite.
- **`Cannot find module '@neoboard/enterprise'`** in the running app — the `npm link` was undone (often by a later `npm install` in `app/` that rewrote `node_modules`). Re-run `npm run setup:enterprise`.
- **Enterprise features don't show up** — check `NEOBOARD_EDITION=enterprise` is set and the dev server was restarted.

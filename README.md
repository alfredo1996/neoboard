<div align="center">

# NeoBoard

Neo4j and PostgreSQL dashboards, together on one canvas

<em>Self-hosted, and no commercial database licence required</em>

[Documentation](docs/src/content/docs/) · [Quick start](#quick-start) · [Migrate from NeoDash](docs/src/content/docs/start-here/migration-from-neodash.mdx) · [Plugins](PLUGINS.md)

[![CI](https://github.com/alfredo1996/neoboard/actions/workflows/ci.yml/badge.svg?branch=dev)](https://github.com/alfredo1996/neoboard/actions/workflows/ci.yml)
[![Quality Gate](https://sonarcloud.io/api/project_badges/measure?project=alfredo1996_neoboard&metric=alert_status)](https://sonarcloud.io/dashboard?id=alfredo1996_neoboard)
[![License: Elastic-2.0](https://img.shields.io/badge/License-Elastic--2.0-blue)](LICENSE)
[![Docker](https://img.shields.io/badge/docker-ghcr.io%2Falfredo1996%2Fneoboard-2496ED?logo=docker&logoColor=white)](https://github.com/alfredo1996/neoboard/pkgs/container/neoboard)

</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="screenshots/hero-dark.png">
  <img src="screenshots/hero-light.png" alt="NeoBoard's Movie Highlights dashboard: one Actor filter set to Tom Hanks drives a co-star graph queried with Cypher on Neo4j and a table of his films queried with SQL on PostgreSQL, side by side.">
</picture>

NeoBoard is a dashboard builder you run yourself: write Cypher and SQL in the browser and turn the results into charts, graphs, maps and tables. It works with community Neo4j and plain PostgreSQL, so nothing needs an enterprise agreement.

## Why NeoBoard?

- **Neo4j and PostgreSQL on one canvas** — a Cypher widget and a SQL widget read the same parameters, so one filter drives both. [Connectors](docs/src/content/docs/using/connectors.mdx)
- **17 chart types** — bar, line and table through graph, map, Sankey and Gantt. [Charts](docs/src/content/docs/charts/index.mdx)
- **Interactive** — selectors and click actions set parameters, and rule-based styling colours values. [Parameters](docs/src/content/docs/using/parameters.mdx)
- **Share and automate** — share dashboards with people or your whole workspace, auto-refresh them, and call the REST API with API keys. [API keys](docs/src/content/docs/security/api-keys.mdx)
- **Safe by default** — widgets other than forms run read-only, with row limits and timeouts, and connection credentials are encrypted with AES-256-GCM. [Query safety](docs/src/content/docs/security/query-safety.mdx)
- **A way off NeoDash** — import your NeoDash JSON; charts, parameters and layout are mapped for you. [Migration guide](docs/src/content/docs/start-here/migration-from-neodash.mdx)

## Quick Start

Needs only Docker with Compose 2.3 or later, on x64 or arm64 Linux (glibc) or macOS (on Windows, run it inside WSL2). One line installs the `neoboard` command and starts NeoBoard:

```bash
curl -fsSL https://github.com/alfredo1996/neoboard/releases/latest/download/install.sh | sh
# → http://localhost:3000
```

To read the script before running it, download it first: `curl -fsSL https://github.com/alfredo1996/neoboard/releases/latest/download/install.sh -o install.sh`, then `less install.sh && sh install.sh`. It checks the downloaded binary against the release's `SHA256SUMS`, never uses sudo, and never rewrites the secrets in an existing `.env`. To pick a release, set `NEOBOARD_VERSION` on the `sh` side: `curl -fsSL … | NEOBOARD_VERSION=1.9.2 sh`. More in [Install](docs/src/content/docs/start-here/install.mdx).

The CLI is not on npm yet: the one-liner installs its binary. To work on the source instead, clone the repo ([install requirements](docs/src/content/docs/start-here/install.mdx)):

```bash
git clone https://github.com/alfredo1996/neoboard.git
cd neoboard
bash install.sh   # installs deps, starts Docker, runs migrations
# → http://localhost:3000
```

Create the first admin at <http://localhost:3000/signup> with the bootstrap token from the ready banner. From a clone, `neoboard demo` loads seven sample dashboards, and creates the demo admin `admin@neoboard.local` / `admin123` only when no user exists yet; the [tour](docs/src/content/docs/start-here/tour.mdx) walks through them.

If setup fails, see [Troubleshooting](docs/src/content/docs/start-here/troubleshooting.mdx).

## Deploy

For production, run the Docker Compose stack, built from your checkout or pulled as `ghcr.io/alfredo1996/neoboard`: see [Production Deployment](docs/src/content/docs/deploy/production.mdx). Back up `ENCRYPTION_KEY` — if you lose it, every stored connection credential is unrecoverable.

## Contributing

[DEVELOPMENT.md](DEVELOPMENT.md) covers local setup and [CONTRIBUTING.md](CONTRIBUTING.md) covers branches and pull requests. New here? Pick a [`good first issue`](https://github.com/alfredo1996/neoboard/labels/good%20first%20issue).

## License

[Elastic License 2.0](LICENSE) with an AI training restriction. You may use, modify and self-host NeoBoard, but you may not offer it to others as a hosted or managed service, or use it to train AI models without written permission. Third-party notices are in [NOTICE.md](NOTICE.md).

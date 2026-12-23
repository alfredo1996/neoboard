import { describe, it, expect } from "vitest";
import { execFileSync, spawnSync } from "node:child_process";
import {
  readFileSync,
  readdirSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, posix, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { SHOWCASES } from "../demo/showcases.mjs";

// Guards against documentation that describes software we did not write.
//
// The docs audit (#1316) found 7 environment variables, several CLI flags and
// a whole block of sample terminal output that exist nowhere in the source —
// invented, plausible, and impossible to distinguish from the real ones by
// reading. Prose has no compiler, so these three checks are the compiler.
//
// Each check is deliberately weak: it asks whether a documented token appears
// ANYWHERE in source, not whether the surrounding sentence is true. That is
// the part a machine can decide, and it is exactly the class of error that
// slipped through.
//
// Scope: the PUBLISHED site under docs/src. The repo's own docs (CLAUDE.md,
// ARCHITECTURE.md, .claude/skills) have their own guard —
// app/src/lib/__tests__/docs-accuracy.test.ts — same name, different target.
// Add site checks here, repo checks there.

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const DOCS_ROOT = join(ROOT, "docs/src/content/docs");

/** Every .md/.mdx under the docs content root, as { path, text }. */
function docsFiles(dir = DOCS_ROOT) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...docsFiles(full));
    else if (/\.mdx?$/.test(entry.name))
      out.push({
        path: relative(ROOT, full),
        text: readFileSync(full, "utf8"),
      });
  }
  return out;
}

const DOCS = docsFiles();

/**
 * owner/repo, from the image the prod compose pulls — the source
 * app/src/lib/__tests__/docs-accuracy.test.ts reads too. release.yml publishes
 * ghcr.io/${{ github.repository }}, so it is the GitHub repo. A literal owner
 * in a link pattern matches nothing after the org transfer (#1213), and a
 * check over no links passes (#1781).
 */
function ownerRepo(root = ROOT) {
  const compose = "docker/docker-compose.prod-full.yml";
  const m = /ghcr\.io\/([\w-]+)\/([\w-]+):latest/.exec(
    readFileSync(join(root, compose), "utf8"),
  );
  if (!m) throw new Error(`${compose} no longer names a ghcr image`);
  return { owner: m[1], repo: m[2] };
}

/** `git grep -noE` over tracked files as { path, line, match }; [] when nothing matches. */
function gitGrep(pattern, pathspecs, { root = ROOT, ignoreCase = false } = {}) {
  let out = "";
  try {
    out = execFileSync(
      "git",
      ["grep", ignoreCase ? "-noiE" : "-noE", pattern, "--", ...pathspecs],
      { cwd: root, encoding: "utf8" },
    );
  } catch (e) {
    if (e.status !== 1) throw e; // 1 = no matches, anything else is real
  }
  return out
    .split("\n")
    .filter(Boolean)
    .map((l) => {
      const [path, line, ...rest] = l.split(":");
      return { path, line, match: rest.join(":") };
    });
}

const SITE_LINK_PATHS = [
  "app/src",
  "cli",
  "connector-sdk/README.md",
  "README.md",
  "PLUGINS.md",
];

/**
 * The links under root that name this repo: its Pages site (from the app, the
 * CLI and the READMEs) and files on a GitHub ref (from the docs), with what is
 * wrong with them. Takes a root so the owner rename can be rehearsed in a copy.
 *
 * Any owner matches, in any case (GitHub and Pages hosts ignore it): a link a
 * partial rename left on the old owner is dead once Pages moves, and a pattern
 * spelled with the new owner would never see it (#1781).
 */
function repoLinks(root = ROOT) {
  const { owner, repo } = ownerRepo(root);
  const opts = { root, ignoreCase: true };
  const pages = gitGrep(
    `[A-Za-z0-9-]+\\.github\\.io/${repo}/[A-Za-z0-9_./-]*`,
    SITE_LINK_PATHS,
    opts,
  );
  const blobs = gitGrep(
    `github\\.com/[A-Za-z0-9-]+/${repo}/(blob|tree)/(release/)?[^/[:space:])]+`,
    ["docs/src/content/docs"],
    opts,
  );
  const ownerOf = ({ match }) =>
    /^(?:github\.com\/)?([\w-]+)/i.exec(match)[1].toLowerCase();
  const foreign = (links) =>
    links
      .filter((l) => ownerOf(l) !== owner.toLowerCase())
      .map(
        ({ path, line, match }) => `${match} (${path}:${line}) is not ${owner}`,
      );
  const mine = (links) =>
    links.filter((l) => ownerOf(l) === owner.toLowerCase());
  return {
    pages: mine(pages).map(({ path, line, match }) => ({
      path,
      line,
      slug: match.slice(match.indexOf("/") + 1 + repo.length),
    })),
    // A pattern that matches nothing is stale, not a clean tree (#1781).
    siteProblems: [
      ...(pages.length ? [] : [`no link to *.github.io/${repo}`]),
      ...foreign(pages),
    ],
    branchProblems: [
      ...(blobs.length ? [] : [`no github.com/*/${repo} blob/tree link`]),
      ...foreign(blobs),
      ...mine(blobs)
        .filter(({ match }) => /\/(blob|tree)\/release\//i.test(match))
        .map(({ path, line, match }) => `${match} (${path}:${line})`),
    ],
  };
}

/** Every `backticked` span in the docs, with the file it came from. */
function backtickedTokens() {
  const found = [];
  for (const { path, text } of DOCS) {
    for (const m of text.matchAll(/`([^`\n]+)`/g))
      found.push({ path, token: m[1] });
  }
  return found;
}

/** Keys env-config.ts marks `required: true` — the app exits at boot without them. */
function requiredFromRegistry() {
  const registry = readFileSync(
    join(ROOT, "app/src/lib/env-config.ts"),
    "utf8",
  );
  const keys = [
    ...registry.matchAll(/key:\s*"([A-Z0-9_]+)"[^}]*?required:\s*true/gs),
  ].map((m) => m[1]);
  if (keys.length === 0)
    throw new Error("env-config.ts parse found no required keys");
  return keys;
}

describe("docs accuracy guards (#1316)", () => {
  it("documents no environment variable that does not exist in source", () => {
    // SCREAMING_SNAKE with at least one underscore. Requiring the underscore
    // drops SQL keywords (`BEGIN`, `READ ONLY`) and HTTP verbs without needing
    // a keyword denylist that would drift.
    const ENV_SHAPE = /^[A-Z][A-Z0-9]*(_[A-Z0-9]+)+$/;

    const inSource = new Set(
      execFileSync(
        "git",
        [
          "grep",
          "-hoE",
          "[A-Z][A-Z0-9]*(_[A-Z0-9]+)+",
          "--",
          "app/src",
          "cli/src",
          "connection/src",
          "connector-sdk/src",
          "component/src",
          "scripts",
          "docker",
        ],
        { cwd: ROOT, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
      ).split("\n"),
    );

    const phantom = backtickedTokens()
      .filter(({ token }) => ENV_SHAPE.test(token) && !inSource.has(token))
      .map(({ path, token }) => `${token} (${path})`);

    expect(phantom).toEqual([]);
  });

  it("documents every environment variable the app requires", () => {
    // The inverse of the check above, and the one that was missing: docs can
    // be wrong by omitting as well as by inventing. Both production setup
    // snippets left out API_KEY_HMAC_SECRET, which env-config marks required,
    // so a deployment that followed the page failed startup validation.
    const required = requiredFromRegistry();

    const documented = new Set(
      backtickedTokens()
        .map(({ token }) => token)
        .concat(
          DOCS.flatMap(({ text }) =>
            [...text.matchAll(/[A-Z][A-Z0-9_]{3,}/g)].map((m) => m[0]),
          ),
        ),
    );

    expect(required.filter((k) => !documented.has(k))).toEqual([]);
  });

  it("references no CLI command the CLI does not register", () => {
    // Validates the FULL invocation, not just the first verb. `neoboard env
    // init` shipped on three docs pages and errored on every run (#1311) —
    // `env` is registered, so a first-verb-only check waves it through. That
    // check was this test's first version, and it did exactly that.
    //
    // The signal for "may a word follow this command?" is commander's own
    // registration string: `.command("logs [service]")` declares an argument,
    // `.command("env")` declares none, and a variable-assigned command is a
    // sub-command group whose children are the only words allowed after it.
    const cliSrc = readFileSync(join(ROOT, "cli/src/index.ts"), "utf8");

    const takesArg = {}; // name -> declares <arg> or [arg]
    const children = {}; // name -> Set of registered sub-commands
    const known = new Set();

    const declare = (sig) => {
      const name = sig.split(/[\s<[]/)[0];
      known.add(name);
      takesArg[name] = /[<[]/.test(sig);
      return name;
    };
    for (const m of cliSrc.matchAll(/program\s*\n?\s*\.command\(\s*"([^"]+)"/g))
      declare(m[1]);
    for (const m of cliSrc.matchAll(
      /(?:const|let)\s+(\w+)\s*=\s*program\s*\n?\s*\.command\(\s*"([^"]+)"/g,
    )) {
      const group = declare(m[2]);
      children[group] = new Set(
        [
          ...cliSrc.matchAll(
            new RegExp(`\\b${m[1]}\\s*\\n?\\s*\\.command\\(\\s*"([^"]+)"`, "g"),
          ),
        ].map((c) => {
          const child = declare(c[1]);
          return child;
        }),
      );
    }
    expect(known.size).toBeGreaterThan(5); // the regexes still match

    // "neoboard" is also the Postgres user and database name, so it appears
    // mid-line in pg_dump invocations. Only count it at a command position:
    // start of line (optionally after a `$` prompt) or opening a code span.
    const unknown = new Set();
    for (const { path, text } of DOCS)
      for (const m of text.matchAll(
        /(?:^[ \t]*\$?[ \t]*|`)neoboard[ \t]+([a-z][a-z-]{2,})(?:[ \t]+([a-z][a-z-]{2,}))?/gm,
      )) {
        const [, verb, next] = m;
        if (!known.has(verb)) {
          unknown.add(`neoboard ${verb} (${path})`);
        } else if (next && !takesArg[verb]) {
          // No declared argument, so the only legal next word is a registered
          // sub-command of this group.
          if (!children[verb]?.has(next))
            unknown.add(`neoboard ${verb} ${next} (${path})`);
        }
      }

    expect([...unknown]).toEqual([]);
  });

  it("documents no Bearer token the app would reject", () => {
    // `resolveApiKeyAuth` resolves `Authorization: Bearer` ONLY for the `nb_`
    // API-key prefix; anything else falls through to cookie auth and 401s. The
    // key-rotation runbook told operators to send a session cookie as a Bearer
    // token (#1277) — during a suspected key compromise, mid-procedure, with
    // the next step being "delete the old key". A wrong auth scheme in a curl
    // is prose to every other check here, so it gets its own.
    const bad = [];
    for (const { path, text } of DOCS)
      for (const m of text.matchAll(/Authorization:\s*Bearer\s+(\S+)/g))
        if (!m[1].startsWith("nb_") && !m[1].startsWith("`nb_"))
          bad.push(`${m[1]} (${path})`);

    expect(bad).toEqual([]);
  });

  it("installs packages before it builds the CLI (#2785)", () => {
    // A fresh clone has no tsc until `npm ci`, so `cli:build` exits 127.
    const blocks = DOCS.flatMap(({ path, text }) =>
      [...text.matchAll(/```[^\n]*\n([\s\S]*?)```/g)]
        .filter(([, code]) => code.includes("npm run cli:build"))
        .map(([, code]) => ({
          path,
          before: code.split("npm run cli:build")[0],
        })),
    );
    expect(blocks.length).toBeGreaterThan(0);

    expect(
      blocks
        .filter(({ before }) => !/^npm (ci|install)\b/m.test(before))
        .map(({ path }) => path),
    ).toEqual([]);
  });

  it("drags by the grip and resizes by the corner, never by an edge (#2785)", () => {
    // dashboard-grid.tsx: `handle: ".drag-handle"`, `handles: ["se"]`.
    expect(
      DOCS.filter(({ text }) =>
        /dragging widget edges|\*\*Drag\*\* widgets to/i.test(text),
      ).map(({ path }) => path),
    ).toEqual([]);
  });

  it("has no broken internal links", () => {
    // Starlight slug: path under the content root, minus extension, with
    // index collapsing to its directory. Trailing slash is optional in links.
    const slugs = new Set(
      DOCS.map(({ path }) =>
        relative(join(ROOT, "docs/src/content/docs"), join(ROOT, path))
          .replace(/\.mdx?$/, "")
          .replace(/(^|\/)index$/, ""),
      ).map((s) => `/${s}`.replace(/\/$/, "") || "/"),
    );

    const broken = [];
    for (const { path, text } of DOCS)
      for (const m of text.matchAll(/\]\((\/[^)#?\s]*)/g)) {
        const target = m[1].replace(/\/$/, "") || "/";
        // Assets (/favicon.svg, /og.png) resolve against docs/public, not a
        // page slug — checked there instead.
        if (/\.[a-z0-9]{2,4}$/i.test(target)) {
          if (!existsSync(join(ROOT, "docs/public", target)))
            broken.push(`${target} (${path})`);
          continue;
        }
        if (!slugs.has(target)) broken.push(`${target} (${path})`);
      }

    expect(broken).toEqual([]);
  });
});

// Not docs, but the same class of silent-wrong: a hint that names a hostname
// which does not resolve is worse than no hint. The connection-failure hint
// tells users to reach a host database via host.docker.internal, which Docker
// Desktop provides automatically and Linux does NOT — it needs an explicit
// host-gateway mapping. The CLI supplies that via an opt-in overlay, so the
// overlay is the thing that has to keep existing and keep saying it (#1346).
describe("the --expose-host overlay backs the hint that names it", () => {
  it("maps host.docker.internal on the APP service", () => {
    // Resolved by compose, not substring-matched: the raw string would also
    // pass from a comment, an unrelated service, or malformed YAML — and a
    // mapping on the wrong service is exactly the failure this guards.
    const resolved = JSON.parse(
      execFileSync(
        "docker",
        [
          "compose",
          "-f",
          join(ROOT, "docker/docker-compose.full.yml"),
          "-f",
          join(ROOT, "docker/docker-compose.expose-host.yml"),
          "config",
          "--format",
          "json",
        ],
        {
          encoding: "utf8",
          stdio: ["pipe", "pipe", "pipe"],
          // Placeholders for the compose file's `:?` required vars, rather
          // than --env-file docker/.env: that file is gitignored and
          // CLI-generated, so it exists on a developer machine and NOT in CI.
          // Depending on it is how this check passed locally and failed there
          // — the same trap as #1221, in the test written to avoid traps.
          env: {
            ...process.env,
            ENCRYPTION_KEY: "0".repeat(64),
            NEXTAUTH_SECRET: "test-secret",
            API_KEY_HMAC_SECRET: "0".repeat(64),
          },
        },
      ),
    );
    // Compose normalises extra_hosts differently across versions and shapes:
    // an array with `:`, an array with `=`, or a host->target map. CI emits
    // `host.docker.internal=host-gateway` where this machine emits `:`, which
    // failed a literal comparison. Compare the MAPPING, not the spelling.
    const raw = resolved.services.neoboard.extra_hosts ?? [];
    const mappings = (
      Array.isArray(raw) ? raw : Object.entries(raw).map((e) => e.join("="))
    ).map((entry) => entry.replace(/[:=]/, "="));

    expect(mappings).toContain("host.docker.internal=host-gateway");
  }, 60_000);

  it("is the ONLY place that maps it — otherwise the flag is a no-op", () => {
    // If a base compose file also carried the mapping, --expose-host would
    // appear to work while actually doing nothing, and removing the overlay
    // would break nothing visible until a Linux user hit it.
    const carriers = readdirSync(join(ROOT, "docker"))
      .filter((f) => f.endsWith(".yml"))
      .filter((f) =>
        readFileSync(join(ROOT, "docker", f), "utf8").includes("host-gateway"),
      );
    expect(carriers).toEqual(["docker-compose.expose-host.yml"]);
  });
});

describe("the site's own navigation and links resolve (#1574)", () => {
  /** Slugs Starlight will serve, derived from the content collection. */
  const pageSlugs = () =>
    new Set([
      "/",
      ...DOCS.map(({ path }) =>
        `/${relative(DOCS_ROOT, path)}`
          .replace(/\.mdx?$/, "")
          .replace(/\/index$/, ""),
      ),
    ]);

  it("declares the processor its markdown plugins need (#1881)", () => {
    // Astro 7 made Sätteri the default markdown processor and stopped
    // installing @astrojs/markdown-remark. astro.config.mjs still configures
    // markdown.rehypePlugins (rehype-base-links, which rewrites links for the
    // Pages base path), and astro refuses that config unless the package is a
    // declared dependency — so `npm ci && astro build` failed with a green
    // local build, because a stale node_modules still had it transitively.
    const config = readFileSync(join(ROOT, "docs/astro.config.mjs"), "utf8");
    const usesUnified =
      /markdown:\s*\{[\s\S]*?(remarkPlugins|rehypePlugins|remarkRehype)/.test(
        config,
      );
    if (!usesUnified) return; // config moved to the new processor: nothing to declare
    const pkg = JSON.parse(
      readFileSync(join(ROOT, "docs/package.json"), "utf8"),
    );
    expect({ ...pkg.dependencies, ...pkg.devDependencies }).toHaveProperty(
      "@astrojs/markdown-remark",
    );
  });

  it("puts every content directory in the sidebar", () => {
    // authentication/ held four pages including the 1,584-word SSO setup
    // guide, and no sidebar group pointed at it — so the enterprise auth
    // documentation existed on the site and in no navigation.
    const config = readFileSync(join(ROOT, "docs/astro.config.mjs"), "utf8");
    const generated = new Set(
      [...config.matchAll(/autogenerate:\s*\{\s*directory:\s*"([^"]+)"/g)].map(
        (m) => m[1],
      ),
    );
    const dirs = readdirSync(DOCS_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);

    expect(dirs.filter((d) => !generated.has(d))).toEqual([]);
  });

  it("links only to pages and assets that exist", () => {
    // Nine LinkCards pointed at an information architecture that was never
    // built (/connections/*, /dashboards/*), while the real pages sat under
    // /guides and /concepts. Every one rendered as a 404.
    const slugs = pageSlugs();
    const broken = [];

    for (const { path, text } of DOCS) {
      const targets = [
        ...text.matchAll(/href="(\/[^"#?]*)"|\]\((\/[^)#?\s]*)\)/g),
      ]
        .map((m) => (m[1] ?? m[2]).replace(/\/$/, ""))
        .filter(Boolean);

      for (const target of targets) {
        // A leading-slash target is either a page slug or a file served from
        // docs/public (screenshots, downloads).
        const isAsset = existsSync(join(ROOT, "docs/public", target));
        if (!slugs.has(target) && !isAsset) {
          broken.push(`${relative(DOCS_ROOT, path)} -> ${target}`);
        }
      }
    }

    expect(broken).toEqual([]);
  });

  it("does not forbid the render tests the app is full of", () => {
    // testing.mdx told contributors "Do NOT add @testing-library/react render
    // tests in app/. Vitest in app/ is for pure logic only" while app/src held
    // 65 .test.tsx files and app/vitest.config.ts defined a jsdom project for
    // exactly them (#1574). A rule the repo breaks 65 times is not a rule.
    const page = readFileSync(
      join(ROOT, "docs/src/content/docs/extend/testing.mdx"),
      "utf8",
    );
    const config = readFileSync(join(ROOT, "app/vitest.config.ts"), "utf8");

    expect(config).toContain("jsdom");
    expect(page).not.toMatch(
      /Do NOT add `?@testing-library\/react`? render tests/i,
    );
    expect(page).not.toMatch(/Vitest in `?app\/`? is for pure logic only/i);
  });
});

describe("the site's chart counts match the registry (#1687, #1782)", () => {
  // Unregistering two charts left community.mdx and cli/commands.mdx saying
  // 20 because nothing pinned the number. Then the pin itself was wrong: it
  // held every claim to the REGISTERED count, but radar and choropleth stay
  // registered only so old dashboards render; the picker hides them (#1158).
  // A reader's "N chart types" is what the picker offers. Only the CLI's
  // `plugin list` output ("Charts (N built-in") counts registrations.
  const quoted = (file) =>
    [
      ...readFileSync(join(ROOT, file), "utf8").matchAll(/^\s+"([\w-]+)",?$/gm),
    ].map((m) => m[1]);
  const registered = quoted("app/src/plugins/chart-types.ts");
  // Prettier may fold the Set onto one line, so read every quoted id after `new Set(`.
  const disabled = [
    ...(
      readFileSync(
        join(ROOT, "app/src/plugins/disabled-chart-types.ts"),
        "utf8",
      ).split("new Set(")[1] ?? ""
    ).matchAll(/"([\w-]+)"/g),
  ].map((m) => m[1]);
  const selectable = registered.filter((t) => !disabled.includes(t));
  const COUNT = /\b(\d+) (?:built-in )?chart types\b/g;
  const claims = (re) =>
    DOCS.flatMap(({ path, text }) =>
      [...text.matchAll(re)].map((m) => ({ path, n: Number(m[1]) })),
    );
  const page = (p) =>
    DOCS.find(({ path }) => path === `docs/src/content/docs/${p}`)?.text ?? "";
  const section = (text, heading) =>
    text.split(`\n## ${heading}\n`)[1]?.split("\n## ")[0] ?? "";

  it("reads the registry", () => {
    expect(registered.length).toBeGreaterThan(0); // the regex still matches
    expect(disabled.filter((t) => !registered.includes(t))).toEqual([]);
  });

  it("states the count the widget picker offers wherever it states one", () => {
    const found = claims(COUNT);
    expect(found.length).toBeGreaterThan(0);
    expect(
      found
        .filter((c) => c.n !== selectable.length)
        .map((c) => `${c.path}: ${c.n}`),
    ).toEqual([]);
  });

  it("shows the registered count in the CLI's plugin list output", () => {
    const found = claims(/Charts \((\d+) built-in/g);
    expect(found.length).toBeGreaterThan(0);
    expect(
      found
        .filter((c) => c.n !== registered.length)
        .map((c) => `${c.path}: ${c.n}`),
    ).toEqual([]);
  });

  it("names no hidden type in a sentence that states a count", () => {
    // what-is-neoboard listed radar and choropleth right after the count.
    const offending = DOCS.flatMap(({ path, text }) =>
      text
        .split("\n")
        .filter((line) => new RegExp(COUNT.source).test(line))
        .filter((line) =>
          disabled.some((t) => new RegExp(`\\b${t}\\b`, "i").test(line)),
        )
        .map(() => path),
    );
    expect(offending).toEqual([]);
  });

  it("what-is-neoboard lists exactly the picker's types after its count", () => {
    const m = /\*\*(\d+) chart types\*\* -- (.+)$/m.exec(
      page("start-here/what-is-neoboard.mdx"),
    );
    expect(m).not.toBeNull(); // the list still has this shape
    const DISPLAY_TO_TYPE = {
      "graph-visualization": "graph",
      "json-viewer": "json",
    };
    const listed = m[2]
      .split(/,\s*(?:and\s+)?/)
      .map((name) => name.trim().toLowerCase().replace(/\s+/g, "-"))
      .map((s) => DISPLAY_TO_TYPE[s] ?? s);
    expect(listed.length).toBe(Number(m[1]));
    expect([...listed].sort()).toEqual([...selectable].sort());
  });

  it("the chart index offers exactly the picker's types, and recommends no hidden one", () => {
    const index = page("charts/index.mdx");
    const SLUG_TO_TYPE = { "param-select": "parameter-select" };
    const listed = [
      ...section(index, "Available Chart Types").matchAll(
        /^\| \[[^\]]+\]\(\/charts\/([\w-]+)\)/gm,
      ),
    ].map((m) => SLUG_TO_TYPE[m[1]] ?? m[1]);
    expect([...listed].sort()).toEqual([...selectable].sort());
    const choosing = section(index, "Choosing a Chart Type");
    expect(choosing).not.toBe(""); // the heading still exists
    expect(disabled.filter((t) => choosing.includes(`(/charts/${t})`))).toEqual(
      [],
    );
  });
});

describe("the documented parameter types are the ones the editor offers (#1782)", () => {
  // Number, Boolean and Slider were documented on two pages and never
  // existed; Relative Date and Number Range existed and were not documented.
  // The editor's resolveInternalParamType is the authority: it maps every
  // choice a user can make to the type that gets stored.
  const src = (f) => readFileSync(join(ROOT, f), "utf8");
  const body =
    src("app/src/components/widget-editor/parameter-config-section.tsx")
      .split("export function resolveInternalParamType")[1]
      ?.split("\n}")[0] ?? "";
  // Only the strings it returns: after `return`, `?` or `:`.
  const offered = [
    ...new Set(
      [...body.matchAll(/(?:return|\?|:)\s*"([\w-]+)"/g)].map((m) => m[1]),
    ),
  ];
  const doc = (p) =>
    DOCS.find(({ path }) => path === `docs/src/content/docs/${p}`)?.text ?? "";

  it("reads the editor", () => {
    expect(offered).toContain("select"); // the regex still matches
    expect(offered).toContain("date-relative");
  });

  it.each([
    "using/parameters.mdx",
    "charts/param-select.mdx",
    "using/widgets.mdx",
  ])("%s lists exactly those types", (p) => {
    // widgets.mdx titles its section "Parameter Widgets" and its column
    // "Parameter type", so match either heading and skip the header rows.
    const table =
      doc(p)
        .split(/\n## Parameter (?:Types|Widgets)\n/)[1]
        ?.split("\n## ")[0] ?? "";
    const DISPLAY_TO_TYPE = {
      freetext: "text",
      "relative-date": "date-relative",
    };
    const types = [...table.matchAll(/^\| ([^|]+?)\s+\|/gm)]
      .slice(1) // the header
      .map((m) => m[1])
      .filter((cell) => !/^:?-+:?$/.test(cell)) // Prettier's `| --- |` rule row
      .map((cell) => cell.toLowerCase().replace(/\s+/g, "-"))
      .map((s) => DISPLAY_TO_TYPE[s] ?? s);
    expect([...types].sort()).toEqual([...offered].sort());
  });

  it("the contributor guide shows the ParameterType union the store declares", () => {
    const union = (text) =>
      [
        ...(/type ParameterType =([^;]+);/.exec(text)?.[1] ?? "").matchAll(
          /"([\w-]+)"/g,
        ),
      ].map((m) => m[1]);
    const store = union(src("app/src/stores/parameter-store.ts"));
    expect(store.length).toBeGreaterThan(0);
    expect(
      union(doc("extend/new-parameter-type.mdx")).filter(
        (t) => t !== "your-type",
      ),
    ).toEqual(store);
  });
});

// #2088: the guide offered queryHint "shown in query editor"; nothing read it.
it("the chart plugin guide passes defineChartPlugin only fields the config declares (#2088)", () => {
  const src = (f) => readFileSync(join(ROOT, f), "utf8");
  const keys = (text) =>
    [...text.matchAll(/^ {2}(\w+)\??:/gm)].map((m) => m[1]);
  const declared = keys(
    src("app/src/lib/plugin/chart-plugin-registry.ts")
      .split("export interface ChartPluginConfig {")[1]
      .split("\n}")[0],
  );
  const documented = src("docs/src/content/docs/extend/new-chart-plugin.mdx")
    .split("defineChartPlugin({")
    .slice(1)
    .flatMap((block) => keys(block.split("\n});")[0]));
  expect(documented).toContain("transform"); // the regex still matches
  expect(documented.filter((k) => !declared.includes(k))).toEqual([]);
  expect(declared).not.toContain("queryHint");
  // The registry header the guide links as "Source of truth" must not claim
  // the plugin carries query hints: the editor's QUERY_HINTS does.
  expect(
    src("app/src/lib/plugin/chart-plugin-registry.ts").split("*/")[0],
  ).not.toMatch(/edits across[^.]*query\s+(?:\*\s+)?hints/i);
});

describe("the seven-group information architecture (#1681)", () => {
  // Eight autogenerated groups with no page ordered meant every group was
  // alphabetical by filename: Getting Started opened with Configuration, CLI
  // put the 463-line reference above its tutorials, and the Developer Guide
  // showed raw directory names as labels. Six index pages were card grids
  // duplicating the sidebar, and two tutorials described the same walkthrough
  // with different Cypher. These guards keep the replacement honest.
  const config = readFileSync(join(ROOT, "docs/astro.config.mjs"), "utf8");
  const frontmatter = (text) => text.match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "";
  const pageSlug = (path) =>
    `/${relative(DOCS_ROOT, path)}`
      .replace(/\.mdx?$/, "")
      .replace(/\/index$/, "");
  const SPLASH = "docs/src/content/docs/index.mdx";
  const CONTENT = DOCS.filter(({ path }) => path !== SPLASH);
  const slugs = new Set(DOCS.map(({ path }) => pageSlug(path)));

  it("has exactly the seven groups, in reading order, one directory each", () => {
    const sidebar = config.slice(config.indexOf("sidebar:"));
    const labels = [...sidebar.matchAll(/label:\s*"([^"]+)"/g)].map(
      (m) => m[1],
    );
    expect(labels).toEqual([
      "Start here",
      "Using NeoBoard",
      "Chart types",
      "Deploy and operate",
      "Security and access",
      "CLI",
      "Extend and contribute",
    ]);
    const dirs = readdirSync(DOCS_ROOT, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
    expect(dirs).toEqual(
      [
        "start-here",
        "using",
        "charts",
        "deploy",
        "security",
        "cli",
        "extend",
      ].sort(),
    );
  });

  it("gives every content page an explicit sidebar order", () => {
    const missing = CONTENT.filter(
      ({ text }) =>
        !/^sidebar:\n(?:[ \t]+.*\n)*?[ \t]+order:\s*\d+/m.test(
          frontmatter(text),
        ),
    ).map(({ path }) => path);
    expect(missing).toEqual([]);
  });

  it("reaches every page from at least one other page", () => {
    // reverse-proxy, keyboard-shortcuts, query-history and migration-from-
    // neodash existed only in the sidebar; nothing on the site pointed at them.
    const inbound = new Map(CONTENT.map(({ path }) => [pageSlug(path), 0]));
    for (const { path, text } of DOCS) {
      const from = pageSlug(path);
      for (const m of text.matchAll(
        /href="(\/[^"#?]*)|\]\((\/[^)#?\s]*)|^\s+link:\s*(\/[^\s#?]*)/gm,
      )) {
        const target = (m[1] ?? m[2] ?? m[3]).replace(/\/$/, "");
        if (target !== from && inbound.has(target))
          inbound.set(target, inbound.get(target) + 1);
      }
    }
    const orphans = [...inbound].filter(([, n]) => n === 0).map(([s]) => s);
    expect(orphans).toEqual([]);
  });

  it("carries no redirect map for the slugs #1681 retired (#1871)", () => {
    // The 46 redirects kept slugs alive that were never public: Pages has
    // never been enabled, and the host changes at the org transfer (#1213)
    // anyway. Every in-repo link was repointed at a real slug, which the
    // next test holds.
    expect(config).not.toMatch(/\bredirects:/);
  });

  it("keeps every docs markdown file inside the content collection (#1871)", () => {
    // A 2,174-line implementation guide sat in docs/ but outside
    // src/content/docs, so the site never published it and nothing linked it
    // — an unpublishable copy of the architecture that drifted for months.
    const tracked = execFileSync(
      "git",
      [
        "ls-files",
        "--",
        "docs/*.md",
        "docs/*.mdx",
        "docs/**/*.md",
        "docs/**/*.mdx",
      ],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean)
      .filter((p) => !p.startsWith("docs/src/content/docs/"));
    expect(tracked).toEqual([]);
  });

  it("references docs source files from the rest of the repo by paths that exist", () => {
    // cli/README.md (in the npm tarball), the CLI's plugin-validator
    // hint, docs/NEODASH_MIGRATION_GUIDE.md and the deploy skill all named
    // docs/src/content/docs/<old path>.mdx by file, and every one 404'd after
    // the move. A `content/docs/...` string anywhere outside the site must be
    // a file or directory that is still there.
    const stale = gitGrep("content/docs/[A-Za-z0-9_./-]*[A-Za-z0-9_]", [
      ".",
      ":!docs/src",
      ":!docs/.astro",
    ])
      .filter(({ match }) => !existsSync(join(ROOT, "docs/src", match)))
      .map(({ path, line, match }) => `${match} (${path}:${line})`);
    expect(stale).toEqual([]);
  });

  it("lands every docs-site link from the app, the CLI and the READMEs on a page", () => {
    // The dashboard page's "Widget guide" pointed at /guides/widgets/ — a slug
    // that never existed (the page was /concepts/widgets) — so the app shipped
    // a 404 in its own help link. With the redirect map gone (#1871), a link
    // has to name a real page.
    const covered = new Set(slugs);
    const { pages, siteProblems } = repoLinks();
    expect(siteProblems).toEqual([]);
    const dead = pages
      // The site root is index.mdx, whose pageSlug is "" (#1217).
      .map(({ path, line, slug }) => ({
        path,
        line,
        slug: slug.replace(/\/+$/, ""),
      }))
      .filter(({ slug }) => !covered.has(slug))
      .map(({ path, line, slug }) => `${slug} (${path}:${line})`);
    expect(dead).toEqual([]);
  });

  it("sends docs links to the Pages site, never to neoboard.app (#1213)", () => {
    // The docs publish only as the GitHub Pages project site, with no custom
    // domain. The app's "Read the docs", "Widget guide" and "Learn about
    // Enterprise" links and the SDK README's home link all pointed at
    // neoboard.app, which serves none of it. Test fixtures may still spell it.
    const stale = gitGrep(
      "neoboard\\.app[A-Za-z0-9_./-]*",
      [".", ":(exclude)*/__tests__/*"],
      { ignoreCase: true },
    ).map(({ path, line, match }) => `${match} (${path}:${line})`);
    expect(stale).toEqual([]);
    // ...and the links that replaced them are on the Pages host the landing
    // check above resolves, owner derived from the compose image.
    const from = new Set(repoLinks().pages.map(({ path }) => path));
    expect([...from].some((p) => p.startsWith("app/src/"))).toBe(true);
    expect(from.has("connector-sdk/README.md")).toBe(true);
  });

  it("anchors every #fragment link to a heading on the target page", () => {
    // backup-restore's "Key rotation" link resolved to Configuration after the
    // rotation procedure was carved out of it — a live page with no rotation
    // on it, which the slug check waves through. An anchor pins the section,
    // and this keeps the anchor honest. Ids follow Starlight's slugger:
    // lowercase, punctuation dropped, whitespace to hyphens.
    const idsOf = new Map(
      DOCS.map(({ path, text }) => [
        pageSlug(path),
        new Set(
          [...text.matchAll(/^#{1,6}[ \t]+(.+?)[ \t]*$/gm)].map((m) =>
            m[1]
              .toLowerCase()
              .replace(/[^\w\s-]/g, "")
              .replace(/\s/g, "-"),
          ),
        ),
      ]),
    );
    const dangling = [];
    for (const { path, text } of DOCS)
      for (const m of text.matchAll(
        /(?:href="|\]\()(\/[^"#?)\s]*)#([^"#?)\s]+)/g,
      )) {
        const [, target, anchor] = m;
        // A target that is not a page is the slug check's finding, not this one's.
        const ids = idsOf.get(target.replace(/\/$/, ""));
        if (ids && !ids.has(anchor))
          dangling.push(`${target}#${anchor} (${relative(DOCS_ROOT, path)})`);
      }
    expect(dangling).toEqual([]);
  });

  it("links to GitHub on a branch that still moves", () => {
    // developer/index.mdx pointed ARCHITECTURE.md at release/1.1, a branch
    // that stopped receiving commits three releases ago.
    expect(repoLinks().branchProblems).toEqual([]);
  });

  // The two checks above, rehearsed on a copy where the org transfer (#1213)
  // renamed the owner: in the compose image, in the links, or in some of them.
  const NEXT_OWNER = "graphwave-consulting";
  const rehearse = ({
    compose = (t) => t.replaceAll(ownerRepo().owner, NEXT_OWNER),
    links = (t) => t.replaceAll(ownerRepo().owner, NEXT_OWNER),
    plugins = "",
    page = "",
  } = {}) => {
    const dir = mkdtempSync(join(tmpdir(), "neoboard-1781-"));
    try {
      for (const [file, edit, extra] of [
        ["docker/docker-compose.prod-full.yml", compose, ""],
        ["PLUGINS.md", links, plugins],
        ["docs/src/content/docs/extend/architecture.mdx", links, page],
      ]) {
        mkdirSync(dirname(join(dir, file)), { recursive: true });
        writeFileSync(
          join(dir, file),
          edit(readFileSync(join(ROOT, file), "utf8")) + extra,
        );
      }
      execFileSync("git", ["init", "-q"], { cwd: dir, stdio: "ignore" });
      execFileSync("git", ["add", "-A"], { cwd: dir, stdio: "ignore" });
      const { siteProblems, branchProblems } = repoLinks(dir);
      return [...siteProblems, ...branchProblems];
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("follows the owner the compose image names, and fails when its links match nothing (#1781)", () => {
    const { repo } = ownerRepo();
    const keep = (t) => t;
    expect(rehearse({ compose: keep, links: keep })).toEqual([]);
    expect(rehearse()).toEqual([]);
    // Links renamed, compose not: the checks must not pass over no links.
    expect(rehearse({ compose: keep })).not.toEqual([]);
    // Every link moved off the pattern: a stale pattern, not a clean tree.
    expect(
      rehearse({
        links: (t) =>
          t
            .replaceAll(ownerRepo().owner, NEXT_OWNER)
            .replaceAll(`/${repo}/`, `/${repo}-next/`),
      }),
    ).toEqual([expect.stringMatching(/^no /), expect.stringMatching(/^no /)]);
  });

  it("reports a link the rename left on the old owner (#1781)", () => {
    // Pages URLs do not redirect after a transfer: the old host is a 404.
    const { owner, repo } = ownerRepo();
    expect(
      rehearse({
        plugins: `\n[old](https://${owner}.github.io/${repo}/extend/)\n`,
        page: `\n[old](https://github.com/${owner}/${repo}/blob/dev/ARCHITECTURE.md)\n`,
      }),
    ).toEqual([
      expect.stringContaining(`${owner}.github.io/${repo}/extend/`),
      expect.stringContaining(`github.com/${owner}/${repo}/blob/dev`),
    ]);
  });

  it("matches the owner in any case, as GitHub and Pages do (#1781)", () => {
    // Compose must spell the owner in lowercase; a link need not, nor its host.
    const { repo } = ownerRepo();
    expect(
      rehearse({
        plugins: `\n[x](https://GraphWave-Consulting.GitHub.io/${repo}/no-such-page/)\n`,
        page: `\n[x](https://GitHub.com/GraphWave-Consulting/${repo}/blob/release/1.1/ARCHITECTURE.md)\n`,
      }),
    ).toEqual([expect.stringContaining("blob/release/1.1")]);
  });
});

describe("production options: Run from a build (#1679)", () => {
  // Every production page presented Docker Compose as the only way to run
  // NeoBoard, while the Dockerfile shows nothing is Docker-specific except
  // the file assembly: `node app/server.js` on the standalone build, config
  // entirely via env. These keep the non-Docker page real and un-drifted.
  const PAGE = "docs/src/content/docs/deploy/run-from-a-build.mdx";
  const page = () => DOCS.find(({ path }) => path === PAGE)?.text ?? "";
  const text = (p) => DOCS.find(({ path }) => path === p)?.text ?? "";

  it("exists under Deploy and operate, ordered, and is offered from Install", () => {
    expect(page()).not.toBe("");
    expect(page().match(/^---\n([\s\S]*?)\n---/)?.[1] ?? "").toMatch(
      /^sidebar:\n[ \t]+order:\s*\d+/m,
    );
    expect(text("docs/src/content/docs/start-here/install.mdx")).toContain(
      "/deploy/run-from-a-build",
    );
  });

  it("lists exactly the variables app/.env.example marks required", () => {
    // The Dockerfile names app/.env.example as the single documented list
    // (#931). The page's Required table is a copy, and copies drift — this
    // fails when either side gains or loses a variable.
    const example = readFileSync(join(ROOT, "app/.env.example"), "utf8");
    const requiredBlock = example
      .split(/^# ── /m)
      .find((s) => s.startsWith("Required"));
    const fromExample = [...requiredBlock.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)]
      .map((m) => m[1])
      .sort();
    expect(fromExample.length).toBeGreaterThan(0); // the parse still works

    const body = page();
    const section = body.slice(
      body.indexOf("### Required"),
      body.indexOf("\n##", body.indexOf("### Required") + 1),
    );
    const fromPage = [...section.matchAll(/^\|\s*`([A-Z][A-Z0-9_]+)`/gm)]
      .map((m) => m[1])
      .sort();

    expect(fromPage).toEqual(fromExample);

    // Both are copies of env-config.ts. Page == example only proves the two
    // copies agree; a variable added to the registry and documented on the
    // Configuration page still left this table — "Every option reads these
    // at boot" — silently short. NEXTAUTH_URL is the page's deliberate
    // operational addition, hence arrayContaining, not equality.
    const fromRegistry = requiredFromRegistry();
    expect(fromPage).toEqual(expect.arrayContaining(fromRegistry));
    expect(fromExample).toEqual(expect.arrayContaining(fromRegistry));
  });

  it("hands new developers a DATABASE_URL the dev containers accept (#1883)", () => {
    // The example shipped postgres:postgres while docker-compose.yml creates
    // the dev database as neoboard/neoboard/neoboard, so a reader who
    // followed DEVELOPMENT.md and copied the file got an authentication
    // failure on their first run. Derive the expectation from the compose
    // file rather than hard-coding it, so either side moving fails here.
    const compose = readFileSync(
      join(ROOT, "docker/docker-compose.yml"),
      "utf8",
    );
    const value = (key) =>
      compose.match(new RegExp(`^\\s*${key}:\\s*(\\S+)`, "m"))?.[1];
    const [user, password, db] = [
      "POSTGRES_USER",
      "POSTGRES_PASSWORD",
      "POSTGRES_DB",
    ].map(value);
    expect([user, password, db].every(Boolean)).toBe(true); // compose still names them

    const example = readFileSync(join(ROOT, "app/.env.example"), "utf8");
    const url = example.match(/^DATABASE_URL="([^"]+)"/m)?.[1];
    expect(url, "app/.env.example no longer sets DATABASE_URL").toBeTruthy();
    expect(url).toBe(`postgresql://${user}:${password}@localhost:5432/${db}`);
  });

  it("generates the secrets once, before the first run, and never again", () => {
    // The systemd step said "move the configuration into a root-only file"
    // and then ran `openssl rand` again for every secret — a reader who
    // followed it rotated ENCRYPTION_KEY between the foreground run that
    // created the schema and first admin and the unit that took over,
    // losing every credential stored in between.
    const body = page();
    const option1 = body.slice(
      body.indexOf("## Option 1"),
      body.indexOf("## Option 2"),
    );
    const generated = option1.match(/ENCRYPTION_KEY=\$\(openssl rand/g) ?? [];
    expect(generated).toHaveLength(1);
    expect(option1.indexOf("ENCRYPTION_KEY=$(openssl rand")).toBeLessThan(
      option1.indexOf("node app/server.js"),
    );
    // The foreground run reads the file the unit will read, rather than
    // taking its own inline copy of the secrets.
    const foreground =
      option1.match(/```bash\n[^`]*node app\/server\.js[^`]*```/)?.[0] ?? "";
    expect(foreground).toContain("/etc/neoboard.env");
    expect(foreground).not.toMatch(/ENCRYPTION_KEY=/);
    // The token lives in a 0600 root file; the reader is told how to see it.
    expect(option1).toMatch(/grep ADMIN_BOOTSTRAP_TOKEN \/etc\/neoboard\.env/);
  });

  it("never expands the env file onto a command line", () => {
    // `env $(sudo cat /etc/neoboard.env)` put every secret in sudo's argv:
    // sudo logs the full command to auth.log, and `ps` shows it to every
    // local user for the life of the run. Source the file in a root shell
    // and drop privileges after, as the systemd unit does.
    for (const { path, text } of DOCS) {
      expect(text, path).not.toMatch(/\$\((?:sudo\s+)?cat\s+[^)]*\.env\b/);
    }
    const foreground =
      page().match(/```bash\n[^`]*node app\/server\.js[^`]*```/)?.[0] ?? "";
    expect(foreground).toMatch(/\. \/etc\/neoboard\.env/);
  });

  it("gives every option a first admin", () => {
    // Self-registration is closed by default and signup.ts refuses the
    // first admin without ADMIN_BOOTSTRAP_TOKEN, so an option that sets only
    // the required variables ends in a healthy pod nobody can log into.
    const body = page();
    const options = body.split(/^## Option /m).slice(1);
    expect(options.length).toBeGreaterThan(1);
    for (const option of options) {
      expect(option).toContain("ADMIN_BOOTSTRAP_TOKEN");
      expect(option).toContain("/deploy/production#3-create-the-first-admin");
    }
  });

  it("does not call replicas safe while rate limiting is per-process", () => {
    // migrate-on-boot serializes on pg_advisory_lock, so migrations are
    // replica-safe. The rate limiter on the public /api/auth/* routes (#819)
    // is an in-memory Map per process, so N replicas hand every IP N times
    // the budget. The page must say the second half, not just the first.
    const limiter = readFileSync(
      join(ROOT, "app/src/lib/crypto/rate-limiter.ts"),
      "utf8",
    );
    expect(limiter).toMatch(/single-instance/); // still the reason
    const body = page();
    const replicas = body.match(/^- \*\*Replicas\.\*\*.*$/m)?.[0] ?? "";
    expect(replicas).not.toBe("");
    expect(replicas).not.toMatch(/safe to raise/i);
    expect(replicas).toMatch(/rate.limit/i);
    expect(replicas).toMatch(/advisory lock/);
  });

  it("names only the image that is published", () => {
    // reverse-proxy's Traefik example pulled neoboard/community:latest —
    // an image that does not exist; everything else says ghcr.io/....
    const offenders = DOCS.filter(({ text }) =>
      text.includes("neoboard/community"),
    ).map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("pins image tags the way release.yml publishes them (X.Y.Z, X.Y — no v)", () => {
    // docker/metadata-action's type=semver strips the tag's leading v, so
    // ghcr.io/.../neoboard:vX.Y.Z is a pull that fails. The prod compose
    // files' rollback comments are copied as often as the docs are.
    const read = (path) => readFileSync(join(ROOT, path), "utf8");
    expect(read(".github/workflows/release.yml")).toMatch(
      /type=semver,pattern=\{\{version\}\}/,
    ); // still why
    const compose = [
      "docker/docker-compose.prod.yml",
      "docker/docker-compose.prod-full.yml",
    ].map((path) => ({ path, text: read(path) }));
    const offenders = [...DOCS, ...compose]
      .filter(({ text }) => /neoboard:v/.test(text))
      .map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("keeps the deployment checklist option-neutral", () => {
    const checklist = text(
      "docs/src/content/docs/deploy/deployment-checklist.mdx",
    );
    expect(checklist).not.toMatch(/NeoBoard container/);
    expect(checklist).not.toMatch(/Docker resource limits/);
  });
});

describe("production deployment: secrets survive a second paste (#1217)", () => {
  // `export ENCRYPTION_KEY=$(openssl rand ...)` makes a new key on every
  // paste: stored credentials become unrecoverable and the initialised
  // Postgres volume keeps the old POSTGRES_PASSWORD. README.md was fixed in
  // #1217 and guarded in app/src/lib/__tests__/docs-accuracy.test.ts; the
  // snippet left the README in #1861, and its guard moved here with it.
  const PAGE = "docs/src/content/docs/deploy/production.mdx";
  const COMPOSE = "docker/docker-compose.prod-full.yml";
  const page = () => DOCS.find(({ path }) => path === PAGE)?.text ?? "";

  it("no page exports a freshly generated secret", () => {
    const offenders = DOCS.filter(({ text }) =>
      /export\s+[A-Z_]+=\$\(openssl rand/.test(text),
    ).map(({ path }) => path);
    expect(offenders).toEqual([]);
  });

  it("writes the secrets once into a 0600 file, and refuses a second paste", () => {
    const block = /\(set -o noclobber[\s\S]*?\nEOF\n\)/.exec(page())?.[0] ?? "";
    expect(block).not.toBe("");
    const envFile = /cat > (\S+) <</.exec(block)[1];
    const required = [
      ...readFileSync(join(ROOT, COMPOSE), "utf8").matchAll(/\$\{(\w+):\?/g),
    ].map((m) => m[1]);
    // Self-registration is closed and signup refuses the first admin without
    // ADMIN_BOOTSTRAP_TOKEN, so a stack with only the required keys is one
    // nobody can log into. Each is generated, and exactly once.
    for (const key of [...new Set(required), "ADMIN_BOOTSTRAP_TOKEN"])
      expect(
        block.match(new RegExp(`^${key}=\\$\\(openssl rand `, "gm")),
        key,
      ).toHaveLength(1);
    // The file holds ENCRYPTION_KEY: it must never be committed.
    expect(() =>
      execFileSync("git", ["check-ignore", "-q", envFile], { cwd: ROOT }),
    ).not.toThrow();
    const dir = mkdtempSync(join(tmpdir(), "neoboard-1217-"));
    try {
      mkdirSync(join(dir, "docker"));
      const paste = () =>
        spawnSync("bash", ["-c", block], { cwd: dir, encoding: "utf8" });
      expect(paste().status).toBe(0);
      const file = join(dir, envFile);
      // umask 077: nobody else may read the keys.
      expect(statSync(file).mode & 0o777).toBe(0o600);
      const first = readFileSync(file, "utf8");
      for (const key of [...required, "ADMIN_BOOTSTRAP_TOKEN"])
        expect(first, key).toMatch(new RegExp(`^${key}=\\S+$`, "m"));
      expect(paste().status).not.toBe(0);
      expect(readFileSync(file, "utf8")).toBe(first);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // Every compose command on the page reads that file; without it the
    // `:?` secrets are unset and compose refuses to start.
    const commands = page().match(/^docker compose .*$/gm) ?? [];
    expect(commands.length).toBeGreaterThan(0);
    expect(
      commands.filter(
        (c) => !c.includes(`--env-file ${envFile} -f ${COMPOSE}`),
      ),
    ).toEqual([]);
    // ghcr's `latest` is a stale pre-release, not this checkout: build it.
    expect(commands.filter((c) => / up -d --build$/.test(c))).not.toEqual([]);
  });

  it("the compose file's usage comment passes the same env file", () => {
    const header = readFileSync(join(ROOT, COMPOSE), "utf8").split(
      /^services:/m,
    )[0];
    expect(header).not.toContain("cp ../app/.env.example .env");
    const commands = header.match(/docker compose .*/g) ?? [];
    expect(commands.length).toBeGreaterThan(0);
    expect(commands.filter((c) => !c.includes("--env-file"))).toEqual([]);
  });
});

describe("air-gapped install (#1683)", () => {
  const PAGE = "docs/src/content/docs/deploy/air-gapped.mdx";
  const page = () => DOCS.find(({ path }) => path === PAGE)?.text ?? "";

  it("describes the map's Tile Layer option as it is (#1705)", () => {
    // Read the option schema and hold the page to it — when the field
    // changes, this flips and the page has to follow.
    const schema = readFileSync(
      join(ROOT, "component/src/components/composed/chart-options/map.ts"),
      "utf8",
    );
    const option = (key) => {
      const start = schema.indexOf(`key: "${key}"`);
      return start < 0
        ? ""
        : schema.slice(start, schema.indexOf("\n  {", start));
    };
    const tile = option("tileLayer");
    expect(tile).not.toBe("");
    const body = page();
    const section = body.slice(
      body.indexOf("### Map basemap tiles"),
      body.indexOf("### API docs page"),
    );
    expect(section).not.toBe("");
    expect(section.includes("`none`")).toBe(/"none"/.test(tile));
    expect(/own tile server/.test(section)).toBe(/type: "text"/.test(tile));
    expect(section.includes("**Attribution**")).toBe(
      option("attribution") !== "",
    );
    expect(/openstreetmap/i.test(section)).toBe(/openstreetmap/.test(tile));
    expect(/carto/i.test(section)).toBe(/carto/i.test(tile));
  });
});

// Everything a connector author reads: the site, the READMEs, and the
// registry's header comment (#2069).
const CONNECTOR_AUTHOR_SURFACES = [
  ...DOCS,
  ...["connector-sdk/README.md", "connection/README.md", "cli/README.md"].map(
    (path) => ({ path, text: readFileSync(join(ROOT, path), "utf8") }),
  ),
  {
    path: "connection/src/connector-registry.ts",
    text: readFileSync(
      join(ROOT, "connection/src/connector-registry.ts"),
      "utf8",
    ).split("*/")[0],
  },
];

describe("the connector-author page compiles against the SDK (#1697)", () => {
  // The page predated @neoboard/connector-sdk: it imported from core-relative
  // paths, told authors to edit connector-registry.ts, and its runQuery
  // called `callbacks.setRecords` / `setError` — neither exists on
  // QueryCallback. Every one of those is a type error, so the compiler is
  // the check: each TypeScript block names its file on line 1, the blocks
  // are written out as one package beside the page's own package.json and
  // tsconfig.json, and tsc runs them against connector-sdk/src. Pseudo-code
  // therefore may not use a TypeScript fence — a shape sketch goes in prose
  // or a ```txt fence.
  const PAGE = "docs/src/content/docs/extend/new-connector-plugin.mdx";
  const OUT = join(ROOT, "scripts/__tests__/fixtures/docs-ts-blocks/.out");
  const TSC = join(ROOT, "node_modules/typescript/bin/tsc");
  const SDK = "@neoboard/connector-sdk";
  const page = () => DOCS.find(({ path }) => path === PAGE)?.text ?? "";
  const prose = () => page().replace(/\s+/g, " ");
  // Every fence whose info string names TypeScript: matching ```ts alone let
  // a ```typescript block skip both the name check and the typecheck.
  const tsBlocks = () =>
    [
      ...page().matchAll(
        /```(?:ts|tsx|mts|cts|typescript)\b[^\n]*\n([\s\S]*?)```/g,
      ),
    ].map((m) => m[1]);
  const fileOf = (code) => code.match(/^\/\/ ([\w./-]+\.ts)(\s|$)/)?.[1];
  /** The body of the fence the page titles `name` (```json title="name"). */
  const titled = (name) =>
    page().match(
      new RegExp('```\\w+ title="' + name + '"\\n([\\s\\S]*?)```'),
    )?.[1];
  // Its callers set 60 s: under load tsc outlives vitest's 5 s default (#2172).
  const tsc = (args) =>
    spawnSync(process.execPath, [TSC, ...args], { encoding: "utf8" });

  it("names the file on the first line of every TypeScript block, once", () => {
    const blocks = tsBlocks();
    expect(blocks.length).toBeGreaterThan(3); // the fence regex still matches
    const unnamed = blocks
      .filter((code) => !fileOf(code))
      .map((code) => code.split("\n")[0]);
    expect(unnamed).toEqual([]);
    // Blocks are written out by name, so a second block with the same name
    // would silently replace the first and never be compiled.
    const names = blocks.map(fileOf);
    expect(names.filter((name, i) => names.indexOf(name) !== i)).toEqual([]);
  });

  it("imports nothing but the SDK, vitest and the package's own files", () => {
    // The page says the package imports only the SDK. tsc cannot hold it to
    // that: .out sits inside the repo, so `@neoboard/connection` resolves
    // through the root node_modules and compiles.
    const blocks = tsBlocks();
    const own = new Set(blocks.map(fileOf));
    const imports = blocks.flatMap((code) =>
      [...code.matchAll(/\b(?:from|import)\s*\(?\s*["']([^"']+)["']/g)].map(
        (m) => ({ file: fileOf(code) ?? "", spec: m[1] }),
      ),
    );
    expect(imports.map(({ spec }) => spec)).toContain(SDK); // regex still matches
    const outside = imports
      .filter(({ file, spec }) =>
        spec.startsWith(".")
          ? !own.has(
              posix.join(posix.dirname(file), spec).replace(/\.js$/, ".ts"),
            )
          : spec !== SDK && spec !== "vitest",
      )
      .map(({ file, spec }) => `${file}: ${spec}`);
    expect(outside).toEqual([]);
  });

  it("never makes npm fetch the unpublished SDK from the registry (#2191)", () => {
    const pkg = JSON.parse(titled("package.json"));
    const registry = ["dependencies", "peerDependencies"].flatMap((field) =>
      Object.entries(pkg[field] ?? {})
        .filter(
          ([name, spec]) =>
            name.startsWith("@neoboard/") && !/^(file|link):/.test(spec),
        )
        .map(([name, spec]) => `${field}.${name}: ${spec}`),
    );
    expect(registry).toEqual([]);
    // the SDK is still reachable, from the checkout
    expect(pkg.devDependencies[SDK]).toMatch(/^file:/);
  });

  it("typechecks the blocks with the page's own package.json and tsconfig.json", () => {
    // Compiled the way Node loads the package: the page's "type": "module"
    // and NodeNext settings, where an extensionless relative import is
    // TS2835. Bundler resolution accepted those imports, and the package
    // they produced could not be loaded.
    const pkg = titled("package.json");
    const tsconfig = titled("tsconfig.json");
    expect(pkg).toBeDefined();
    expect(tsconfig).toBeDefined();
    rmSync(OUT, { recursive: true, force: true });
    try {
      mkdirSync(OUT, { recursive: true });
      for (const [i, code] of tsBlocks().entries()) {
        const file = join(OUT, fileOf(code) ?? `block-${i}.ts`);
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, code);
      }
      writeFileSync(join(OUT, "package.json"), pkg);
      writeFileSync(join(OUT, "tsconfig.page.json"), tsconfig);
      // Only what the harness adds: no emit, the tests too, the SDK mapped to
      // its source so nothing needs building, and a rootDir wide enough to
      // hold that source.
      writeFileSync(
        join(OUT, "tsconfig.json"),
        JSON.stringify({
          extends: "./tsconfig.page.json",
          compilerOptions: {
            noEmit: true,
            rootDir: ROOT,
            paths: { [SDK]: [join(ROOT, "connector-sdk/src/index.ts")] },
          },
          include: ["**/*.ts"],
        }),
      );
      const result = tsc(["-p", OUT]);
      expect(result.stdout + result.stderr).toBe("");
      expect(result.status).toBe(0);
    } finally {
      rmSync(OUT, { recursive: true, force: true });
    }
  }, 60_000);

  it("says `neoboard plugin add` fails exactly while Node cannot load the SDK's build", () => {
    // The CLI validates a package with a plain Node import() and uninstalls
    // it when that throws (cli/src/commands/plugin.ts). A connector imports
    // the SDK's base classes at runtime, so `plugin add` works only once Node
    // can load the SDK as it is built. Build it with its own config, try,
    // and hold the page to the answer in both directions.
    const sdk = join(OUT, "sdk");
    rmSync(OUT, { recursive: true, force: true });
    try {
      mkdirSync(sdk, { recursive: true });
      // Its package.json decides how Node reads dist/ ("type").
      writeFileSync(
        join(sdk, "package.json"),
        readFileSync(join(ROOT, "connector-sdk/package.json")),
      );
      const build = tsc([
        "-p",
        join(ROOT, "connector-sdk/tsconfig.build.json"),
        "--outDir",
        join(sdk, "dist"),
        "--declaration",
        "false",
        "--declarationMap",
        "false",
        "--sourceMap",
        "false",
      ]);
      expect(build.stdout + build.stderr).toBe("");
      const load = spawnSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `await import(${JSON.stringify(pathToFileURL(join(sdk, "dist/index.js")).href)})`,
        ],
        { encoding: "utf8" },
      );
      const saysItFails = prose().includes(
        "`neoboard plugin add` does not work for a connector built on the SDK yet",
      );
      expect(saysItFails, load.stderr.slice(0, 400)).toBe(load.status !== 0);
      // #2069: so does every other page that offers it for a connector.
      const offers = CONNECTOR_AUTHOR_SURFACES.filter(
        ({ text }) => /plugin\s+add/.test(text) && /connector/i.test(text),
      );
      expect(offers.length).toBeGreaterThan(1); // the filter still matches
      expect(
        offers
          .filter(({ text }) => text.includes("#1697") !== (load.status !== 0))
          .map(({ path }) => path),
      ).toEqual([]);
      // `plugin list` imports each package the same way (#2065), so an SDK
      // connector lists its type as `?` exactly while that import throws.
      const listed = CONNECTOR_AUTHOR_SURFACES.flatMap(({ path, text }) =>
        [...text.matchAll(/^# Connectors \([^)]*\):\n((?:#.*\n)+)/gm)].flatMap(
          (block) =>
            [...block[1].matchAll(/^#\s+(\S+)\s+external\s/gm)].map(
              (row) => `${path}: ${row[1]}`,
            ),
        ),
      );
      expect(listed.length).toBeGreaterThan(0); // the regex still matches
      expect(
        listed.filter((row) => row.endsWith(": ?") !== (load.status !== 0)),
      ).toEqual([]);
    } finally {
      rmSync(OUT, { recursive: true, force: true });
    }
  }, 60_000);

  it("states the chart-type and template gates while the code still has them", () => {
    // A connection of a registry-supplied type can be created and queried,
    // but two gates list only the built-in types. Each check reads the line
    // that imposes its gate, so the page has to change when the gate does.
    const src = (path) => readFileSync(join(ROOT, path), "utf8");
    expect(
      prose().includes("treats no chart type as compatible with your type"),
    ).toBe(
      src("app/src/lib/plugin/chart-helpers.ts").includes(
        "if (!CONNECTOR_TYPES.includes(connectorType as ConnectorType)) return [];",
      ),
    );
    expect(prose().includes("the widget-templates API rejects")).toBe(
      src("app/src/app/api/widget-templates/route.ts").includes(
        "connectorType: z.enum(CONNECTOR_TYPES),",
      ),
    );
  });

  it("the SDK README lists graphExpansion's refusals among register()'s (#2061)", () => {
    // The README ships in the npm package. Its list of what register() refuses
    // missed the two graphExpansion rules connector-plugin.ts added.
    const refusals =
      readFileSync(join(ROOT, "connector-sdk/README.md"), "utf8").match(
        /`register\(\)` throws on[\s\S]*?\)\./,
      )?.[0] ?? "";
    expect(refusals).toMatch(/`graphExpansion` with a blank/);
    expect(refusals).toMatch(/without `supportsGraphData: true`/);
  });

  it("lists no community connector that does not exist", () => {
    // PLUGINS.md offered `neoboard plugin add neoboard-connector-mongodb` as
    // an "Example". No such package or repo exists; the command fails at npm
    // install. The MongoDB connector is planned (#1702) and is listed as
    // such. The Community page repeated all of this and is gone (#1871).
    const phantom =
      readFileSync(join(ROOT, "PLUGINS.md"), "utf8").match(
        /plugin add neoboard-connector-mongodb|Example\s*\|/g,
      ) ?? [];
    expect(phantom).toEqual([]);
  });
});

describe("the external-connector docs match the 1.6.1 code (#2069)", () => {
  const read = (path) => readFileSync(join(ROOT, path), "utf8");

  it("tells no author to edit connection/ or call the registry", () => {
    // A connector is its own package on the SDK, loaded by the manifest.
    const edits =
      /registerConnector\(|registry\.register\(|mkdir[^\n]*connection\/src|\b(?:create|edit|add [^\n]*? to)\b[^\n]*`connection\/src\/|npm (?:install|i)\b[^\n]*(?:--workspace[= ]|-w )connection\b/i;
    // The removed MongoDB guide's own wording: prose, not a command.
    expect("Create `connection/src/mongodb/plugin.ts`:").toMatch(edits);
    expect(
      "Add it to the connector registry in `connection/src/connector-registry.ts`:",
    ).toMatch(edits);
    expect(
      CONNECTOR_AUTHOR_SURFACES.filter(({ text }) => edits.test(text)).map(
        ({ path }) => path,
      ),
    ).toEqual([]);
  });

  it("names only the editor languages the resolvers have", () => {
    const languages = [
      ...read("component/src/lib/language-resolvers.ts").matchAll(
        /^ {2}(\w+): async/gm,
      ),
    ].map((m) => m[1]);
    expect(languages).toContain("sql"); // the regex still matches
    const named = CONNECTOR_AUTHOR_SURFACES.flatMap(({ path, text }) =>
      text
        .split("\n")
        .filter((line) => line.includes("queryLanguage"))
        .flatMap((line) => [...line.matchAll(/"(\w+)"/g)])
        .filter((m) => !languages.includes(m[1]))
        .map((m) => `${path}: ${m[1]}`),
    );
    expect(named).toEqual([]);
  });

  it.each([
    [
      "docs/src/content/docs/extend/new-connector-plugin.mdx",
      /schema panel|highlighting of its saved templates|`instanceof`/,
      "only cypher and sql complete; CodePreview prints the name; errors match by name",
    ],
    [
      "docs/src/content/docs/deploy/air-gapped.mdx",
      /connector plugins are resolved at \*\*build time\*\* from `neoboard-plugins\.json` and/,
      "connectors come from neoboard-connectors.json",
    ],
    [
      "CHANGELOG.md",
      /not wired into the API routes yet|`\.\/connector-types` stays|query highlighting of saved templates/,
      "connection-config.ts validates; #1900 deleted connector-types",
    ],
    [
      "PLUGINS.md",
      /\| Neo4j, PostgreSQL \|/,
      "charts are offered by capability (getCompatibleChartTypes)",
    ],
    [
      "connection/README.md",
      /connector-types\.ts|External connector\s+plugins register here/,
      "external connectors come from the manifest",
    ],
  ])("%s no longer claims %s", (path, claim) => {
    expect(read(path)).not.toMatch(claim);
  });
});

describe("Tour NeoBoard with demo data (#1682)", () => {
  // `neoboard demo` was documented as a command-table row, and the hand-taken
  // screenshots in docs/public/screenshots drift with every UI change. The
  // tour's images are written by app/e2e/showcase.walkthrough.ts instead —
  // regenerate them from app/ with
  //   DOCS_SCREENSHOTS=1 npx playwright test --config playwright.showcase.config.ts
  // — so the page, the spec and the committed files must name the same
  // images, and the page must name the logins and showcases the demo creates.
  const PAGE = "docs/src/content/docs/start-here/tour.mdx";
  const SHOTS_DIR = join(ROOT, "docs/public/screenshots/tour");
  const page = () => DOCS.find(({ path }) => path === PAGE)?.text ?? "";
  const text = (p) => DOCS.find(({ path }) => path === p)?.text ?? "";
  const walkthrough = () =>
    readFileSync(join(ROOT, "app/e2e/showcase.walkthrough.ts"), "utf8");

  it("references only images that exist under docs/public", () => {
    // The link checks above only follow leading-slash `](/x.png)` targets. An
    // `<img src>` or a relative image path passes them and renders broken.
    const missing = [];
    let seen = 0;
    for (const { path, text: body } of DOCS)
      for (const m of body.matchAll(
        /!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)|<img\b[^>]*?\ssrc=["']([^"']+)["']/g,
      )) {
        seen++;
        const src = (m[1] ?? m[2]).replace(/[?#].*$/, "");
        if (/^(https?:|data:)/.test(src)) continue;
        if (!src.startsWith("/") || !existsSync(join(ROOT, "docs/public", src)))
          missing.push(`${src} (${path})`);
      }
    expect(seen).toBeGreaterThan(0); // the image regex still matches
    expect(missing).toEqual([]);
  });

  it("shows exactly the screenshots the walkthrough writes, committed at 1280x1024", () => {
    const written = [
      ...new Set(
        [
          ...walkthrough().matchAll(/docsShot\(\s*page,\s*"([\w-]+)"\s*\)/g),
        ].map((m) => `${m[1]}.png`),
      ),
    ].sort();
    expect(written.length).toBeGreaterThan(0); // the call regex still matches
    const shown = [
      ...new Set(
        [...page().matchAll(/\(\/screenshots\/tour\/([\w-]+\.png)\)/g)].map(
          (m) => m[1],
        ),
      ),
    ].sort();
    expect(shown).toEqual(written);
    // A renamed shot leaves its old file behind unless the directory is held
    // to the list.
    expect(
      readdirSync(SHOTS_DIR)
        .filter((f) => f.endsWith(".png"))
        .sort(),
    ).toEqual(written);
    for (const name of written) {
      // PNG IHDR: width and height are big-endian uint32s at bytes 16 and 20.
      const png = readFileSync(join(SHOTS_DIR, name));
      expect([png.readUInt32BE(16), png.readUInt32BE(20)], name).toEqual([
        1280, 1024,
      ]);
    }
  });

  it("keeps no screenshot outside tour/, so none is hand-taken (#1864, #1871)", () => {
    // Six hand-taken PNGs sat beside tour/ still showing "Widget Lab", red
    // Error badges and the Next.js dev badge. Only the walkthrough's images
    // are regenerable, so only the walkthrough's images are committed.
    const stray = [];
    const walk = (dir) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const full = join(dir, e.name);
        if (e.isDirectory()) walk(full);
        else if (relative(SHOTS_DIR, full).startsWith(".."))
          stray.push(relative(ROOT, full));
      }
    };
    walk(join(ROOT, "docs/public/screenshots"));
    expect(stray).toEqual([]);
  });

  it("regenerates the images only when asked, in the light theme", () => {
    // Ungated, every showcase run would overwrite the committed images.
    const spec = walkthrough();
    expect(spec).toMatch(
      /test\.skip\(\s*process\.env\.DOCS_SCREENSHOTS !== "1"/,
    );
    expect(spec).toMatch(/colorScheme:\s*"light"/);
  });

  it("is the Start here tour, offered from Install and Your first dashboard", () => {
    expect(page().match(/^title:\s*(.+)$/m)?.[1]).toBe(
      "Tour NeoBoard with demo data",
    );
    for (const from of ["install", "first-dashboard"])
      expect(text(`docs/src/content/docs/start-here/${from}.mdx`)).toContain(
        "](/start-here/tour)",
      );
  });

  it("gives the logins `neoboard demo` prints, not invented ones", () => {
    const cli = readFileSync(join(ROOT, "cli/src/commands/demo.ts"), "utf8");
    const printed = [...cli.matchAll(/(\w+@neoboard\.local) \/ (\w+)/g)].map(
      (m) => `${m[1]} ${m[2]}`,
    );
    expect(printed.length).toBeGreaterThan(0); // the banner regex still matches
    const documented = [
      ...page().matchAll(/`(\w+@neoboard\.local)`\s*\|\s*`(\w+)`/g),
    ].map((m) => `${m[1]} ${m[2]}`);
    expect(documented).toEqual(printed);
  });

  it("walks every showcase `neoboard demo` seeds", () => {
    expect(SHOWCASES.length).toBeGreaterThan(0);
    expect(
      SHOWCASES.map((s) => s.label).filter((label) => !page().includes(label)),
    ).toEqual([]);
  });
});

describe("security claims the code does not back (#1790)", () => {
  // One sentence per row that the docs used to say and the code does not do.
  // Each pattern is the false claim itself, worded narrowly so the corrected
  // sentence ("no envelope", "not the connecting IP") still passes. A few rows
  // use a negative lookahead: "the line that states X must also say Y".
  const CLAIMS = [
    [
      "security/roles.mdx",
      /New SSO users who don't match any claim mapping get/i,
      "first SSO account is creator (schema.ts users.role default)",
    ],
    [
      "security/roles.mdx",
      /Manage connections \| Yes \| View only|cannot add, modify, or delete connections/,
      "only readers are denied (auth/permissions.ts)",
    ],
    [
      "security/roles.mdx",
      /Run read queries \| Yes \| Yes \| No|run custom queries, or access connections/,
      "POST /api/query has no role check",
    ],
    [
      "security/managing-users.mdx",
      /\| View connections \||cannot add or modify connections/,
      "creators add and manage their own connections",
    ],
    [
      "security/managing-users.mdx",
      /cannot edit anything or run custom queries|can only view published dashboards/,
      "readers query tenant-shared connections",
    ],
    [
      "security/multi-tenancy.mdx",
      /includes a tenant filter at the ORM level/i,
      "per-query filters plus a test-time ratchet (lib/db/index.ts is plain Drizzle)",
    ],
    [
      "security/multi-tenancy.mdx",
      /own dashboards, view connections|View-only access to shared dashboards/,
      "creators manage own connections; readers see public dashboards and query shared connections",
    ],
    [
      "security/query-safety.mdx",
      /only allowed through \**Form widgets/i,
      "/api/query/write also runs writes that name no widget, on canWrite and ownership",
    ],
    [
      "security/password-login.mdx",
      /rate-limited by IP address|per minute per IP\b/i,
      "keyed on the client-supplied X-Forwarded-For",
    ],
    [
      "security/api-keys.mdx",
      /Keys inherit the permissions of the user who created them/i,
      "keys read the user's current role and write permission on every request (auth/api-key.ts)",
    ],
    [
      "security/api-keys.mdx",
      /disabled user's keys keep working|Keys are checked only for their hash and expiry/i,
      "a disabled user's keys are refused (auth/api-key.ts, #2003)",
    ],
    [
      "extend/architecture.mdx",
      /AES-256-GCM envelope encryption/i,
      "ENCRYPTION_KEY is the AES key directly (crypto.ts)",
    ],
    [
      "extend/architecture.mdx",
      /All queries filter by the authenticated user's tenant/,
      "adapter tables have no tenant_id; allowlisted instance-wide queries",
    ],
    [
      "extend/architecture.mdx",
      /\*\*Public routes\*\*(?![^\n]*`\/api\/health`)(?![^\n]*`\/change-password`)/,
      "proxy.ts publicExact includes /api/health and /change-password",
    ],
    [
      "extend/architecture.mdx",
      /limited to 20 per minute per IP/i,
      "in-memory per process, keyed on X-Forwarded-For",
    ],
    [
      "extend/architecture.mdx",
      /merges parameters into the query/i,
      "values go into params; query text is unchanged (use-widget-query.ts)",
    ],
    [
      "extend/new-parameter-type.mdx",
      /for query substitution|app\/src\/lib\/format-parameter-value\.ts/,
      "lib/parameter/format-parameter-value.ts formats display text only",
    ],
    [
      "using/connectors.mdx",
      /envelope encryption with HKDF/i,
      "no HKDF, no envelope (crypto.ts)",
    ],
    [
      "using/connectors.mdx",
      /Reject Unauthorized[^\n]*\|\s*true\s*\|\s*$/im,
      "unset by default; follows the URI's sslmode",
    ],
    [
      "charts/form.mdx",
      /connector must have `can_write`/i,
      "no connection-level write flag (schema.ts connection)",
    ],
    [
      "using/dashboards.mdx",
      /\| Reader \| Shared only \|/,
      "readers also see public dashboards (api/dashboards/route.ts)",
    ],
    [
      "charts/iframe.mdx",
      /Must be an https:\/\/ URL/i,
      "http:// also embeds (iframe-widget.tsx)",
    ],
    [
      "deploy/configuration.mdx",
      /^\| `FORCE_HTTPS` \|(?![^\n]*private)/m,
      "private-IP and localhost hosts are never redirected (proxy.ts)",
    ],
    [
      "security/password-login.mdx",
      /If `ADMIN_BOOTSTRAP_TOKEN` is set|SSO buttons appear above the password form/,
      "first-admin signup requires the token (signup.ts); no SSO buttons",
    ],
    [
      "security/password-login.mdx",
      /A user's role is changed|silently rejects further attempts/,
      "only a demotion invalidates sessions (users/[id]/route.ts); signup shows its limit error",
    ],
    [
      "security/query-safety.mdx",
      /wall display degrade first|new P3 \(auto-refresh\) work/,
      "the UI sends no x-query-priority, so auto-refresh is P2 (api/query/route.ts)",
    ],
    [
      "security/multi-tenancy.mdx",
      /Every table in the metadata database has a `tenant_id`|full access within their tenant only|Fallback tenant for single-tenant/,
      "adapter tables have no tenant_id; key rotation crosses tenants; TENANT_ID is the process's tenant",
    ],
    [
      "security/managing-users.mdx",
      /restricted to read-only queries, regardless of their role/,
      "the write toggle applies to Creators only (session.ts)",
    ],
    [
      "security/roles.mdx",
      /\| Access settings \| Yes \| No \| No \||\| Admin \| Can write \| Can write \(always\) \|/,
      "creators and readers open Settings; a user's own writes need ownership",
    ],
    [
      "security/credential-encryption.mdx",
      /credentials_encrypted|The key's own role is what the endpoint checks/,
      "the column is connection.configEncrypted; the owner's current role is checked (api-key.ts)",
    ],
    [
      "start-here/troubleshooting.mdx",
      /credentials_encrypted/,
      "the column is connection.configEncrypted (schema.ts)",
    ],
    [
      "security/api-keys.mdx",
      /38 of 45/,
      "proxy.ts publicExact/publicPrefixes list the exceptions",
    ],
    [
      "security/multi-tenancy.mdx",
      /signs in to the instance belongs to this tenant|query, reassign/,
      "SSO auto-provisioned users get the column default tenant; reassign repoints widgets, not ownership",
    ],
    [
      "security/roles.mdx",
      /From their next sign-in, they get the role(?![^\n]*TENANT_ID)/,
      "signIn looks users up by TENANT_ID; SSO users land in tenant default",
    ],
    [
      "start-here/troubleshooting.mdx",
      /reassign orphaned/i,
      "no endpoint transfers connection ownership; connections cascade with their owner",
    ],
    [
      "deploy/monitoring.mdx",
      /docker compose -f docker\/docker-compose\.prod/,
      "prod compose files have :? required variables, so --env-file is needed",
    ],
    [
      "deploy/production.mdx",
      /sign-in over HTTPS is broken|only reads `authjs\.session-token`/i,
      "proxy.ts reads the session cookie under the name Auth.js uses (#1792)",
    ],
    [
      "security/credential-encryption.mdx",
      /only accepted on a plain-HTTP instance|does not read that name yet/,
      "proxy.ts reads the session cookie under the name Auth.js uses (#1792)",
    ],
    [
      "security/roles.mdx",
      /a write query \(a Form submission\) only runs|stay read-only even for admins/,
      "anyone who can open a dashboard submits its forms (api/query/write/route.ts, #1831)",
    ],
    [
      "security/managing-users.mdx",
      /^Write queries only run against connections the user owns/m,
      "form submits need dashboard access, not connection ownership (#1831)",
    ],
    [
      "security/query-safety.mdx",
      /and only on connections the user owns\. In the UI/,
      "a form runs for anyone who can open its dashboard (#1831)",
    ],
    [
      "charts/form.mdx",
      /and owns the form's connection|cannot submit forms on it/,
      "form submits need neither write permission nor connection ownership (#1831)",
    ],
    [
      "security/multi-tenancy.mdx",
      /no write access|running write queries through it,? stays? with/,
      "readers submit forms; adding or changing a form needs access to its connection, not ownership (#1831)",
    ],
    [
      "security/query-safety.mdx",
      /that has forms as Editor only|on connections the dashboard's owner can use/,
      "adding or changing a form needs the saver's own access to its connection (dashboards/[id]/route.ts, #1831)",
    ],
    [
      "security/roles.mdx",
      /For every role, a write query of the user's own only runs/,
      "a form writes through any connection its author can use (#1831)",
    ],
    [
      "security/managing-users.mdx",
      /A user's own write queries only run against connections they own/,
      "a form writes through any connection its author can use (#1831)",
    ],
    [
      "charts/form.mdx",
      /Anyone who can edit the dashboard can change what the form writes/,
      "changing a form needs access to its connection (#1831)",
    ],
    [
      "using/dashboards.mdx",
      /whoever can edit the dashboard decides what its forms write/i,
      "changing a form needs access to its connection (#1831)",
    ],
    [
      "security/query-safety.mdx",
      /or change what one writes/,
      "only a form's query, connection and database are locked; its fields stay editable (dashboards/[id]/route.ts, #1831)",
    ],
    [
      "charts/form.mdx",
      /any signed-in user when the dashboard is public/,
      "public access is within the tenant (resolveDashboardAccess, #1831)",
    ],
    [
      "deploy/production.mdx",
      /`X-Forwarded-Proto: https`, or `NEXTAUTH_URL`/,
      "a set NEXTAUTH_URL/AUTH_URL alone decides the cookie name; X-Forwarded-Proto counts only when neither is set (createActionURL, proxy.ts)",
    ],
    [
      "security/credential-encryption.mdx",
      /__Secure-authjs\.session-token=<value>"` on HTTPS/,
      "the __Secure- name follows NEXTAUTH_URL's scheme when it is set, not the request's (createActionURL, proxy.ts)",
    ],
  ];

  it.each(CLAIMS)("%s no longer claims %s", (page, claim) => {
    const text =
      DOCS.find(({ path }) => path === `docs/src/content/docs/${page}`)?.text ??
      "";
    expect(text, `${page} is missing`).not.toBe("");
    expect(text).not.toMatch(claim);
  });
});

describe("the pages that say who can write state both form rules (#1831)", () => {
  // Anyone who can open a dashboard submits its forms (api/query/write/route.ts).
  // Adding a form, or changing a form's query, connection or database, needs
  // the saver's own access to that connection (api/dashboards/[id]/route.ts).
  it.each([
    "security/multi-tenancy.mdx",
    "security/query-safety.mdx",
    "security/roles.mdx",
    "security/managing-users.mdx",
    "charts/form.mdx",
    "using/dashboards.mdx",
  ])("%s says who can submit a form and who can add or change one", (page) => {
    const text =
      DOCS.find(({ path }) => path === `docs/src/content/docs/${page}`)?.text ??
      "";
    expect(text, `${page} is missing`).not.toBe("");
    expect(text).toMatch(
      /anyone who can (open|view) (a|the|that) dashboard can submit/i,
    );
    expect(text).toMatch(
      /Adding a form, or changing (a|its) form's query, connection or database, needs access to that connection/,
    );
  });
});

it("query-safety.mdx says a stored non-form widget's saved database needs a per-card database (query/write/route.ts, #1831)", () => {
  const text =
    DOCS.find(
      ({ path }) => path === "docs/src/content/docs/security/query-safety.mdx",
    )?.text ?? "";
  expect(text).toMatch(
    /other than a form also needs that widget's write mode on, and runs on the widget's saved database when its connection allows a per-card database/,
  );
});

describe("no deploy page says the prod compose files drop MIGRATE_ON_START (#1796)", () => {
  // docker-compose.prod.yml and prod-full.yml forward it (prod-compose-env.test.mjs).
  // [\s#]+ between words, so neither a re-flowed line nor a `#` comment
  // continuation in a code block can bring the old claim back unnoticed.
  const DEPLOY = DOCS.filter(({ path }) =>
    path.startsWith("docs/src/content/docs/deploy/"),
  );

  it("reads the deploy pages", () => {
    expect(DEPLOY.map(({ path }) => path)).toContain(
      "docs/src/content/docs/deploy/deployment-checklist.mdx",
    );
  });

  it.each([
    /do[\s#]+not[\s#]+forward[\s#]+`?MIGRATE_ON_START/i,
    /does[\s#]+not[\s#]+pass[\s#]+an[\s#]+override/i,
    /add[\s#]+`MIGRATE_ON_START:\s*\$\{MIGRATE_ON_START:-1\}`/i,
  ])("no page claims %s", (claim) => {
    for (const { path, text } of DEPLOY) expect(text, path).not.toMatch(claim);
  });
});

describe("1.5 ships without the enterprise edition (#1845)", () => {
  // The edition switch and the OIDC variables sat in both example env files
  // and both prod compose files, and the site carried a full SSO setup guide
  // — so a 1.5 install advertised an edition the release does not ship, and
  // the one feature behind the switch is unfinished. The code stays and is
  // dormant; the enterprise edition resumes in 1.11.
  const SURFACES = [
    "app/.env.example",
    "docker/docker-compose.prod.yml",
    "docker/docker-compose.prod-full.yml",
  ];

  it.each(SURFACES)(
    "%s offers no edition switch and no OIDC variable",
    (path) => {
      const text = readFileSync(join(ROOT, path), "utf8");
      expect(text).not.toMatch(/NEOBOARD_EDITION/);
      expect(text).not.toMatch(/OIDC_/);
    },
  );

  it("publishes no SSO setup page", () => {
    expect(existsSync(join(DOCS_ROOT, "security/sso.mdx"))).toBe(false);
  });

  it("links to that page from nowhere", () => {
    const linking = DOCS.filter(({ text }) => /\/security\/sso/.test(text)).map(
      ({ path }) => path,
    );
    expect(linking).toEqual([]);
  });
});

describe("the repo's own markdown and config comments (#1871)", () => {
  // A clutter audit of release/1.5 found config comments and READMEs
  // describing software we changed underneath them: an envelope encryption
  // scheme that never existed, a p-queue we never installed, a Neo4j-only
  // connection package, and citrine interaction colours that #1553 replaced
  // with azure. Prose has no compiler, so these are negative pins.
  const read = (p) => readFileSync(join(ROOT, p), "utf8");

  it(".coderabbit.yaml describes the encryption and scheduler that exist", () => {
    const yaml = read(".coderabbit.yaml");
    expect(yaml).not.toMatch(/envelope/i);
    expect(yaml).not.toMatch(/p-queue/i);
    expect(yaml).toContain("app/src/lib/query/scheduler.ts");
    expect(yaml).toContain("iv:authTag:ciphertext");
  });

  it(".coderabbit.yaml filters only paths that exist", () => {
    const filters = [
      ...read(".coderabbit.yaml").matchAll(/^\s+- "!([^"]+)"$/gm),
    ].map((m) => m[1]);
    expect(filters.length).toBeGreaterThan(0); // the filter regex still matches
    const missing = filters
      .map((f) => f.replace(/\/?\*\*.*$/, "").replace(/\/$/, ""))
      .filter((base) => base && !existsSync(join(ROOT, base)));
    expect(missing).toEqual([]);
  });

  it("the Dockerfile's env pointer names only variables app/.env.example has", () => {
    // It advertised "OIDC SSO … CORS … edition". #1845 took the edition
    // switch and the OIDC vars out of the example file, and there has never
    // been any CORS handling in app/src.
    const comment = read("Dockerfile")
      .split("The full catalogue of optional vars")[1]
      ?.split("\n\n")[0];
    expect(comment).toBeTruthy(); // the pointer comment is still there
    for (const stale of [/OIDC/i, /CORS/i, /\bedition\b/i])
      expect(comment).not.toMatch(stale);
  });

  it(".github/CONTRIBUTING-enterprise.md claims only the feature ids the registry has", () => {
    const enterprise = read(".github/CONTRIBUTING-enterprise.md");
    const registry = read("app/src/lib/features/registry.ts");
    expect(registry).toContain('FeatureId = "sso"');
    // The ten ids #1845 removed, by the names the guide used for them.
    for (const removed of [
      /custom roles/i,
      /user groups/i,
      /connector labels/i,
      /connector alias/i,
      /environment selector/i,
      /bulk import/i,
      /dashboard sharing links/i,
      /impersonation/i,
      /session management/i,
      /query result caching/i,
    ])
      expect(enterprise).not.toMatch(removed);
  });

  it("calls interaction azure, not citrine (#1553)", () => {
    for (const path of ["component/design-tokens.css", "component/README.md"]) {
      const text = read(path);
      expect(text, path).not.toMatch(/Interaction = citrine/i);
      expect(text, path).not.toMatch(/citrine amber accent/i);
    }
  });

  it("connection/README.md documents the package that exists", () => {
    const readme = read("connection/README.md");
    expect(readme).toMatch(/PostgreSQL/);
    expect(readme).not.toMatch(/CypherQuery/);
  });

  it("PLUGINS.md does not claim plugins install via the CLI", () => {
    // Plugins are npm packages compiled into a build from
    // neoboard-plugins.json / neoboard-connectors.json; no CLI installs them.
    expect(read("PLUGINS.md")).not.toMatch(/via the CLI/i);
  });

  it("DEVELOPMENT.md gives commands and paths that work", () => {
    const dev = read("DEVELOPMENT.md");
    expect(dev).not.toMatch(/neoboard env init/);
    expect(dev).not.toMatch(/(?<!-w app )\bnpm run db:studio\b/);
    expect(dev).toContain("component/stories/");
    expect(dev).not.toContain("component/src/stories/");
    expect(dev).toContain("app/src/lib/db/schema.ts");
    expect(dev).not.toMatch(/db\/schema\//);
  });

  it("DEVELOPMENT.md and the PR template name the release-branch rule", () => {
    for (const path of ["DEVELOPMENT.md", ".github/PULL_REQUEST_TEMPLATE.md"])
      expect(read(path), path).toMatch(/release\/X\.Y/);
    expect(read(".github/PULL_REQUEST_TEMPLATE.md")).not.toMatch(
      /PR targets `dev` branch/,
    );
  });

  it("resolves every relative link in the repo's own markdown", () => {
    // `CONTRIBUTING.md`, then in `.github/`, pointed at `[Elastic License 2.0](LICENSE)`,
    // which resolves to `.github/LICENSE` and 404s, and the deploy skill
    // linked four untracked local memory files.
    const files = execFileSync(
      "git",
      [
        "ls-files",
        "--",
        ":(glob)*.md",
        ".github/*.md",
        "connection/README.md",
        "component/README.md",
        ".claude/skills/*/SKILL.md",
      ],
      { cwd: ROOT, encoding: "utf8" },
    )
      .split("\n")
      .filter(Boolean);
    expect(files.length).toBeGreaterThan(0); // the pathspecs still match

    // Resolve against the tracked list, not the filesystem: APFS is
    // case-insensitive, so existsSync() accepts `../issue/skill.md` for
    // `SKILL.md` — the very link this test exists to catch.
    const tracked = new Set(
      execFileSync("git", ["ls-files"], { cwd: ROOT, encoding: "utf8" })
        .split("\n")
        .filter(Boolean),
    );
    const trackedDirs = new Set(
      [...tracked].flatMap((p) => {
        const parts = p.split("/");
        return parts
          .slice(0, -1)
          .map((_, i) => parts.slice(0, i + 1).join("/"));
      }),
    );

    const broken = [];
    for (const file of files) {
      const text = readFileSync(join(ROOT, file), "utf8");
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1].replace(/[?#].*$/, "");
        if (!target || /^(https?:|mailto:|data:|\/)/.test(target)) continue;
        const resolved = posix
          .normalize(
            posix.join(dirname(file) === "." ? "" : dirname(file), target),
          )
          .replace(/\/$/, "");
        if (!tracked.has(resolved) && !trackedDirs.has(resolved))
          broken.push(`${target} (${file})`);
      }
    }
    expect(broken).toEqual([]);
  });
});

describe("no doc tells anyone to install an unpublished @neoboard package (#2191)", () => {
  // Every install verb, with any flags or other packages before the name.
  // `import ... from "@neoboard/..."` has no verb and stays legal.
  const INSTALL =
    /(npx|npm (i|install|add|exec)|yarn (add|dlx)|pnpm (add|dlx|i|install)|bunx|bun add)\b[^`\n]*@neoboard\//;

  it.each([
    "npx @neoboard/cli setup",
    "npx -y @neoboard/cli",
    "npm install -g @neoboard/cli",
    "npm i -D @neoboard/connector-sdk",
    "npm install --save-dev @neoboard/connector-sdk",
    "npm install typescript @neoboard/connector-sdk",
    "npm exec @neoboard/cli",
    "yarn add @neoboard/cli",
    "pnpm add @neoboard/cli",
    "pnpm dlx @neoboard/cli",
    "bunx @neoboard/cli",
  ])("catches %s", (line) => {
    expect(INSTALL.test(line)).toBe(true);
  });

  it("lets an import through", () => {
    expect(INSTALL.test('} from "@neoboard/connector-sdk";')).toBe(false);
  });

  it("finds none in a tracked Markdown or MDX file", () => {
    // The changelog records what was once true.
    const files = execFileSync("git", ["ls-files", "*.md", "*.mdx"], {
      cwd: ROOT,
      encoding: "utf8",
    })
      .split("\n")
      .filter((f) => f && f !== "CHANGELOG.md" && existsSync(join(ROOT, f)));
    expect(files).toContain("cli/README.md"); // the walk reaches it
    expect(files).toContain("README.md");
    expect(
      files.filter((f) => INSTALL.test(readFileSync(join(ROOT, f), "utf8"))),
    ).toEqual([]);
  });
});

describe("the install wording promises what the installer does (#2609)", () => {
  const pages = ["README.md", "docs/src/content/docs/start-here/install.mdx"];
  const read = (p) => readFileSync(join(ROOT, p), "utf8");

  it.each(pages)("%s names Compose 2.3 as the requirement", (p) => {
    // doctor.ts fails below 2.3: the compose files carry a top-level name:.
    expect(read(p)).toMatch(
      /Needs (?:only )?Docker with Compose 2\.3 or later/,
    );
    expect(read(p)).not.toMatch(/Compose v2(?!\.\d)/i);
  });

  it.each(pages)("%s says which Linux the installer runs on", (p) => {
    // web-installer.sh maps only x64 and arm64; a glibc binary does not run on
    // musl, which falls back to npm.
    expect(read(p)).toContain("x64 or arm64 Linux (glibc) or macOS");
  });

  it("install.mdx names musl among the npm-fallback machines", () => {
    expect(read(pages[1])).toContain("or a musl Linux such as Alpine");
  });

  it.each(pages)("%s checks the binary, not every download", (p) => {
    expect(read(p)).not.toMatch(/(?:every|each|all) downloads?/i);
    expect(read(p)).toMatch(
      /downloaded binary (?:is checked )?against the release's `SHA256SUMS`/,
    );
  });

  it("README says `neoboard demo` needs a clone (#2616)", () => {
    // demo runs `db seed`, which assertCheckout() refuses on a standalone install.
    const sentences = read("README.md")
      .split(/(?<=[.!?])\s/)
      .filter((s) => s.includes("`neoboard demo`"));
    expect(sentences.length).toBeGreaterThan(0);
    for (const s of sentences) {
      expect(s).toMatch(/\b(?:from|needs|in) an? (?:clone|checkout)\b/i);
    }
  });

  const NEEDS_CLONE = /\b(?:from|needs|in) an? (?:clone|checkout)\b/i;

  // The list comes from the code: every assertCheckout("<command>") caller
  // under cli/src/commands. demo runs db seed, so it is refused the same way.
  const checkoutOnly = () => {
    const dir = join(ROOT, "cli/src/commands");
    const called = new Set(["demo"]);
    for (const f of readdirSync(dir, { recursive: true })) {
      if (!f.endsWith(".ts") || f.includes("__tests__")) continue;
      const src = readFileSync(join(dir, f), "utf8");
      for (const m of src.matchAll(/assertCheckout\("([^"]+)"\)/g))
        called.add(m[1]);
    }
    return called;
  };

  it("tour.mdx says every `neoboard demo` step needs a clone (#2619)", () => {
    const text = read("docs/src/content/docs/start-here/tour.mdx");
    const description = /^description: (.*)$/m.exec(text)[1];
    const sentences = [
      ...text
        .split(/(?<=[.!?])\s/)
        .filter((s) => s.includes("`neoboard demo`")),
      description,
    ];
    expect(sentences.length).toBeGreaterThan(1);
    for (const s of sentences) expect(s).toMatch(NEEDS_CLONE);
  });

  it("commands.mdx marks every command that calls assertCheckout (#2619)", () => {
    const called = checkoutOnly();
    expect(called.size).toBeGreaterThan(3);
    const sections = read("docs/src/content/docs/cli/commands.mdx")
      .split(/^## /m)
      .slice(1);
    for (const cmd of called) {
      const mine = sections.filter((sec) => {
        const heading = sec.split("\n")[0].trim();
        return heading === cmd || heading.startsWith(`${cmd} `);
      });
      expect(mine.length, cmd).toBeGreaterThan(0);
      for (const sec of mine) expect(sec, cmd).toMatch(NEEDS_CLONE);
    }
  });

  it("cli/index.mdx marks the checkout-only top-level commands (#2619)", () => {
    const lines = read("docs/src/content/docs/cli/index.mdx").split("\n");
    // plugin has no row in this table.
    for (const cmd of [...checkoutOnly()].filter((c) => c !== "plugin")) {
      const rows = lines.filter((l) => l.startsWith(`| \`neoboard ${cmd}\``));
      expect(rows.length, cmd).toBeGreaterThan(0);
      for (const r of rows) expect(r, cmd).toMatch(NEEDS_CLONE);
    }
  });

  it("install.mdx does not promise the databases are unreachable", () => {
    // A 127.0.0.1 bind is not a firewall.
    const text = read(pages[1]);
    expect(text).toContain("published on `127.0.0.1` only");
    expect(text).not.toMatch(
      /(?:nothing|no one|only this machine)[^.]{0,40}reach/i,
    );
  });
});

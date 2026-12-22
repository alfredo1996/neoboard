import { describe, it, expect } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { execFileSync } from "node:child_process";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Guards the release pipeline's supply-chain invariants (#1224).
//
// `.github/workflows/release.yml` runs on ONE trigger: a pushed `v*` tag.
// That means nothing in it executes during normal CI — every line is
// untested until someone cuts a real release, and a typo there is found at
// the worst possible moment. These assertions are the only thing standing
// between a bad edit and a broken launch.
//
// Deliberately textual, not YAML-parsed: the repo has no YAML parser in its
// dependency tree (see scripts/__tests__/docs-accuracy.test.mjs for the same
// house style), and adding one to assert nine facts about one file is a
// worse trade than a regex. If this file grows a tenth kind of assertion,
// reach for a parser then.
//
// What this canNOT check: that any of it actually works against a live
// registry. See the dry-run note in release.yml.

const ROOT = new URL("../..", import.meta.url).pathname.replace(/\/$/, "");
const YML = readFileSync(join(ROOT, ".github/workflows/release.yml"), "utf8");
const LIB_YML = readFileSync(
  join(ROOT, ".github/workflows/release-libraries.yml"),
  "utf8",
);
const LIB_SCRIPT = join(ROOT, "scripts/release-library.sh");
const BIN_YML = readFileSync(
  join(ROOT, ".github/workflows/build-cli-binaries.yml"),
  "utf8",
);

/**
 * The same text with `#` comments removed, for assertions that ask what the
 * workflow DOES rather than what it says. release.yml is heavily commented
 * and several comments quote the very strings being asserted on ("cosign
 * sign...", "attestations: write") — matching those would pass on prose.
 *
 * Naive on purpose: no `#` in this file appears inside a quoted string. If
 * one ever does, this drops the rest of that line and a test fails loudly
 * rather than silently passing.
 */
function stripComments(text) {
  return text
    .split("\n")
    .map((l) => l.replace(/#.*$/, ""))
    .join("\n");
}

/**
 * The text of one top-level job, from `  <name>:` up to the next job.
 * Job keys sit at exactly two spaces of indentation.
 */
function jobBlock(name, yml = YML) {
  const lines = yml.split("\n");
  const start = lines.indexOf(`  ${name}:`);
  expect(start, `job "${name}" not found`).toBeGreaterThan(-1);
  let end = lines.length;
  for (let i = start + 1; i < lines.length; i++) {
    if (/^ {2}\S/.test(lines[i])) {
      end = i;
      break;
    }
  }
  return lines.slice(start, end).join("\n");
}

/**
 * The `run: |` script of one step inside a job block, dedented, so a test can
 * execute what the workflow executes instead of a JS copy of it.
 */
function stepScript(block, name) {
  const lines = block.split("\n");
  const at = lines.findIndex((l) => l.trim() === `- name: ${name}`);
  expect(at, `step "${name}" not found`).toBeGreaterThan(-1);
  const next = lines.findIndex(
    (l, i) => i > at && l.trim().startsWith("- name:"),
  );
  const run = lines.findIndex((l, i) => i > at && /^\s+run: \|$/.test(l));
  expect(run, `step "${name}" has no run: | script`).toBeGreaterThan(-1);
  if (next !== -1) expect(run).toBeLessThan(next);
  const indent = lines[run].search(/\S/);
  const body = [];
  for (const l of lines.slice(run + 1)) {
    if (l.trim() !== "" && l.search(/\S/) <= indent) break;
    body.push(l.slice(indent + 2));
  }
  return body.join("\n");
}

/**
 * Runs a step script the way Actions does (`bash -e`), with the release body
 * redirected into a temp dir. Returns the step's outputs and that body.
 */
function runStep(script, { cwd, ref, env = {} }) {
  const dir = mkdtempSync(join(tmpdir(), "release-step-"));
  const read = (f) => {
    try {
      return readFileSync(join(dir, f), "utf8");
    } catch {
      return "";
    }
  };
  try {
    execFileSync(
      "bash",
      [
        "-e",
        "-c",
        script.replaceAll("/tmp/release-body.md", join(dir, "body.md")),
      ],
      {
        cwd,
        env: {
          ...process.env,
          ...env,
          GITHUB_REF: ref,
          GITHUB_OUTPUT: join(dir, "output"),
        },
        stdio: "pipe",
      },
    );
    const outputs = Object.fromEntries(
      read("output")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("=")),
    );
    return { outputs, body: read("body.md") };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The trimmed CHANGELOG.md text under `## [v]`, up to the next heading. */
function changelogSection(v) {
  const lines = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8").split("\n");
  const start = lines.findIndex((l) => l.startsWith(`## [${v}]`));
  if (start === -1) return "";
  const end = lines.findIndex((l, i) => i > start && l.startsWith("## ["));
  return lines
    .slice(start + 1, end === -1 ? undefined : end)
    .join("\n")
    .trim();
}

// Stripped: every assertion below is about what the job does, not what its
// comments say.
const DOCKER = stripComments(jobBlock("docker"));
// The per-platform build job (#2716). "" while absent, so the tests about it
// fail on their own assertion instead of taking the whole file down.
const IMAGE_JOB = YML.includes("\n  image:\n")
  ? stripComments(jobBlock("image"))
  : "";

describe("release workflow: action pinning", () => {
  it("pins every action to a tag, never a branch", () => {
    const refs = [YML, LIB_YML, BIN_YML]
      .flatMap((y) => [...y.matchAll(/uses:\s+(\S+)/g)].map((m) => m[1]))
      // A reusable workflow in this repo is pinned by the commit it ships in.
      .filter((r) => !r.startsWith("./"));
    expect(refs.length).toBeGreaterThan(0);

    for (const ref of refs) {
      // `owner/repo@ref` — the ref must look like a version, not a branch.
      // A floating `@main` means a third party can change what runs inside
      // a job holding packages:write and id-token:write.
      expect(ref, `unpinned action ref: ${ref}`).toMatch(/@v?\d+(\.\d+)*$/);
    }
  });

  it("does not regress to a branch ref", () => {
    expect(YML + LIB_YML).not.toMatch(/uses:\s+\S+@(main|master|HEAD)\b/);
  });
});

describe("release workflow: permissions are least-privilege", () => {
  it("keeps the top-level default at contents: read", () => {
    // Anything broader here silently widens every job that does not
    // declare its own `permissions:` block.
    const topLevel = YML.slice(0, YML.indexOf("\njobs:"));
    expect(topLevel).toMatch(/^permissions:\n {2}contents: read\n/m);
  });

  it("grants the docker job exactly the four scopes it needs", () => {
    for (const scope of [
      "contents: read", // actions/checkout
      "packages: write", // ghcr push + cosign signature/SBOM artifacts
      "id-token: write", // cosign keyless OIDC -> Fulcio
      "security-events: write", // Trivy SARIF -> code scanning
    ]) {
      expect(DOCKER, `docker job is missing "${scope}"`).toContain(scope);
    }
  });

  it("grants no write scope beyond that set", () => {
    const permsBlock = DOCKER.slice(
      DOCKER.indexOf("permissions:"),
      DOCKER.indexOf("steps:"),
    );
    const granted = [...permsBlock.matchAll(/^ {6}(\S+):\s*write/gm)].map(
      (m) => m[1],
    );
    expect(granted.sort()).toEqual(["id-token", "packages", "security-events"]);
  });

  it("never grants attestations: write", () => {
    // SBOM/provenance here are OCI attestations pushed to ghcr by BuildKit,
    // NOT entries in GitHub's attestations API. `attestations: write` would
    // be handed out for a capability nothing in this workflow uses.
    expect(stripComments(YML + LIB_YML)).not.toContain("attestations: write");
  });

  it("does not grant contents: write outside the release job", () => {
    expect(DOCKER).not.toContain("contents: write");
  });
});

describe("release workflow: multi-arch build (#2716)", () => {
  // The arm64 leg used to run under QEMU on an x86 runner and hung in npm ci
  // (rc.2, rc.4, rc.7). Each platform now builds natively, is pushed by
  // digest, and a merge job publishes the manifest list.
  it("has no QEMU step anywhere in the workflow", () => {
    expect(stripComments(YML)).not.toContain("setup-qemu-action");
  });

  it.each([
    ["linux/amd64", "ubuntu-latest"],
    ["linux/arm64", "ubuntu-24.04-arm"],
  ])("builds %s once, on the native runner %s", (platform, runner) => {
    expect(IMAGE_JOB).toMatch(
      new RegExp(
        `platform: ${platform}\\n\\s+runner: ${runner.replaceAll(".", "\\.")}\\n`,
      ),
    );
    expect(IMAGE_JOB).toMatch(/runs-on: \$\{\{ matrix\.runner \}\}/);
    expect(IMAGE_JOB).toMatch(/platforms: \$\{\{ matrix\.platform \}\}/);
    expect(IMAGE_JOB.match(/platform: linux\//g)).toHaveLength(2);
  });

  it("pushes each platform by digest, with no tags", () => {
    expect(IMAGE_JOB).toMatch(/push-by-digest=true/);
    // The metadata step carries a `tags:` input (it sets the version label);
    // the build step must carry none, inline or block form.
    const start = IMAGE_JOB.indexOf("- name: Build and push by digest");
    expect(start).toBeGreaterThan(-1);
    const rest = IMAGE_JOB.slice(start + 1);
    const next = rest.search(/^\s+- name:/m);
    const build = next === -1 ? rest : rest.slice(0, next);
    expect(build).not.toContain("tags:");
  });

  it("labels each platform image with the bare version, not the v-tag (#2732)", () => {
    // Without a semver tag pattern metadata-action takes the version from the
    // git ref, `v1.10.1-rc.2`. Same pattern as the docker job's tags.
    expect(IMAGE_JOB).toMatch(/^\s+type=semver,pattern=\{\{version\}\}$/m);
  });

  it("keeps the OCI labels on each platform image", () => {
    expect(IMAGE_JOB).toContain("docker/metadata-action@");
    expect(IMAGE_JOB).toContain("labels: ${{ steps.meta.outputs.labels }}");
  });

  it("hands each digest to the merge job as an artifact", () => {
    expect(IMAGE_JOB).toContain("actions/upload-artifact@");
    expect(DOCKER).toContain("actions/download-artifact@");
    expect(DOCKER).toMatch(/needs: \[release, image\]/);
  });

  it("merges the digests into the metadata tags with imagetools create", () => {
    expect(DOCKER).toMatch(/docker buildx imagetools create/);
    expect(DOCKER).toContain("DOCKER_METADATA_OUTPUT_JSON");
    expect(DOCKER).toContain("${IMAGE}@sha256:");
  });

  it("attaches an SBOM and provenance to each platform image", () => {
    expect(IMAGE_JOB).toMatch(/^\s+sbom: true$/m);
    expect(IMAGE_JOB).toMatch(/^\s+provenance: mode=max$/m);
  });
});

describe("release workflow: a hung build is bounded (#2530)", () => {
  // [job, lowest cap that still clears a healthy run, highest cap that is
  // still "bounded"]. Healthy: docker 23-41 min, release 9-15 s.
  it.each([
    ["image", 60, 90],
    ["docker", 60, 90],
    ["release", 10, 30],
  ])("caps the %s job between %i and %i minutes", (job, lo, hi) => {
    const m = jobBlock(job).match(/^ {4}timeout-minutes:\s*(\d+)\s*$/m);
    expect(m, `${job} sets timeout-minutes`).not.toBeNull();
    expect(Number(m[1])).toBeGreaterThanOrEqual(lo);
    expect(Number(m[1])).toBeLessThanOrEqual(hi);
  });

  it("runs the deps stage's npm ci with a fetch timeout under npm's 300 s default and 2+ retries", () => {
    const file = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    const deps = file.split(/^FROM /m).find((s) => s.includes(" AS deps"));
    const m = deps.match(
      /^RUN npm_config_fetch_timeout=(\d+) npm_config_fetch_retries=(\d+) npm ci$/m,
    );
    expect(m, "deps stage runs npm ci with both settings").not.toBeNull();
    expect(Number(m[1])).toBeLessThan(300000);
    expect(Number(m[2])).toBeGreaterThanOrEqual(2);
  });
});

describe("release workflow: signing", () => {
  it("signs after the push, not before", () => {
    // cosign signs a digest that must already exist in the registry.
    // Reordering these silently signs nothing.
    const push = DOCKER.indexOf("imagetools create");
    const sign = DOCKER.indexOf("cosign sign");
    expect(push).toBeGreaterThan(-1);
    expect(sign).toBeGreaterThan(-1);
    expect(sign).toBeGreaterThan(push);
  });

  it("signs the immutable digest, not a mutable tag", () => {
    expect(DOCKER).toMatch(/cosign sign --yes "\$\{IMAGE\}@\$\{DIGEST\}"/);
  });

  it("wires the signing step to the merge step's real output", () => {
    // A renamed `id:` would leave DIGEST empty and cosign would sign the
    // literal string "ghcr.io/owner/repo@" — which fails loudly, but only
    // during a live release. Catch it here instead. The digest is the merged
    // manifest list's, not either platform's.
    const mergeId = DOCKER.match(
      /- name: Merge the platforms\n\s+id: (\S+)\n/,
    )?.[1];
    expect(mergeId, "merge step has no id:").toBeTruthy();
    expect(DOCKER).toContain(`DIGEST: \${{ steps.${mergeId}.outputs.digest }}`);
  });
});

describe("release workflow: image name (#1780)", () => {
  // OCI references must be lowercase. docker/metadata-action lowercases the
  // image it pushes; cosign and Trivy take the ref verbatim. Under an owner
  // like GraphWave-Consulting the push succeeds, then signing fails and the
  // release goes red. So the name is lowercased once and every step reads it.
  // Built from the step's real `id:`, so a renamed id fails the reader checks
  // here instead of emptying `images:`, IMAGE and image-ref in a live release.
  const imageId = DOCKER.match(
    /- name: Compute the image name\n\s+id: (\S+)\n/,
  )?.[1];
  const IMAGE = `\${{ steps.${imageId}.outputs.name }}`;

  it("gives the image-name step an id the readers can reference", () => {
    expect(imageId, "Compute the image name step has no id:").toBeTruthy();
  });

  it("lowercases the owner and repo into one image name", () => {
    const script = stepScript(jobBlock("docker"), "Compute the image name");
    const { outputs } = runStep(script, {
      cwd: ROOT,
      ref: "refs/tags/v1.5.0",
      env: { GITHUB_REPOSITORY: "GraphWave-Consulting/NeoBoard" },
    });
    expect(outputs.name).toBe("ghcr.io/graphwave-consulting/neoboard");
  });

  it("never hands github.repository to a step as-is", () => {
    expect(DOCKER).not.toContain("github.repository");
  });

  it("pushes, signs and scans that one name", () => {
    expect(DOCKER).toContain(`images: ${IMAGE}\n`);
    expect(DOCKER).toContain(`IMAGE: ${IMAGE}\n`);
    expect(DOCKER).toContain(
      `image-ref: ${IMAGE}@\${{ steps.merge.outputs.digest }}\n`,
    );
  });

  it("computes the name before the first step that reads it", () => {
    expect(DOCKER.indexOf("- name: Compute the image name")).toBeGreaterThan(
      -1,
    );
    expect(DOCKER.indexOf("- name: Compute the image name")).toBeLessThan(
      DOCKER.indexOf(IMAGE),
    );
  });
});

describe("release workflow: vulnerability scanning", () => {
  it("scans the published image", () => {
    expect(DOCKER).toContain("aquasecurity/trivy-action@");
  });

  it("reports rather than fails the release", () => {
    // Deliberate (#1224). A multi-arch image cannot be loaded locally, so it
    // can only be scanned AFTER push — failing here would not unpublish
    // anything, it would just paint a live release red. Flipping this to "1"
    // is a real policy change: update this test and the comment in
    // release.yml together, or not at all.
    expect(DOCKER).toMatch(/exit-code: "0"/);
  });

  it("filters out findings nobody can act on", () => {
    // A gate that fires on unfixed base-image CVEs gets switched off.
    expect(DOCKER).toMatch(/ignore-unfixed: true/);
  });

  it("applies the severity filter to the SARIF, not just the table", () => {
    // trivy-action defaults this off, so `severity: HIGH,CRITICAL` would be
    // ignored for SARIF and the Security tab would fill with LOW/MEDIUM.
    expect(DOCKER).toMatch(/severity: HIGH,CRITICAL/);
    expect(DOCKER).toMatch(/limit-severities-for-sarif: true/);
  });

  it("uploads findings to code scanning so a report is not a shrug", () => {
    expect(DOCKER).toContain("github/codeql-action/upload-sarif@");
    expect(DOCKER.indexOf("aquasecurity/trivy-action@")).toBeLessThan(
      DOCKER.indexOf("github/codeql-action/upload-sarif@"),
    );
  });
});

describe("release workflow: tag classification", () => {
  // Raw, not stripped: the scripts contain `#` (`${GITHUB_REF#refs/tags/}`).
  const RELEASE = jobBlock("release");
  const CREATE = stripComments(
    RELEASE.slice(RELEASE.indexOf("- name: Create GitHub Release")),
  );

  /** A throwaway repo holding exactly these tags. */
  function repoWithTags(tags) {
    const dir = mkdtempSync(join(tmpdir(), "release-tags-"));
    const git = (...args) =>
      execFileSync(
        "git",
        [
          "-c",
          "user.name=t",
          "-c",
          "user.email=t@t",
          "-c",
          "commit.gpgsign=false",
          "-c",
          "tag.gpgsign=false",
          ...args,
        ],
        { cwd: dir, stdio: "pipe" },
      );
    git("init", "-q");
    git("commit", "-q", "--allow-empty", "-m", "x");
    for (const t of tags) git("tag", t);
    return dir;
  }

  function classify(tag, tags) {
    const cwd = repoWithTags(tags);
    try {
      return runStep(stepScript(RELEASE, "Classify the tag"), {
        cwd,
        ref: `refs/tags/${tag}`,
      }).outputs;
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  }

  it("treats only plain vX.Y.Z as a full release", () => {
    for (const tag of ["v1.5.0-rc.1", "vnext", "v1.5", "v1.5.0+build.1"]) {
      expect(classify(tag, ["v1.4.0", tag]).plain, tag).toBe("false");
    }
    expect(classify("v1.5.0", ["v1.5.0"]).plain).toBe("true");
  });

  it("makes the highest plain tag latest", () => {
    expect(classify("v1.5.0", ["v1.4.0", "v1.5.0"]).is_latest).toBe("true");
  });

  it("never lets a back-published patch take latest (#982)", () => {
    expect(classify("v1.5.1", ["v1.5.0", "v1.6.0", "v1.5.1"]).is_latest).toBe(
      "false",
    );
  });

  it("never lets an rc take latest, though sort -V ranks it above the release (#1224)", () => {
    // `printf 'v1.4.0\nv1.4.0-rc.1\n' | sort -V` puts the rc last. This is
    // also what makes an rc tag a safe way to dry-run the whole workflow.
    expect(classify("v1.4.0-rc.1", ["v1.4.0", "v1.4.0-rc.1"]).is_latest).toBe(
      "false",
    );
    expect(classify("v1.4.0-rc.1", ["v1.4.0-rc.1"]).is_latest).toBe("false");
  });

  it("checks out every tag, or the highest-version comparison sees none", () => {
    const checkout = RELEASE.slice(
      RELEASE.indexOf("- name: Checkout"),
      RELEASE.indexOf("- name: Classify the tag"),
    );
    expect(stripComments(checkout)).toMatch(/fetch-depth: 0/);
  });

  it("creates the GitHub Release not-Latest, and the installer job promotes it once the assets are attached (#1314)", () => {
    expect(CREATE).toContain("softprops/action-gh-release@");
    expect(CREATE).toMatch(
      /^ {10}prerelease: \$\{\{ steps\.tag\.outputs\.plain != 'true' \}\}$/m,
    );
    // Latest before the assets exist makes releases/latest/download/install.sh
    // a 404 for everyone who follows the README.
    expect(CREATE).toMatch(/^ {10}make_latest: false$/m);
    const promote = stepScript(
      stripComments(jobBlock("installer")),
      "Mark the release Latest",
    );
    expect(promote).toMatch(/gh release edit "\$TAG" --latest/);
    const block = stripComments(jobBlock("installer"));
    expect(block).toMatch(
      /- name: Mark the release Latest\n\s+if: needs\.release\.outputs\.is_latest == 'true'/,
    );
    // ...and it runs after the upload.
    expect(block.indexOf("Mark the release Latest")).toBeGreaterThan(
      block.indexOf("gh release upload"),
    );
  });

  // A run for an older tag can reach promotion after a newer one finished (the
  // classification is minutes old by then), so the step re-reads the remote's
  // tags and only promotes the highest one.
  function promote(tag, remoteTags) {
    const remote = repoWithTags(remoteTags);
    const work = mkdtempSync(join(tmpdir(), "release-promote-"));
    const bin = join(work, "bin");
    mkdirSync(bin);
    const log = join(work, "gh.log");
    writeFileSync(join(bin, "gh"), `#!/bin/sh\necho "$@" >> "${log}"\n`, {
      mode: 0o755,
    });
    execFileSync("git", ["init", "-q"], { cwd: work });
    execFileSync("git", ["remote", "add", "origin", remote], { cwd: work });
    try {
      execFileSync(
        "bash",
        [
          "-e",
          "-c",
          stepScript(
            stripComments(jobBlock("installer")),
            "Mark the release Latest",
          ),
        ],
        {
          cwd: work,
          env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, TAG: tag },
          stdio: "pipe",
        },
      );
      return existsSync(log) ? readFileSync(log, "utf8").trim() : "";
    } finally {
      rmSync(work, { recursive: true, force: true });
      rmSync(remote, { recursive: true, force: true });
    }
  }

  it("never lets an older tag's run demote a newer Latest", () => {
    expect(promote("v1.9.2", ["v1.9.2", "v1.9.3"])).toBe("");
    expect(promote("v1.9.3", ["v1.9.2", "v1.9.3", "v1.10.0-rc.1"])).toBe(
      "release edit v1.9.3 --latest",
    );
  });

  it("moves the docker latest tag on the same fact, computed once", () => {
    expect(stripComments(RELEASE)).toMatch(
      /^ {6}is_latest: \$\{\{ steps\.tag\.outputs\.is_latest \}\}$/m,
    );
    expect(DOCKER).toContain(
      "type=raw,value=latest,enable=${{ needs.release.outputs.is_latest == 'true' }}",
    );
    expect(DOCKER).toMatch(/needs: \[release, image\]/);
  });
});

describe("release workflow: GitHub Release body", () => {
  const EXTRACT = stepScript(
    jobBlock("release"),
    "Extract changelog for this version",
  );
  const version = JSON.parse(
    readFileSync(join(ROOT, "package.json"), "utf8"),
  ).version;

  it("is the CHANGELOG section for the tag's version, and only that section", () => {
    const { body } = runStep(EXTRACT, {
      cwd: ROOT,
      ref: `refs/tags/v${version}`,
    });
    expect(body.trim()).toBe(changelogSection(version));
    expect(body).not.toContain("## [");
  });

  it("falls back to the tag name when the CHANGELOG has no section for it", () => {
    const { body } = runStep(EXTRACT, {
      cwd: ROOT,
      ref: `refs/tags/v${version}-rc.1`,
    });
    expect(body.trim()).toBe(`Release v${version}-rc.1`);
  });
});

describe("release versions", () => {
  // The release body is the CHANGELOG section for the tag. If the heading and
  // package.json disagree, release.yml silently publishes "Release vX.Y.Z".
  const read = (p) => readFileSync(join(ROOT, p), "utf8");
  const version = JSON.parse(read("package.json")).version;

  it("declares a plain X.Y.Z version on the root package", () => {
    expect(version).toMatch(/^\d+\.\d+\.\d+$/);
  });

  it.each(["app", "component", "connection", "docs"])(
    "%s/package.json carries the release version",
    (pkg) => {
      expect(JSON.parse(read(`${pkg}/package.json`)).version).toBe(version);
    },
  );

  it("keeps package-lock.json in step with the workspace versions", () => {
    const lock = JSON.parse(read("package-lock.json"));
    expect(lock.version).toBe(version);
    for (const key of ["", "app", "component", "connection"]) {
      expect(lock.packages[key].version, `lock entry "${key}"`).toBe(version);
    }
  });

  it("keeps docs/package-lock.json in step with docs/package.json", () => {
    const lock = JSON.parse(read("docs/package-lock.json"));
    expect(lock.version).toBe(version);
    expect(lock.packages[""].version).toBe(version);
  });

  it("has a non-empty CHANGELOG section for the release version", () => {
    expect(changelogSection(version)).not.toBe("");
  });

  it("documents nothing older than 1.0.0 (#1871)", () => {
    // The pre-public cycle ([2.0.0] and [0.9.1]..[0.1.0]) described a product
    // that was never released under these numbers. Versioning resets at
    // 1.0.0, so that is the oldest heading.
    const headings = [
      ...read("CHANGELOG.md").matchAll(/^## \[(\d+)\.(\d+)\.(\d+)\]/gm),
    ].map((m) => m.slice(1, 4).map(Number));
    expect(headings.length).toBeGreaterThan(0); // the heading regex still matches
    expect(
      headings
        // A floor, not an equality: 2.0.0 must be able to add its own section.
        .filter(([maj]) => maj < 1)
        .map((v) => `[${v.join(".")}]`),
    ).toEqual([]);
  });
});

describe("release.yml publishes nothing to npm (#1876)", () => {
  it("has no publish-cli job and no npm publish or token", () => {
    const code = stripComments(YML);
    expect(code).not.toContain("publish-cli");
    expect(code).not.toContain("npm publish");
    expect(code).not.toContain("NPM_TOKEN");
    expect(code).not.toContain("NODE_AUTH_TOKEN");
  });

  it("still triggers on v* tags only", () => {
    expect(YML).toMatch(
      /^on:\n {2}push:\n {4}tags: \["v\*"\]\n\npermissions:/m,
    );
  });
});

describe("library workflow: triggers (#1876)", () => {
  const TAGS = ["@neoboard/cli@*", "@neoboard/connector-sdk@*"];

  it("fires on exactly the two library tag globs, and on PRs only for their paths", () => {
    const on = LIB_YML.slice(
      LIB_YML.indexOf("\non:"),
      LIB_YML.indexOf("\npermissions:"),
    );
    const tags = on.slice(on.indexOf("tags:"), on.indexOf("pull_request:"));
    expect(
      [...tags.matchAll(/"(@neoboard\/[^"]+)"/g)].map((m) => m[1]),
    ).toEqual(TAGS);
    for (const p of [
      "cli/**",
      "connector-sdk/**",
      ".github/workflows/release-libraries.yml",
    ]) {
      expect(on.slice(on.indexOf("pull_request:"))).toContain(p);
    }
  });

  it("never matches the v* trigger of release.yml", () => {
    const dir = mkdtempSync(join(tmpdir(), "release-tags-"));
    try {
      const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: "pipe" });
      git("init", "-q");
      git(
        "-c",
        "user.name=t",
        "-c",
        "user.email=t@t",
        "commit",
        "-q",
        "--allow-empty",
        "-m",
        "x",
      );
      for (const t of [
        "@neoboard/cli@1.7.0",
        "@neoboard/connector-sdk@0.2.0",
      ]) {
        git("tag", t);
      }
      expect(git("tag", "-l", "v*").toString()).toBe("");
      expect(git("tag", "-l", "@neoboard/cli@*").toString().trim()).toBe(
        "@neoboard/cli@1.7.0",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("library release script (#1876)", () => {
  // The verify job runs scripts/release-library.sh; so does this test.
  const fixture = (pkgs) => {
    const dir = mkdtempSync(join(tmpdir(), "release-lib-"));
    execFileSync("git", ["init", "-q"], { cwd: dir });
    for (const [d, { name, version, changelog }] of Object.entries(pkgs)) {
      mkdirSync(join(dir, d));
      writeFileSync(
        join(dir, d, "package.json"),
        JSON.stringify({ name, version }),
      );
      if (changelog !== undefined) {
        writeFileSync(join(dir, d, "CHANGELOG.md"), changelog);
      }
    }
    return dir;
  };
  const CL =
    "# Changelog\n\n## [Unreleased]\n\n## [1.2.3] - 2026-01-01\n\n- the 1.2.3 change\n\n## [1.2.2]\n\n- older\n";
  const PKGS = {
    cli: { name: "@neoboard/cli", version: "1.2.3", changelog: CL },
    "connector-sdk": {
      name: "@neoboard/connector-sdk",
      version: "1.2.3",
      changelog: CL,
    },
  };
  const run = (dir, tag) => {
    const out = join(dir, "out");
    const body = join(dir, "body.md");
    try {
      execFileSync("bash", [LIB_SCRIPT, tag], {
        cwd: dir,
        env: { ...process.env, GITHUB_OUTPUT: out, RELEASE_BODY: body },
        stdio: "pipe",
      });
    } catch (e) {
      return { ok: false, message: String(e.stdout) };
    }
    const outputs = Object.fromEntries(
      readFileSync(out, "utf8")
        .split("\n")
        .filter(Boolean)
        .map((l) => l.split("=")),
    );
    return { ok: true, outputs, body: readFileSync(body, "utf8") };
  };
  const withFixture = (pkgs, fn) => {
    const dir = fixture(pkgs);
    try {
      return fn(dir);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it.each([
    ["@neoboard/cli@1.2.3", "cli", "@neoboard/cli"],
    [
      "@neoboard/connector-sdk@1.2.3",
      "connector-sdk",
      "@neoboard/connector-sdk",
    ],
  ])("passes %s and returns only its section", (tag, dirName, name) => {
    withFixture(PKGS, (dir) => {
      const r = run(dir, tag);
      expect(r.ok).toBe(true);
      expect(r.outputs).toMatchObject({ dir: dirName, version: "1.2.3", name });
      expect(r.body.trim()).toBe("- the 1.2.3 change");
    });
  });

  // Each case must fail for its own reason: the asserted message is the check
  // that fired, so deleting that check turns exactly its case red.
  const CL_124 = `${CL}\n## [1.2.4]\n\n- the 1.2.4 change\n`;
  const withCl = (cl, extra = {}) => ({
    ...PKGS,
    cli: { ...PKGS.cli, changelog: cl, ...extra },
  });
  it.each([
    [
      "a version differing from package.json",
      withCl(CL_124),
      "@neoboard/cli@1.2.4",
      /package\.json is 1\.2\.3, the tag says 1\.2\.4/,
    ],
    [
      "an unknown package name",
      PKGS,
      "@neoboard/components@1.2.3",
      /@neoboard\/components is not a library released/,
    ],
    [
      "a non-plain version",
      PKGS,
      "@neoboard/cli@1.2.3-rc.1",
      /is not @neoboard\/<package>@X\.Y\.Z/,
    ],
    [
      "a malformed tag",
      PKGS,
      "cli@1.2.3",
      /is not @neoboard\/<package>@X\.Y\.Z/,
    ],
    [
      "a tag with no version",
      PKGS,
      "@neoboard/cli@",
      /is not @neoboard\/<package>@X\.Y\.Z/,
    ],
    [
      "a package.json naming a different package than the tag",
      withCl(CL, { name: "@neoboard/other" }),
      "@neoboard/cli@1.2.3",
      /named @neoboard\/other, the tag says @neoboard\/cli/,
    ],
  ])("fails on %s", (_, pkgs, tag, message) => {
    withFixture(pkgs, (dir) => {
      const r = run(dir, tag);
      expect(r.ok).toBe(false);
      expect(r.message).toMatch(message);
    });
  });

  it.each([
    ["missing", undefined, /CHANGELOG\.md does not exist/],
    [
      "without the version's section",
      "# Changelog\n\n## [Unreleased]\n",
      /has no '## \[1\.2\.3\]' section/,
    ],
    [
      "a section that is empty",
      "## [1.2.3]\n\n## [1.2.2]\n- x\n",
      /has no '## \[1\.2\.3\]' section/,
    ],
    [
      "a heading that only matches as a regex",
      "## [1x2x3]\n- wrong\n",
      /has no '## \[1\.2\.3\]' section/,
    ],
  ])(
    "fails, with no fallback text, when the CHANGELOG is %s",
    (_, changelog, message) => {
      withFixture({ ...PKGS, cli: { ...PKGS.cli, changelog } }, (dir) => {
        const r = run(dir, "@neoboard/cli@1.2.3");
        expect(r.ok).toBe(false);
        expect(r.message).toMatch(message);
      });
    },
  );
});

describe("library workflow: jobs (#1876)", () => {
  const job = (n) => stripComments(jobBlock(n, LIB_YML));
  const granted = (n) =>
    [...job(n).matchAll(/^ {6}(\S+): (read|write)\s*$/gm)].map(
      (m) => `${m[1]}: ${m[2]}`,
    );
  // The `if:` line of a job, exactly; "" when it has none.
  const ifLine = (n) => job(n).match(/^ {4}if: (.*)$/m)?.[1] ?? "";
  // A step's single-line `run:`, exactly.
  const runLine = (n, step) => {
    const lines = job(n).split("\n");
    const at = lines.findIndex((l) => l.trim() === `- name: ${step}`);
    expect(at, `step "${step}" not found`).toBeGreaterThan(-1);
    return lines
      .slice(at)
      .find((l) => /^\s+run: \S/.test(l))
      ?.replace(/^\s+run: /, "");
  };
  const script = (n, step) => stepScript(job(n), step).trimEnd() + "\n";
  const top = stripComments(LIB_YML.slice(0, LIB_YML.indexOf("\njobs:")));

  it("triggers on library tags and library paths only, with nothing else on push", () => {
    const push = top.slice(
      top.indexOf("  push:"),
      top.indexOf("  pull_request:"),
    );
    expect(push).toBe(
      '  push:\n    tags:\n      - "@neoboard/cli@*"\n      - "@neoboard/connector-sdk@*"\n',
    );
  });

  it("defaults to contents: read at the top level, and nothing else", () => {
    expect(top.slice(top.indexOf("\npermissions:")).trim()).toBe(
      "permissions:\n  contents: read",
    );
  });

  it("grants publish exactly contents: read and id-token: write", () => {
    expect(granted("publish").sort()).toEqual([
      "contents: read",
      "id-token: write",
    ]);
  });

  it("grants contents: write only to github-release", () => {
    expect(granted("github-release")).toContain("contents: write");
    for (const j of ["verify", "publish", "dry-run"]) {
      expect(job(j)).not.toContain("contents: write");
    }
  });

  it("gives dry-run and verify no id-token", () => {
    expect(job("dry-run")).not.toContain("id-token");
    expect(job("verify")).not.toContain("id-token");
  });

  it("publishes behind the npm-publish environment, on tag pushes only, after verify", () => {
    expect(job("publish")).toMatch(/^ {4}environment: npm-publish$/m);
    expect(job("publish")).toMatch(/needs: verify/);
    expect(ifLine("publish")).toBe("github.event_name == 'push'");
    expect(ifLine("verify")).toBe("github.event_name == 'push'");
    expect(ifLine("dry-run")).toBe("github.event_name == 'pull_request'");
    expect(job("github-release")).toMatch(/needs: publish/);
  });

  it("publishes with provenance on Node >= 22.14 after an npm >= 11.5.1 guard", () => {
    const p = job("publish");
    expect(p).toContain("--provenance --access public");
    // The major follows .nvmrc; the floor is a runtime guard, so the job
    // keeps receiving Node patches instead of freezing on 22.14.0.
    const nvmMajor = readFileSync(join(ROOT, ".nvmrc"), "utf8")
      .trim()
      .split(".")[0];
    expect(p).toMatch(new RegExp(`node-version: "${nvmMajor}"`));
    expect(script("publish", "Require Node 22.14 or later")).toBe(
      "node -e 'const [a,b]=process.versions.node.split(\".\").map(Number); process.exit(a>22||(a===22&&b>=14)?0:1)'\n",
    );
    // An exact npm, not a float.
    expect(runLine("publish", "Upgrade npm")).toMatch(
      /^npm install -g npm@11\.\d+\.\d+$/,
    );
    expect(script("publish", "Require npm 11.5.1 or later")).toBe(
      'npm --version\nnode -e \'const [a,b,c]=process.argv[1].split(".").map(Number); process.exit(a>11||(a===11&&(b>5||(b===5&&c>=1)))?0:1)\' "$(npm --version)"\n',
    );
    for (const step of [
      "Setup Node.js",
      "Upgrade npm",
      "Require npm 11.5.1 or later",
    ]) {
      expect(p.indexOf(`- name: ${step}`), step).toBeGreaterThan(-1);
      expect(p.indexOf(`- name: ${step}`), step).toBeLessThan(
        p.indexOf("- name: Publish to npm"),
      );
    }
  });

  it("installs without lifecycle scripts in the job that holds id-token", () => {
    // Every dependency's postinstall would otherwise run next to the OIDC
    // token request variables. Both builds are plain tsc.
    expect(runLine("publish", "Install workspace dependencies")).toBe(
      "npm ci --ignore-scripts",
    );
    const p = job("publish");
    expect(p.indexOf("npm ci --ignore-scripts")).toBeLessThan(
      p.indexOf("- name: Build"),
    );
    expect(runLine("publish", "Build")).toBe(
      "npm run build --workspace=${{ needs.verify.outputs.name }}",
    );
    expect(runLine("publish", "Publish to npm")).toBe(
      "npm publish --workspace=${{ needs.verify.outputs.name }} --provenance --access public",
    );
  });

  it("authenticates by OIDC alone, with no token anywhere", () => {
    expect(LIB_YML).not.toContain("NPM_TOKEN");
    expect(LIB_YML).not.toContain("NODE_AUTH_TOKEN");
  });

  it("never takes the product's Latest badge", () => {
    expect(job("github-release")).toMatch(/make_latest: false/);
  });

  it("runs the verify script on the tag, whose failure stops the run before approval", () => {
    expect(
      runLine("verify", "Check the tag against package.json and CHANGELOG.md"),
    ).toBe('bash scripts/release-library.sh "$GITHUB_REF_NAME"');
  });

  it("dry-runs the build and the pack of each package the PR touches", () => {
    const s = script("dry-run", "Dry-run npm publish");
    expect(s).toContain('npm run build --workspace="$name"');
    expect(s).toContain('npm publish --dry-run --workspace="$name"');
    expect(s).toContain(
      "for entry in cli:@neoboard/cli connector-sdk:@neoboard/connector-sdk",
    );
  });
});

describe("library release prep (#1876)", () => {
  const read = (p) => readFileSync(join(ROOT, p), "utf8");

  it("keeps components private", () => {
    expect(JSON.parse(read("component/package.json")).private).toBe(true);
  });

  it("links connection to the SDK by workspace range", () => {
    const sdk = "@neoboard/connector-sdk";
    expect(JSON.parse(read("connection/package.json")).dependencies[sdk]).toBe(
      "*",
    );
    expect(
      JSON.parse(read("package-lock.json")).packages.connection.dependencies[
        sdk
      ],
    ).toBe("*");
  });

  it.each(["cli", "connector-sdk"])(
    "%s has a changelog with an Unreleased section",
    (d) => {
      expect(read(`${d}/CHANGELOG.md`)).toMatch(/^## \[Unreleased\]$/m);
    },
  );
});

describe("release workflow: the one-line installer (#1314)", () => {
  const INSTALLER = stripComments(jobBlock("installer"));
  const BINARIES = stripComments(jobBlock("binaries"));
  const BIN = stripComments(BIN_YML);

  it("builds the binaries by calling the workflow that pull requests run too", () => {
    expect(BINARIES).toContain(
      "uses: ./.github/workflows/build-cli-binaries.yml",
    );
    expect(BINARIES).toContain("version: ${{ needs.release.outputs.version }}");
    expect(BIN).toMatch(/^on:\n {2}workflow_call:/m);
    expect(BIN).toMatch(/^ {2}pull_request:\n {4}paths:/m);
  });

  it("builds on one native runner per platform, with pinned labels", () => {
    const legs = [
      ...BIN.matchAll(/\{ os: (\w+), arch: (\w+), runner: ([\w.-]+),/g),
    ].map((m) => m.slice(1, 4).join(" "));
    expect(legs).toEqual([
      "linux x64 ubuntu-24.04",
      "linux arm64 ubuntu-24.04-arm",
      "darwin x64 macos-15-intel",
      "darwin arm64 macos-15",
    ]);
  });

  it("gives the darwin legs 60 minutes to wait for a runner and keeps linux at 15 (#2724)", () => {
    expect(BIN).toContain("timeout-minutes: ${{ matrix.timeout }}");
    const legs = [...BIN.matchAll(/\{ os: (\w+),.*?timeout: (\d+) \}/g)].map(
      (m) => [m[1], Number(m[2])],
    );
    expect(legs).toEqual([
      ["linux", 15],
      ["linux", 15],
      ["darwin", 60],
      ["darwin", 60],
    ]);
  });

  it("gives a tag the installer cannot pin no binaries, and a pinnable one its version", () => {
    const out = (tag) => {
      const cwd = mkdtempSync(join(tmpdir(), "release-semver-"));
      try {
        execFileSync("git", ["init", "-q"], { cwd });
        return runStep(stepScript(jobBlock("release"), "Classify the tag"), {
          cwd,
          ref: `refs/tags/${tag}`,
        }).outputs;
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    };
    expect(out("v1.9.2")).toMatchObject({ version: "1.9.2", semver: "true" });
    expect(out("v1.9.2-rc.1")).toMatchObject({
      version: "1.9.2-rc.1",
      semver: "true",
    });
    for (const tag of ["vnext", "v1.9", "v1.9.2+build.1"]) {
      expect(out(tag).semver, tag).toBe("false");
    }
    expect(stripComments(jobBlock("binaries"))).toContain(
      "if: needs.release.outputs.semver == 'true'",
    );
  });

  it("attaches only after the image is pushed, so install.sh never points at a missing image", () => {
    expect(INSTALLER).toMatch(/needs: \[release, docker, binaries\]/);
  });

  it("is the only job besides the release job that can write contents", () => {
    expect(INSTALLER).toContain("contents: write");
    expect(DOCKER).not.toContain("contents: write");
    expect(BINARIES).not.toContain("write");
    expect(BIN).not.toContain("write");
  });

  it("attaches install.sh, the binaries and SHA256SUMS, and checks them first", () => {
    expect(INSTALLER).toContain("assemble-installer-assets.sh");
    expect(INSTALLER).toContain("sha256sum -c SHA256SUMS");
    expect(INSTALLER).toMatch(/\[ "\$count" = 4 \]/);
    expect(INSTALLER).toMatch(
      /gh release upload "\$TAG" assets\/neoboard-\* assets\/SHA256SUMS assets\/install\.sh --clobber/,
    );
  });
});

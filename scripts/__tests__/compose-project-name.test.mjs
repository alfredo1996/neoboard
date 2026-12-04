import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect } from "vitest";
import { parse } from "yaml";
import { DOCKER } from "./compose-config.mjs";

// The CLI's stack is its own Compose project. Without a `name`, Compose uses
// the folder's basename, `docker`, and `up`/`down` then touch every other
// stack in a folder of that name (#2599). The volumes keep the names the
// folder-named project gave them, so existing installs keep their data.
const CLI_FILES = ["docker-compose.yml", "docker-compose.full.yml"];

describe.each(CLI_FILES)("%s (#2599)", (file) => {
  const compose = parse(readFileSync(join(DOCKER, file), "utf8"));

  it("names the project neoboard", () => {
    expect(compose.name).toBe("neoboard");
  });

  it.each(["neoboard_pgdata", "neoboard_neo4jdata"])(
    "keeps volume %s under its old name",
    (volume) => {
      expect(compose.volumes[volume]?.name).toBe(`docker_${volume}`);
    },
  );
});

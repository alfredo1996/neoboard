import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { ROOT, composeSets, resolve } from "./compose-config.mjs";

// The image listens on 0.0.0.0 (IPv4 only). BusyBox wget resolves `localhost`
// to ::1 when the container's loopback has IPv6 on (Docker Engine 29) and does
// not fall back, so a probe of `localhost` reports unhealthy while the app
// serves (#2432). In-container probes must name 127.0.0.1.
const PROBE = "127.0.0.1:3000/api/health";

describe("in-container health checks probe 127.0.0.1, not localhost (#2432)", () => {
  it("the Dockerfile HEALTHCHECK probes the app on 127.0.0.1", () => {
    const text = readFileSync(join(ROOT, "Dockerfile"), "utf8");
    const check = text.match(/^HEALTHCHECK[\s\S]*?(?=^\S|\n\n)/m)?.[0] ?? "";
    // The image puts the sub-path it was built for in front (#2691).
    expect(check).toContain(
      PROBE.replace("/api", "$NEXT_PUBLIC_BASE_PATH/api"),
    );
    expect(check).not.toContain("localhost");
  });

  it.each(composeSets)(
    "%s",
    (_label, files) => {
      const { services } = resolve(...files);
      const probes = Object.values(services)
        .map((s) => s.healthcheck?.test)
        .filter(Boolean)
        .map((t) => t.join(" "));
      expect(probes.filter((p) => p.includes("localhost"))).toEqual([]);
    },
    60_000,
  );

  it("the full stack's app service has a health check on 127.0.0.1", () => {
    const { services } = resolve("docker-compose.full.yml");
    expect(services.neoboard.healthcheck.test.join(" ")).toContain(PROBE);
  });
});

/**
 * Runs before the app starts in the browser. Under a sub-path a call to
 * `/api/…` would ask the host's root, so `fetch` adds the prefix here, once,
 * for every caller written today or later (#2691). At the root it does nothing.
 *
 * Only a string address is rewritten: the app passes no `URL` or `Request`.
 */
const base = process.env.NEXT_PUBLIC_BASE_PATH;

if (base) {
  const original = window.fetch;
  window.fetch = (input, init) =>
    original(
      typeof input === "string" && input.startsWith("/api/")
        ? base + input
        : input,
      init,
    );
}

// A module, not a script: the tests import it.
export {};

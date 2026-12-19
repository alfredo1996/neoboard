/**
 * One limiter for every browser request to /api/query (#2443).
 *
 * `next start` serves HTTP/1.1 and the browser opens six connections per
 * origin. A dashboard of slow cards used to own all six, and the navigation's
 * own request queued behind them. Requests now wait here, below that pool, so
 * a navigation always finds a free connection.
 *
 * ponytail: four in flight per tab; over HTTP/2 the browser pool is no longer
 * the limit and this can rise. The slot frees when headers arrive, not when
 * the caller has read the JSON body, so a result near the row cap can briefly
 * overshoot the four.
 */
export const QUERY_FETCH_LIMIT = 4;

let inFlight = 0;
// Waiters in the order they start: a lower `x-query-priority` first (#2733), first come first
// served within a tier. `tier` is the request's header, 2 when it names none.
const waiting: { start: () => void; tier: number }[] = [];
// Bumped by the test reset, so a request that settles after it frees nothing.
let epoch = 0;

function release() {
  inFlight--;
  waiting.shift()?.start();
}

function acquire(signal?: AbortSignal | null, tier = 2): Promise<void> {
  if (signal?.aborted) return Promise.reject(signal.reason);
  if (inFlight < QUERY_FETCH_LIMIT) {
    inFlight++;
    return Promise.resolve();
  }
  return new Promise<void>((resolve, reject) => {
    const start = () => {
      signal?.removeEventListener("abort", onAbort);
      inFlight++;
      resolve();
    };
    const onAbort = () => {
      // start() removes this listener, so a waiter that fires is still queued.
      // A test reset empties the queue but leaves this listener, so check.
      const i = waiting.findIndex((w) => w.start === start);
      if (i >= 0) waiting.splice(i, 1);
      reject(signal?.reason);
    };
    const at = waiting.findIndex((w) => w.tier > tier);
    waiting.splice(at < 0 ? waiting.length : at, 0, { start, tier });
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/**
 * Test-only: drop every taken slot and queued waiter. Production never calls
 * it; the vitest setup does after each test so one test's never-settling
 * request cannot starve the next one's.
 */
export function _resetLimitedFetch(): void {
  epoch++;
  inFlight = 0;
  waiting.length = 0;
}

/**
 * A proxy may refuse a request body over 8 KB (AWS WAF's Core rule set), and a
 * draft query has no saved copy to name instead (#2481), so a text body over
 * this size travels gzipped. Cypher and SQL shrink about 4x.
 * ponytail: no CompressionStream (older browsers) sends it plain, as before.
 */
const GZIP_OVER_BYTES = 2048;

async function gzipLongBody(
  init?: RequestInit,
): Promise<RequestInit | undefined> {
  const body = init?.body;
  if (
    typeof body !== "string" ||
    body.length <= GZIP_OVER_BYTES ||
    typeof CompressionStream === "undefined"
  ) {
    return init;
  }
  let zipped: ArrayBuffer;
  try {
    zipped = await new Response(
      new Blob([body]).stream().pipeThrough(new CompressionStream("gzip")),
    ).arrayBuffer();
  } catch {
    return init; // a half-implemented stream API: plain beats failing
  }
  const headers = new Headers(init?.headers);
  headers.set("Content-Encoding", "gzip");
  return { ...init, headers, body: zipped };
}

/**
 * `fetch`, but at most QUERY_FETCH_LIMIT calls run at once, a lower
 * `x-query-priority` first: a user waiting must not queue behind cards loading (#2733).
 */
export async function limitedFetch(
  input: string | URL, // a Request's own headers would be lost to gzipLongBody's
  rawInit?: RequestInit,
): Promise<Response> {
  const init = await gzipLongBody(rawInit);
  const mine = epoch; // before acquire: its slot is counted in this epoch
  const tier = Number(new Headers(init?.headers).get("x-query-priority"));
  await acquire(init?.signal, tier || 2);
  try {
    return await fetch(input, init);
  } finally {
    if (mine === epoch) release();
  }
}

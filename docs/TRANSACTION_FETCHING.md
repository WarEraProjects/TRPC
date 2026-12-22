# Fetching and caching transaction history

## Fill batches with independent pages

Use one long-lived `createAPIClient` instance and call `transaction.getPaginatedTransactions` with `limit: 100`. Start up to 50 independent page calls together on that client. The SDK can send them in one HTTP batch, which counts as one request against the API rate limit. Queue one page per active scan in each round. When a scan finishes, fill its slot from the backlog for the next round.

A full batch can return up to 5,000 transactions (100 per batch item × 50 items per batch), so the ceiling is the server's request limit × 5,000 per rate-limit window. The SDK starts at 200 HTTP requests per minute with an API key and then follows the server's `ratelimit-policy` header; the README's [Rate limit](../README.md#rate-limit) section lists the current limits. Actual throughput depends on batch occupancy, page sizes, response times, rate limits, and how fast your app can write the results. Count unique transactions when measuring throughput across overlapping scans. Every player and integration shares the API, so fetch only the histories you need instead of running at the ceiling.

The next page of a scan needs the `nextCursor` from the preceding page. For a single player's history, the current typed endpoint offers entity, item, and transaction-type filters, and no from/to timestamps. `cursorEnd` stops an existing scan at its lower date boundary. Starting at a historical week requires a cursor obtained from the server. `transactionType` takes one type or an array, so one scan can read several types; run one scan per type when you want them fetched in parallel. For a complete history, use this partition only if the types cover every row you need; otherwise include an unfiltered crawl or resume from verified checkpoints.

### Example for independent player or transaction-type histories

This example starts one page per active scan together. It yields each nonempty page for incremental writes. A scan whose page call fails is yielded once as `{ input, error }` and stops; its `input.cursor` is where to resume it. A scan also stops after a page whose `nextCursor` has a missing part, as `autoPaginate` does. Save the cursor alongside the rows and filters if you need to resume after a restart. Use `_id` as the upsert key when storing histories that may include the same transaction.

```ts
import { createAPIClient, type InputFor } from "@wareraprojects/api";

const client = createAPIClient({ apiKey: process.env.WARERA_API_KEY });

type TransactionInput = InputFor<"transaction.getPaginatedTransactions">;
type Scan = {
  userId: string;
  transactionType?: TransactionInput["transactionType"];
  cursor?: string;
};

export async function* fetchPlayerTransactions(
  scans: readonly Scan[],
  signal?: AbortSignal,
) {
  const pending = scans.values();
  const batchSize = 50;
  let active: { input: Scan; seenCursors: Set<string> }[] = [];

  while (true) {
    while (active.length < batchSize) {
      const next = pending.next();
      if (next.done) break;
      const input = next.value;
      active.push({ input, seenCursors: new Set(input.cursor ? [input.cursor] : []) });
    }
    if (active.length === 0) return;

    // Catch per call, so one failed page does not discard the rest of the round.
    const results = await Promise.all(active.map(async (scan) => {
      try {
        const page = await client.transaction.getPaginatedTransactions(
          { ...scan.input, limit: 100 },
          { signal },
        );
        return { scan, page };
      } catch (error) {
        return { scan, error };
      }
    }));

    active = [];
    for (const { scan, page, error } of results) {
      if (!page) {
        yield { input: scan.input, error };
        continue;
      }
      const { items, nextCursor } = page;
      if (items.length === 0) continue;
      if (nextCursor && scan.seenCursors.has(nextCursor)) {
        throw new Error(`Repeated transaction cursor for ${scan.input.userId}`);
      }
      yield { input: scan.input, items, nextCursor };
      if (nextCursor &&
          (nextCursor.startsWith("v2.") || !nextCursor.split("|").includes("undefined"))) {
        scan.seenCursors.add(nextCursor);
        active.push({ ...scan, input: { ...scan.input, cursor: nextCursor } });
      }
    }
  }
}

// Many players, all transaction types.
const scanPlayers = (userIds: readonly string[]) =>
  fetchPlayerTransactions([...new Set(userIds)].map((userId) => ({ userId })));

// One player, only the transaction types the application needs.
const scanTradingAndWages = (userId: string) => fetchPlayerTransactions([
  { userId, transactionType: "trading" },
  { userId, transactionType: "wage" },
]);
```

This example waits for the round to finish before starting the next one. When multiple batches are in flight, use a shared ready queue and feed it as individual page results arrive. Dispatch up to 50 ready operations together on each tick you choose to dispatch. Delay briefly for more work when throughput matters, and flush a partial batch when the backlog drains. The SDK handles HTTP request pacing.

### Split time windows when each window has a valid starting point

If the endpoint gains a server-side time range, start up to 50 disjoint weekly windows and keep one cursor chain per window. Use half-open ranges `[from, to)` with a fixed upper timestamp for the backfill. When a slot opens and a window still has a large backlog, split its **unprocessed** range at the midpoint. Keep the existing continuation on the newer side only if the API supports applying that cursor to the narrower range. Start the older side at its own server-supported upper boundary. Repeat while extra lanes can do useful work. Preserve a full checkpoint around equal timestamps, and upsert by `_id` so a retried page or a boundary overlap is safe.

Previously saved server cursors can also provide independent starting points. Reuse them with the same filters and a verified lower boundary for each partition. Save the exact cursor returned by the server, including its tie-break information. After a historical backfill, re-read the newest page and continue until you reach previously ingested data if you also need to catch transactions created during the run.

## Cache repeated HTTP batches with a custom `fetch`

Pass a wrapper as `createAPIClient({ fetch })`. The SDK calls it with the tRPC HTTP request, so an exact cache key must include the URL **and the POST body**. A hit skips the network call. It still passes through the SDK's local rate limiter because the wrapper runs inside that layer. Order and membership matter for a batch response. When batches change between reads, cache decoded pages by procedure and input above the client for better reuse.

The wrapper below is a small, per-client, in-memory cache for successful transaction-only batches. It uses a brief TTL for freshness and a fixed entry limit. Build a new wrapper whenever the API key or request headers change. A hit returns a fresh `Response` and omits live rate-limit headers. HTTP errors, tRPC errors inside a successful HTTP response, and upstream `Cache-Control: no-store` responses are passed through without caching.

```ts
import { createAPIClient } from "@wareraprojects/api";

function createTransactionCache(upstream: typeof fetch = globalThis.fetch) {
  const cache = new Map<string, { body: string; expiresAt: number }>();
  const ttlMs = 30_000;
  const maxEntries = 16;
  const procedure = "transaction.getPaginatedTransactions";

  const cachedFetch: typeof fetch = async (input, init) => {
    init?.signal?.throwIfAborted();
    if (input instanceof Request || init?.method !== "POST" ||
        typeof init.body !== "string" || init.cache === "no-store") {
      return upstream(input, init);
    }

    const url = new URL(input);
    const paths = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
    if (url.searchParams.get("batch") !== "1" ||
        paths.split(",").some((path) => path !== procedure)) {
      return upstream(input, init);
    }

    const key = JSON.stringify([url.href, init.body]);
    const hit = cache.get(key);
    if (hit && hit.expiresAt > Date.now()) {
      return new Response(hit.body, {
        headers: { "content-type": "application/json" },
      });
    }
    cache.delete(key);

    const response = await upstream(input, init);
    if (response.status !== 200 ||
        /\bno-store\b/i.test(response.headers.get("cache-control") ?? "")) {
      return response;
    }

    // Inspect a clone so the SDK can still consume the original body.
    void response.clone().text().then((body) => {
      const entries: unknown = JSON.parse(body);
      const count = paths.split(",").length;
      if (!Array.isArray(entries) || entries.length !== count ||
          !entries.every((entry) => entry && typeof entry === "object" &&
            "result" in entry && !("error" in entry))) return;

      if (cache.size >= maxEntries) {
        const oldest = cache.keys().next();
        if (!oldest.done) cache.delete(oldest.value);
      }
      cache.set(key, { body, expiresAt: Date.now() + ttlMs });
    }).catch(() => {
      // The SDK reads the original response and handles any transport error.
    });
    return response;
  };
  return cachedFetch;
}

const client = createAPIClient({
  apiKey: process.env.WARERA_API_KEY,
  fetch: createTransactionCache(),
});
```

For repeated ingestion, persist the rows and per-player checkpoints as well. An HTTP cache helps with repeated identical reads. Stored rows and checkpoints let later runs resume a backfill and fetch only new transactions from the head of the history.

# Using `@wareraprojects/api` in AI-assisted integrations

## Find the typed procedure

1. Use the installed version of `@wareraprojects/api` as the contract. Import `createAPIClient` from the package root and use TypeScript autocomplete on `client.<namespace>` to find procedures, inputs, and results. Call procedures directly as `client.namespace.procedure(input)`.
2. Let TypeScript infer the result. For named types, import `InputFor<"namespace.procedure">` and `ResponseFor<"namespace.procedure">` from the package root. They take documented and packaged custom procedures alike, and both kinds are available on the default client.
3. When reading the repository, search for the exact procedure name in `src/api/warera-openapi.d.ts`, `src/api/Responses.d.ts`, and `src/CustomEndpoints/<Area>.ts`. Check [Custom endpoint constraints](../README.md#custom-endpoint-constraints) for required filters, limits, authentication, and empty results. The API explorer can help with discovery. The installed types determine what your SDK version exposes.

Call no-input procedures such as `client.gameStat.getPpMoneyValue()` with no argument. To pass a signal to one, use `client.gameStat.getPpMoneyValue(undefined, { signal })`.

## Minimize requests and response size

- **Reuse the client.** Create one client per API key or anonymous configuration in each long-lived process. Its request queue and rate-limit state belong to that instance. When several modules need it, register it once with `initAPIClient` before the first call and import the shared `client`, see [Package-managed clients](../README.md#package-managed-clients). Keep API keys in server-side environment variables such as `WARERA_API_KEY`. Create the client without a key for supported public reads from a browser.
- **Use bulk procedures when available.** `tradingOrder.getTopOrdersPerItemCode({ itemCodes, limit: 1 })` returns both sides of the book for each requested code in one procedure call. `rankingSnapshot.getPreviousRanks` accepts up to 100 entity IDs per call. Deduplicate repeated IDs or codes before requesting them.
- **Batch independent calls.** Start them together on the same client, usually with `Promise.all`. Calls started in the same tick can share an HTTP request. The API counts a batch as one request, with up to 50 operations per batch. Await each call whose input depends on an earlier result. For large lists, work in bounded chunks to limit queued work and memory use.
- **Use server-side filters and targeted reads.** Pass the filters the procedure supports and request only as many rows as you need. Reuse recent results when your app can tolerate stale data, especially for large responses such as `map.getMapData`.
- **Use the built-in transport.** The SDK batches queries as POST, paces them by the rate-limit window the server reports, and retries transient batch failures. Use the defaults before adding a separate request loop, delay, rate limiter, or retry layer. Leave `rateLimit` unset: a value spaces all requests evenly and makes short jobs slower. Pass `{ signal }` as the second argument to cancel a call or a crawl. `timeoutMs` limits the wait for response headers per HTTP attempt. Use a signal with a deadline to bound the whole operation, including retries.
- **Recognise errors with `isAPIError`.** A failed call rejects with an `APIError`; `error.data?.code` and `error.data?.httpStatus` tell why. It has been retried by then if that made sense. See [Errors](../README.md#errors).

```ts
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient({ apiKey: process.env.WARERA_API_KEY });

export function getCountryOverview(countryId: string, signal?: AbortSignal) {
  return Promise.all([
    client.country.getCountryById({ countryId }, { signal }),
    client.government.getByCountryId({ countryId }, { signal }),
  ]);
}
```

## Bound pagination

- **For a single page**, await the procedure and read `items` and `nextCursor`. Pass that `nextCursor` as `cursor` to fetch the next page on demand.
- **For multiple pages**, pass the literal `autoPaginate: true` to a supported cursor procedure and use `for await...of`. Set `maxPages` for a bounded scan, or `break` as soon as you have what you need. Each yielded page has `items` and `cursor` for resuming. Pages are fetched sequentially within an iterator.
- **For time windows**, use `cursorEnd` only with the compatible date-sorted procedures listed in the [pagination guide](./AUTO_PAGINATION.md#cursorend-date). Filter the yielded items if the date boundary must be exact.
- **For contributions**, pass one-based `page` values to `contribution.getCountryUnrestContributions` and `contribution.getRegionContributions`. The server returns up to 10 rows per page.

```ts
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient();

export async function getRecentArticleTitles(signal?: AbortSignal) {
  const titles: string[] = [];
  for await (const { items } of client.article.getArticlesPaginated(
    { type: "last", limit: 10, autoPaginate: true, maxPages: 2 },
    { signal },
  )) {
    titles.push(...items.map((article) => article.title));
  }
  return titles;
}
```

For transaction backfills, see [Fetching and caching transaction history](./TRANSACTION_FETCHING.md) for batch scheduling, cursor checkpoints, and a custom `fetch` cache.

## Verify the integration

Type-check against the installed package before making live requests. For SDK changes, `npm run typecheck` and `npm test` work offline with dependencies installed. Use a bounded live check when you need to verify server behavior. Follow the [WarEra API terms described in the README](../README.md#terms-of-use) and use supported procedures with API-key authentication where required.

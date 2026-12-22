# Auto-Pagination Feature

## Overview

This tRPC client now supports automatic cursor-based pagination for endpoints that return paginated results. This allows you to easily iterate through all pages of data without manually managing cursors.

## Supported Endpoints

Auto-pagination applies to procedures with a `cursor` input and an `{ items, nextCursor }` response.

From the OpenAPI schema:

- `article.getArticlesPaginated`
- `battle.getBattles`
- `battleRanking.getRanking`
- `company.getCompanies`
- `event.getEventsPaginated`
- `mercenaryContractAuction.getPaginatedAuctions`
- `mu.getManyPaginated`
- `poll.getPollVoters`
- `ranking.getRankingPage`
- `transaction.getPaginatedTransactions`
- `user.getUsersByCountry`

Packaged custom endpoints:

- `alliance.getManyPaginated`
- `donation.getManyPaginated`
- `election.getElections`
- `giveaway.getManyPaginated`
- `managerOffer.getManyPaginated`
- `mercenaryContractAuction.getActiveAuctions`
- `muSponsorship.getActiveByCountryPaginated`
- `party.getManyPaginated`
- `stateArmyExpense.getLedger`
- `subGiftDrop.getEntrants`
- `tournament.getManyPaginated`
- `upgradeConstruction.listConstructions`

The page-based `contribution.getCountryUnrestContributions` and `contribution.getRegionContributions` use `page`, not a cursor; see the [README](../README.md#custom-endpoint-constraints).

## Usage

### Basic Auto-Pagination

To enable auto-pagination, add `autoPaginate: true` to your request:

```typescript
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient({
  apiKey: "your-api-key" // optional
});

// Iterate through 20 pages
for await (const page of client.article.getArticlesPaginated({
  type: "last",
  limit: 20,
  autoPaginate: true,
  maxPages: 20
})) {
  console.log(`Received ${page.items.length} articles`);
  
  // Process items
  page.items.forEach(article => {
    console.log(article.title);
  });
  
  // page.cursor is the cursor for the next page, or "" when the list has ended
  console.log(`Cursor: ${page.cursor}`);
}
```

### Options

`autoPaginate`, `maxPages`, and `cursorEnd` are client-side options: the client removes them before it sends a plain-object input (`{ ... }`) to the server. On a regular call, inputs of other kinds, such as class instances or objects with a `toJSON()` method, go to tRPC unchanged. With `autoPaginate: true` the input is always copied as a plain object, because the client adds the cursor to it.

#### `autoPaginate: boolean`

When set to `true`, the client returns an `AsyncIterableIterator` that yields pages until all data is retrieved.

The return type follows the literal: write `autoPaginate: true` (or leave it out) in the call. A `boolean` variable matches neither form, so branch on it and make two calls. An input typed `InputFor<"...">` allows both forms, so say which one in the call: `client.battle.getBattles({ ...input, autoPaginate: false })`.

On a procedure without a `cursor` input, `autoPaginate: true` is a type error, and at runtime it throws a `TypeError` when the response has no `items` array.

```typescript
import type { PaginationOptions } from "@wareraprojects/api";

const options = {
  autoPaginate: true
} satisfies PaginationOptions;
```

#### `maxPages?: number`

Limit the maximum number of pages to retrieve. Useful to prevent runaway pagination or for testing. A fraction is rounded down.

```typescript
import type { PaginationOptions } from "@wareraprojects/api";

const options = {
  autoPaginate: true,
  maxPages: 5  // Stop after 5 pages
} satisfies PaginationOptions;
```

**Default**: `Infinity` (no limit)

#### `cursorEnd?: Date`

Stop pagination when the next cursor's date becomes older than this date. That date is the value the list is sorted by, which is not always `createdAt`; the table below lists it per procedure. The page that crosses the cutoff is still yielded whole.

```typescript
import type { PaginationOptions } from "@wareraprojects/api";

const options = {
  autoPaginate: true,
  cursorEnd: new Date("2026-02-15")  // Stop when the next cursor is before this date
} satisfies PaginationOptions;
```

**Default**: `undefined` (no date filtering)

**Note**: The client compares the date a cursor starts with. A cursor is either `"{date}|{id}"` or `"v2."` followed by base64url JSON of the sort keys (every cursor the server returned on 2026-11-09 and 2026-11-10 was `v2`). In a `v2` cursor the client reads the first sort key that has a value: a `date` key, or a `str` key that holds an ISO timestamp. A list sorted by a number never stops by date.

What each list was sorted by on 2026-11-10, or on 2026-11-24 for the procedures added that day, newest or highest first unless the row says otherwise. `direction: "backward"` changed neither the order nor the cursors of `battle.getBattles`, `election.getElections`, `party.getManyPaginated` and `donation.getManyPaginated` on 2026-11-24:

| Procedure | The cursor starts with | `cursorEnd` |
|---|---|---|
| `article.getArticlesPaginated` with `type: "last"` | `publishedAt` | stops |
| `article.getArticlesPaginated` with `type: "daily"`, `"weekly"` or `"top"` | `stats.score`, a number | never stops |
| `alliance.getManyPaginated`, `battle.getBattles`, `election.getElections`, `event.getEventsPaginated`, `mercenaryContractAuction.getActiveAuctions`, `mercenaryContractAuction.getPaginatedAuctions`, `mu.getManyPaginated`, `party.getManyPaginated`, `poll.getPollVoters`, `subGiftDrop.getEntrants`, `transaction.getPaginatedTransactions`, `user.getUsersByCountry` | `createdAt` | stops |
| `stateArmyExpense.getLedger` | `at` | stops |
| `muSponsorship.getActiveByCountryPaginated` | `acceptedAt`, **oldest first** | does not fit: depending on the cutoff it ends the crawl after the first page or never stops |
| `company.getCompanies` | `movedUpAt`, then `createdAt`. A company that never moved comes after the ones that did, with a `null` first key, and the client reads its `createdAt`. A cutoff newer than the oldest `movedUpAt` stops among the moved companies, before any that never moved. | stops |
| `giveaway.getManyPaginated` | `endAt`, sent as a string | stops |
| `tournament.getManyPaginated` | `startAt` | stops |
| `battleRanking.getRanking`, `ranking.getRankingPage` | `rank`, a number, **best rank first** (1, 2, 3, ...) | never stops |
| `donation.getManyPaginated` | `amount`, a number | never stops |
| `managerOffer.getManyPaginated` | `maxHourlyWage`, a number | never stops |

Not checked: `upgradeConstruction.listConstructions` (no list longer than one page was found) and the `my`, `subscriptions` and `saved` article lists.

The check looks at the next cursor, so the last page can still contain items older than `cursorEnd`; filter them yourself if that matters. A value that is not a valid date throws a `RangeError`.

## Return Types

### With Auto-Pagination

When `autoPaginate: true`, the function returns an `AsyncIterableIterator<PageResult<K>>`:

```typescript
import type { PageResult } from "@wareraprojects/api";

type ArticlePage = {
  items: PageResult<"article.getArticlesPaginated">["items"]; // Items for this page
  cursor: string; // Cursor for the next page, or "" when the list has ended
};
```

A page has these two fields only. What else a response carries, such as `ranking` on the first page of `ranking.getRankingPage` or `mus` on `muSponsorship.getActiveByCountryPaginated`, comes with a regular call.

`cursor` is the server's `nextCursor`. When `maxPages` or `cursorEnd` ends the crawl, the last page still carries it, and passing it as `cursor` resumes from there.

`PageResult` takes the packaged custom procedures too, such as `PageResult<"giveaway.getManyPaginated">`.

### Without Auto-Pagination (Regular Call)

Without `autoPaginate`, the function returns a `Promise` with the regular response:

```typescript
import type { ResponseFor } from "@wareraprojects/api";

type ArticleResponse = ResponseFor<"article.getArticlesPaginated">; // { items, nextCursor }
```

## Examples

### Example 1: Collect All Items

```typescript
import { createAPIClient, type BattleListItem } from "@wareraprojects/api";

const client = createAPIClient();
const allBattles: BattleListItem[] = [];

for await (const page of client.battle.getBattles({
  autoPaginate: true,
  maxPages: 10,
  limit: 50
})) {
  allBattles.push(...page.items);
}

console.log(`Total battles: ${allBattles.length}`);
```

### Example 2: Date-Based Filtering

```typescript
import { createAPIClient, type EventListItem } from "@wareraprojects/api";

declare function processEvents(events: EventListItem[]): void;

const client = createAPIClient();
// Get all events from the last week
const oneWeekAgo = new Date();
oneWeekAgo.setDate(oneWeekAgo.getDate() - 7);

for await (const page of client.event.getEventsPaginated({
  autoPaginate: true,
  cursorEnd: oneWeekAgo,
  limit: 100
})) {
  processEvents(page.items);
}
```

### Example 3: Early Termination

`company.getCompanies` returns company ID strings in `items`. Its server inputs are optional `userId`, `perPage` (1–100), and `cursor`.

```typescript
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient();
const targetCompanyId = "target-company-id";
let foundTarget = false;

for await (const page of client.company.getCompanies({
  autoPaginate: true,
  perPage: 50
})) {
  for (const companyId of page.items) {
    if (companyId === targetCompanyId) {
      foundTarget = true;
      break;
    }
  }
  
  if (foundTarget) {
    break; // Exit the async iteration
  }
}
```

### Example 4: Regular (Non-Paginated) Call

```typescript
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient();
// Regular single-page request (backward compatible)
const result = await client.article.getArticlesPaginated({
  type: "last",
  limit: 10
  // No autoPaginate flag
});

console.log(`Items: ${result.items.length}`);
console.log(`Next cursor: ${result.nextCursor}`);
```

## Type Safety

The implementation is fully type-safe:

- Pagination options are exposed on procedures with cursor-based inputs; auto-pagination requires the response pattern listed above
- Return types automatically adjust based on whether `autoPaginate` is used
- `PageResult<K>` correctly infers item types from the endpoint

```typescript
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient();
// TypeScript knows this returns AsyncIterableIterator
const iterator = client.article.getArticlesPaginated({
  type: "last",
  autoPaginate: true
});

for await (const page of iterator) {
  // page.items is correctly typed as ArticleListItem[]
  // page.cursor is a string
  page.items.forEach(article => {
    console.log(article.title); // TypeScript knows about 'title'
  });
}
```

## Rate Limiting

The rate limit counts HTTP requests. The pages of one crawl are requested one after another, so each is a request of its own unless it shares a batch with other calls made in the same tick; requests are queued and delayed as needed. By default the
first pages follow each other quickly, and a long crawl is spread over the window the server
reports, see [Rate limit](../README.md#rate-limit) in the README.

## Termination Conditions

Auto-pagination stops when any of the following conditions is met:

1. **No next cursor**: The API returns an empty, null, or missing `nextCursor`
2. **Empty page**: The returned `items` array is empty
3. **Invalid cursor**: A `"{date}|{id}"` cursor has `undefined` as one of its parts
4. **Repeated cursor**: The API returns a cursor the crawl already sent, which would request the same page again
5. **Max pages reached**: The `maxPages` limit is hit
6. **Cursor date exceeded**: When using `cursorEnd`, the next cursor's date is older than the specified date
7. **Aborted**: The `signal` passed as the second argument aborts; the page that is loading rejects and the loop ends with that error

```typescript
// Give the whole crawl at most one minute.
const signal = AbortSignal.timeout(60_000);
for await (const page of client.battle.getBattles({ autoPaginate: true }, { signal })) {
  // Process page
}
```

Leaving the loop with `break` needs no signal; no further page is requested.

## Error Handling

Errors during pagination will throw and stop the iteration. [Errors](../README.md#errors) in the README says what they hold:

```typescript
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient();
try {
  for await (const page of client.battle.getBattles({
    autoPaginate: true
  })) {
    // Process page
  }
} catch (error) {
  console.error("Pagination failed:", error);
}
```

## Migration Guide

Existing code continues to work without changes:

```typescript
import { createAPIClient } from "@wareraprojects/api";

const client = createAPIClient();
const someCursor = "2026-02-15T00:00:00Z|article-id";
// Before (still works)
const result = await client.article.getArticlesPaginated({
  type: "last",
  limit: 10,
  cursor: someCursor
});

// New feature (opt-in)
for await (const page of client.article.getArticlesPaginated({
  type: "last",
  limit: 10,
  autoPaginate: true
})) {
  // ...
}
```

## Implementation Notes

- Cursor formats: `"{date}|{id}"`, and `"v2."` plus base64url JSON such as `[{"t":"date","v":"2026-11-09T16:48:25.632Z"},{"t":"str","v":"<id>"}]`. Key types seen: `date`, `str`, `num` and `null` (no value)
- Empty cursors, malformed cursors, or unparseable dates are handled gracefully
- Supported endpoints follow the same response pattern: `{ items: T[], nextCursor }`; `nextCursor` may be empty or missing on the last page
- The feature is zero-cost for non-paginated endpoints and backward compatible

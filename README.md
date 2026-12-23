# WarEra tRPC Client
This package provides a frontend + backend compatible tRPC communication layer for the WarEra.io API.

# Why should I use this package?
[WarEra.io](https://app.warera.io) is built on tRPC, and this client gives you a contract-aware integration layer instead of “raw HTTP calls”.

You get typed procedures, batching, and rate-limit safety out of the box.

# Where can I explore endpoints?
Right here: [https://warera.realmarijn.nl/api-explorer](https://warera.realmarijn.nl/api-explorer)

## What it can do
- End-to-end TypeScript typing for inputs and responses.
- Procedure discovery via IntelliSense (no manual endpoint hunting).
- Automatic request batching to reduce network overhead and improve throughput. The API counts a batch as one request against the rate limit.
- Built-in rate limiting that follows the window the server reports: a short job is done quickly, a long one is spread out, and your app degrades gracefully under throttling. See [Rate limit](#rate-limit).
- Automatic retries for failed batches on dropped connections and transient HTTP failures.
- Errors you can recognise without installing `@trpc/client`. See [Errors](#errors).
- One shared client for a whole app, if you want it. See [Package-managed clients](#package-managed-clients).
- Queries are sent as POST with the input in the body, so long inputs never hit a URL length limit.
- Cancellation with an `AbortSignal` per call and an optional request timeout.
- **Automatic cursor-based pagination** with type-safe async iterators. See [Auto-Pagination Guide](./docs/AUTO_PAGINATION.md).
- Less boilerplate, fewer edge cases, faster iteration. 

## Terms of use
The game's Terms of Service, section 9.6 (effective 28 September 2026), allow only
documented API endpoints without the developers' written permission. Most procedures in this
SDK are not in the API's `openapi.json`. Asked about this, the WarEra developer Dog answered on
12 October 2026: a procedure that answers to a WarEra API key without a player session may be
used, and one that needs a player session may not. Every procedure in this SDK works with an
API key alone; `npm run check:procedures`, run with a key, reports one that is gone or needs a
player session.

## Install
```bash
npm i @wareraprojects/api
```

The client runs on tRPC 11. Installing it also installs `@trpc/client` and `@trpc/server`:
the tRPC 11 client uses shared utilities from `@trpc/server`, and no server is started.
Both are pinned to the same exact version, because `@trpc/client` requires a `@trpc/server`
of its own version.
`@trpc/client` 11 declares TypeScript 5.7.2 or later as a peer dependency, so depending on the
project's own TypeScript and the installer's settings, npm adds a compatible TypeScript for it
or reports a peer conflict.

## AI usage guide

For AI coding agents, see the [AI usage guide](./docs/AI_USAGE.md) for typed procedure discovery, request batching, and bounded pagination. The repository also provides an [llms.txt index](https://github.com/WarEraProjects/TRPC/blob/main/llms.txt).

To read whole transaction histories, see [Fetching and caching transaction history](./docs/TRANSACTION_FETCHING.md).

## Usage
```ts
import { createAPIClient } from "@wareraprojects/api";

async function main() {
  const client = createAPIClient({
    apiKey: process.env.WARERA_API_KEY
  });

  const allCountries = await client.country.getAllCountries();
  const firstId = allCountries[0]._id;

  // Multiple calls in the same tick can be batched into fewer HTTP requests.
  const [countryById, government] = await Promise.all([
    client.country.getCountryById({ countryId: firstId }),
    client.government.getByCountryId({ countryId: firstId })
  ]);

  console.log("Country details:", countryById);
  console.log("Government:", government);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
```

### Package-managed clients
This is optional: `createAPIClient` works on its own, as above. It saves an app with several modules
from passing a client around, and whatever uses the same client shares its rate limit queue.

Use `initAPIClient` to register a client once and import the shared `client` proxy. The first
registration for a key wins. A client registered under a name is reached as `client.<name>`, and
the default stays as it is. Without a registered default, the proxy waits until a default procedure
is called, then lazily reads `process.env.WARERA_API_KEY` in Node.js when available. With the key
there, no `initAPIClient` is needed. A default registered later takes over from then on.

```ts
import { client, initAPIClient } from "@wareraprojects/api";

initAPIClient({ apiKey: process.env.WARERA_API_KEY });
initAPIClient({ apiKey: process.env.SECOND_API_KEY }, "second");

const country = await client.country.getAllCountries(); // with the first key
const user = await client.second.user.getUserLite({ userId: "user-id" }); // with the second key
```

Calling `initAPIClient(options, key, true)` makes that named client the default. `client.default`
always accesses the current default explicitly. A name that is also an API group, such as `user`,
is a type error, because `client.user` belongs to the default client; a name in a plain `string`
variable is not checked. Keys longer than 20 characters are stored under a short hash; this is only
a compact registry name, not secret storage.

### Types
Inputs and results are inferred. To name them, use `InputFor` and `ResponseFor`, which take every
procedure of the package:

```ts
import type { InputFor, ResponseFor } from "@wareraprojects/api";

type BattleFilter = InputFor<"battle.getBattles">;
type Alliance = ResponseFor<"alliance.getById">;
```

A procedure the package does not have yet can be added with its types through `_ce`. The
[terms of use](#terms-of-use) apply to it as well.

```ts
interface MyEndpoints {
  "someArea.getSomething": { input: { id: string }; output: { name: string } };
}

const extended = client._ce<MyEndpoints>();
const something = await extended.someArea.getSomething({ id: "some-id" });
```

If it takes no input and the server rejects `{}`, name it in the `voidInputProcedures` option.

### Rate limit
The API allows 100 requests per minute without a key and 500 with one (measured in November 2026).
A batch of calls counts as one request, so calls made together are cheaper than calls made one
after another.

Without the `rateLimit` option the client follows the window the server reports. It starts at 200
requests per minute with a key, otherwise 100, and takes the limit from the `ratelimit-policy`
header. While more than half of the window's requests are left, requests start 50 ms apart, so a
short job is done quickly. After that the rest is spread over the remaining time, at most twice
the even spacing apart, so a long crawl keeps moving.
When `ratelimit-remaining` reaches 0 or the server answers 429, the client holds further requests
until the window ends, or for as long as `Retry-After` asks. Programs that share a key share its
window, so each of them slows down when another one uses it. A request refused because another
program took the last place waits for the next window and is sent again. A server that sends none
of these headers gets evenly spaced requests.

Setting `rateLimit` spaces all requests evenly, `60000 / rateLimit` ms apart; the pause on an
exhausted window still applies.

### Cancellation and timeouts
Every procedure takes an optional second argument with an `AbortSignal`. An aborted call rejects
at once. Calls made in the same tick share one HTTP request, up to 50 of them; that request is
cancelled, or never sent while it still waits for the rate limiter, once every call in it has been
aborted.

```ts
const controller = new AbortController();
const user = client.user.getUserLite({ userId }, { signal: controller.signal });
controller.abort();
```

`timeoutMs` aborts an HTTP request whose response headers have not arrived in time. The timeout
counts as a transient failure, so it is retried like a dropped connection.

```ts
const client = createAPIClient({ apiKey, timeoutMs: 15000 });
```

### Errors
A failed call rejects with an `APIError`. Check for it with `isAPIError`; there is no need to
install `@trpc/client` for its error class.

```ts
import { isAPIError } from "@wareraprojects/api";

try {
  await client.user.getUserLite({ userId });
} catch (error) {
  if (!isAPIError(error)) throw error;
  if (error.data?.code === "NOT_FOUND") console.log("no such user");
  else console.log(error.message, error.data?.httpStatus);
}
```

`data` holds the call's tRPC code and HTTP status, and `error.meta?.response` is the response of
its batch, for headers such as `ratelimit-reset`. Without a usable answer `data` is missing and
`cause` tells why: a `TimeoutError` after `timeoutMs`, the reason the signal was aborted with (an
`AbortError` by default), or the network error. A request that failed for a transient reason has
been retried by then, unless `retry` is `false` or the server asked for too long a wait. After a 503
that is more than `retry.maxDelayMs`. After a 429 longer waits are accepted too, up to a minute in
all, because the server's window is that long.

An answer that is not the API's own, such as a gateway's 502 page, also keeps its HTTP status. Its
`code` is `TOO_MANY_REQUESTS` for a 429 and `INTERNAL_SERVER_ERROR` otherwise.

## Custom endpoint constraints

- `election.getElections` requires `countryId`, `partyId`, or both.
- `upgradeConstruction.listConstructions` requires `regionId`, `countryId`, or both.
- `contribution.getCountryUnrestContributions` and `getRegionContributions` use
  one-based `page` pagination. The server ignores `limit` and uses 10 rows per page
  (the final page may contain fewer). These endpoints do not use cursor auto-pagination.
- `tradingOrder.getTopOrdersPerItemCode` returns one `{ buyOrders, sellOrders }`
  book per requested code; a code without orders, or an unknown one, gets two
  empty lists. `limit` counts orders per side; without it the server returns one.
- `itemTrading.getItemTrading` answers 404 `NOT_FOUND` ("Itemtradings not found.")
  for a code without a trading record, such as `toolbox`.
- `gameStat.getPpMoneyValue` takes no input, and the server rejects `{}`. It is
  in `VOID_INPUT_PROCEDURES`, so the client sends no input for it.
- `employee.*` and `employeeEvent.*` need an API key; without one they answer 401
  `API token required`. `employee.getMyEmployees`, `getMyWorkforceSummary`,
  `employeeEvent.getMine` and `getPendingCount` read the key owner's workforce.
  `employeeEvent.getHistory` is for the key owner's employees; another owner's
  employee returned an empty list in one check. The company procedures and
  `employee.getById` accept any company or employee, and `getById` answers `null`
  for an unknown id.
- In `estimate` and the `hourly` totals, `production` is production points per hour,
  not money; wages and costs are money per hour.
- `gameStat.getPpMoneyValueByItem` takes no input and the server rejects `{}`, so it
  is in `VOID_INPUT_PROCEDURES` too.
- `manager.getByCompanyId` and `managerOffer.getByCompanyId` answer `null` when the
  company has no manager or no open offer. `managerOffer.getManyPaginated` takes a
  `limit` from 1 to 50 (20 without it) and an optional `countryId`, and lists the
  highest `maxHourlyWage` first. `managerOffer.getWageStats` takes an optional
  `profile: { management, citizenship? }`; without one, `topEligibleOffer` is `null`.
- `company.getProductionBonus` and `company.getRecommendedRegionIdsByItemCode` are legacy:
  the v0.27 game update (26 Oct 2026) removed deposits and the strategic-resource production
  bonus for companies. Both still answer. On 2026-11-04 the first returned `depositBonus` and
  `total` of 0 for all 24 companies of 15 owners checked, and the second an empty list for all
  13 item codes tried. Their types are marked `@deprecated`.
- A tournament in registration has no `rounds` or `activeRound` yet, and no teams, so
  `tournament.getLastTournament` may return one without them.
- `shop.getTopGiftGivers` rows carried only `_id` and `giftCount` on 2026-11-04; `username`
  stays optional in the type.
- The response types were last compared with live responses on 2026-12-22. Fields the API no
  longer returns are gone from the types; most belong to mechanics v0.27 removed (player
  workers and work offers, hiring, party ethics, deposits, production bonuses).
- `user.getUserLite` no longer returns `skills` or `skillsExpiration`: read them from
  `user.getUserSkills`, which also returns `leveling`. `user.getUserById` still carries the
  same `skills`.
- `gameStat.getBadgeStats` and `gameStat.getMilestoneStats` take no input and the server
  rejects `{}`, so they are in `VOID_INPUT_PROCEDURES` as well.
- The `articleInteraction.*` procedures return the whole list, newest first; the server
  ignores `limit` and `cursor`.
- `mercenaryContractAuction.getActiveAuctions` lists open auctions only, newest first, 20 per
  page without a `limit`. It filters by `countryId` and `battleId` and ignores `status`.
- `upgrade.getMapUpgrades` (every building on the map) was about 175 KB and `map.getMapData`
  (the world map as TopoJSON) about 2.7 MB on 2026-11-09.
- `user.getTodayClaimCount` returned the same number with and without an API key, so it is not
  the key owner's count. `poll.getPoll` returns the API key owner's vote in `myVote`; without a
  key it is `null`.
- In `map.getMapData`, decode arcs with the topology's `transform`, but read `Point` coordinates
  (region and country labels) as they are: they are already longitude and latitude.
- The procedures added on 2026-11-09 (`articleInteraction.*`, `battle.getActiveBattlesByCountry`,
  `battle.getViewersCount`, `map.getMapData`, `mercenaryContractAuction.getActiveAuctions`,
  `mu.getReputationBuyStatus`, `party.getInactiveMemberIds`, `upgrade.getMapUpgrades`,
  `user.getUserSkills`, `user.getTodayClaimCount`, and the two `gameStat` stats) all answer
  without an API key.
- Five more were added on 2026-11-10, found by comparing the queries the web client calls with
  this package: `article.getPinnedArticles`, `assetSale.getLastSkinGifts`,
  `alliance.getStrategicResourceBonuses`, `country.getStrategicResourceBonuses` and
  `government.getCongressSeats`. They answer without an API key. Of the other 71 untyped
  queries tried without credentials that day, every one answered `UNAUTHORIZED`, and the four
  tried with an API key answered "API tokens cannot access this endpoint".
- `country.getStrategicResourceBonuses` returns the alliance's bonuses for a member of an
  alliance. A country outside every alliance gets its own, or `null` when it holds no strategic
  resource.
- `ranking.getRankingPage` takes a `limit` from 1 to 50 (20 without it); 51 or more fails with
  `BAD_REQUEST`. `ranking.getRanking` returns only the top 100 entries.
- Sixteen more were added on 2026-11-24 by the same comparison. They answer with and without
  an API key:
  - `battleRanking.getPrivateMercenaryDamage`
  - `league.getUserLeague`
  - `mercenaryContractAuction.getBidEligibility`
  - `muLeague.getDivisionCounts` and `muLeague.getMuLeague`
  - `muSponsorship.getByCountry`, `getActiveByCountryPaginated`, `getForMu` and `getSponsorable`
  - `rankingSnapshot.getEntityRecentRanks`, `getHistory` and `getPreviousRanks`
  - `stateArmyExpense.getOverview` and `getLedger`
  - `subGiftDrop.getView` and `getEntrants`

  The other 86 untyped queries tried without credentials that day answered `UNAUTHORIZED`.
- `rankingSnapshot.getHistory` requires `range` (`"7d"`, `"30d"`, `"90d"` or `"1y"`).
  `getPreviousRanks` takes 1 to 100 `entityIds` and leaves out an id without a rank. The daily
  snapshots began on 2026-11-16.
- `mercenaryContractAuction.getBidEligibility` takes up to 50 `auctionIds` and leaves out an
  unknown one; an unknown `muId` fails with `NOT_FOUND`.
- `stateArmyExpense.getOverview` without `days` (1 to 365) totals all time and returns an empty
  `byDay`.
- `muSponsorship.getActiveByCountryPaginated` lists the oldest `acceptedAt` first, so `cursorEnd`
  does not fit it.
- A `subGiftDrop` id appears in the content of the article that announces the drop, as
  `data-giveaway-id`. An unknown id fails with `NOT_FOUND` ("Giveaway not found.").
- `work.getLastByEmployee` and `work.getStatsByEmployee` were added on 2026-11-24, after a
  second probe with an API key: without one they answer `UNAUTHORIZED` like a session-only
  procedure. Both answer for any owner's employee and return `[]` for an unknown id.
  `getLastByEmployee` takes a `limit` from 1 to 50 (20 without it) and `getStatsByEmployee`
  `days` from 1 to 90 (30 without it; the maximum was 60 on 2026-11-24). `getStatsByEmployee`
  returns a row for every day from the first one with work in that span through today, with
  zeros on a day without work in between, and `[]` when the employee did no work in it. They
  were checked with one key; whether they need Premium like the other two `work` procedures
  is unverified.
- `government.getByCountryId` lists the ministers in `ministers` (180 of 181 governments on
  2026-11-24). The three `minOf...` fields were on 4 governments that day, next to the list.
- A `tournament.getById` match of a round that has not started has no `attacker`, `defender`
  or `battle`.
- A tournament battle (`type: "tournament"`, 26 of 60 battles read on 2026-12-22) has no `war`,
  no `country` on its sides and no `region` on the defender. It has `tournament`,
  `tournamentRoundNumber` and a `tournamentTeam` on each side.
- `map.getRegionState`, `map.getCountryShapes` and `seasonalEvent.getOpen` were added on
  2026-12-22. They answer without an API key. `map.getCountryShapes` does not include the arcs
  that `objects.countries` refers to, so that layer cannot be drawn from it alone, while
  `innerCountries` is complete; `map.getMapData` still returns everything.
- `user.getUserById` returns more `stats` than `user.getUserLite`, among them `wealth` and the
  cases opened. Any of them can be missing.
- Loot (`battleLootSummary.getByBattleAndUser`, `lootItem` on `battleRanking.getRanking`) can be
  armour, and only a weapon has `attack` and `criticalChance` in its `skills`.

## Auto-Pagination

For endpoints that support cursor-based pagination, use the `autoPaginate` flag to automatically iterate through all pages:

```ts
import { createAPIClient } from "@wareraprojects/api";

async function main() {
  const client = createAPIClient({
    apiKey: process.env.WARERA_API_KEY
  });

  // Automatically paginate through all articles
  for await (const page of client.article.getArticlesPaginated({
    type: "last",
    limit: 50,
    autoPaginate: true,
    maxPages: 20  // Optional: limit to 20 pages
  })) {
    console.log(`Processing ${page.items.length} articles`);
    page.items.forEach(article => {
      console.log(`- ${article.title}`);
    });
  }
}

main().catch(console.error);
```

See the [Auto-Pagination Guide](./docs/AUTO_PAGINATION.md) for more details and advanced usage patterns.

---

Found an issue?
Open up a ticket here: https://github.com/WarEraProjects/TRPC/issues

## Testing

`npm test` runs the offline unit suite in `tests/unit` with mocked fetch responses.
It needs no API key, `.env`, response cache, or live API access. The suite covers
transport retries, the rate limiter, errors, the shared client, cursor pagination, custom
endpoint input handling, and void-input procedures. Compile-time checks also verify required
inputs, pagination overloads, response shapes, and custom endpoint type contracts.

| Command | Purpose |
|---|---|
| `npm test` / `npm run test:unit` | Run all offline unit tests. |
| `npm run test:retry` | Run only offline retry tests. |
| `npm run test:integration:pagination` | Run bounded live pagination checks. |
| `npm run test:integration:custom` | Validate custom endpoints against the live API. |
| `npm run test:integration` | Run all live integration tests by API area. |
| `npm run benchmark:api` | Run the former default test: a live countries/users/companies crawl. |
| `npm run check:procedures` | Check every SDK procedure against the live API: gone, needs a session, or newly documented. One request of the rate limit per 50 procedures. `-- --also a.b,c.d` probes further names, over GET, where the server refuses a mutation. |

Live commands load `.env` using dotenv. Copy `.env-example` to `.env` and set
`WARERA_API_KEY`. Exported environment variables also work; if your key is in
`~/.bashrc`, run the suite from an interactive Bash shell (`bash -ic 'npm run test:integration'`).
Missing test IDs are discovered through `search.searchAnything`: the default
username is `Dog`, or set `WARERA_TEST_USERNAME` to another exact, case-sensitive
username. The setup fetches search results' user profiles and requires exactly
one matching username. It uses that user's MU and selects the first company from
`company.getCompanies`. When the user is in no MU, as `Dog` was on 2026-11-25, it
uses the MU first in the `muDamages` ranking. `WARERA_COMPANY_ID`, `WARERA_MU_ID`,
and `WARERA_USER_ID` override discovery; existing samples in `Responses/outputs`
also take precedence. A variable left empty, as in a copy of `.env-example`, counts
as not set.
When a user ID is supplied, related IDs are discovered from that user's profile.
Only IDs required by a selected test are resolved. Discovery depends on the
account's current MU membership and companies. `WARERA_EMPLOYEE_ID` selects the
employee used by employee tests (default: the API key owner's first employee).
`WARERA_COUNTRY_ID` overrides the default country ID, `6813b6d446e731854c7ac7a0`.

To pin the test entities, export these variables in your shell or put the
assignments in `.env` (without `export`):

```bash
export WARERA_USER_ID=690d6b03becd7485dbb33b05
export WARERA_MU_ID=694ce4f14bff8f86caa9e8e2
export WARERA_COMPANY_ID=690d6b03becd7485dbb33b2c
```

The user is `Dog` and the company belonged to `Dog` on 2026-11-25. The MU is the one
`Dog` was in on 2026-10-05; the MU checks only need an MU that exists. MU membership
and company ownership can change; remove these overrides to rediscover current entities.

The `work.getStatsByUserId` and `work.getStatsByCompany` checks need a WarEra
Premium API key; normal keys receive HTTP 403 `Premium required`, and these checks
are then reported as skipped. Any other error, and `Premium required` on a check that
is not marked `premium`, still fails the run.

The API benchmark can make many requests and is intended for deliberate manual
runs. It is separate from both unit and integration testing. Response collection
and type generation remain separate maintenance commands: `npm run allEndpoints`
saves live responses under `Responses/outputs`, and `npm run convertToTypes` infers
types from them into `Responses/outputs/Responses.d.ts`; `npm run allEndpoints:fresh`
does both. `src/api/Responses.d.ts` is corrected by hand against live responses, so
none of them changes it. Compare it with the generated draft, or pass `-- --write-src`
to `convertToTypes` or `allEndpoints:fresh` to replace it.

Integration tests are grouped by API area in `tests/integration/*.test.ts`.
Each endpoint has an individual Node test-runner result. Shared client and ID
lookup helpers live in `tests/integration/helpers`; IDs are required only by the
checks that use them. Suites run one file at a time to limit concurrent API traffic.
Each check has a 60-second timeout. Missing credentials or required IDs fail with
setup instructions; failures are not silently skipped.

Run one API area:

```bash
node --import tsx --require dotenv/config --test tests/integration/company.test.ts
```

Set `WARERA_API_URL` to override the integration client's tRPC base URL.

## Type checking

Run `npm run typecheck` to check the library, all unit and integration tests,
benchmarks, response-generation tools, and the build configuration. These checks
only compile types: they emit no files, make no API requests, and need no credentials.

| Command | Configuration | Scope |
|---|---|---|
| `npm run typecheck:src` | `tsconfig.json` | Library source and declarations. |
| `npm run typecheck:tests` | `tsconfig.tests.json` | All tests, shared helpers, and benchmarks. |
| `npm run typecheck:tools` | `tsconfig.tools.json` | Response collection/generation, `scripts/` and `tsup.config.ts`. |

The test and tool configurations inherit the library's strict compiler settings.
Node-based tools use ES2022 to support `Object.hasOwn`, and the tests use the ES2022
library because a unit test imports those tools; the library remains ES2020.
Raw response outputs and backups are excluded from the tool check. The package
build continues to use `tsconfig.json` and bundles only the library entry point.

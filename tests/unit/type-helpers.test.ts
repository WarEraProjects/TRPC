import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  APIClient,
  APIClientWithCustomEndpoints,
  CallOptions,
  CustomEndpointMap,
  InputFor,
  PaginationOptions,
  ResponseFor,
  WarEraCustomEndpoints,
} from "../../src";

// Compile-time checks: `npm run typecheck:tests` fails if any directive below becomes unused
// or any line stops type-checking. `typeOnly` is never invoked, so nothing reaches the API.

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false;
type Expect<T extends true> = T;

// InputFor and ResponseFor take the packaged custom procedures too.
type _customResponse = Expect<Equal<ResponseFor<"alliance.getById">, WarEraCustomEndpoints["alliance.getById"]["output"]>>;
type _customInput = Expect<Equal<InputFor<"alliance.getById">, WarEraCustomEndpoints["alliance.getById"]["input"]>>;
type _customPaginatedInput = Expect<Equal<
  InputFor<"alliance.getManyPaginated">,
  WarEraCustomEndpoints["alliance.getManyPaginated"]["input"] & Partial<PaginationOptions>
>>;
type _customNoInput = Expect<Equal<InputFor<"gameStat.getWorldDevelopment">, never>>;
// A union of keys keeps the pagination options of its paginated ones.
type _unionInput = Expect<Equal<
  InputFor<"alliance.getManyPaginated" | "battle.getById">,
  InputFor<"alliance.getManyPaginated"> | InputFor<"battle.getById">
>>;
// @ts-expect-error unknown procedure
type _unknownInput = InputFor<"alliance.unknown">;
// @ts-expect-error unknown procedure
type _unknownResponse = ResponseFor<"alliance.unknown">;

// `_ce` takes an interface as well as a type alias.
interface InterfaceMap {
  "custom.fromInterface": { output: string };
}

interface OptionalMap {
  "custom.maybe"?: { input?: { id: string }; output: string };
}

interface NoOutputMap {
  "custom.noOutput": { input: string };
}

// A wrapper that is generic over the exported map type keeps compiling.
function extend<T extends CustomEndpointMap>(client: APIClient): APIClientWithCustomEndpoints<T> {
  return client._ce<T>();
}

export function typeOnly(
  client: APIClient,
  maybeSignal: AbortSignal | undefined,
  battles: InputFor<"battle.getBattles">
) {
  const fromInterface = client._ce<InterfaceMap>();
  void fromInterface.custom.fromInterface();
  type _interfaceOutput = Expect<Equal<Awaited<ReturnType<typeof fromInterface.custom.fromInterface>>, string>>;
  void fromInterface._ce<InterfaceMap>().custom.fromInterface();
  // Without a type argument any path is allowed, untyped.
  void client._ce()["custom.ping"]({ id: "a" });
  // An optional entry is typed like a required one.
  const optional = client._ce<OptionalMap>().custom.maybe;
  type _optionalOutput = Expect<Equal<Awaited<ReturnType<typeof optional>>, string>>;
  void optional({ id: "a" });
  // @ts-expect-error id is a string
  void optional({ id: 1 });
  // @ts-expect-error an entry needs an output
  client._ce<NoOutputMap>();
  // @ts-expect-error an entry is a definition, not the output itself
  client._ce<{ "custom.bare": string }>();
  // @ts-expect-error a string is not a map
  client._ce<string>();

  // Only bites under `exactOptionalPropertyTypes`, which this project does not set.
  const options: CallOptions = { signal: maybeSignal };
  void client.alliance.getById({ allianceId: "a" }, { signal: maybeSignal });
  void options;

  // An input typed with InputFor allows both forms, so the call has to say which one.
  // @ts-expect-error `autoPaginate` is a boolean here
  void client.battle.getBattles(battles);
  const single = client.battle.getBattles({ ...battles, autoPaginate: false });
  type _single = Expect<Equal<typeof single, Promise<ResponseFor<"battle.getBattles">>>>;
  const pages = client.battle.getBattles({ ...battles, autoPaginate: true });
  type _pages = Expect<Equal<typeof pages extends AsyncIterableIterator<unknown> ? true : false, true>>;
}

test("type helper contracts compile", () => {
  assert.equal(typeof typeOnly, "function");
});

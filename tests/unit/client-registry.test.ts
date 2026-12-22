import assert from "node:assert/strict";
import { test } from "node:test";
import { client, initAPIClient } from "../../src/index";
import type { APIClient } from "../../src/index";

function packageClientTypeChecks(value: typeof client, apiClient: APIClient) {
  value.user.getUserLite({ userId: "user-id" });
  value.main.user.getUserLite({ userId: "user-id" });
  const typed: APIClient = apiClient;
  // @ts-expect-error userId is a string
  value.user.getUserLite({ userId: 123 });
  // @ts-expect-error "user" is an API group, a client of that name would hide it
  initAPIClient({}, "user", false);
  // @ts-expect-error await reads "then"
  initAPIClient({}, "then", false);
  initAPIClient({}, "main" as string, false);
  return typed;
}
void packageClientTypeChecks;

function response(value: unknown) {
  return new Response(JSON.stringify([{ result: { data: value } }]), {
    headers: { "content-type": "application/json" },
  });
}

// First in this file: it needs the default client not to exist yet.
test("printing or serializing the shared client sends no request", async () => {
  const oldFetch = globalThis.fetch;
  let requests = 0;
  globalThis.fetch = (async () => {
    requests++;
    return response(null);
  }) as typeof fetch;

  try {
    assert.equal(JSON.stringify(client), "{}");
    assert.equal(`${client}`, "[object Object]");
    assert.equal(JSON.stringify({ group: client.user }), "{}");
    assert.match(`${client.user.getUserLite}`, /function/);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.equal(requests, 0);
    assert.deepEqual(Object.keys(client), []);
  } finally {
    globalThis.fetch = oldFetch;
  }
});

test("the default package client lazily reads WARERA_API_KEY", async () => {
  const env = (globalThis as typeof globalThis & { process: { env: Record<string, string | undefined> } }).process.env;
  const oldApiKey = env.WARERA_API_KEY;
  delete env.WARERA_API_KEY;
  const oldFetch = globalThis.fetch;
  let sentApiKey: string | null = null;
  globalThis.fetch = (async (_url, init) => {
    sentApiKey = new Headers(init?.headers).get("x-api-key");
    return response(0.09);
  }) as typeof fetch;

  try {
    const getPpMoneyValue = client.gameStat.getPpMoneyValue;
    env.WARERA_API_KEY = "from-env";
    assert.equal(await getPpMoneyValue(), 0.09);
    assert.equal(sentApiKey, "from-env");
    assert.strictEqual(client.default, client.default);
  } finally {
    globalThis.fetch = oldFetch;
    if (oldApiKey === undefined) delete env.WARERA_API_KEY;
    else env.WARERA_API_KEY = oldApiKey;
  }
});

test("named clients are typed, reusable, and do not replace the default unless requested", async () => {
  let sentApiKey: string | null = null;
  const apiClient = initAPIClient({
    apiKey: "named-key",
    rateLimit: 60000,
    retry: false,
    fetch: (async (_url, init) => {
      sentApiKey = new Headers(init?.headers).get("x-api-key");
      return response("named");
    }) as typeof fetch,
  }, "main", false);

  assert.strictEqual(initAPIClient({ apiKey: "ignored" }, "main", false), apiClient);
  assert.strictEqual(client.main, apiClient);
  assert.equal(await client.main.gameStat.getPpMoneyValue(), "named");
  assert.equal(sentApiKey, "named-key");
  assert.equal(await client.gameStat.getPpMoneyValue(), 0.09);
});

test("long client keys are hashed for storage and still resolve by their original key", () => {
  const key = "MakingUseOfAStandardWarEraAPIKeyShouldBeHashed";
  const apiClient = initAPIClient({ retry: false }, key, false);

  assert.strictEqual(initAPIClient({ apiKey: "ignored" }, key, false), apiClient);
  assert.strictEqual(client[key], apiClient);
  const hashedName = Object.keys(client).find((name) => name.startsWith("h:"));
  assert.ok(hashedName);
  assert.throws(() => initAPIClient({}, hashedName, false), /collides/);
  assert.ok(!Object.keys(client).includes(key));
});

test("a default registered after the first call takes over", async () => {
  const oldFetch = globalThis.fetch;
  globalThis.fetch = (async () => response(0.09)) as typeof fetch;
  try {
    assert.equal(await client.gameStat.getPpMoneyValue(), 0.09);
  } finally {
    globalThis.fetch = oldFetch;
  }
  // As a module holds them that loads before the key is known.
  const takenBefore = client.gameStat;
  const extendedBefore = client._ce<{ "custom.ping": { output: string } }>();
  let sentApiKey: string | null = null;
  const apiClient = initAPIClient({
    apiKey: "late-key",
    rateLimit: 60000,
    retry: false,
    fetch: (async (_url, init) => {
      sentApiKey = new Headers(init?.headers).get("x-api-key");
      return response("late");
    }) as typeof fetch,
  });

  assert.strictEqual(client.default, apiClient);
  assert.equal(await client.gameStat.getPpMoneyValue(), "late");
  assert.equal(await takenBefore.getPpMoneyValue(), "late");
  assert.equal(await extendedBefore.custom.ping(), "late");
  assert.equal(sentApiKey, "late-key");
});

test("a client registered without options reads WARERA_API_KEY", async () => {
  const env = (globalThis as typeof globalThis & { process: { env: Record<string, string | undefined> } }).process.env;
  const oldApiKey = env.WARERA_API_KEY;
  const oldFetch = globalThis.fetch;
  let sentApiKey: string | null = null;
  globalThis.fetch = (async (_url, init) => {
    sentApiKey = new Headers(init?.headers).get("x-api-key");
    return response(0.09);
  }) as typeof fetch;

  try {
    env.WARERA_API_KEY = "from-env";
    await initAPIClient(undefined, "fromEnv", false).gameStat.getPpMoneyValue();
    assert.equal(sentApiKey, "from-env");
  } finally {
    globalThis.fetch = oldFetch;
    if (oldApiKey === undefined) delete env.WARERA_API_KEY;
    else env.WARERA_API_KEY = oldApiKey;
  }
});

test("a named client can be selected as the default", async () => {
  let sentApiKey: string | null = null;
  const apiClient = initAPIClient({
    apiKey: "selected-default",
    rateLimit: 60000,
    retry: false,
    fetch: (async (_url, init) => {
      sentApiKey = new Headers(init?.headers).get("x-api-key");
      return response("selected");
    }) as typeof fetch,
  }, "selected", true);

  assert.strictEqual(client.default, apiClient);
  assert.equal(await client.gameStat.getPpMoneyValue(), "selected");
  assert.equal(sentApiKey, "selected-default");
});

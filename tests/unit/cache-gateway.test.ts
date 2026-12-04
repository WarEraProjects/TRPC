import assert from "node:assert/strict";
import { test } from "node:test";
import { createAPIClient } from "../../src";

function jsonResponse(values: unknown[]) {
  return new Response(JSON.stringify(values.map((value) => ({ result: { data: value } }))), {
    headers: { "content-type": "application/json" },
  });
}

test("cache gateway falls back to and remembers unsupported procedures", async () => {
  const requests: { host: string; methods: string[]; apiKey: string | null; hasSignal: boolean }[] = [];
  const fetch = (async (input, init) => {
    const url = new URL(String(input));
    const methods = decodeURIComponent(url.pathname.split("/").pop() ?? "").split(",");
    requests.push({
      host: url.host,
      methods,
      apiKey: new Headers(init?.headers).get("x-api-key"),
      hasSignal: init?.signal != null,
    });

    if (url.host === "gateway.warerastats.io" && methods.includes("gameStat.getPpMoneyValue")) {
      return new Response("unknown method: gameStat.getPpMoneyValue\n", {
        status: 400,
        statusText: "Bad Request",
        headers: { "content-type": "text/plain" },
      });
    }

    return jsonResponse(methods.map((method) =>
      method === "gameStat.getPpMoneyValue" ? 0.0931 : []
    ));
  }) as typeof globalThis.fetch;

  const client = createAPIClient({
    apiKey: "test-api-key",
    cache: true,
    rateLimit: 0,
    retry: false,
    timeoutMs: 1000,
    fetch,
  });

  const [money, countries] = await Promise.all([
    client.gameStat.getPpMoneyValue(),
    client.country.getAllCountries(),
  ]);
  assert.equal(money, 0.0931);
  assert.deepEqual(countries, []);
  assert.deepEqual(requests.map(({ host }) => host), [
    "gateway.warerastats.io",
    "api2.warera.io",
  ]);
  assert.deepEqual(requests[0].methods, [
    "gameStat.getPpMoneyValue",
    "country.getAllCountries",
  ]);
  assert.deepEqual(requests.map(({ apiKey }) => apiKey), ["test-api-key", "test-api-key"]);
  assert.deepEqual(requests.map(({ hasSignal }) => hasSignal), [true, true]);

  requests.length = 0;
  assert.equal(await client.gameStat.getPpMoneyValue(), 0.0931);
  assert.deepEqual(requests.map(({ host }) => host), ["api2.warera.io"]);

  requests.length = 0;
  assert.deepEqual(await client.country.getAllCountries(), []);
  assert.deepEqual(requests.map(({ host }) => host), ["gateway.warerastats.io"]);
});

test("cache gateway falls back when its base URL has redundant slashes", async () => {
  const requests: { host: string; path: string }[] = [];
  const fetch = (async (input) => {
    const url = new URL(String(input));
    requests.push({ host: url.host, path: url.pathname });
    if (url.host === "gateway.warerastats.io") {
      return new Response("unknown method: /country.getAllCountries\n", {
        status: 400,
        statusText: "Bad Request",
        headers: { "content-type": "text/plain" },
      });
    }
    return jsonResponse([[]]);
  }) as typeof globalThis.fetch;
  const client = createAPIClient({
    cache: true,
    url: "https://gateway.warerastats.io/trpc//",
    rateLimit: 0,
    retry: false,
    fetch,
  });

  assert.deepEqual(await client.country.getAllCountries(), []);
  assert.deepEqual(requests, [
    { host: "gateway.warerastats.io", path: "/trpc//country.getAllCountries" },
    { host: "api2.warera.io", path: "/trpc/country.getAllCountries" },
  ]);

  requests.length = 0;
  assert.deepEqual(await client.country.getAllCountries(), []);
  assert.deepEqual(requests, [
    { host: "api2.warera.io", path: "/trpc/country.getAllCountries" },
  ]);
});

test("cache defaults off and keeps the official API URL", async () => {
  let host = "";
  const client = createAPIClient({
    rateLimit: 0,
    retry: false,
    fetch: (async (input) => {
      host = new URL(String(input)).host;
      return jsonResponse([[]]);
    }) as typeof globalThis.fetch,
  });

  assert.deepEqual(await client.country.getAllCountries(), []);
  assert.equal(host, "api2.warera.io");
});

test("cache does not hide gateway auth errors and explicit URLs take precedence", async () => {
  const hosts: string[] = [];
  const unauthorizedClient = createAPIClient({
    cache: true,
    rateLimit: 0,
    retry: false,
    fetch: (async (input) => {
      hosts.push(new URL(String(input)).host);
      return new Response("unauthorized", { status: 401 });
    }) as typeof globalThis.fetch,
  });

  await assert.rejects(unauthorizedClient.country.getAllCountries());
  assert.deepEqual(hosts, ["gateway.warerastats.io"]);

  hosts.length = 0;
  const explicitUrlClient = createAPIClient({
    cache: true,
    url: "https://api.example.test/trpc",
    rateLimit: 0,
    retry: false,
    fetch: (async (input) => {
      hosts.push(new URL(String(input)).host);
      return jsonResponse([[]]);
    }) as typeof globalThis.fetch,
  });

  assert.deepEqual(await explicitUrlClient.country.getAllCountries(), []);
  assert.deepEqual(hosts, ["api.example.test"]);
});

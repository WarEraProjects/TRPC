import assert from "node:assert/strict";
import { test } from "node:test";
import { createAPIClient } from "../../src/index";
import { createRateLimitedFetch } from "../../src/trpc-client";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

test("the client is not a thenable, so awaiting it resolves to the client", async () => {
  let requests = 0;
  const client = createAPIClient({
    url: "https://api.example.test/trpc",
    fetch: (async () => {
      requests++;
      return new Response("[]");
    }) as typeof fetch,
  });
  const resolved = await Promise.race([
    Promise.resolve(client),
    sleep(200).then(() => "timeout"),
  ]);
  assert.equal(resolved, client);
  assert.equal(requests, 0);
});

test("the apiKey option replaces a custom header regardless of case", async () => {
  let requestHeaders: Headers | undefined;
  const client = createAPIClient({
    url: "https://api.example.test/trpc",
    apiKey: "from-option",
    headers: { "X-API-Key": "from-headers" },
    retry: false,
    rateLimit: 60000,
    fetch: (async (_url, init) => {
      requestHeaders = new Headers(init?.headers);
      return new Response(JSON.stringify([{ result: { data: 0.09 } }]), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });

  assert.equal(await client.gameStat.getPpMoneyValue(), 0.09);
  assert.equal(requestHeaders?.get("x-api-key"), "from-option");
});

test("the rate limiter spaces request starts without waiting for responses", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const starts: number[] = [];
  const slowFetch = (async () => {
    starts.push(Date.now());
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await sleep(100);
    inFlight--;
    return new Response("ok");
  }) as typeof fetch;

  // 6000 requests per minute: one start every 10 ms.
  const limited = createRateLimitedFetch(slowFetch, 6000);
  await Promise.all(Array.from({ length: 5 }, () => limited("https://api.example.test/trpc/a")));

  assert.ok(maxInFlight > 1, `expected overlapping requests, max in flight was ${maxInFlight}`);
  for (let i = 1; i < starts.length; i++) {
    assert.ok(starts[i] - starts[i - 1] >= 9, `starts ${i - 1} and ${i} are only ${starts[i] - starts[i - 1]} ms apart`);
  }
});

test("a fetch that throws synchronously rejects its request and the queue keeps going", async () => {
  let calls = 0;
  const throwingFetch = ((() => {
    calls++;
    if (calls === 1) throw new TypeError("invalid header value");
    return Promise.resolve(new Response("ok"));
  }) as unknown) as typeof fetch;

  const limited = createRateLimitedFetch(throwingFetch, 60000);
  await assert.rejects(limited("https://api.example.test/trpc/a"), /invalid header value/);
  const response = await Promise.race([
    limited("https://api.example.test/trpc/b"),
    sleep(200).then(() => null),
  ]);
  assert.ok(response, "the request after the throw never settled");
  assert.equal(await response.text(), "ok");
});

test("serializing or stringifying the client sends no request", async () => {
  let requests = 0;
  const client = createAPIClient({
    url: "https://api.example.test/trpc",
    retry: false,
    rateLimit: 60000,
    maxBatchSize: 1,
    fetch: (async () => {
      requests++;
      return new Response(JSON.stringify([{ result: { data: 1 } }]));
    }) as typeof fetch,
  });

  JSON.stringify({ client, namespace: client.country });
  for (const value of [client, client.country]) {
    assert.match(String(value), /function/);
  }
  await sleep(30);
  assert.equal(requests, 0);
});

test("a system clock that is set back does not freeze the queue", async () => {
  // 1200 requests per minute: one start every 50 ms.
  const limited = createRateLimitedFetch((async () => new Response("ok")) as typeof fetch, 1200);
  // The signal only lets a failing run empty the queue again.
  const controller = new AbortController();
  const request = () => limited("https://api.example.test/trpc/a", { signal: controller.signal });
  const realNow = Date.now;
  let skew = 0;
  Date.now = () => realNow() + skew;
  try {
    const all = Promise.all([request(), request(), request()]).then(() => true, () => false);
    await sleep(20);
    skew = -3_600_000;
    assert.equal(await Promise.race([all, sleep(500).then(() => false)]), true, "the queue stopped");
  } finally {
    Date.now = realNow;
    controller.abort();
  }
});

test("a 429 with ratelimit-reset holds the next request back", async () => {
  const starts: number[] = [];
  const limited = createRateLimitedFetch((async () => {
    starts.push(Date.now());
    // No ratelimit-remaining, so the status alone has to hold the queue.
    return starts.length === 1
      ? new Response("slow down", { status: 429, headers: { "ratelimit-reset": "0.2" } })
      : new Response("ok");
  }) as typeof fetch, 60000);

  await limited("https://api.example.test/trpc/a");
  await limited("https://api.example.test/trpc/b");

  assert.ok(starts[1] - starts[0] >= 190, `second request started after ${starts[1] - starts[0]} ms`);
});

test("a 429 that arrives while the next start is scheduled still moves that start", async () => {
  const starts: number[] = [];
  // 600 requests per minute: the second start is set 100 ms ahead before the first answer is in.
  const limited = createRateLimitedFetch((async () => {
    const call = starts.push(Date.now());
    await sleep(10);
    return call === 1
      ? new Response("slow down", { status: 429, headers: { "ratelimit-reset": "0.3" } })
      : new Response("ok");
  }) as typeof fetch, 600);

  await Promise.all([limited("https://api.example.test/trpc/a"), limited("https://api.example.test/trpc/b")]);

  assert.ok(starts[1] - starts[0] >= 290, `second request started after ${starts[1] - starts[0]} ms`);
});

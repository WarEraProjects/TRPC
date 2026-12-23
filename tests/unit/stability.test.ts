import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import { test, type TestContext } from "node:test";
import { createAPIClient } from "../../src/index";
import { createRetryFetch } from "../../src/trpc-client";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const url = "https://api.example.test/trpc/a,b?batch=1";
const fast = { maxRetries: 3, initialDelayMs: 1, jitter: false } as const;

function countingFetch(respond: (call: number) => Response | Promise<Response>) {
  let calls = 0;
  const f = (async () => respond(++calls)) as typeof fetch;
  return { f, calls: () => calls };
}

/** Puts the timeouts and both clocks on a mocked time, on which a minute passes at once, until `job` is done. */
async function onMockedTime<T>(t: TestContext, job: () => Promise<T>): Promise<T> {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"] });
  t.mock.method(performance, "now", () => Date.now());
  const result = job();
  let running = true;
  const stop = () => { running = false; };
  result.then(stop, stop);
  for (let waited = 0; running; waited += 50) {
    assert.ok(waited < 300_000, "still not done after five minutes");
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(50);
  }
  return result;
}

/** An answer of the live API with its rate limit headers; without `data` its rate limiter's refusal. */
function windowAnswer(remaining: number, resetSeconds: number, data?: unknown) {
  return new Response(JSON.stringify(data ? [{ result: { data } }] : { message: "Rate limit exceeded." }), {
    status: data ? 200 : 429,
    headers: {
      "content-type": "application/json",
      "ratelimit-limit": "100",
      "ratelimit-policy": "100;w=60",
      "ratelimit-remaining": String(remaining),
      "ratelimit-reset": String(resetSeconds),
      ...(data ? {} : { "retry-after": String(resetSeconds) }),
    },
  });
}

test("409 CONFLICT is not retried", async () => {
  const server = countingFetch(() => new Response("conflict", { status: 409 }));
  const response = await createRetryFetch(server.f, fast)(url, { method: "POST", body: "{}" });
  assert.equal(response.status, 409);
  assert.equal(server.calls(), 1);
});

test("a crawl goes on in the next window when another program has used up this one", async (t) => {
  const requests: { at: number; body: unknown }[] = [];
  const client = createAPIClient({
    fetch: (async (_url, init) => {
      const call = requests.push({ at: Date.now(), body: init?.body });
      // The one place left after the second page goes to the other program.
      if (call === 3) return windowAnswer(0, 33);
      return windowAnswer(call < 3 ? 3 - call : 99, call < 3 ? 34 : 60, { items: [{}], nextCursor: `v2.${call}` });
    }) as typeof fetch,
  });
  let pages = 0;
  await onMockedTime(t, async () => {
    for await (const _ of client.article.getArticlesPaginated({ type: "last", autoPaginate: true, maxPages: 4 })) pages++;
  });
  assert.equal(pages, 4);
  assert.equal(requests.length, 5);
  assert.equal(requests[3].body, requests[2].body);
  const wait = requests[3].at - requests[2].at;
  assert.ok(wait >= 33_000 && wait < 34_000, `the refused page was asked for again after ${wait} ms`);
});

test("requests refused at the same time are each sent again once and get their own answer", async (t) => {
  const bodies: string[] = [];
  const client = createAPIClient({
    maxBatchSize: 1,
    fetch: (async (_url, init) => {
      const body = String(init?.body);
      const call = bodies.push(body);
      // Slow enough for all five to be on their way before the first answer.
      await sleep(5000);
      if (call > 2 && call < 6) return windowAnswer(0, 30);
      return windowAnswer(call < 3 ? 2 - call : 99, call < 3 ? 30 : 60, { _id: JSON.parse(body)["0"].countryId });
    }) as typeof fetch,
  });
  const ids = ["a", "b", "c", "d", "e"];
  const countries = await onMockedTime(t, () =>
    Promise.all(ids.map((countryId) => client.country.getCountryById({ countryId })))
  );
  assert.deepEqual(countries.map((country) => country._id), ids);
  assert.deepEqual(bodies.slice(5).sort(), bodies.slice(2, 5).sort());
});

test("a call waits for the next window whatever maxDelayMs is, but no more than a minute in all", async (t) => {
  const resets = ["40", "20", "60"];
  const server = countingFetch((call) =>
    new Response("slow down", { status: 429, headers: { "ratelimit-reset": resets[call - 1] } })
  );
  const delays: number[] = [];
  const response = await onMockedTime(t, () =>
    createRetryFetch(server.f, { ...fast, maxDelayMs: 100, onRetry: (info) => delays.push(info.delayMs) })(
      url, { method: "POST", body: "{}" }
    )
  );
  assert.deepEqual(delays, [40_000, 20_000]);
  assert.equal(response.status, 429);
  assert.equal(server.calls(), 3);
});

test("a retry does not wait for an unread copy of the failed answer", async (t) => {
  const copies: Response[] = [];
  const server = countingFetch((call) => {
    if (call > 1) return new Response("ok");
    const failed = new Response("slow down", { status: 429, headers: { "retry-after": "33" } });
    copies.push(failed.clone());
    return failed;
  });
  const response = await onMockedTime(t, () => createRetryFetch(server.f, fast)(url, { method: "POST", body: "{}" }));
  assert.equal(response.status, 200);
});

test("a body without cancel(), such as node-fetch's, is read to its end instead, and the retry goes on", async () => {
  const bodies: PassThrough[] = [];
  const server = countingFetch((call) => {
    if (call > 1) return new Response("ok");
    bodies.push(new PassThrough());
    return Object.defineProperty(new Response("down", { status: 503 }), "body", { value: bodies[0] });
  });
  const response = await createRetryFetch(server.f, fast)(url, { method: "POST", body: "{}" });
  assert.equal(response.status, 200);
  // An unread body would keep its connection.
  assert.equal(bodies[0].readableFlowing, true);
});

test("a 429 that asks for more than a minute and a 503 for more than maxDelayMs are returned at once", async (t) => {
  for (const [status, seconds] of [[429, "61"], [503, "6"]] as const) {
    const server = countingFetch(() => new Response("no", { status, headers: { "retry-after": seconds } }));
    const response = await createRetryFetch(server.f, { ...fast, onRetry: () => assert.fail(`${status} was retried`) })(
      url, { method: "POST", body: "{}" }
    );
    assert.equal(response.status, status);
    assert.equal(server.calls(), 1);
  }
});

test("a 429 waits for Retry-After before the retry", async () => {
  const server = countingFetch((call) =>
    call === 1
      ? new Response("slow down", { status: 429, headers: { "retry-after": "0.1" } })
      : new Response("ok")
  );
  const delays: number[] = [];
  const begun = Date.now();
  const response = await createRetryFetch(server.f, { ...fast, onRetry: (info) => delays.push(info.delayMs) })(
    url, { method: "POST", body: "{}" }
  );
  assert.equal(response.status, 200);
  assert.deepEqual(delays, [100]);
  assert.ok(Date.now() - begun >= 95, "the retry came before Retry-After");
});

test("ratelimit-reset on a 503 is ignored, because the API sends it with every response", async () => {
  const server = countingFetch((call) =>
    call === 1
      ? new Response("down", { status: 503, headers: { "ratelimit-reset": "60" } })
      : new Response("ok")
  );
  const response = await createRetryFetch(server.f, fast)(url, { method: "POST", body: "{}" });
  assert.equal(response.status, 200);
  assert.equal(server.calls(), 2);
});

test("an abort during the retry wait rejects at once and an AbortError is not retried", async () => {
  for (const init of [{ status: 503 }, { status: 429, headers: { "retry-after": "33" } }]) {
    const controller = new AbortController();
    const server = countingFetch(() => new Response("down", init));
    const pending = createRetryFetch(server.f, { ...fast, initialDelayMs: 5000 })(
      url, { method: "POST", body: "{}", signal: controller.signal }
    );
    await sleep(10);
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" }, `during the wait after a ${init.status}`);
    assert.equal(server.calls(), 1);
  }

  const aborting = countingFetch(() => {
    throw new DOMException("aborted", "AbortError");
  });
  await assert.rejects(createRetryFetch(aborting.f, fast)(url, { method: "POST", body: "{}" }), { name: "AbortError" });
  assert.equal(aborting.calls(), 1);
});

test("a chunk answered with an HTML error page fails only its own calls, and chunks overlap", async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const client = createAPIClient({
    url: "https://api.example.test/trpc",
    retry: false,
    rateLimit: 60000,
    maxBatchSize: 1,
    fetch: (async (requestUrl) => {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      await sleep(30);
      inFlight--;
      if (String(requestUrl).includes("getPpMoneyValueByItem")) {
        return new Response("<html>502 Bad Gateway</html>", { status: 502, statusText: "Bad Gateway" });
      }
      return new Response(JSON.stringify([{ result: { data: 0.09 } }]), {
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch,
  });

  const [ok, failed] = await Promise.allSettled([
    client.gameStat.getPpMoneyValue(),
    client.gameStat.getPpMoneyValueByItem(),
  ]);
  assert.deepEqual(ok, { status: "fulfilled", value: 0.09 });
  assert.equal(failed.status, "rejected");
  assert.match(String((failed as PromiseRejectedResult).reason?.message), /HTTP 502 Bad Gateway/);
  assert.equal((failed as PromiseRejectedResult).reason?.data?.httpStatus, 502);
  assert.equal(maxInFlight, 2);
});

test("cursorEnd accepts a date string and rejects an invalid value", async () => {
  const requests: unknown[] = [];
  const client = createAPIClient({
    url: "https://api.example.test/trpc",
    retry: false,
    rateLimit: 60000,
    fetch: (async (_url, init) => {
      requests.push(JSON.parse(String(init?.body))["0"]);
      return new Response(JSON.stringify([{ result: { data: { items: [{ _id: "x" }], nextCursor: "2026-01-01T00:00:00Z|x" } } }]));
    }) as typeof fetch,
  });

  const fromString = client.article.getArticlesPaginated({
    type: "last", autoPaginate: true, cursorEnd: "2026-02-01" as unknown as Date,
  });
  for await (const _page of fromString) { /* consume */ }
  assert.equal(requests.length, 1, "a string cursorEnd should stop like a Date");

  const invalid = client.article.getArticlesPaginated({
    type: "last", autoPaginate: true, cursorEnd: "soon" as unknown as Date,
  });
  await assert.rejects(invalid.next(), RangeError);
});


const jsonHeaders = { "content-type": "application/json" };

test("a connection that drops in the middle of the body is retried", async () => {
  const server = countingFetch((call) => {
    if (call > 1) return new Response(JSON.stringify([{ result: { data: "again" } }]), { headers: jsonHeaders });
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('[{"res'));
      },
      pull(stream) {
        stream.error(new TypeError("terminated"));
      },
    });
    return new Response(body, { headers: jsonHeaders });
  });
  const client = createAPIClient({ url: "https://api.example.test/trpc", rateLimit: 60000, retry: fast, fetch: server.f });

  assert.equal(await client.user.getUserLite({ userId: "a" }), "again");
  assert.equal(server.calls(), 2);
});

test("with retries on, a tRPC error still carries the response fetch returned", async () => {
  const notFound = { message: "User not found", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } };
  // As an array, as a batch is answered, and as a single item.
  for (const body of [[{ error: notFound }], { error: notFound }]) {
    const sent: Response[] = [];
    const client = createAPIClient({
      url: "https://api.example.test/trpc",
      rateLimit: 60000,
      retry: fast,
      fetch: (async () => {
        const response = new Response(JSON.stringify(body), { status: 404, headers: jsonHeaders });
        sent.push(response);
        return response;
      }) as typeof fetch,
    });

    await assert.rejects(client.user.getUserLite({ userId: "a" }), (error: any) => {
      assert.equal(error.message, "User not found");
      assert.deepEqual(error.data, notFound.data);
      assert.equal(error.meta.response, sent[0]);
      return true;
    });
    assert.equal(sent.length, 1);
  }
});

test("an abort while the body is read is not retried", async () => {
  const controller = new AbortController();
  let calls = 0;
  const f = (async (_url, init) => {
    calls++;
    // Like a real fetch: the body errors when the request is aborted.
    return new Response(new ReadableStream<Uint8Array>({
      start(stream) {
        init?.signal?.addEventListener("abort", () => stream.error(init.signal!.reason));
      },
    }));
  }) as typeof fetch;

  const pending = createRetryFetch(f, fast)(url, { method: "POST", body: "{}", signal: controller.signal });
  await sleep(10);
  controller.abort();

  await assert.rejects(pending, { name: "AbortError" });
  // Longer than the retry delay.
  await sleep(20);
  assert.equal(calls, 1);
});

test("a JSON error that is not a tRPC answer keeps its status, headers and message", async () => {
  const message = "Rate limit exceeded. anonymous limit is 100 requests per minute.";
  const items = [
    { message }, { error: { message } }, { error: { message, code: "LIMITED" } }, { error: { message, code: 429 } },
    { error: message }, { result: false, message }, message,
    { result: { retryAfter: 60 }, message }, { error: { message, code: 429, data: {} } },
  ];
  for (const body of [...items, ...items.map((item) => [item])]) {
    const client = createAPIClient({
      url: "https://api.example.test/trpc",
      rateLimit: 60000,
      retry: false,
      fetch: (async () =>
        new Response(JSON.stringify(body), {
          status: 429,
          statusText: "Too Many Requests",
          headers: { ...jsonHeaders, "retry-after": "60" },
        })) as typeof fetch,
    });

    await assert.rejects(client.user.getUserLite({ userId: "a" }), (error: any) => {
      assert.equal(error.data?.httpStatus, 429, `${JSON.stringify(body)}: ${error.message}`);
      assert.equal(error.data.code, "TOO_MANY_REQUESTS");
      assert.equal(error.message, `HTTP 429 Too Many Requests for user.getUserLite: ${message}`);
      assert.equal(error.meta.response.headers.get("retry-after"), "60");
      return true;
    });
  }
});

test("an answer that is not a tRPC answer stays readable on the error", async () => {
  // Plain text and an empty array: neither is a tRPC answer, and neither has a message to add.
  for (const body of ["slow down", "[]"]) {
    const sent = new Response(body, { status: 429, headers: { "retry-after": "60" } });
    const client = createAPIClient({
      url: "https://api.example.test/trpc",
      rateLimit: 60000,
      retry: false,
      fetch: (async () => sent) as typeof fetch,
    });

    await assert.rejects(client.user.getUserLite({ userId: "a" }), (error: any) => {
      assert.equal(error.data?.httpStatus, 429, error.message);
      assert.equal(error.message, "HTTP 429 for user.getUserLite");
      assert.equal(error.meta.response, sent);
      assert.equal(error.meta.response.headers.get("retry-after"), "60");
      return true;
    });
  }
});

test("a response whose body was already read is passed on without a retry", async () => {
  const read = new Response("ok");
  await read.text();
  const server = countingFetch(() => read);

  assert.equal(await createRetryFetch(server.f, fast)(url, { method: "POST", body: "{}" }), read);
  assert.equal(server.calls(), 1);
});

test("a Retry-After given as an HTTP date is honoured", async (t) => {
  const server = countingFetch((call) =>
    call === 1
      ? new Response("slow down", { status: 429, headers: { "retry-after": new Date(Date.now() + 40_000).toUTCString() } })
      : new Response("ok")
  );
  const delays: number[] = [];
  const response = await onMockedTime(t, () =>
    createRetryFetch(server.f, { ...fast, onRetry: (info) => delays.push(info.delayMs) })(url, { method: "POST", body: "{}" })
  );
  assert.equal(response.status, 200);
  assert.deepEqual(delays, [40_000]);
});

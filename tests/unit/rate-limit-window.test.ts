import assert from "node:assert/strict";
import { test } from "node:test";
import { createRateLimitedFetch } from "../../src/trpc-client";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rate limit headers. A limit of 100 means 600 ms apart while no window is known. */
const headers = (remaining: number, resetSeconds: number, limit = 100) => ({
  "ratelimit-limit": String(limit),
  "ratelimit-policy": `${limit};w=60`,
  "ratelimit-remaining": String(remaining),
  "ratelimit-reset": String(resetSeconds),
});

/** A limiter at 100 requests per minute whose answer to request number `call` carries `answer(call)`. */
function limiter(answer: (call: number) => Record<string, string> | undefined, followServer = true) {
  const starts: number[] = [];
  const limited = createRateLimitedFetch((async () => {
    const call = starts.push(performance.now());
    return new Response("ok", { headers: answer(call) });
  }) as typeof fetch, 100, followServer);
  const send = (count: number) =>
    Promise.all(Array.from({ length: count }, () => limited("https://api.example.test/trpc/a")));
  /** Milliseconds from the start of request `from` to the start of request `to`, counted from 0. */
  const between = (from: number, to: number) => starts[to] - starts[from];
  return { send, between };
}

test("with most of the window left, requests start 50 ms apart", async () => {
  const { send, between } = limiter(() => headers(99, 60));
  // The second start is set 600 ms ahead before the first answer is in, and has to move up.
  await send(6);

  assert.ok(between(0, 5) < 600, `six requests started over ${between(0, 5)} ms`);
  for (let i = 1; i < 6; i++) {
    assert.ok(between(i - 1, i) >= 45, `requests ${i - 1} and ${i} are only ${between(i - 1, i)} ms apart`);
  }
});

test("with half of the window or less left, what is left is spread over the rest of it", async () => {
  const { send, between } = limiter(() => headers(10, 1));
  await send(7);

  // 10 left for 1 s: 100 ms apart. A count that did not drop with each start would squeeze these together.
  assert.ok(between(0, 6) >= 540 && between(0, 6) < 900, `seven requests started over ${between(0, 6)} ms`);
});

test("with a few requests left for a long time, a request waits at most twice the usual spacing", async () => {
  // 600 a minute is 100 ms apart. Spread evenly, 3 requests in 60 s would be 20 s apart.
  const { send, between } = limiter(() => headers(3, 60, 600));
  await send(2);

  assert.ok(between(0, 1) >= 190 && between(0, 1) < 600, `second request started after ${between(0, 1)} ms`);
});

test("after the last request of a window the next one waits for the window to end", async () => {
  const warnings: string[] = [];
  const onWarning = (warning: Error) => warnings.push(warning.name);
  process.on("warning", onWarning);
  // 600 a minute is 100 ms apart, so the long wait below can only be the window's.
  const { send, between } = limiter((call) => (call === 1 ? headers(1, 0.8, 600) : undefined));
  await send(1);
  // Long enough that the one request left can go at once.
  await sleep(300);
  await send(2);
  process.off("warning", onWarning);

  assert.ok(between(0, 1) < 700, `the last request of the window started after ${between(0, 1)} ms`);
  assert.ok(between(0, 2) >= 760 && between(0, 2) < 1400, `the request after it started after ${between(0, 2)} ms`);
  // An infinite wait would get here too, but as a 1 ms loop with a warning on every turn.
  assert.deepEqual(warnings, []);
});

test("requests on their way when the first answer arrives count against the window", async () => {
  const starts: number[] = [];
  const limited = createRateLimitedFetch((async () => {
    const call = starts.push(performance.now());
    // The first answer is in after a few more starts, the later ones when the window is nearly over.
    await sleep(call === 1 ? 55 : 700);
    return new Response("ok", {
      headers: {
        "ratelimit-limit": "10",
        "ratelimit-policy": "10;w=1",
        "ratelimit-remaining": String(Math.max(0, 10 - call)),
        "ratelimit-reset": "1",
      },
    });
  }) as typeof fetch, 6000, true);
  const controller = new AbortController();
  const sent = Array.from({ length: 14 }, () => limited("https://api.example.test/trpc/a", { signal: controller.signal }));
  const settled = Promise.allSettled(sent);

  await sleep(1000);
  const inWindow = starts.filter((start) => start - starts[0] < 1000).length;
  assert.ok(inWindow > 1 && inWindow <= 10, `${inWindow} requests started in a window of 10`);
  controller.abort();
  await settled;
});

test("an older answer does not bring the fast spacing back or move the end of the window", async () => {
  // Every answer after the first is older than it: more requests left and more time left.
  const { send, between } = limiter((call) => (call === 1 ? headers(10, 1) : headers(99, 5)));
  await send(5);

  assert.ok(between(0, 4) >= 360 && between(0, 4) < 900, `five requests started over ${between(0, 4)} ms`);
});

test("an explicit rate limit keeps its spacing whatever the window headers say", async () => {
  const { send, between } = limiter(() => headers(99, 60), false);
  await send(2);

  assert.ok(between(0, 1) >= 560, `second request started after ${between(0, 1)} ms`);
});

test("answers without rate limit headers keep the spacing of the limit", async () => {
  const { send, between } = limiter(() => undefined);
  await send(2);

  assert.ok(between(0, 1) >= 560, `second request started after ${between(0, 1)} ms`);
});

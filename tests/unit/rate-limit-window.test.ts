import assert from "node:assert/strict";
import { test } from "node:test";
import { createRateLimitedFetch } from "../../src/trpc-client";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Rate limit headers. A limit of 100 means 600 ms apart while no window is known. */
const headers = (remaining: number, resetSeconds: number, limit = 100, windowSeconds = 60) => ({
  "ratelimit-limit": String(limit),
  "ratelimit-policy": `${limit};w=${windowSeconds}`,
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

type Answer = { after?: number; status?: number; headers?: Record<string, string> };

/** Sends `count` requests; number `call` is answered with `answers[call]`, the later ones with the last answer. */
async function scripted(count: number, answers: Answer[]) {
  const starts: number[] = [];
  const limited = createRateLimitedFetch((async () => {
    const answer = answers[Math.min(starts.push(performance.now()), answers.length) - 1];
    if (answer.after) await sleep(answer.after);
    return new Response("ok", { status: answer.status ?? 200, headers: answer.headers });
  }) as typeof fetch, 6000, true);
  await Promise.all(Array.from({ length: count }, () => limited("https://api.example.test/trpc/a")));
  /** Milliseconds from the first start to the start of request `call`, counted from 1. */
  return (call: number) => starts[call - 1] - starts[0];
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

test("an answer's count does not include the requests that started after it", async () => {
  // Another client takes one of the 3 that are left. The answer to the second request says 1 left,
  // but the third is already on its way, so the fourth has to wait for the next window.
  const startOf = await scripted(4, [
    { headers: headers(3, 1, 10, 1) },
    { after: 250, headers: headers(1, 1, 10, 1) },
    {},
  ]);

  assert.ok(startOf(3) < 700, `third request started after ${startOf(3)} ms`);
  assert.ok(startOf(4) >= 900, `fourth request started after ${startOf(4)} ms`);
});

test("an exhausted answer without a reset time holds until the known window ends", async () => {
  const known = { headers: headers(9, 1, 10, 1) };
  for (const startOf of await Promise.all([
    scripted(3, [known, { status: 429 }, {}]),
    scripted(3, [known, { headers: { "ratelimit-remaining": "0" } }, {}]),
  ])) {
    assert.ok(startOf(2) < 500, `second request started after ${startOf(2)} ms`);
    assert.ok(startOf(3) >= 900, `third request started after ${startOf(3)} ms`);
  }
});

test("a late answer from a window that is over does not hold back the next one", async () => {
  // The first window ends after 200 ms. The second request belongs to it, but is answered at 450 ms.
  const startOf = await scripted(15, [
    { headers: headers(39, 0.2, 40, 2) },
    { after: 400, headers: headers(1, 2, 40, 2) },
    { headers: headers(39, 2, 40, 2) },
  ]);

  assert.ok(startOf(15) < 1500, `fifteenth request started after ${startOf(15)} ms`);
});

test("late answers do not hold requests longer than the window they belong to", async () => {
  // The window ends after 1 s with nothing left. The answer that says so comes just before the end,
  // a 429 of the same window comes 300 ms after it. Both still name the time that was left back then.
  const startOf = await scripted(12, [
    { headers: headers(2, 1, 10, 1) },
    { after: 750, headers: headers(0, 0.8, 10, 1) },
    { after: 900, status: 429, headers: headers(0, 0.6, 10, 1) },
    { headers: headers(39, 2, 40, 2) },
  ]);

  assert.ok(startOf(4) >= 900 && startOf(4) < 1400, `fourth request started after ${startOf(4)} ms`);
  assert.ok(startOf(12) < 1750, `twelfth request started after ${startOf(12)} ms`);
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

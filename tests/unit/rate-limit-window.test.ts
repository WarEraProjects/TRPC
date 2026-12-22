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

/**
 * One client and a server with a fixed window of a minute, on a fake clock, so minutes pass at once.
 * `arrivals` are the moments requests are made and how many. `delays` gives the milliseconds until
 * request number `call` reaches the server, which counts it then, and from there to its answer.
 */
async function simulate(
  limit: number,
  delays: (call: number) => [there: number, back: number],
  arrivals: [at: number, count: number][]
) {
  type Timer = { at: number; run: () => void };
  const real = { now: performance.now, setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const timers = new Set<Timer>();
  let now = 0;
  const later = (run: () => void, ms = 0) => {
    // As in Node: whole milliseconds, at least one.
    const timer = { at: now + Math.max(1, Math.trunc(ms)), run };
    timers.add(timer);
    return timer;
  };
  const pass = (ms: number) => new Promise<void>((resolve) => later(resolve, ms));
  performance.now = () => now;
  globalThis.setTimeout = later as unknown as typeof setTimeout;
  globalThis.clearTimeout = ((timer: Timer) => timers.delete(timer)) as unknown as typeof clearTimeout;
  try {
    let windowStart = -Infinity;
    let used = 0;
    let refused = 0;
    let answered = 0;
    let calls = 0;
    const limited = createRateLimitedFetch((async () => {
      const [there, back] = delays(++calls);
      await pass(there);
      if (now >= windowStart + 60_000) [windowStart, used] = [now, 0];
      used++;
      if (used > limit) refused++;
      const answer = new Response("ok", {
        status: used > limit ? 429 : 200,
        headers: headers(Math.max(0, limit - used), Math.ceil((windowStart + 60_000 - now) / 1000), limit),
      });
      await pass(back);
      return answer;
    }) as typeof fetch, limit, true);
    for (const [at, count] of arrivals) {
      later(() => {
        for (let i = 0; i < count; i++) void limited("https://api.example.test/trpc/a").then(() => answered++);
      }, at);
    }
    while (timers.size > 0) {
      const next = [...timers].reduce((first, timer) => (timer.at < first.at ? timer : first));
      timers.delete(next);
      now = next.at;
      next.run();
      // The promises that depend on this timer settle before the next one fires.
      for (let i = 0; i < 20; i++) await Promise.resolve();
    }
    return { answered, refused, seconds: now / 1000 };
  } finally {
    performance.now = real.now;
    globalThis.setTimeout = real.setTimeout;
    globalThis.clearTimeout = real.clearTimeout;
  }
}

test("one client never exceeds the window and loses no request, however slow the answers are", async () => {
  const patterns: [at: number, count: number][][] = [
    [[1, 300]],
    // Bursts around the end of the window that the first request opens.
    [[1, 1], [60_100, 250]],
    [[1, 40], [59_000, 250]],
  ];
  let seed = 1;
  const between = (low: number, high: number) => {
    seed = (seed * 16807) % 2147483647;
    return low + (seed / 2147483647) * (high - low);
  };
  const answers: [name: string, delays: () => [number, number]][] = [
    ...[20, 1500, 5000, 15_000].map((ms): [string, () => [number, number]] => [`${ms} ms`, () => [ms / 10, (9 * ms) / 10]]),
    ...[300, 2000, 8000].map((ms): [string, () => [number, number]] => [`up to ${ms} ms`, () => [between(20, 100), between(30, ms)]]),
  ];
  for (const [time, delays] of answers) {
    for (const arrivals of patterns) {
      const { answered, refused } = await simulate(100, delays, arrivals);
      const name = `answers after ${time}, requests at ${JSON.stringify(arrivals)}`;
      assert.equal(answered, arrivals.reduce((sum, [, count]) => sum + count, 0), name);
      assert.equal(refused, 0, name);
    }
  }
  // Two seconds instead of 24 with even spacing.
  assert.ok((await simulate(100, () => [10, 10], [[1, 40]])).seconds < 3);
  // A quick answer from the next window, while the slow first one still puts the end of this one too late.
  const quickSecond = await simulate(500, (call) => (call === 2 ? [10, 90] : [1500, 13_500]), [[1, 1], [61_551, 501]]);
  assert.equal(quickSecond.refused, 0);
  // One request is overtaken by fifty. The miscount ends with the answers under way, not with the window.
  const late = (call: number): [number, number] => (call === 1 ? [50, 9950] : call === 2 ? [4000, 10_000] : [50, 13_950]);
  const overtaken = await simulate(100, late, [[1, 1], [10_100, 99]]);
  assert.ok(overtaken.seconds < 85, `overtaken requests took ${overtaken.seconds} s`);
});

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
  const { send, between } = limiter(() => headers(10, 2));
  await send(7);

  // 10 left and 1 s until the window may end, the reset being rounded up: 100 ms apart. A count that did not drop with each start would squeeze these together.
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
    { headers: headers(3, 2, 10, 1) },
    { after: 250, headers: headers(1, 2, 10, 1) },
    { after: 300 },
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
    { after: 400, headers: headers(1, 0.2, 40, 2) },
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

test("the wait for the next window follows an answer that ends it earlier", async () => {
  // Nothing is left. The first answer that says so puts the end of the window at 2 s, the next one at 1.2 s.
  const startOf = await scripted(4, [
    { headers: headers(2, 2, 10, 1) },
    { after: 300, headers: headers(0, 1.9, 10, 1) },
    { after: 200, status: 429, headers: headers(0, 0.6, 10, 1) },
    {},
  ]);

  assert.ok(startOf(4) >= 1000 && startOf(4) < 1700, `fourth request started after ${startOf(4)} ms`);
});

test("an older answer does not bring the fast spacing back", async () => {
  // Another client has used most of the window when the third request arrives. The second one was
  // counted before that, but its answer comes later.
  const startOf = await scripted(6, [
    { headers: headers(500, 60, 600) },
    { after: 300, headers: headers(499, 60, 600) },
    { headers: headers(100, 60, 600) },
  ]);

  assert.ok(startOf(3) < 300, `third request started after ${startOf(3)} ms`);
  assert.ok(startOf(6) >= 600, `sixth request started after ${startOf(6)} ms`);
});

test("a request that arrives out of order does not stop the queue for the rest of the window", async () => {
  // The second request is overtaken by the third and fourth, so its number already includes them.
  const startOf = await scripted(6, [
    { headers: headers(5, 60, 600) },
    { after: 500, headers: headers(2, 60, 600) },
    { headers: headers(4, 60, 600) },
    { headers: headers(3, 60, 600) },
    {},
  ]);

  assert.ok(startOf(6) < 3000, `sixth request started after ${startOf(6)} ms`);
});

/** A limiter whose requests are answered by hand, or fail when their signal aborts. */
function byHand() {
  const answers: ((response: Response) => void)[] = [];
  const limited = createRateLimitedFetch(((_url: unknown, init?: RequestInit) =>
    new Promise<Response>((resolve, reject) => {
      answers.push(resolve);
      init?.signal?.addEventListener("abort", () => reject(init.signal?.reason), { once: true });
    })) as typeof fetch, 6000, true);
  return {
    send: (signal?: AbortSignal) => limited("https://api.example.test/trpc/a", { signal }),
    answer: (call: number, remaining: number) =>
      answers[call - 1](new Response("ok", { headers: headers(remaining, 2, 10, 1) })),
    started: () => answers.length,
  };
}

test("answers that come in at the same moment are all counted before the next request starts", async () => {
  const { send, answer, started } = byHand();
  const first = send();
  await sleep(10);
  answer(1, 2);
  await first;
  const fourth = new AbortController();
  const sent = Promise.allSettled([send(), send(), send(fourth.signal)]);
  // The second and third start 200 ms apart and take what is left. The fourth waits for the next window.
  await sleep(750);
  assert.equal(started(), 3);
  answer(2, 1);
  answer(3, 0);
  await sleep(50);
  assert.equal(started(), 3, "a fourth request started with nothing left");
  fourth.abort();
  await sent;
});

test("a request that fails does not give its place in the window back", async () => {
  const { send, answer, started } = byHand();
  const first = send();
  await sleep(10);
  answer(1, 2);
  await first;
  const third = new AbortController();
  const fourth = new AbortController();
  const sent = Promise.allSettled([send(), send(third.signal), send(fourth.signal)]);
  await sleep(750);
  assert.equal(started(), 3);
  // The server has counted the third request when its caller gives it up. The answer to the second
  // one is from before that, so its 1 left is taken already.
  third.abort();
  answer(2, 1);
  await sleep(50);
  assert.equal(started(), 3, "a fourth request started with nothing left");
  fourth.abort();
  await sent;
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

import assert from "node:assert/strict";
import { test } from "node:test";
import { createAPIClient, isAPIError, type APIClientOptions, type APIError } from "../../src/index";

/** The value one call rejects with. */
function rejection(options: APIClientOptions, signal?: AbortSignal): Promise<unknown> {
  const client = createAPIClient({ url: "https://api.example.test/trpc", retry: false, rateLimit: 60000, ...options });
  return client.user.getUserLite({ userId: "a" }, { signal }).then(
    () => assert.fail("the call resolved"),
    (error: unknown) => error
  );
}

// Like a real fetch: it rejects with the signal's reason when the request is aborted.
const hanging = ((_url: RequestInfo | URL, init?: RequestInit) =>
  new Promise<Response>((_resolve, reject) => {
    init?.signal?.addEventListener("abort", () => reject(init.signal!.reason));
  })) as typeof fetch;

test("an error the server answered is an API error with the tRPC code and HTTP status", async () => {
  const notFound = { message: "User not found", code: -32004, data: { code: "NOT_FOUND", httpStatus: 404 } };
  const error = await rejection({
    fetch: (async () =>
      new Response(JSON.stringify([{ error: notFound }]), {
        status: 404,
        headers: { "content-type": "application/json" },
      })) as typeof fetch,
  });

  assert.ok(isAPIError(error));
  // The typed reads also check what the guard narrows to.
  const code: string | undefined = error.data?.code;
  const status: number | undefined = error.data?.httpStatus;
  const response: Response | undefined = error.meta?.response;
  assert.equal(code, "NOT_FOUND");
  assert.equal(status, 404);
  assert.equal(response?.status, 404);
});

test("a timeout, an abort and a network failure have no data, and cause tells them apart", async () => {
  const timedOut = await rejection({ fetch: hanging, timeoutMs: 20 });

  const controller = new AbortController();
  setTimeout(() => controller.abort(), 20);
  const aborted = await rejection({ fetch: hanging }, controller.signal);

  const failure = new TypeError("fetch failed");
  const offline = await rejection({
    fetch: (async () => {
      throw failure;
    }) as typeof fetch,
  });

  for (const error of [timedOut, aborted, offline]) {
    assert.ok(isAPIError(error));
    assert.equal(error.data, undefined);
  }
  assert.equal(((timedOut as APIError).cause as Error).name, "TimeoutError");
  assert.equal(((aborted as APIError).cause as Error).name, "AbortError");
  assert.equal((offline as APIError).cause, failure);

  // A reason the caller gave to abort() is handed over as it is.
  const stopped = new AbortController();
  stopped.abort("stop");
  assert.equal(((await rejection({ fetch: hanging }, stopped.signal)) as APIError).cause, "stop");
});

test("other values are not API errors", () => {
  const lookAlike = Object.assign(new Error("User not found"), {
    name: "TRPCClientError",
    data: { code: "NOT_FOUND", httpStatus: 404 },
  });
  for (const value of [new Error("boom"), undefined, null, lookAlike]) {
    assert.equal(isAPIError(value), false);
  }
});

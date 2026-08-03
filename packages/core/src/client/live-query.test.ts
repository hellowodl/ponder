import { expect, test, vi } from "vitest";
import { createLiveQueryState, refreshLiveQuery } from "./live-query.js";

const artifact = async (result: unknown) => ({
  hash: JSON.stringify(result),
  serialized: JSON.stringify(result),
});

test("shares an in-flight refresh", async () => {
  const deferred = Promise.withResolvers<unknown>();
  const execute = vi.fn(() => deferred.promise);
  const state = createLiveQueryState({
    queryString: "query",
    query: "query",
    referencedTables: new Set(["account"]),
  });
  state.subscribers = 100;

  const refreshes = Array.from({ length: 100 }, () =>
    refreshLiveQuery(state, false, execute, artifact, () => {}),
  );
  deferred.resolve({ rows: [1] });
  await Promise.all(refreshes);

  expect(execute).toHaveBeenCalledTimes(1);
  expect(state.artifact?.serialized).toBe('{"rows":[1]}');
});

test("runs at most one dirty refresh for an invalidation burst", async () => {
  const first = Promise.withResolvers<unknown>();
  const execute = vi
    .fn<() => Promise<unknown>>()
    .mockImplementationOnce(() => first.promise)
    .mockResolvedValueOnce({ rows: [2] });
  const state = createLiveQueryState({
    queryString: "query",
    query: "query",
    referencedTables: new Set(["account"]),
  });
  state.subscribers = 10;

  const refresh = refreshLiveQuery(state, true, execute, artifact, () => {});
  for (let index = 0; index < 100; index++) {
    refreshLiveQuery(state, true, execute, artifact, () => {});
  }
  first.resolve({ rows: [1] });
  await refresh;

  expect(execute).toHaveBeenCalledTimes(2);
  expect(state.version).toBe(2);
  expect(state.artifact?.serialized).toBe('{"rows":[2]}');
});

test("cleans up idle queries after refresh errors", async () => {
  const onIdle = vi.fn();
  const state = createLiveQueryState({
    queryString: "query",
    query: "query",
    referencedTables: new Set(["account"]),
  });

  await refreshLiveQuery(
    state,
    false,
    async () => {
      throw new Error("query failed");
    },
    artifact,
    onIdle,
  );

  expect(state.error?.message).toBe("query failed");
  expect(onIdle).toHaveBeenCalledOnce();
});

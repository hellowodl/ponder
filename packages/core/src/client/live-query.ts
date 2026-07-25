import type { PromiseWithResolvers } from "@/utils/promiseWithResolvers.js";
import { promiseWithResolvers } from "@/utils/promiseWithResolvers.js";

export type LiveQueryState<TQuery> = {
  queryString: string;
  query: TQuery;
  referencedTables: Set<string>;
  subscribers: number;
  artifact?: { hash: string; serialized: string };
  error?: Error;
  version: number;
  resolver: PromiseWithResolvers<void>;
  refresh?: Promise<void>;
  dirty: boolean;
};

export const createLiveQueryState = <TQuery>(args: {
  queryString: string;
  query: TQuery;
  referencedTables: Set<string>;
}): LiveQueryState<TQuery> => ({
  ...args,
  subscribers: 0,
  version: 0,
  resolver: promiseWithResolvers<void>(),
  dirty: false,
});

export const refreshLiveQuery = <TQuery>(
  state: LiveQueryState<TQuery>,
  invalidated: boolean,
  execute: (query: TQuery) => Promise<unknown>,
  createArtifact: (
    result: unknown,
  ) => Promise<{ hash: string; serialized: string }>,
  onIdle: () => void,
) => {
  if (state.refresh !== undefined) {
    if (invalidated) state.dirty = true;
    return state.refresh;
  }

  state.refresh = (async () => {
    do {
      state.dirty = false;
      try {
        state.artifact = await createArtifact(await execute(state.query));
        state.error = undefined;
      } catch (error) {
        state.error = error as Error;
      }
      state.version++;
      state.resolver.resolve();
      state.resolver = promiseWithResolvers<void>();
    } while (state.dirty && state.subscribers > 0);
  })().finally(() => {
    state.refresh = undefined;
    if (state.subscribers === 0) onIdle();
  });

  return state.refresh;
};

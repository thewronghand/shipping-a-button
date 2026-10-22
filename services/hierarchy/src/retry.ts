import { setTimeout as delay } from "node:timers/promises";

export interface StoreRetry {
  signal?: AbortSignal;
  heartbeat?: () => Promise<void>;
  wait?: (ms: number, signal?: AbortSignal) => Promise<void>;
}

export async function retryStore<T>(operation: () => Promise<T>, label: string, options: StoreRetry = {}): Promise<T> {
  let backoff = 250;
  for (;;) {
    options.signal?.throwIfAborted();
    await options.heartbeat?.();
    try { return await operation(); }
    catch (error: unknown) {
      options.signal?.throwIfAborted();
      console.warn(`${label}: retrying in ${backoff}ms`, error);
      await (options.wait ?? ((ms, signal) => delay(ms, undefined, { signal })))(backoff, options.signal);
      backoff = Math.min(backoff * 2, 5_000);
    }
  }
}

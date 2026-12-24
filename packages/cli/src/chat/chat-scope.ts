import { AsyncLocalStorage } from "node:async_hooks";

/** What a chat uses of `AsyncLocalStorage`: a value for a callback and everything it starts. */
export interface ChatScope<T> {
  run<R>(value: T, callback: () => R): R;
  getStore(): T | undefined;
}

// Node switches a store on at its first `run` and never off again, and Node 22 visits every store that is on for every
// promise. So the chats of a process share this one store, and each of their scopes is a key in it.
const shared = new AsyncLocalStorage<ReadonlyMap<object, unknown>>();

/** A scope of one chat. It ends with the chat: nothing of it stays switched on in the process. */
export function createChatScope<T>(): ChatScope<T> {
  const scope: ChatScope<T> = {
    run: (value, callback) =>
      shared.run(new Map<object, unknown>(shared.getStore() ?? []).set(scope, value), callback),
    getStore: () => shared.getStore()?.get(scope) as T | undefined,
  };
  return scope;
}

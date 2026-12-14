import type { SocietyEvent } from "./events.js";
import type { SocietyScheduler, SocietySchedulerSnapshot } from "./types.js";

export interface SocietySchedulerFastPersistenceHooks {
  readonly liveSnapshot: () => SocietySchedulerSnapshot;
  readonly getEventBySeq: (seq: number) => SocietyEvent | undefined;
}

const hooksByScheduler = new WeakMap<SocietyScheduler, SocietySchedulerFastPersistenceHooks>();

export function registerSocietySchedulerFastPersistenceHooks(
  scheduler: SocietyScheduler,
  hooks: SocietySchedulerFastPersistenceHooks
): void {
  hooksByScheduler.set(scheduler, hooks);
}

export function getSocietySchedulerFastPersistenceHooks(
  scheduler: SocietyScheduler
): SocietySchedulerFastPersistenceHooks | undefined {
  return hooksByScheduler.get(scheduler);
}

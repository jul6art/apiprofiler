import type { AppInfo, RecorderOptions } from '../src/index.ts';
import { MemoryStorage, Recorder } from '../src/index.ts';

export const APP: AppInfo = {
  name: 'test-app',
  pid: 1,
  runtime: { name: 'node', version: 'v24.0.0' },
};

/** A recorder on a memory storage and a hand-driven clock. */
export function createTestRecorder(options: Partial<RecorderOptions> = {}): {
  recorder: Recorder;
  storage: MemoryStorage;
  clock: { now: number };
  errors: unknown[];
} {
  const storage = new MemoryStorage();
  const clock = { now: 1000 };
  const errors: unknown[] = [];
  const recorder = new Recorder({
    storage,
    app: APP,
    now: () => clock.now,
    timeOrigin: Date.UTC(2026, 11, 8, 10, 0, 0),
    onError: (error) => errors.push(error),
    ...options,
  });
  return { recorder, storage, clock, errors };
}

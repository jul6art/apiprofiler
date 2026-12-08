import type { Runtime } from './runtime.ts';

const INTERVAL_MS = 20;

/**
 * Measures how late a short timer fires: the delay is time the event loop could not run. Each
 * delay goes to the profiles open at the time, with the spans that were running then.
 */
export function watchEventLoop(runtime: Runtime): () => void {
  let expected = performance.now() + INTERVAL_MS;
  const timer = setInterval(() => {
    const now = performance.now();
    const delay = now - expected;
    expected = now + INTERVAL_MS;
    if (delay < 1) return;
    try {
      const recorder = runtime.recorder;
      const blockStart = recorder.now() - delay;
      for (const profile of recorder.active) {
        if (!profile.isOpen) continue;
        profile.addEventLoopDelay({
          start: Math.max(blockStart, profile.startTime),
          durationMs: delay,
          openSpans: runtime.spans?.openSpans(profile) ?? [],
        });
      }
    } catch (error) {
      runtime.reportError(error);
    }
  }, INTERVAL_MS);
  timer.unref();
  return () => clearInterval(timer);
}

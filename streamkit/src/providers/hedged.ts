// hedged.ts - "First success wins" over an ordered list of candidates.
//
// Candidates are not tried strictly one after another: a slow or hanging one
// would hold playback for its full timeout before the next was even asked.
// Instead each candidate gets `hedgeDelayMs` of head start, then the next one
// starts in parallel; one that fails (rejects or yields null) hands over
// immediately. A fast first candidate behaves exactly like a sequential walk.

export interface HedgedOptions {
  hedgeDelayMs: number;
  onError?: (err: unknown, index: number) => void;
  signal?: AbortSignal;
}

export function resolveHedged<I, R>(
  items: readonly I[],
  run: (item: I, index: number, signal?: AbortSignal) => Promise<R | null>,
  { hedgeDelayMs, onError, signal }: HedgedOptions
): Promise<R | null> {
  return new Promise(done => {
    let next = 0;
    let pending = 0;
    let finished = false;
    let hedgeTimer: ReturnType<typeof setTimeout> | undefined;
    const controllers = new Set<AbortController>();

    const onCallerAbort = () => finish(null);

    const finish = (result: R | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(hedgeTimer);
      signal?.removeEventListener('abort', onCallerAbort);
      for (const ctl of controllers) ctl.abort();
      controllers.clear();
      done(result);
    };

    const launch = () => {
      if (finished || next >= items.length) return;
      const index = next++;
      pending++;
      const ctl = new AbortController();
      controllers.add(ctl);
      clearTimeout(hedgeTimer);
      if (next < items.length) hedgeTimer = setTimeout(launch, hedgeDelayMs);
      // run() may throw synchronously; wrap so it counts as a failed candidate.
      (async () => run(items[index], index, ctl.signal))()
        .then(result => {
          if (result !== null && result !== undefined) {
            controllers.delete(ctl);
            finish(result);
          }
        })
        .catch(err => {
          if (finished || ctl.signal.aborted || signal?.aborted) return;
          try { onError?.(err, index); } catch { /* callback must not break hedging */ }
        })
        .finally(() => {
          controllers.delete(ctl);
          pending--;
          if (finished) return;
          if (next < items.length) launch();
          else if (pending === 0) finish(null);
        });
    };

    if (items.length === 0 || signal?.aborted) {
      finish(null);
      return;
    }
    signal?.addEventListener('abort', onCallerAbort, { once: true });
    launch();
  });
}

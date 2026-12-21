import { useEffect, useRef } from 'react';

// Only for idempotent reads. An interval of zero means refresh on reactivation
// only. Never use this loop to retry a submission or a connection command.
export const backgroundPolling = import.meta.env.VITE_XIREADER_BACKGROUND_POLLING === '1';

export function usePanelPoll(active, read, interval, immediate = false) {
  const previouslyActive = useRef(active);
  useEffect(() => {
    const resumed = !previouslyActive.current && active;
    previouslyActive.current = active;
    if (!active || !read) return;
    let timer, flight, stopped = false;
    const started = performance.now();
    const visible = () => backgroundPolling || document.visibilityState !== 'hidden';
    const tick = async () => {
      if (stopped || flight || !visible()) return;
      clearTimeout(timer);
      const controller = new AbortController();
      flight = controller;
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]);
      let retry = false;
      try {
        await read(signal);
      } catch {
        retry = true;
      } finally {
        if (flight === controller) {
          flight = null;
          const delay = interval === 150 && performance.now() - started > 5000 ? 600 : interval;
          if (!stopped && visible() && (delay || retry)) {
            timer = setTimeout(tick, retry ? 3000 : delay);
          }
        }
      }
    };
    const pause = () => {
      clearTimeout(timer);
      flight?.abort();
      flight = null;
    };
    const wake = () => {
      if (visible()) void tick();
      else pause();
    };
    if (immediate || resumed) wake();
    else if (interval && visible()) timer = setTimeout(tick, interval);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('focus', wake);
    window.addEventListener('pageshow', wake);
    window.addEventListener('pagehide', pause);
    return () => {
      stopped = true;
      pause();
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('focus', wake);
      window.removeEventListener('pageshow', wake);
      window.removeEventListener('pagehide', pause);
    };
  }, [active, read, interval, immediate]);
}

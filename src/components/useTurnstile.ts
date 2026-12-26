// React binding of src/services/turnstile.ts. Loads the official script only when a site key is configured AND the
// widget is wanted (`active`); otherwise status 'disabled' and getToken() is never offered.
// containerRef is a CALLBACK ref: the widget starts as soon as its element is on the page (also when it appears later,
// e.g. the checkout's cart is filled after the page opened).
// Checkout (2026-12-26, owner: "the customer gets bored waiting for the check"): appearance 'interaction-only' and
// active from the moment the checkout opens — the check runs invisibly while the customer fills in the form, so the
// token is ready by "confirm order"; the box shows only if Cloudflare really needs a click.
import { useCallback, useEffect, useRef, useState } from 'react';
import { createTurnstileController, loadTurnstile, type TurnstileAppearance, type TurnstileController, type TurnstileStatus } from '../services/turnstile';

export function useTurnstile(siteKey: string, active: boolean, language = 'ar', appearance?: TurnstileAppearance) {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const containerRef = useCallback((node: HTMLDivElement | null) => setEl(node), []);
  const ctlRef = useRef<TurnstileController | null>(null);
  const [status, setStatus] = useState<TurnstileStatus>(siteKey ? 'idle' : 'disabled');

  useEffect(() => {
    if (!siteKey || !active || !el) return undefined;
    let alive = true;
    setStatus('loading');
    loadTurnstile()
      .then((api) => {
        if (!alive) return;
        ctlRef.current = createTurnstileController({ api, container: el, siteKey, language, appearance, onStatus: (s) => alive && setStatus(s) });
      })
      .catch(() => alive && setStatus('error'));
    return () => {
      alive = false;
      ctlRef.current?.destroy();
      ctlRef.current = null;
    };
  }, [siteKey, active, language, appearance, el]);

  /** a fresh single-use token, or null (not configured / not ready / failed) — asked before EVERY send */
  const getToken = useCallback(async () => (ctlRef.current ? ctlRef.current.getToken() : null), []);
  return { containerRef, status, getToken, enabled: !!siteKey };
}

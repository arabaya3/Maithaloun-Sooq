"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef } from "react";

/** How long the app must have been in the background before coming back refreshes it. */
export const RESUME_REFRESH_AFTER_MS = 60_000;
/** Two refreshes never run closer together than this. */
export const RESUME_REFRESH_MIN_GAP_MS = 15_000;
/** A returning connection is given a moment to settle before the page is asked for. */
export const ONLINE_SETTLE_MS = 1_500;

function isInstalledApp(): boolean {
  const standalone =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(display-mode: standalone)").matches;
  const iosStandalone = Boolean(
    (window.navigator as Navigator & { standalone?: boolean }).standalone,
  );
  return standalone || iosStandalone;
}

/**
 * The store opened from the home screen can stay in memory for days, so it would keep showing the
 * product list it first loaded. When the shopper comes back to it after a while, or the connection
 * returns while it is open, this asks the server for the current page with router.refresh(): a soft
 * refresh that keeps the cart, open sheets and the scroll position, with no full reload and no
 * polling. Browser tabs are left alone; they reload on their own when reopened.
 */
export function StorefrontResumeRefresh() {
  const router = useRouter();
  // The listeners stay in place for the whole visit; the router is read when they fire.
  const routerRef = useRef(router);
  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  useEffect(() => {
    if (!isInstalledApp()) return;
    let hiddenAt: number | null = document.hidden ? Date.now() : null;
    let lastRefresh = 0;
    let settle: number | undefined;

    const refresh = () => {
      const now = Date.now();
      if (now - lastRefresh < RESUME_REFRESH_MIN_GAP_MS) return;
      if (!navigator.onLine) return;
      lastRefresh = now;
      routerRef.current.refresh();
    };

    const onVisibility = () => {
      if (document.hidden) {
        hiddenAt = Date.now();
        return;
      }
      const away = hiddenAt === null ? 0 : Date.now() - hiddenAt;
      hiddenAt = null;
      if (away >= RESUME_REFRESH_AFTER_MS) refresh();
    };

    const onOnline = () => {
      window.clearTimeout(settle);
      settle = window.setTimeout(() => {
        if (!document.hidden) refresh();
      }, ONLINE_SETTLE_MS);
    };
    const onOffline = () => window.clearTimeout(settle);

    // iOS restores a home-screen app from its page cache without a visibility change.
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted) refresh();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.clearTimeout(settle);
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, []);

  return null;
}

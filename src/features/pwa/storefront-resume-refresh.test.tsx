import { act, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ONLINE_SETTLE_MS,
  RESUME_REFRESH_AFTER_MS,
  RESUME_REFRESH_MIN_GAP_MS,
  StorefrontResumeRefresh,
} from "./storefront-resume-refresh";

const refresh = vi.fn();
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

let standalone = true;
let online = true;

function setHidden(hidden: boolean) {
  Object.defineProperty(document, "hidden", { configurable: true, get: () => hidden });
  act(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

function goAway(ms: number) {
  setHidden(true);
  act(() => {
    vi.advanceTimersByTime(ms);
  });
  setHidden(false);
}

beforeEach(() => {
  vi.useFakeTimers();
  refresh.mockClear();
  standalone = true;
  online = true;
  vi.stubGlobal(
    "matchMedia",
    vi.fn((query: string) => ({
      matches: query.includes("standalone") ? standalone : false,
      media: query,
    })),
  );
  Object.defineProperty(navigator, "onLine", { configurable: true, get: () => online });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  Reflect.deleteProperty(document, "hidden");
  Reflect.deleteProperty(navigator, "onLine");
});

describe("StorefrontResumeRefresh", () => {
  it("refreshes the installed store when the shopper comes back after a while", () => {
    render(<StorefrontResumeRefresh />);
    goAway(RESUME_REFRESH_AFTER_MS);
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("does not refresh after a short switch away", () => {
    render(<StorefrontResumeRefresh />);
    goAway(RESUME_REFRESH_AFTER_MS - 1);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes when the connection returns while open, but not twice in a row", () => {
    render(<StorefrontResumeRefresh />);
    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(ONLINE_SETTLE_MS);
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(ONLINE_SETTLE_MS);
    });
    expect(refresh).toHaveBeenCalledOnce();
    act(() => {
      vi.advanceTimersByTime(RESUME_REFRESH_MIN_GAP_MS);
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(ONLINE_SETTLE_MS);
    });
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("drops a pending refresh when the connection drops again", () => {
    render(<StorefrontResumeRefresh />);
    act(() => {
      window.dispatchEvent(new Event("online"));
      window.dispatchEvent(new Event("offline"));
      vi.advanceTimersByTime(ONLINE_SETTLE_MS);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("waits while offline instead of asking for a page it cannot get", () => {
    online = false;
    render(<StorefrontResumeRefresh />);
    goAway(RESUME_REFRESH_AFTER_MS);
    expect(refresh).not.toHaveBeenCalled();
  });

  it("refreshes a home-screen app restored from the page cache", () => {
    render(<StorefrontResumeRefresh />);
    act(() => {
      const event = new Event("pageshow") as PageTransitionEvent;
      Object.defineProperty(event, "persisted", { value: true });
      window.dispatchEvent(event);
    });
    expect(refresh).toHaveBeenCalledOnce();
  });

  it("leaves an ordinary browser tab alone", () => {
    standalone = false;
    render(<StorefrontResumeRefresh />);
    goAway(RESUME_REFRESH_AFTER_MS);
    act(() => {
      window.dispatchEvent(new Event("online"));
      vi.advanceTimersByTime(ONLINE_SETTLE_MS);
    });
    expect(refresh).not.toHaveBeenCalled();
  });

  it("stops listening when it goes away", () => {
    const { unmount } = render(<StorefrontResumeRefresh />);
    unmount();
    goAway(RESUME_REFRESH_AFTER_MS);
    expect(refresh).not.toHaveBeenCalled();
  });
});

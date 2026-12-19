import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { isTransientPushError } from "./notification-service";

describe("push retry policy", () => {
  it.each([
    [{}, true],
    [{ statusCode: 429 }, true],
    [{ statusCode: 500 }, true],
    [{ statusCode: 503 }, true],
    [{ statusCode: 400 }, false],
    [{ statusCode: 403 }, false],
    [{ statusCode: 404 }, false],
    [{ statusCode: 410 }, false],
  ])("%o is transient: %s", (error, transient) => {
    expect(isTransientPushError(error)).toBe(transient);
  });
});

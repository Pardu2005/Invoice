import { describe, it, expect } from "vitest";
import { getHttpRetryDelaySec, getNetworkRetryDelaySec } from "./llmProvider";

describe("retry backoff helpers", () => {
  it("returns HTTP fallback delays in seconds, not milliseconds", () => {
    expect(getHttpRetryDelaySec(1, {})).toBe(5);
    expect(getHttpRetryDelaySec(2, {})).toBe(15);
    expect(getHttpRetryDelaySec(3, {})).toBe(30);
    expect(getHttpRetryDelaySec(4, {})).toBe(60);
  });

  it("returns network fallback delays in seconds", () => {
    expect(getNetworkRetryDelaySec(1)).toBe(2);
    expect(getNetworkRetryDelaySec(2)).toBe(5);
  });

  it("uses a server retryDelay hint when present and caps it at 90s", () => {
    expect(getHttpRetryDelaySec(1, { retryDelay: "7s" })).toBe(7);
    expect(getHttpRetryDelaySec(1, { retryDelay: "500s" })).toBe(90);
  });
});

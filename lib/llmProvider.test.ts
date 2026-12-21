import { describe, it, expect } from "vitest";
import {
  getHttpRetryDelaySec,
  getNetworkRetryDelaySec,
  isDailyQuotaError,
  parseFallbackModels,
  pickAttemptModel,
} from "./llmProvider";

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

describe("daily quota detection", () => {
  it("detects a 429 that reports the daily quota as exhausted", () => {
    const error = {
      status: 429,
      message:
        '{"error":{"code":429,"message":"You exceeded your current quota... Generate content requests per day limit exceeded on Free Tier...","status":"RESOURCE_EXHAUSTED"}}',
    };
    expect(isDailyQuotaError(error)).toBe(true);
  });

  it("does not treat a short per-minute 429 or a 503 as daily quota", () => {
    expect(isDailyQuotaError({ status: 429, message: "Rate limit exceeded, retry in 7s" })).toBe(false);
    expect(
      isDailyQuotaError({ status: 503, message: "This model is currently experiencing high demand." })
    ).toBe(false);
  });
});

describe("fallback model rotation", () => {
  it("parses comma-separated fallback model IDs", () => {
    expect(parseFallbackModels(undefined)).toEqual([]);
    expect(parseFallbackModels("")).toEqual([]);
    expect(parseFallbackModels(" gemini-4-helium , gemini-3.1-flash-lite ,")).toEqual([
      "gemini-4-helium",
      "gemini-3.1-flash-lite",
    ]);
  });

  it("rotates through candidates per attempt", () => {
    const models = ["primary", "fallback"];
    expect(pickAttemptModel(models, 1)).toBe("primary");
    expect(pickAttemptModel(models, 2)).toBe("fallback");
    expect(pickAttemptModel(models, 3)).toBe("primary");
    expect(pickAttemptModel(models, 4)).toBe("fallback");
    expect(pickAttemptModel(["only"], 5)).toBe("only");
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { setAdminClientForTesting } from "@/lib/supabase/admin";
import { SharedCacheStore } from "@/lib/cache/shared-cache-store";
import { RequestBudget } from "./request-budget";
import { MarketDataError } from "./market-data-errors";

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  setAdminClientForTesting(undefined);
  SharedCacheStore.resetCircuitBreaker();
});

describe("provider admission control", () => {
  it("limits credits and allows work after the rolling window", async () => {
    vi.useFakeTimers();
    const budget = new RequestBudget(2, 1);
    const operation = vi.fn().mockResolvedValue(1);

    await budget.run(operation);
    await budget.run(operation);
    await expect(budget.run(operation)).rejects.toMatchObject({ status: 429 });
    expect(operation).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(60_000);
    await expect(budget.run(operation)).resolves.toBe(1);
  });

  it("accounts for multi-symbol batch credit costs", async () => {
    vi.useFakeTimers();
    const budget = new RequestBudget(8, 2);
    const operation = vi.fn().mockResolvedValue("ok");

    await budget.run(operation, 4);
    await budget.run(operation, 4);
    await expect(budget.run(operation, 1)).rejects.toMatchObject({ status: 429 });
    expect(operation).toHaveBeenCalledTimes(2);
  });

  it("holds queued requests within the concurrency limit", async () => {
    const budget = new RequestBudget(8, 1);
    let release!: () => void;
    const first = budget.run(
      () =>
        new Promise<void>((resolve) => {
          release = resolve;
        }),
    );
    const secondOperation = vi.fn().mockResolvedValue(2);
    const second = budget.run(secondOperation);

    expect(secondOperation).not.toHaveBeenCalled();
    release();
    await first;
    await expect(second).resolves.toBe(2);
  });

  it("backs off after provider 429 without extending cooldown on local denials", async () => {
    vi.useFakeTimers();
    const budget = new RequestBudget(8, 1);
    await expect(
      budget.run(async () => {
        throw new MarketDataError("Quota", { status: 429 });
      }),
    ).rejects.toMatchObject({ status: 429 });

    vi.advanceTimersByTime(30_000);
    const operation = vi.fn().mockResolvedValue(1);
    await expect(budget.run(operation)).rejects.toMatchObject({ status: 429 });
    expect(operation).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30_000);
    await expect(budget.run(operation)).resolves.toBe(1);
  });

  it("coordinates budget and cooldown across instances via Supabase RPCs", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-28T12:00:00Z"));
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({
        data: [{ allowed: true, retry_after_seconds: 0, credits_remaining: 4, reason: "ok" }],
        error: null,
      })
      .mockResolvedValueOnce({
        data: "2026-09-28T12:01:00.000Z",
        error: null,
      });

    setAdminClientForTesting({ rpc } as unknown as SupabaseClient);
    const budget = new RequestBudget(8, 2);

    await expect(
      budget.run(async () => {
        throw new MarketDataError("Upstream 429", { status: 429 });
      }, 4),
    ).rejects.toMatchObject({ status: 429 });

    expect(rpc).toHaveBeenNthCalledWith(1, "consume_provider_budget", {
      p_provider: "twelve-data",
      p_credits: 4,
      p_limit: 8,
      p_window_seconds: 60,
    });
    expect(rpc).toHaveBeenNthCalledWith(2, "set_provider_cooldown", {
      p_provider: "twelve-data",
      p_cooldown_seconds: 60,
      p_error_message: "Upstream 429",
    });

    // Subsequent call within cooldown fails locally without hitting DB again.
    const nextOp = vi.fn().mockResolvedValue("ok");
    await expect(budget.run(nextOp, 1)).rejects.toMatchObject({ status: 429 });
    expect(nextOp).not.toHaveBeenCalled();
    expect(rpc).toHaveBeenCalledTimes(2);
  });

  it("falls back safely to process-local budget when Supabase is unreachable", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const rpc = vi.fn().mockRejectedValue(new Error("connection refused"));
    setAdminClientForTesting({ rpc } as unknown as SupabaseClient);

    const budget = new RequestBudget(2, 1);
    const operation = vi.fn().mockResolvedValue("ok");

    await expect(budget.run(operation, 2)).resolves.toBe("ok");
    await expect(budget.run(operation, 1)).rejects.toMatchObject({ status: 429 });
    expect(operation).toHaveBeenCalledTimes(1);
  });
});

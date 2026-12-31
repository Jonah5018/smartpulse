import type { MarketProviderName } from "./provider-types";

interface BreakerState {
  openUntil: number;
  consecutiveFailures: number;
  lastReason: string | null;
}

const DEFAULT_COOLDOWN_MS = 60_000;
const FAILURE_THRESHOLD = 2;

/**
 * Per-provider in-memory circuit breaker.
 *
 * Immediately opens for `cooldownMs` (default 60s) on HTTP 429 / rate-limit
 * responses, and also opens after consecutive upstream failures so requests
 * route straight to healthy fallback providers instead of hammering a failing
 * upstream.
 */
export class ProviderCircuitBreaker {
  private readonly states = new Map<MarketProviderName, BreakerState>();

  constructor(private readonly defaultCooldownMs = DEFAULT_COOLDOWN_MS) {}

  isOpen(provider: MarketProviderName, now = Date.now()): boolean {
    const state = this.states.get(provider);
    if (!state) return false;
    if (now < state.openUntil) return true;
    return false;
  }

  remainingCooldownSeconds(provider: MarketProviderName, now = Date.now()): number {
    const state = this.states.get(provider);
    if (!state || now >= state.openUntil) return 0;
    return Math.max(1, Math.ceil((state.openUntil - now) / 1000));
  }

  trip(
    provider: MarketProviderName,
    cooldownMs = this.defaultCooldownMs,
    reason?: string,
    now = Date.now(),
  ): void {
    const existing = this.states.get(provider);
    const openUntil = Math.max(existing?.openUntil ?? 0, now + Math.max(1000, cooldownMs));
    this.states.set(provider, {
      openUntil,
      consecutiveFailures: (existing?.consecutiveFailures ?? 0) + 1,
      lastReason: reason ?? existing?.lastReason ?? null,
    });
  }

  recordFailure(
    provider: MarketProviderName,
    options?: {
      isRateLimit?: boolean;
      cooldownMs?: number;
      reason?: string;
      now?: number;
    },
  ): void {
    const now = options?.now ?? Date.now();
    if (options?.isRateLimit) {
      this.trip(
        provider,
        options.cooldownMs ?? this.defaultCooldownMs,
        options.reason ?? "rate_limited",
        now,
      );
      return;
    }

    const existing = this.states.get(provider);
    const failures = (existing?.consecutiveFailures ?? 0) + 1;

    if (failures >= FAILURE_THRESHOLD) {
      this.trip(
        provider,
        options?.cooldownMs ?? Math.min(this.defaultCooldownMs, 30_000),
        options?.reason ?? "upstream_failures",
        now,
      );
      return;
    }

    this.states.set(provider, {
      openUntil: existing?.openUntil ?? 0,
      consecutiveFailures: failures,
      lastReason: options?.reason ?? null,
    });
  }

  recordSuccess(provider: MarketProviderName): void {
    this.states.delete(provider);
  }

  reset(provider?: MarketProviderName): void {
    if (provider) {
      this.states.delete(provider);
    } else {
      this.states.clear();
    }
  }
}

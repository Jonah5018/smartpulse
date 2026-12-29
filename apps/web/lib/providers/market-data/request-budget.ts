import { SharedCacheStore } from "@/lib/cache/shared-cache-store";
import { MarketDataError } from "./market-data-errors";

function positiveInteger(value: string | undefined, fallback: number): number {
  const number = Number(value);

  return Number.isInteger(number) && number > 0 ? number : fallback;
}

/**
 * Distributed-first admission control with safe process-local fallback.
 *
 * Credits count symbols/time-series calls (not HTTP batches). When Supabase
 * admin storage is configured and reachable, credit consumption and 429
 * cooldowns are coordinated atomically across instances via Postgres RPCs.
 * If Postgres is unavailable or unconfigured, admission falls back cleanly to
 * a process-local rolling 60-second window and local cooldown timer.
 */
export class RequestBudget {
  private active = 0;
  private starts: number[] = [];
  private cooldownUntil = 0;
  private waiting: Array<() => void> = [];

  constructor(
    private readonly creditsPerMinute = positiveInteger(
      process.env.TWELVE_DATA_CREDITS_PER_MINUTE,
      8,
    ),
    private readonly concurrency = positiveInteger(
      process.env.TWELVE_DATA_CONCURRENCY,
      2,
    ),
    private readonly provider = "twelve-data",
    private readonly cooldownSeconds = positiveInteger(
      process.env.TWELVE_DATA_COOLDOWN_SECONDS,
      60,
    ),
  ) {}

  getCreditsPerMinute(): number {
    return this.creditsPerMinute;
  }

  async run<T>(operation: () => Promise<T>, credits = 1): Promise<T> {
    const cost = Math.max(1, Math.floor(credits));

    if (this.waiting.length >= 32) throw this.limited();

    if (this.active >= this.concurrency) {
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else {
      this.active++;
    }

    let admitted = false;

    try {
      const now = Date.now();
      if (now < this.cooldownUntil) {
        const remainingSeconds = Math.max(
          1,
          Math.ceil((this.cooldownUntil - now) / 1000),
        );
        throw this.limited(remainingSeconds);
      }

      const distributed = SharedCacheStore.isAvailable()
        ? await SharedCacheStore.consumeProviderBudget(
            this.provider,
            cost,
            this.creditsPerMinute,
            60,
          )
        : null;

      if (distributed !== null) {
        if (!distributed.allowed) {
          if (distributed.reason === "cooldown" && distributed.retryAfterSeconds > 0) {
            this.cooldownUntil = Math.max(
              this.cooldownUntil,
              Date.now() + distributed.retryAfterSeconds * 1000,
            );
          }

          throw this.limited(distributed.retryAfterSeconds);
        }

        admitted = true;
      } else {
        const localNow = Date.now();
        this.starts = this.starts.filter((start) => localNow - start < 60_000);

        if (
          localNow < this.cooldownUntil ||
          this.starts.length + cost > this.creditsPerMinute
        ) {
          throw this.limited();
        }

        for (let i = 0; i < cost; i++) {
          this.starts.push(localNow);
        }
        admitted = true;
      }

      return await operation();
    } catch (error) {
      if (admitted && error instanceof MarketDataError && error.status === 429) {
        const localUntil = Date.now() + this.cooldownSeconds * 1000;
        this.cooldownUntil = Math.max(this.cooldownUntil, localUntil);

        const remoteUntil = await SharedCacheStore.setProviderCooldown(
          this.provider,
          this.cooldownSeconds,
          error.message,
        );
        if (remoteUntil !== null) {
          this.cooldownUntil = Math.max(this.cooldownUntil, remoteUntil);
        }
      }

      throw error;
    } finally {
      const next = this.waiting.shift();

      if (next) next();
      else this.active--;
    }
  }

  private limited(retryAfterSeconds?: number): MarketDataError {
    const suffix =
      retryAfterSeconds && retryAfterSeconds > 0
        ? ` Retry in approximately ${retryAfterSeconds} seconds.`
        : " Retry after the cooldown.";

    return new MarketDataError(
      `Market data credit budget exhausted.${suffix}`,
      {
        status: 429,
        provider: this.provider,
        retryable: true,
      },
    );
  }
}

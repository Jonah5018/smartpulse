"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { MarketFreshnessBadge } from "@/components/markets/market-freshness-badge";
import {
  formatProviderDisplayName,
  type MarketProviderName,
} from "@/lib/providers/market-data/provider-types";

const REFRESH_COOLDOWN_SECONDS = 30;

interface AnalysisFreshnessProps {
  generatedAt: string | null;
  historical: boolean;
  provider?: MarketProviderName | string | null;
  isStale?: boolean;
  fetchedAt?: string | null;
  symbol?: string;
}

export function AnalysisFreshness({
  generatedAt,
  historical,
  provider = "twelve-data",
  isStale = false,
  fetchedAt = null,
  symbol = "market",
}: AnalysisFreshnessProps) {
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownRemaining]);

  const effectiveTimestamp = fetchedAt ?? generatedAt;
  const providerLabel = formatProviderDisplayName(provider || "twelve-data");

  function handleRefresh() {
    if (pending || cooldownRemaining > 0) return;
    setCooldownRemaining(REFRESH_COOLDOWN_SECONDS);
    startTransition(() => {
      router.refresh();
    });
  }

  return (
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/70 pt-4 text-xs text-slate-400">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <MarketFreshnessBadge
          provider={provider}
          isStale={isStale}
          fetchedAt={effectiveTimestamp}
          historical={historical}
          showRefresh={false}
          cooldownKey={`intelligence:${symbol}`}
        />
        <span>
          {effectiveTimestamp
            ? `Updated ${new Date(effectiveTimestamp).toUTCString()}`
            : "No analysis timestamp"}
        </span>
        <span>Prices &amp; candles: {providerLabel}</span>
      </div>

      <button
        type="button"
        className="inline-flex min-h-9 items-center gap-2 rounded-lg border border-slate-800 bg-slate-900/60 px-3 text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        disabled={pending || cooldownRemaining > 0}
        onClick={handleRefresh}
      >
        <RefreshCw
          size={13}
          className={pending ? "animate-spin" : ""}
          aria-hidden="true"
        />
        {pending
          ? "Refreshing…"
          : cooldownRemaining > 0
            ? `Wait ${cooldownRemaining}s`
            : "Refresh"}
      </button>
    </div>
  );
}

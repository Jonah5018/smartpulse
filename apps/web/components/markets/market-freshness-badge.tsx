"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import {
  formatProviderDisplayName,
  isFallbackProvider,
  type MarketProviderName,
} from "@/lib/providers/market-data/provider-types";

const REFRESH_COOLDOWN_SECONDS = 30;

export interface MarketFreshnessBadgeProps {
  provider?: MarketProviderName | string | null;
  isStale?: boolean;
  fetchedAt?: string | null;
  historical?: boolean;
  showRefresh?: boolean;
  cooldownKey?: string;
}

function formatAgeLabel(ageMinutes: number): string {
  if (ageMinutes < 1) return "<1m ago";
  if (ageMinutes < 60) return `${ageMinutes}m ago`;
  const hours = Math.floor(ageMinutes / 60);
  const rem = ageMinutes % 60;
  return rem > 0 ? `${hours}h ${rem}m ago` : `${hours}h ago`;
}

export function MarketFreshnessBadge({
  provider = "twelve-data",
  isStale = false,
  fetchedAt = null,
  historical = false,
  showRefresh = false,
  cooldownKey = "default",
}: MarketFreshnessBadgeProps) {
  const [now, setNow] = useState<number | null>(null);
  const [cooldownRemaining, setCooldownRemaining] = useState(0);
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  useEffect(() => {
    const tick = () => setNow(Date.now());
    const initial = window.setTimeout(tick, 0);
    const timer = window.setInterval(tick, 30_000);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
    };
  }, []);

  useEffect(() => {
    if (cooldownRemaining <= 0) return;
    const timer = window.setTimeout(() => {
      setCooldownRemaining((prev) => Math.max(0, prev - 1));
    }, 1000);
    return () => window.clearTimeout(timer);
  }, [cooldownRemaining]);

  const parsedMs = fetchedAt ? Date.parse(fetchedAt) : Number.NaN;
  const ageMinutes =
    now !== null && Number.isFinite(parsedMs)
      ? Math.max(0, Math.floor((now - parsedMs) / 60_000))
      : null;

  const providerLabel = formatProviderDisplayName(provider || "twelve-data");
  const isFallback =
    typeof provider === "string" &&
    isFallbackProvider(provider as MarketProviderName);

  let badgeLabel = `Live · ${providerLabel}`;
  let dotClass = "bg-emerald-400";
  let pillClass =
    "border-emerald-500/30 bg-emerald-950/30 text-emerald-300";

  if (historical) {
    badgeLabel = "Historical study";
    dotClass = "bg-amber-400";
    pillClass = "border-amber-500/30 bg-amber-950/30 text-amber-300";
  } else if (isStale) {
    badgeLabel =
      ageMinutes !== null
        ? `Cached · ${formatAgeLabel(ageMinutes)}`
        : `Cached · ${providerLabel}`;
    dotClass = "bg-amber-400";
    pillClass = "border-amber-500/35 bg-amber-950/35 text-amber-200";
  } else if (isFallback) {
    badgeLabel = `Fallback · ${providerLabel}`;
    dotClass = "bg-cyan-400";
    pillClass = "border-cyan-500/35 bg-cyan-950/30 text-cyan-200";
  }

  function handleRefresh() {
    if (pending || cooldownRemaining > 0) return;
    setCooldownRemaining(REFRESH_COOLDOWN_SECONDS);
    startTransition(() => {
      router.refresh();
    });
  }

  return (
    <div
      data-cooldown-key={cooldownKey}
      className="inline-flex flex-wrap items-center gap-2"
    >
      <span
        title={
          fetchedAt
            ? `Source: ${providerLabel} · Updated ${new Date(fetchedAt).toUTCString()}`
            : `Source: ${providerLabel}`
        }
        className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${pillClass}`}
      >
        <span
          className={`size-1.5 rounded-full ${dotClass}`}
          aria-hidden="true"
        />
        <span>{badgeLabel}</span>
      </span>

      {showRefresh && (
        <button
          type="button"
          onClick={handleRefresh}
          disabled={pending || cooldownRemaining > 0}
          className="inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-slate-800 bg-slate-900/60 px-2.5 py-1 text-xs text-slate-300 transition hover:border-slate-700 hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <RefreshCw
            size={12}
            className={pending ? "animate-spin" : ""}
            aria-hidden="true"
          />
          {pending
            ? "Refreshing…"
            : cooldownRemaining > 0
              ? `Wait ${cooldownRemaining}s`
              : "Refresh"}
        </button>
      )}
    </div>
  );
}

import type {
  ConfluenceResult,
} from "@/lib/institutional/confluence";

import {
  Trophy,
  Shield,
  Activity,
} from "lucide-react";

interface Props {
  confluence: ConfluenceResult;
}

const levelColor = {
  weak: "bg-slate-600 text-slate-100",
  moderate: "bg-blue-600 text-white",
  strong: "bg-emerald-600 text-white",
  exceptional: "bg-amber-500 text-black",
};

function resolveLevel(grade: ConfluenceResult["grade"]) {
  if (grade === "A+") return "exceptional" as const;
  if (grade === "A") return "strong" as const;
  if (grade === "B") return "moderate" as const;
  return "weak" as const;
}

function resolveSummary(confluence: ConfluenceResult) {
  if (!confluence.valid) {
    return "Institutional confluence is incomplete or conflicted. Wait for aligned breakout confirmation.";
  }
  if (confluence.grade === "A+") {
    return "Multiple institutional price-action factors are aligned with high structural conviction.";
  }
  if (confluence.grade === "A") {
    return "Most institutional structure, liquidity, and displacement factors are aligned.";
  }
  return "Moderate institutional alignment. Confirmation and risk discipline remain essential.";
}

export function ConfluenceMatrixCard({
  confluence,
}: Props) {
  const level = resolveLevel(confluence.grade);
  const summary = resolveSummary(confluence);

  const breakdown = [
    {
      label: "Market Structure",
      value: confluence.breakdown.structure,
      max: 25,
      color: "bg-blue-500",
    },
    {
      label: "Liquidity Sweep",
      value: confluence.breakdown.liquidity,
      max: 20,
      color: "bg-red-500",
    },
    {
      label: "Displacement",
      value: confluence.breakdown.displacement,
      max: 20,
      color: "bg-emerald-500",
    },
    {
      label: "Order Block",
      value: confluence.breakdown.orderBlock,
      max: 15,
      color: "bg-purple-500",
    },
    {
      label: "Fair Value Gap",
      value: confluence.breakdown.fairValueGap,
      max: 10,
      color: "bg-amber-500",
    },
    {
      label: "Premium / Discount",
      value: confluence.breakdown.premiumDiscount,
      max: 10,
      color: "bg-cyan-500",
    },
  ];

  return (
    <div className="rounded-2xl border border-amber-500/20 bg-gradient-to-br from-[#1A1305] via-[#111827] to-[#0B1220] p-6 space-y-6">
      <div className="flex flex-col gap-5 lg:flex-row lg:items-center lg:justify-between">
        <div>
          <div className="flex items-center gap-2 text-amber-400">
            <Trophy className="h-4 w-4" />

            <span className="text-xs font-semibold uppercase tracking-[0.18em]">
              Institutional Confluence
            </span>
          </div>

          <div className="mt-3 flex items-end gap-3">
            <span className="text-5xl font-bold text-white">
              {confluence.score}
            </span>

            <span className="pb-2 text-slate-400">
              / 100
            </span>
          </div>

          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-300">
            {summary}
          </p>
        </div>

        <div
          className={`rounded-full px-5 py-2 text-sm font-bold uppercase ${levelColor[level]}`}
        >
          {confluence.grade} · {level}
        </div>
      </div>

      <div className="grid gap-3">
        {breakdown.map((item) => (
          <div
            key={item.label}
            className="space-y-1"
          >
            <div className="flex justify-between text-sm">
              <span className="text-slate-300">
                {item.label}
              </span>

              <span className="font-semibold text-white">
                {item.value}/{item.max}
              </span>
            </div>

            <div className="h-2 rounded-full bg-slate-800">
              <div
                className={`h-2 rounded-full ${item.color}`}
                style={{
                  width: `${Math.min(100, (item.value / item.max) * 100)}%`,
                }}
              />
            </div>
          </div>
        ))}
      </div>

      <div className="grid grid-cols-3 gap-3">
        <Metric
          icon={<Shield className="h-4 w-4" />}
          label="Grade"
          value={confluence.grade}
        />

        <Metric
          icon={<Activity className="h-4 w-4" />}
          label="Factors"
          value={`${confluence.confirmations}/6`}
        />

        <Metric
          icon={<Trophy className="h-4 w-4" />}
          label="Status"
          value={
            confluence.valid
              ? "Validated"
              : "Wait"
          }
        />
      </div>
    </div>
  );
}

function Metric({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-xl bg-slate-900 p-3">
      <div className="flex items-center gap-2 text-slate-400">
        {icon}
        <span className="text-xs">
          {label}
        </span>
      </div>

      <p className="mt-2 text-lg font-bold capitalize text-white">
        {value}
      </p>
    </div>
  );
}
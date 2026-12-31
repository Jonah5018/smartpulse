import { SmartPulseMark } from "@/components/brand/smartpulse-logo";

export function BrandLogo() {
  return (
    <div className="flex flex-col items-center text-center">
      <div className="mb-3 flex items-center gap-3">
        <SmartPulseMark
          size={44}
          className="shrink-0 shadow-lg shadow-cyan-500/20"
        />

        <h1 className="text-3xl font-bold tracking-tight text-slate-100">
          Smart<span className="text-cyan-400">Pulse</span>
        </h1>
      </div>

      <p className="max-w-xs text-sm text-slate-400">
        Institutional Market Intelligence
        <br />
        for Retail Traders
      </p>
    </div>
  );
}

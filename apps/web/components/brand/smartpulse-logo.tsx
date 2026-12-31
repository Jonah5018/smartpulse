import { useId } from "react";

interface SmartPulseMarkProps {
  size?: number;
  className?: string;
  decorative?: boolean;
}

export function SmartPulseMark({
  size = 36,
  className,
  decorative = true,
}: SmartPulseMarkProps) {
  const id = useId();
  const bgId = `sp-bg-${id}`;
  const pulseId = `sp-pulse-${id}`;

  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      className={className}
      aria-hidden={decorative ? "true" : undefined}
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : "SmartPulse logo"}
    >
      <defs>
        <linearGradient
          id={bgId}
          x1="6"
          y1="4"
          x2="58"
          y2="60"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#111F38" />
          <stop offset="100%" stopColor="#0B1220" />
        </linearGradient>
        <linearGradient
          id={pulseId}
          x1="11"
          y1="40"
          x2="52"
          y2="15"
          gradientUnits="userSpaceOnUse"
        >
          <stop offset="0%" stopColor="#00D4FF" />
          <stop offset="68%" stopColor="#00D4FF" />
          <stop offset="100%" stopColor="#10B981" />
        </linearGradient>
      </defs>

      <rect
        x="2"
        y="2"
        width="60"
        height="60"
        rx="15"
        fill={`url(#${bgId})`}
        stroke="#1E3A5F"
        strokeWidth="1.5"
      />

      <line
        x1="18"
        y1="26"
        x2="18"
        y2="49"
        stroke="#1E4B75"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect
        x="15.5"
        y="31"
        width="5"
        height="11"
        rx="1.4"
        fill="#1E4B75"
        fillOpacity="0.7"
      />

      <line
        x1="31"
        y1="22"
        x2="31"
        y2="47"
        stroke="#1A3B5C"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect
        x="28.5"
        y="28"
        width="5"
        height="10"
        rx="1.4"
        fill="#1A3B5C"
        fillOpacity="0.75"
      />

      <line
        x1="45"
        y1="15"
        x2="45"
        y2="45"
        stroke="#10B981"
        strokeOpacity="0.4"
        strokeWidth="2"
        strokeLinecap="round"
      />
      <rect
        x="42.5"
        y="21"
        width="5"
        height="15"
        rx="1.4"
        fill="#10B981"
        fillOpacity="0.28"
      />

      <path
        d="M11 39.5H19.5L25.5 27.5L32.5 44L41 24.5L51 16"
        stroke={`url(#${pulseId})`}
        strokeWidth="4.2"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M43.5 15.5L51.5 15L50.8 23"
        stroke="#10B981"
        strokeWidth="3.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="41" cy="24.5" r="2.2" fill="#00D4FF" />
    </svg>
  );
}

import type { ReactNode } from "react";

const SIZE = 300;
const C = SIZE / 2;
const R = 118; // progress ring radius
const TICKS = 60;

/**
 * The timer dial: 60 tick marks (longer every 5), a thin track and a glowing
 * progress arc. `progress` goes 0 → 1; `children` sit in the middle.
 */
export function Dial({ progress, color, size = SIZE, children }: { progress: number; color: string; size?: number; children: ReactNode }) {
  const p = Math.min(1, Math.max(0, progress));
  const circumference = 2 * Math.PI * R;

  return (
    <div className="relative" style={{ width: size, height: size }}>
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} className="absolute inset-0 h-full w-full">
        {Array.from({ length: TICKS }, (_, i) => {
          const major = i % 5 === 0;
          const angle = (i / TICKS) * 2 * Math.PI - Math.PI / 2;
          const r1 = major ? 132 : 136;
          const r2 = 142;
          const passed = i / TICKS < p;
          return (
            <line
              key={i}
              x1={C + r1 * Math.cos(angle)}
              y1={C + r1 * Math.sin(angle)}
              x2={C + r2 * Math.cos(angle)}
              y2={C + r2 * Math.sin(angle)}
              stroke={passed ? color : "var(--line-strong)"}
              strokeOpacity={passed ? 0.7 : 1}
              strokeWidth={major ? 1.6 : 1}
            />
          );
        })}
        <circle cx={C} cy={C} r={R} fill="none" stroke="var(--line)" strokeWidth={2} />
        <circle
          cx={C}
          cy={C}
          r={R}
          fill="none"
          stroke={color}
          strokeWidth={3}
          strokeLinecap="round"
          strokeDasharray={`${p * circumference} ${circumference}`}
          transform={`rotate(-90 ${C} ${C})`}
          style={{ filter: `drop-shadow(0 0 6px ${color})`, transition: "stroke-dasharray 0.3s linear" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">{children}</div>
    </div>
  );
}

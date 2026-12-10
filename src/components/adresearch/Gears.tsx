/**
 * Line-art gear trains for the Daily Ad Research Agent: a small composed
 * train that turns while the agent works, and a large, faint, slow one
 * behind the start page. The geometry lives in gearGeometry.ts.
 *
 * Each gear turns with a CSS animation whose length is proportional to its
 * tooth count and whose direction alternates along the train, so the teeth
 * stay in mesh. With prefers-reduced-motion the gears stand still.
 */

import { useMemo } from 'react';
import type { GearSpec, PlacedGear } from './gearGeometry';
import { layoutTrain, trainViewBox } from './gearGeometry';

const GEAR_CSS = `
@keyframes adr-gear-turn { from { transform: rotate(0deg); } to { transform: rotate(360deg); } }
.adr-gear { transform-box: fill-box; transform-origin: center; animation-name: adr-gear-turn; animation-timing-function: linear; animation-iteration-count: infinite; }
.adr-gear[data-paused="true"] { animation-play-state: paused; }
@media (prefers-reduced-motion: reduce) { .adr-gear { animation: none; } }
`;

function Gear({ g, strokeWidth, tint, paused }: { g: PlacedGear; strokeWidth: number; tint: number; paused: boolean }) {
  return (
    <g transform={`translate(${g.cx.toFixed(2)} ${g.cy.toFixed(2)})`}>
      <g
        className="adr-gear"
        data-paused={paused ? 'true' : 'false'}
        style={{ animationDuration: `${g.durationS}s`, animationDirection: g.reverse ? 'reverse' : 'normal' }}
      >
        {/* Invisible ring: keeps the box exactly centred so the gear turns on its axle. */}
        <circle r={g.outerRadius + 0.5} fill="none" stroke="none" />
        <path
          d={g.path}
          transform={`rotate(${g.rotationDeg.toFixed(3)})`}
          fill={g.tone}
          fillOpacity={tint}
          fillRule="evenodd"
          stroke={g.tone}
          strokeWidth={strokeWidth}
          strokeLinejoin="round"
          vectorEffect="non-scaling-stroke"
        />
      </g>
    </g>
  );
}

// ─── The working train ──────────────────────────────────────────────────────

const NAVY = '#1e3a5f';
const AMBER = '#c89b14';
const SAGE = '#6b8e63';
const TERRACOTTA = '#c66939';

const WORKING_TRAIN: GearSpec[] = [
  { teeth: 22, x: 0, y: 0, tone: NAVY, phaseDeg: 4 },
  { teeth: 12, meshWith: 0, angleDeg: -28, tone: AMBER },
  { teeth: 16, meshWith: 1, angleDeg: 58, tone: SAGE },
  { teeth: 10, meshWith: 0, angleDeg: 132, tone: TERRACOTTA },
];

/** Three or four meshing gears that turn while the agent works. */
export function WorkingGears({ size = 168, paused = false }: { size?: number; paused?: boolean }) {
  const gears = useMemo(() => layoutTrain(WORKING_TRAIN, 6, 0.55), []);
  const viewBox = useMemo(() => trainViewBox(gears, 3), [gears]);
  return (
    <svg viewBox={viewBox} width={size} height={size} aria-hidden="true" className="block shrink-0 overflow-visible">
      <style>{GEAR_CSS}</style>
      {gears.map((g, i) => (
        <Gear key={i} g={g} strokeWidth={1.6} tint={0.06} paused={paused} />
      ))}
    </svg>
  );
}

// ─── The start page decoration ──────────────────────────────────────────────

const HERO_RIGHT: GearSpec[] = [
  { teeth: 36, x: 0, y: 0, tone: '#d9cdb4', phaseDeg: 2 },
  { teeth: 20, meshWith: 0, angleDeg: 112, tone: '#d9cdb4' },
  { teeth: 12, meshWith: 1, angleDeg: 38, tone: AMBER },
];

const HERO_LEFT: GearSpec[] = [
  { teeth: 28, x: 0, y: 0, tone: '#d9cdb4', phaseDeg: 0 },
  { teeth: 11, meshWith: 0, angleDeg: -40, tone: TERRACOTTA },
];

/** Large, faint, slow gears partly off the page, behind the start content. */
export function HeroGears() {
  const right = useMemo(() => layoutTrain(HERO_RIGHT, 14, 4.2), []);
  const left = useMemo(() => layoutTrain(HERO_LEFT, 12, 4.2), []);
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <svg
        viewBox={trainViewBox(right, 4)}
        className="absolute -right-44 -top-48 w-[600px] max-w-none opacity-60"
      >
        <style>{GEAR_CSS}</style>
        {right.map((g, i) => (
          <Gear key={i} g={g} strokeWidth={1.1} tint={0.035} paused={false} />
        ))}
      </svg>
      <svg viewBox={trainViewBox(left, 4)} className="absolute -bottom-44 -left-48 w-[440px] max-w-none opacity-50">
        {left.map((g, i) => (
          <Gear key={i} g={g} strokeWidth={1.1} tint={0.03} paused={false} />
        ))}
      </svg>
    </div>
  );
}

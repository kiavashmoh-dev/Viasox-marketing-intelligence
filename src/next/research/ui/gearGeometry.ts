/**
 * Daily Ad Research Agent: gear outlines and gear trains, as plain numbers
 * and SVG path strings (no React). Used by Gears.tsx.
 *
 * A gear is drawn as one stroked path: the toothed rim, an inner rim ring,
 * a hub and spokes. Gears in a train share one module (tooth size), so a
 * gear's pitch radius is module * teeth / 2 and two meshing gears sit
 * pitchA + pitchB apart. Their speeds are inverse to their tooth counts,
 * which is what makes them look like they really drive each other.
 */

export interface GearShape {
  teeth: number;
  pitchRadius: number;
  toothDepth: number;
}

const TAU = Math.PI * 2;

function pt(r: number, a: number): string {
  return `${(r * Math.cos(a)).toFixed(2)} ${(r * Math.sin(a)).toFixed(2)}`;
}

/** The outer radius of a gear (tips of the teeth). */
export function outerRadius(g: GearShape): number {
  return g.pitchRadius + g.toothDepth / 2;
}

/**
 * The SVG path of a gear centred on 0,0, with tooth 0 centred on angle 0
 * (pointing right). Teeth are trapezoids: a root land, a rising flank, a
 * flat tip and a falling flank, with arcs on the lands.
 */
export function gearPath(teeth: number, pitchRadius: number, toothDepth: number, opts: { spokes?: number } = {}): string {
  const n = Math.max(6, Math.round(teeth));
  const ro = pitchRadius + toothDepth / 2;
  const rr = pitchRadius - toothDepth / 2;
  const step = TAU / n;
  // Fractions of one tooth step, measured from the middle of a gap.
  const f = { rootEnd: 0.18, tipStart: 0.36, tipEnd: 0.64, rootStart: 0.82 };
  const parts: string[] = [];
  for (let i = 0; i < n; i++) {
    // Shift by half a step so tooth i is centred on angle i * step.
    const a0 = (i - 0.5) * step;
    const a = (k: number) => a0 + k * step;
    if (i === 0) parts.push(`M ${pt(rr, a(0))}`);
    parts.push(`A ${rr.toFixed(2)} ${rr.toFixed(2)} 0 0 1 ${pt(rr, a(f.rootEnd))}`);
    parts.push(`L ${pt(ro, a(f.tipStart))}`);
    parts.push(`A ${ro.toFixed(2)} ${ro.toFixed(2)} 0 0 1 ${pt(ro, a(f.tipEnd))}`);
    parts.push(`L ${pt(rr, a(f.rootStart))}`);
    parts.push(`A ${rr.toFixed(2)} ${rr.toFixed(2)} 0 0 1 ${pt(rr, a(1))}`);
  }
  parts.push('Z');

  // Inner rim ring, hub and spokes: the "line art" inside the teeth.
  const rim = rr - toothDepth * 0.9;
  const hub = Math.max(toothDepth * 0.7, pitchRadius * 0.2);
  const axle = hub * 0.38;
  const circle = (r: number) => `M ${r.toFixed(2)} 0 A ${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${(-r).toFixed(2)} 0 A ${r.toFixed(2)} ${r.toFixed(2)} 0 1 0 ${r.toFixed(2)} 0 Z`;
  if (rim > hub * 1.6) {
    parts.push(circle(rim));
    const spokes = opts.spokes ?? (pitchRadius > 60 ? 6 : 5);
    for (let s = 0; s < spokes; s++) {
      const a = (s / spokes) * TAU + step / 2;
      parts.push(`M ${pt(hub, a)} L ${pt(rim, a)}`);
    }
  }
  parts.push(circle(hub));
  parts.push(circle(axle));
  return parts.join(' ');
}

// ─── Trains ─────────────────────────────────────────────────────────────────

/** One gear in a train: the first is placed at x, y; every later one meshes
 *  with an earlier gear at the given angle (degrees, 0 = to the right,
 *  90 = straight down). */
export type GearSpec =
  | { teeth: number; x: number; y: number; tone: string; phaseDeg?: number }
  | { teeth: number; meshWith: number; angleDeg: number; tone: string };

export interface PlacedGear {
  teeth: number;
  cx: number;
  cy: number;
  pitchRadius: number;
  outerRadius: number;
  toothDepth: number;
  /** Rotation of the drawn path so its teeth fall into the neighbour's gaps. */
  rotationDeg: number;
  /** Seconds per turn: proportional to the tooth count. */
  durationS: number;
  /** Turns the opposite way to the gear it meshes with. */
  reverse: boolean;
  tone: string;
  path: string;
}

/**
 * Places a train of meshing gears. `module` is the tooth size (pitch
 * diameter per tooth); `secondsPerTooth` sets the speed (a gear with n teeth
 * turns once every n * secondsPerTooth seconds, so meshing gears keep pace).
 */
export function layoutTrain(specs: GearSpec[], module: number, secondsPerTooth: number): PlacedGear[] {
  const depth = module * 2.1;
  const out: PlacedGear[] = [];
  for (const spec of specs) {
    const r = (module * spec.teeth) / 2;
    const step = 360 / spec.teeth;
    let cx: number;
    let cy: number;
    let rotationDeg: number;
    let reverse: boolean;
    if ('meshWith' in spec) {
      const a = out[spec.meshWith];
      const theta = (spec.angleDeg * Math.PI) / 180;
      cx = a.cx + Math.cos(theta) * (a.pitchRadius + r);
      cy = a.cy + Math.sin(theta) * (a.pitchRadius + r);
      // Where gear A's nearest tooth centre sits relative to the contact
      // direction, then the matching gap of this gear faces it.
      const aStep = 360 / a.teeth;
      const delta = a.rotationDeg - spec.angleDeg;
      const deltaNorm = ((delta % aStep) + aStep) % aStep;
      rotationDeg = spec.angleDeg + 180 + step / 2 - deltaNorm * (a.teeth / spec.teeth);
      reverse = !a.reverse;
    } else {
      cx = spec.x;
      cy = spec.y;
      rotationDeg = spec.phaseDeg ?? 0;
      reverse = false;
    }
    out.push({
      teeth: spec.teeth,
      cx,
      cy,
      pitchRadius: r,
      outerRadius: r + depth / 2,
      toothDepth: depth,
      rotationDeg,
      durationS: spec.teeth * secondsPerTooth,
      reverse,
      tone: spec.tone,
      path: gearPath(spec.teeth, r, depth),
    });
  }
  return out;
}

/** The smallest box around a train, with a margin, as an SVG viewBox. */
export function trainViewBox(gears: PlacedGear[], margin = 4): string {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const g of gears) {
    minX = Math.min(minX, g.cx - g.outerRadius);
    minY = Math.min(minY, g.cy - g.outerRadius);
    maxX = Math.max(maxX, g.cx + g.outerRadius);
    maxY = Math.max(maxY, g.cy + g.outerRadius);
  }
  return `${(minX - margin).toFixed(1)} ${(minY - margin).toFixed(1)} ${(maxX - minX + margin * 2).toFixed(1)} ${(maxY - minY + margin * 2).toFixed(1)}`;
}

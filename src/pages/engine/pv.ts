import { clamp, smoothstep } from '../../core/math';

/** Ideal Otto cycle (γ = 1.3, r = 10.5) used for the live P-V diagram. P in bar, v = V / V_clearance. */
export const GAMMA = 1.3;
export const RATIO = 10.5;
/** Pressure multiplier from combustion (constant-volume heat addition). */
export const BURN = 2.8;

/** Diesel (dual / Sabathe) cycle: r = 18, constant-volume rise ×DIESEL_K, then constant pressure up to v = CUTOFF. */
export const RATIO_D = 18;
export const DIESEL_K = 3.0; // peak ≈ 18^1.3 × 3 ≈ 128 bar (real diesels ~120–180 bar)
export const CUTOFF = 2.3;

/** Exhaust valve opening (deg of cycle, 0 = firing TDC) — matches EX_CENTER 250 − 130 in scene.ts. */
const EVO = 120;

/** Pumping loop: exhaust-stroke back-pressure and intake-stroke depression (bar). */
const P_EX = 1.1;
const P_IN_G = 0.9; // gasoline (throttled)
const P_IN_D = 0.95; // diesel (unthrottled)

/** Gas-exchange pressure from blow-down end (200°) through intake BDC (540°); valve-overlap blend 340–380°. */
const pumping = (alpha: number, pIn: number): number => P_EX + (pIn - P_EX) * smoothstep(340, 380, alpha);

export type FuelMode = 'gasoline' | 'diesel';
export const ratioOf = (mode: FuelMode): number => (mode === 'diesel' ? RATIO_D : RATIO);

const compR = (r: number, v: number): number => Math.pow(r / v, GAMMA);
const comp = (v: number): number => compR(RATIO, v);

/** Volume ratio v (1 at TDC … ratio at BDC) from normalised piston displacement 0..1. */
export const volume = (disp01: number, mode: FuelMode = 'gasoline'): number => 1 + (ratioOf(mode) - 1) * clamp(disp01, 0, 1);

function pressureDiesel(alpha: number, v: number): number {
  const R = RATIO_D;
  const pk = P_IN_D * compR(R, 1) * DIESEL_K;
  const expand = (vv: number): number => (vv <= CUTOFF ? pk : pk * Math.pow(CUTOFF / vv, GAMMA));
  if (alpha >= 200 && alpha < 540) return pumping(alpha, P_IN_D);
  const p = P_IN_D * compR(R, v); // compression starts from intake pressure at BDC
  if (alpha >= 540) {
    if (alpha < 706) return p;
    return p * (1 + (DIESEL_K - 1) * smoothstep(-14, 4, alpha - 720));
  }
  // expansion; blow-down starts at exhaust-valve opening (EVO 120°) and reaches exhaust back-pressure by 200°
  const pe = alpha < 180 ? Math.max(expand(v), p) : expand(v);
  return P_EX + (pe - P_EX) * (1 - smoothstep(EVO, 200, alpha));
}

/** Cylinder pressure (bar) for cycle angle `alpha` (deg, 0 = firing TDC) and volume ratio `v`. */
export function pressure(alpha: number, v: number, mode: FuelMode = 'gasoline'): number {
  if (mode === 'diesel') return pressureDiesel(alpha, v);
  if (alpha >= 200 && alpha < 540) return pumping(alpha, P_IN_G); // exhaust ≈1.1 → intake ≈0.9 bar
  const p = P_IN_G * comp(v); // compression starts from intake pressure at BDC
  if (alpha >= 540) {
    if (alpha < 704) return p;
    return p * (1 + (BURN - 1) * smoothstep(-8, 15, alpha - 720));
  }
  // expansion; blow-down starts at exhaust-valve opening (EVO 120°) and reaches exhaust back-pressure by 200°
  const pe = alpha < 180 ? p * (1 + (BURN - 1) * smoothstep(-8, 15, alpha)) : p * BURN;
  return P_EX + (pe - P_EX) * (1 - smoothstep(EVO, 200, alpha));
}

/** Flat [v, P, ...] polylines for the static cycle outline. */
export function cyclePath(n = 48): number[] {
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const v = RATIO + (1 - RATIO) * (i / n);
    pts.push(v, comp(v));
  }
  pts.push(1, comp(1) * BURN);
  for (let i = 1; i <= n; i++) {
    const v = 1 + (RATIO - 1) * (i / n);
    pts.push(v, comp(v) * BURN);
  }
  return pts;
}

/** Static outline of the diesel (Sabathe) cycle. */
export function cyclePathDiesel(n = 48): number[] {
  const R = RATIO_D;
  const pk = compR(R, 1) * DIESEL_K;
  const pts: number[] = [];
  for (let i = 0; i <= n; i++) {
    const v = R + (1 - R) * (i / n);
    pts.push(v, compR(R, v));
  }
  pts.push(1, pk); // constant-volume heat addition
  pts.push(CUTOFF, pk); // constant-pressure heat addition
  for (let i = 1; i <= n; i++) {
    const v = CUTOFF + (R - CUTOFF) * (i / n);
    pts.push(v, pk * Math.pow(CUTOFF / v, GAMMA));
  }
  return pts;
}

import { clamp, clamp01, damp, easeInOut } from '../../core/math';

export type RunState = 'off' | 'starting' | 'running' | 'stopping';
export type EngineType = 'turbojet' | 'turbofan' | 'turboprop';

/** Free power turbine rpm at 100 %. */
export const TURBINE_RPM_MAX = 18000;
/** Reduction-gearbox ratio (power turbine : propeller): two identical planetary stages, (1 + 40/14)^2 = (54/14)^2 (Zs 14, Zr 40). */
export const GEAR_RATIO = (54 / 14) ** 2;
/** Max prop rpm (turboprop, at 100 % N1 equivalent) = turbine rpm / actual gear ratio (~1,210). */
export const PROP_RPM_MAX = TURBINE_RPM_MAX / GEAR_RATIO;
/** Per-type full-power thrust (kN) incl. afterburner for the turbojet. */
export const MAX_THRUST: Record<EngineType, number> = { turbojet: 55, turbofan: 130, turboprop: 42 };

/** Throttle fraction at IDLE. */
export const IDLE_THROTTLE = 0.2;

/** Compressor-exit temperature rise coefficient (K at n2 = 1) per type: OPR about 36 / 13 / 15 at takeoff (eta_c 0.88). */
const TC_COEF: Record<EngineType, number> = { turbofan: 585, turbojet: 355, turboprop: 383 };
/** Full-fuel turbine inlet temperature (deg C) at ground idle (n2 = IDLE_N2) and at takeoff (n2 = 1), per type. */
const TIT_IDLE: Record<EngineType, number> = { turbofan: 710, turbojet: 650, turboprop: 680 };
const TIT_TO: Record<EngineType, number> = { turbofan: 1500, turbojet: 1155, turboprop: 1350 };
/** N2 fraction at idle throttle (see EngineSim.n2Target). */
const IDLE_N2 = 0.62;

/** Compressor discharge temperature (deg C) at spool fraction `n2`. */
export function tcAt(type: EngineType, n2: number): number {
  return 15 + TC_COEF[type] * n2 * n2;
}
/** Full-fuel turbine inlet temperature (deg C) at spool fraction `n2`. */
export function titAt(type: EngineType, n2: number): number {
  const a3 = IDLE_N2 ** 3;
  const g = (n2 * n2 * n2 - a3) / (1 - a3); // 0 at idle, 1 at takeoff (extrapolated below idle for the start-up)
  return TIT_IDLE[type] + (TIT_TO[type] - TIT_IDLE[type]) * g;
}

const CP_AIR = 1.005;
const CP_GAS = 1.15;
const ETA_MECH = 0.99;
/** Extra shaft work per type (K of core air at full N1): fan + LPC share (turbofan), free power turbine (turboprop). */
const EXTRA_WORK_K: Record<EngineType, number> = { turbofan: 150, turbojet: 0, turboprop: 300 };
/** Temperature drop across the turbines (K): compressor work (+ fan / prop work) / (cp_gas ratio * eta_mech). */
export function turbineDrop(type: EngineType, n1: number, n2: number): number {
  return ((CP_AIR / (CP_GAS * ETA_MECH)) * (TC_COEF[type] * n2 * n2 + EXTRA_WORK_K[type] * n1 * n1));
}

/**
 * Simplified two-spool turbofan model. All plausible-but-not-exact; n1/n2 are 0..1 (fractions of 100 %).
 * No allocations in `step`.
 */
export class EngineSim {
  state: RunState = 'off';
  throttle = IDLE_THROTTLE;
  n1 = 0;
  n2 = 0;
  /** Smoothed fuel on factor 0..1. */
  fuelOn = 0;
  lit = false;
  /** Exhaust gas temperature, deg C. */
  egt = 15;
  startT = 0;
  type: EngineType = 'turbofan';
  /** Afterburner switch (turbojet only). */
  afterburner = false;
  /** Smoothed afterburner lit factor 0..1. */
  ab = 0;

  start(): void {
    if (this.state === 'off') {
      this.state = 'starting';
      this.startT = 0;
      this.lit = false;
    } else if (this.state === 'stopping' && this.n2 > 0.2) {
      this.state = 'running';
      this.lit = true;
    }
  }

  stop(): void {
    if (this.state === 'running' || this.state === 'starting') {
      this.state = 'stopping';
      this.lit = false;
    }
  }

  /** Can the START button do something right now? */
  get canStart(): boolean {
    return this.state === 'off' || (this.state === 'stopping' && this.n2 > 0.2);
  }

  get u(): number {
    return clamp01((this.throttle - IDLE_THROTTLE) / (1 - IDLE_THROTTLE));
  }
  get n1Target(): number {
    if (this.type === 'turbojet') return this.n2Target;
    if (this.type === 'turboprop') return 0.4 + 0.6 * Math.pow(this.u, 0.9);
    return 0.24 + 0.76 * Math.pow(this.u, 1.15);
  }
  get n2Target(): number {
    return 0.62 + 0.38 * this.u;
  }
  /** Share of thrust from the fan / propeller (rest is core jet). */
  get fanShare(): number {
    return this.type === 'turbojet' ? 0 : this.type === 'turboprop' ? 0.9 : 0.8;
  }
  /** Propeller rpm (turboprop). */
  get propRpm(): number {
    return this.n1 * PROP_RPM_MAX;
  }

  step(dt: number): void {
    const n1T = this.n1Target;
    const n2T = this.n2Target;
    switch (this.state) {
      case 'off':
        this.n1 = 0;
        this.n2 = 0;
        this.fuelOn = 0;
        break;
      case 'starting': {
        this.startT += dt;
        if (this.startT < 1.8) {
          // starter motor spins N2 up to 20 %
          this.n2 = 0.2 * easeInOut(this.startT / 1.8);
          // free-turbine turboprop: prop/power turbine barely turn until gas flows after light-off
          this.n1 = this.n2 * (this.type === 'turboprop' ? 0.05 : 0.35);
          this.lit = false;
          this.fuelOn = 0;
        } else {
          this.lit = true; // ignition at 20 % N2
          this.fuelOn = damp(this.fuelOn, 1, 6, dt);
          this.n2 = damp(this.n2, n2T, 1 / 0.9, dt);
          this.n1 = damp(this.n1, n1T, 1 / 1.3, dt);
          if (this.startT >= 4.0) this.state = 'running';
        }
        break;
      }
      case 'running':
        this.lit = true;
        this.fuelOn = damp(this.fuelOn, 1, 6, dt);
        // spool-up slower than spool-down; N1 (big fan) is heavier than N2
        this.n2 = damp(this.n2, n2T, 1 / (n2T > this.n2 ? 1.8 : 1.2), dt);
        this.n1 = damp(this.n1, n1T, 1 / (n1T > this.n1 ? 2.4 : 1.6), dt);
        break;
      case 'stopping':
        this.lit = false;
        this.fuelOn = damp(this.fuelOn, 0, 8, dt);
        this.n2 = damp(this.n2, 0, 1 / 3.5, dt);
        this.n1 = damp(this.n1, 0, 1 / 4.5, dt);
        if (this.n2 < 0.004 && this.n1 < 0.004) {
          this.n1 = 0;
          this.n2 = 0;
          this.state = 'off';
        }
        break;
    }
    // single-spool turbojet: one shaft => N1 == N2
    if (this.type === 'turbojet') this.n1 = this.n2;
    const abT = this.type === 'turbojet' && this.afterburner && this.state === 'running' && this.u > 0.55 ? 1 : 0;
    this.ab = damp(this.ab, abT, abT > this.ab ? 4 : 5, dt);
    if (this.ab < 0.002 && abT === 0) this.ab = 0;
    // EGT from the turbine work balance: the turbine must supply the compressor work (plus fan/LPC share or power-turbine work),
    // dT_turb = cp_air/(cp_gas*eta_mech) * (compressor dT + extra shaft work expressed as K of core air).
    const egtT = 15 + this.fuelOn * (titAt(this.type, this.n2) - turbineDrop(this.type, this.n1, this.n2) - 15); // measured before the afterburner
    this.egt = damp(this.egt, egtT, egtT > this.egt ? 1 / 1.2 : 1 / 2.5, dt);
  }

  /** Compressor discharge temperature (deg C). */
  get tc(): number {
    return tcAt(this.type, this.n2);
  }
  /** Turbine inlet temperature (deg C); equals `tc` when no fuel burns. */
  get tb(): number {
    const tit = titAt(this.type, this.n2);
    return this.tc + this.fuelOn * (tit - this.tc);
  }
  /** Total thrust incl. propeller equivalent thrust (kN). */
  get thrustKN(): number {
    switch (this.type) {
      case 'turbojet':
        return 55 * Math.pow(clamp(this.n2, 0, 1.1), 3) * this.fuelOn * (1 + 0.6 * this.ab);
      case 'turboprop':
        return 42 * Math.pow(clamp(this.n1, 0, 1.1), 2.2) * this.fuelOn;
      default:
        return 130 * Math.pow(clamp(this.n1, 0, 1.1), 2.4) * this.fuelOn;
    }
  }
  get thrustFanKN(): number {
    return this.thrustKN * this.fanShare;
  }
  get fuelKgH(): number {
    const n4 = Math.pow(this.n2, 4);
    switch (this.type) {
      case 'turbojet':
        return this.fuelOn * (400 + 5000 * n4 + 14000 * this.ab);
      case 'turboprop':
        return this.fuelOn * (180 + 1100 * n4);
      default:
        return this.fuelOn * (400 + 4000 * n4);
    }
  }
  /** Thrust-specific fuel consumption, kg/(kN*h). NaN when thrust is negligible. */
  get tsfc(): number {
    const t = this.thrustKN;
    return t > 1.5 ? this.fuelKgH / t : NaN;
  }
}

// ----------------------------------------------------------------- Brayton T-s
const T1 = 288.15;
const CP = 1.005;
const R = 0.287;
const ETA_C = 0.88;
const ETA_T = 0.9;

/** Points per leg: compress, heat, expand, reject. Closed path => 4 legs sharing endpoints. */
export const CYCLE_LEGS = [4, 14, 4, 14] as const;
export const CYCLE_POINTS = CYCLE_LEGS[0] + CYCLE_LEGS[1] + CYCLE_LEGS[2] + CYCLE_LEGS[3];

/**
 * Fill `out` ([s0,T0,s1,T1...], length 2*CYCLE_POINTS) with the real (lossy) Brayton cycle in T-s
 * coordinates (s relative, kJ/kg/K; T in K). `tcC`, `tbC` = compressor exit and turbine inlet in deg C.
 */
export function fillCycle(out: Float64Array, tcC: number, tbC: number): void {
  const T2 = Math.max(tcC + 273.15, T1 + 5);
  const T3 = Math.max(tbC + 273.15, T2 + 1);
  const T2s = T1 + ETA_C * (T2 - T1);
  const pr = Math.pow(T2s / T1, 3.5);
  const s2 = CP * Math.log(T2 / T1) - R * Math.log(pr);
  const s3 = s2 + CP * Math.log(T3 / T2);
  const T4s = T3 / Math.pow(pr, 0.2857);
  const T4 = T3 - ETA_T * (T3 - T4s);
  const s4 = CP * Math.log(T4 / T1);
  let k = 0;
  const put = (s: number, t: number): void => {
    out[k++] = s;
    out[k++] = t;
  };
  const [a, b, c, d] = CYCLE_LEGS;
  for (let i = 0; i < a; i++) {
    const f = i / a;
    put(f * s2, T1 + f * (T2 - T1)); // 1 -> 2 (near vertical)
  }
  for (let i = 0; i < b; i++) {
    const f = i / b;
    const t = T2 * Math.pow(T3 / T2, f);
    put(s2 + CP * Math.log(t / T2), t); // 2 -> 3 isobaric
  }
  for (let i = 0; i < c; i++) {
    const f = i / c;
    put(s3 + f * (s4 - s3), T3 + f * (T4 - T3)); // 3 -> 4
  }
  for (let i = 0; i < d; i++) {
    const f = i / d;
    const t = T4 * Math.pow(T1 / T4, f);
    put(CP * Math.log(t / T1), t); // 4 -> 1 isobaric at ambient pressure
  }
}

/** Which cycle leg (0..3) a continuous index `idx` (0..CYCLE_POINTS) falls on. */
export function cycleLeg(idx: number): number {
  let acc = 0;
  for (let i = 0; i < 4; i++) {
    acc += CYCLE_LEGS[i];
    if (idx < acc) return i;
  }
  return 3;
}

/** Overall pressure ratio implied by compressor exit temperature (deg C). */
export function overallPressureRatio(tcC: number): number {
  const T2 = tcC + 273.15;
  if (T2 <= T1 + 0.5) return 1;
  return Math.pow((T1 + ETA_C * (T2 - T1)) / T1, 3.5);
}

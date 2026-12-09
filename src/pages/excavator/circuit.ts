/**
 * Live hydraulic circuit schematic (ISO 1219 flavoured, simplified).
 * engine -> variable pump (+ relief) -> main control valve (4 spools) -> actuators -> tank.
 * The caller writes into `state` every frame and calls `update(dt)`; DOM writes are throttled
 * (attributes ~15 Hz, dash flow ~30 Hz) and only happen when the displayed value changed.
 */
import { RELIEF_BAR } from './hydraulics';

const NS = 'http://www.w3.org/2000/svg';
const ROW0 = 130;
const PITCH = 84;
const NAMES = ['붐', '암', '버킷', '선회'];
const BUS_P = 56;
const BUS_T = 12;
const SW = 24; // spool box width

export interface CircuitState {
  /** Pump supply / total demand (L/min) and engine rpm. */
  pump: number; demand: number; rpm: number;
  /** Per actuator [boom, arm, bucket, swing]: command direction (+1 extend, -1 retract, 0 neutral). */
  cmd: Int8Array;
  /** Actual flow (L/min). */
  flow: Float32Array;
  /** Working pressure (bar). */
  bar: Float32Array;
  /** Cylinder extension 0..1. */
  ext: Float32Array;
  /** True when the load pressure sits on the rod side (used while holding). */
  rod: Uint8Array;
}

// colour ramp: cold (blue) -> accent (orange) -> hot (red)
const NC = 24;
const RAMP: string[] = [];
(() => {
  const c0 = [79, 195, 247], c1 = [255, 122, 26], c2 = [255, 77, 46];
  for (let i = 0; i < NC; i++) {
    const t = i / (NC - 1);
    const [a, b, u] = t < 0.6 ? [c0, c1, t / 0.6] : [c1, c2, (t - 0.6) / 0.4];
    RAMP.push(`rgb(${Math.round(a[0] + (b[0] - a[0]) * u)},${Math.round(a[1] + (b[1] - a[1]) * u)},${Math.round(a[2] + (b[2] - a[2]) * u)})`);
  }
})();
const colIdx = (bar: number): number => Math.max(0, Math.min(NC - 1, Math.round((bar / RELIEF_BAR) * (NC - 1))));

interface Line {
  el: SVGPathElement;
  code: number; // -1 idle, else colour idx (+100 when dashing)
  speed: number; // signed units/s (negative = along path direction)
  off: number;
  shown: number;
}

const arrow = (x1: number, y1: number, x2: number, y2: number): string => {
  const dx = x2 - x1, dy = y2 - y1;
  const d = Math.hypot(dx, dy) || 1;
  const ux = dx / d, uy = dy / d;
  const bx = x2 - ux * 5, by = y2 - uy * 5;
  return `<path d="M${x1} ${y1}L${x2} ${y2}"/><path class="hc-head" d="M${x2} ${y2}L${bx - uy * 2.6} ${by + ux * 2.6}L${bx + uy * 2.6} ${by - ux * 2.6}Z"/>`;
};

export interface Circuit {
  el: HTMLElement;
  state: CircuitState;
  update(dt: number): void;
}

export function createCircuit(): Circuit {
  const state: CircuitState = {
    pump: 0, demand: 0, rpm: 0,
    cmd: new Int8Array(4), flow: new Float32Array(4), bar: new Float32Array(4), ext: new Float32Array(4), rod: new Uint8Array(4),
  };

  // ---- build markup
  let g = '';
  const lineDefs: string[] = [];
  const path = (id: string, d: string): void => { g += `<path id="${id}" class="hc-line" d="${d}"/>`; lineDefs.push(id); };
  path('pbus', `M200 43V64H${BUS_P}V${ROW0 + 3 * PITCH + 56}`);
  path('tbus', `M${BUS_T} 101V470`);
  path('rout', `M24 101H${BUS_T}`);
  path('rin', `M${BUS_P} 101H42`);
  for (let i = 0; i < 4; i++) {
    const y = ROW0 + PITCH * i;
    const ax = i === 3 ? 225 : 200, bx = i === 3 ? 249 : 270;
    path(`pb${i}`, `M${BUS_P} ${y + 56}H123V${y + 48}`);
    path(`la${i}`, `M135 ${y + 22}V${y + 14}H${ax}V${y + 30}`);
    path(`lb${i}`, `M123 ${y + 22}V${y + 6}H${bx}V${y + 30}`);
    path(`tl${i}`, `M135 ${y + 48}V${y + 62}H${BUS_T}`);
  }
  // actuators + valves (drawn after lines)
  for (let i = 0; i < 4; i++) {
    const y = ROW0 + PITCH * i;
    const ax = i === 3 ? 225 : 200, bx = i === 3 ? 249 : 270;
    g += `<g class="hc-valve"><g class="hc-spool" id="sp${i}">`;
    g += `<rect class="hc-box" x="${93}" y="${y + 22}" width="${SW}" height="26"/><rect class="hc-box" x="${117}" y="${y + 22}" width="${SW}" height="26"/><rect class="hc-box" x="${141}" y="${y + 22}" width="${SW}" height="26"/>`;
    g += `<g class="hc-arr">${arrow(99, y + 44, 99, y + 27)}${arrow(111, y + 27, 111, y + 44)}`;
    g += `<path d="M123 ${y + 22}V${y + 28}M120 ${y + 28}H126M135 ${y + 22}V${y + 28}M132 ${y + 28}H138M123 ${y + 48}V${y + 42}M120 ${y + 42}H126M135 ${y + 48}V${y + 42}M132 ${y + 42}H138"/>`;
    g += `${arrow(147, y + 44, 159, y + 27)}${arrow(147, y + 27, 159, y + 44)}</g></g>`;
    g += `<rect class="hc-win" id="wn${i}" x="117" y="${y + 22}" width="${SW}" height="26"/></g>`;
    g += `<text class="hc-name" x="93" y="${y + 17}">${NAMES[i]}</text>`;
    if (i < 3) {
      if (i === 0) g += `<rect class="hc-barrel hc-ghost" x="193" y="${y + 33}" width="95" height="16"/>`;
      g += `<rect class="hc-barrel" x="190" y="${y + 30}" width="95" height="16"/>`;
      g += `<path class="hc-rod" id="rd${i}" d=""/><rect class="hc-piston" id="pi${i}" x="198" y="${y + 31}" width="4" height="14"/>`;
      g += `<circle class="hc-pin" cx="186" cy="${y + 38}" r="3"/><circle class="hc-pin" id="pe${i}" cx="300" cy="${y + 38}" r="3"/>`;
      if (i === 0) g += `<text class="hc-x2" x="300" y="${y + 28}">×2</text>`;
    } else {
      g += `<circle class="hc-barrel" cx="237" cy="${y + 40}" r="14"/><text class="hc-m" x="237" y="${y + 44}" text-anchor="middle">M</text>`;
    }
    g += `<text class="hc-port" x="${ax + 4}" y="${y + 26}">${i === 3 ? 'A' : 'H'}</text><text class="hc-port" x="${bx + 4}" y="${y + 26}">${i === 3 ? 'B' : 'R'}</text>`;
    g += `<text class="hc-val" id="vl${i}" x="190" y="${y + 62}">0 bar · 0 L/min</text>`;
  }
  // engine, pump
  g += `<rect class="hc-box hc-eng" x="96" y="10" width="60" height="36"/><text class="hc-name" x="126" y="25" text-anchor="middle">엔진</text><text class="hc-val" id="rpm" x="126" y="40" text-anchor="middle">0 rpm</text>`;
  g += `<path class="hc-shaft" d="M156 28H185"/><circle class="hc-pump" cx="200" cy="28" r="15"/>`;
  g += `<path class="hc-fill" d="M193 24H207L200 36Z"/><path class="hc-var" d="M188 40L212 16"/><path class="hc-fill hc-vh" d="M212 16L205 18L210 23Z"/>`;
  g += `<text class="hc-name" x="222" y="24">가변 펌프</text><text class="hc-val" id="pq" x="222" y="38">0 L/min</text>`;
  g += `<text class="hc-val" id="pp" x="62" y="58">P 0 bar</text>`;
  // relief valve
  g += `<g id="relief" class="hc-relief"><rect class="hc-box" x="24" y="88" width="18" height="26"/><path class="hc-arr2" d="M33 110V94"/><path class="hc-fill" d="M33 91L30 97H36Z"/><path class="hc-spring" d="M42 94L45 97L39 100L45 103L39 106L42 108" transform="translate(0 0)"/></g>`;
  g += `<text class="hc-val" id="rlt" x="62" y="106">릴리프 ${RELIEF_BAR} bar</text>`;
  // demand / supply
  g += `<text class="hc-val" id="dmt" x="215" y="80">요구 0 / 공급 0</text><rect class="hc-bar-bg" x="215" y="86" width="115" height="8"/><rect class="hc-bar-fill" id="dmb" x="215" y="86" width="0" height="8"/><path class="hc-mark" d="M${215 + 115 * (2 / 3)} 83V97"/>`;
  // tank
  g += `<path class="hc-tank" d="M0 470V486H28V470"/><text class="hc-name" x="34" y="484">탱크</text>`;

  const wrap = document.createElement('div');
  wrap.className = 'exc-circuit';
  wrap.innerHTML = `<svg viewBox="0 0 340 500" role="img" aria-label="유압 회로도">${g}</svg>`;
  const svg = wrap.firstElementChild as SVGSVGElement;
  void NS;
  const $ = <T extends Element>(id: string): T => svg.querySelector('#' + id) as unknown as T;

  const lines: Record<string, Line> = {};
  for (const id of lineDefs) lines[id] = { el: $<SVGPathElement>(id), code: -2, speed: 0, off: 0, shown: 0 };
  const lineList = Object.values(lines);
  const spools = [0, 1, 2, 3].map((i) => $<SVGGElement>('sp' + i));
  const wins = [0, 1, 2, 3].map((i) => $<SVGRectElement>('wn' + i));
  const vals = [0, 1, 2, 3].map((i) => $<SVGTextElement>('vl' + i));
  const pis = [0, 1, 2].map((i) => $<SVGRectElement>('pi' + i));
  const rds = [0, 1, 2].map((i) => $<SVGPathElement>('rd' + i));
  const pes = [0, 1, 2].map((i) => $<SVGCircleElement>('pe' + i));
  const rpmT = $<SVGTextElement>('rpm');
  const pqT = $<SVGTextElement>('pq');
  const ppT = $<SVGTextElement>('pp');
  const rlT = $<SVGTextElement>('rlt');
  const dmT = $<SVGTextElement>('dmt');
  const dmB = $<SVGRectElement>('dmb');
  const relief = $<SVGGElement>('relief');
  const SHIFT = ['translateX(24px)', 'translateX(0px)', 'translateX(-24px)']; // retract / neutral / extend

  const lastCmd = [9, 9, 9, 9];
  const lastExt = [-1, -1, -1];
  const lastTxt = ['', '', '', ''];
  let lastRpm = -1, lastPq = -1, lastPp = -1, lastDm = '', lastBarW = -1, lastOpen = -1;

  const setLine = (l: Line, bar: number, active: boolean, spd: number): void => {
    const code = bar < 0 ? -1 : colIdx(bar) + (active ? 100 : 0);
    l.speed = active ? spd : 0;
    if (code === l.code) return;
    l.code = code;
    const st = l.el.style;
    if (code < 0) { st.stroke = ''; st.strokeDasharray = ''; st.opacity = ''; return; }
    st.stroke = RAMP[code % 100];
    st.strokeDasharray = code >= 100 ? '7 5' : '';
    st.opacity = '1';
  };

  let t15 = 0;
  let t30 = 0;

  function tick(): void {
    const s = state;
    let pumpBar = 22;
    let anyMove = false;
    let totalQ = 0;
    for (let i = 0; i < 4; i++) {
      if (s.cmd[i] !== 0 && s.flow[i] > 0.5) { anyMove = true; totalQ += s.flow[i]; if (s.bar[i] > pumpBar) pumpBar = s.bar[i]; }
    }
    const open = anyMove && pumpBar >= RELIEF_BAR - 3 ? 1 : 0;
    const busSpd = Math.min(90, 14 + totalQ * 0.35);
    setLine(lines.pbus, anyMove ? pumpBar : pumpBar, anyMove, -busSpd);
    setLine(lines.tbus, anyMove ? 8 : -1, anyMove, -busSpd);
    setLine(lines.rin, open ? RELIEF_BAR : -1, open === 1, -50);
    setLine(lines.rout, open ? 20 : -1, open === 1, -50);

    for (let i = 0; i < 4; i++) {
      const c = s.cmd[i];
      const q = s.flow[i];
      const mv = c !== 0 && q > 0.5;
      const spd = Math.min(90, 12 + q * 0.6);
      const la = lines['la' + i], lb = lines['lb' + i];
      if (mv) {
        const pa = c > 0;
        setLine(pa ? la : lb, s.bar[i], true, -spd);
        setLine(pa ? lb : la, 6, true, spd);
        setLine(lines['pb' + i], pumpBar, true, -spd);
        setLine(lines['tl' + i], 6, true, -spd);
      } else {
        // holding: the loaded side stays pressurised (static colour), the rest is idle
        const hold = s.bar[i] > 60 && i < 3;
        const rod = s.rod[i] === 1;
        setLine(la, hold && !rod ? s.bar[i] : -1, false, 0);
        setLine(lb, hold && rod ? s.bar[i] : -1, false, 0);
        setLine(lines['pb' + i], -1, false, 0);
        setLine(lines['tl' + i], -1, false, 0);
      }
      if (c !== lastCmd[i]) {
        lastCmd[i] = c;
        spools[i].style.transform = SHIFT[c + 1];
        wins[i].classList.toggle('on', c !== 0);
      }
      const bar = Math.round(s.bar[i] / 5) * 5, lp = Math.round(q);
      const txt = bar + ' bar · ' + lp + ' L/min';
      if (txt !== lastTxt[i]) { lastTxt[i] = txt; vals[i].textContent = txt; }
      if (i < 3) {
        const e = Math.round(s.ext[i] * 64);
        if (e !== lastExt[i]) {
          lastExt[i] = e;
          const px = 198 + e;
          pis[i].setAttribute('x', String(px));
          const re = 300 + e * 0.5;
          const y = ROW0 + PITCH * i + 38;
          rds[i].setAttribute('d', `M${px + 4} ${y}H${re}`);
          pes[i].setAttribute('cx', String(re));
        }
      }
    }
    const rpm = Math.round(s.rpm / 10) * 10;
    if (rpm !== lastRpm) { lastRpm = rpm; rpmT.textContent = rpm + ' rpm'; }
    const pq = Math.round(s.pump);
    if (pq !== lastPq) { lastPq = pq; pqT.textContent = pq + ' L/min'; }
    const pp = Math.round(pumpBar / 5) * 5;
    if (pp !== lastPp) { lastPp = pp; ppT.textContent = 'P ' + pp + ' bar'; }
    if (open !== lastOpen) {
      lastOpen = open;
      relief.classList.toggle('open', open === 1);
      rlT.textContent = open ? `릴리프 열림 · ${RELIEF_BAR} bar` : `릴리프 ${RELIEF_BAR} bar`;
      rlT.classList.toggle('hot', open === 1);
    }
    const dm = Math.round(s.demand), sp = Math.round(s.pump);
    const dtx = '요구 ' + dm + ' / 공급 ' + sp;
    if (dtx !== lastDm) {
      lastDm = dtx;
      dmT.textContent = dtx;
      dmT.classList.toggle('hot', s.demand > s.pump);
      dmB.classList.toggle('over', s.demand > s.pump);
    }
    const bw = Math.round(Math.min(1, s.demand / Math.max(1, s.pump * 1.5)) * 115);
    if (bw !== lastBarW) { lastBarW = bw; dmB.setAttribute('width', String(bw)); }
  }

  function update(dt: number): void {
    for (const l of lineList) if (l.speed !== 0) l.off += l.speed * dt;
    t15 += dt;
    if (t15 >= 1 / 15) { t15 = 0; tick(); }
    t30 += dt;
    if (t30 >= 1 / 30) {
      t30 = 0;
      for (const l of lineList) {
        if (l.speed === 0) continue;
        const o = Math.round((l.off % 12) * 2) / 2;
        if (o !== l.shown) { l.shown = o; l.el.style.strokeDashoffset = String(o); }
      }
    }
  }

  return { el: wrap, state, update };
}

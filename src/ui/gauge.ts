import { h } from './controls';

const NS = 'http://www.w3.org/2000/svg';
const R = 40;
const C = 2 * Math.PI * R;
const ARC = 0.75 * C; // 270° sweep

export interface CircularGaugeOptions {
  label: string;
  min: number;
  max: number;
  unit?: string;
  decimals?: number;
  value?: number;
  /** Optional colour for the arc, or a function of the 0..1 fraction. */
  color?: string | ((frac: number) => string);
}
export interface Gauge {
  el: HTMLElement;
  set(v: number): void;
}

/** 270° circular gauge with a mono readout. `set` is cheap (only touches DOM on change). */
export function circularGauge(o: CircularGaugeOptions): Gauge {
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 100 100');
  svg.setAttribute('role', 'img');
  svg.setAttribute('aria-label', o.label);
  const mk = (cls: string): SVGCircleElement => {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', '50');
    c.setAttribute('cy', '50');
    c.setAttribute('r', String(R));
    c.setAttribute('class', cls);
    c.setAttribute('transform', 'rotate(135 50 50)');
    return c;
  };
  const track = mk('gauge-track');
  track.setAttribute('stroke-dasharray', `${ARC} ${C}`);
  const fill = mk('gauge-fill');
  fill.setAttribute('stroke-dasharray', `0 ${C}`);
  const val = document.createElementNS(NS, 'text');
  val.setAttribute('class', 'gauge-val');
  val.setAttribute('x', '50');
  val.setAttribute('y', '54');
  const unit = document.createElementNS(NS, 'text');
  unit.setAttribute('class', 'gauge-unit');
  unit.setAttribute('x', '50');
  unit.setAttribute('y', '68');
  unit.textContent = o.unit ?? '';
  svg.append(track, fill, val, unit);

  const el = h('div', { class: 'gauge' }, [svg as unknown as Node, h('div', { class: 'gauge-label', text: o.label })]);
  let lastText = '';
  let lastDash = -1;

  const set = (v: number): void => {
    const frac = Math.min(1, Math.max(0, (v - o.min) / (o.max - o.min || 1)));
    const dash = Math.round(frac * ARC * 10) / 10;
    if (dash !== lastDash) {
      lastDash = dash;
      fill.setAttribute('stroke-dasharray', `${dash} ${C}`);
      if (o.color) fill.style.stroke = typeof o.color === 'function' ? o.color(frac) : o.color;
    }
    const text = v.toFixed(o.decimals ?? 0);
    if (text !== lastText) {
      lastText = text;
      val.textContent = text;
    }
  };
  set(o.value ?? o.min);
  return { el, set };
}

export interface BarGaugeOptions {
  label: string;
  min: number;
  max: number;
  unit?: string;
  decimals?: number;
  value?: number;
  color?: string | ((frac: number) => string);
}

/** Horizontal bar gauge with label + mono value. */
export function barGauge(o: BarGaugeOptions): Gauge {
  const fill = h('div', { class: 'bargauge-fill' });
  const val = h('span');
  const el = h('div', { class: 'bargauge' }, [
    h('div', { class: 'bargauge-head' }, [h('span', { text: o.label }), val]),
    h('div', { class: 'bargauge-track', attrs: { role: 'progressbar', 'aria-label': o.label } }, [fill]),
  ]);
  let lastText = '';
  let lastPct = -1;
  const set = (v: number): void => {
    const frac = Math.min(1, Math.max(0, (v - o.min) / (o.max - o.min || 1)));
    const pct = Math.round(frac * 1000) / 10;
    if (pct !== lastPct) {
      lastPct = pct;
      fill.style.width = `${pct}%`;
      if (o.color) fill.style.background = typeof o.color === 'function' ? o.color(frac) : o.color;
    }
    const text = v.toFixed(o.decimals ?? 0);
    if (text !== lastText) {
      lastText = text;
      val.textContent = text;
      if (o.unit) val.append(h('small', { text: o.unit }));
    }
  };
  set(o.value ?? o.min);
  return { el, set };
}

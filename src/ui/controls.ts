/** Tiny DOM helper + control components. All text is expected to be Korean. */

type Child = Node | string | null | undefined | false;

export interface HProps {
  class?: string;
  text?: string;
  attrs?: Record<string, string>;
}

/** Minimal hyperscript helper. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: HProps = {},
  children: Child[] = [],
): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  if (props.class) el.className = props.class;
  if (props.text !== undefined) el.textContent = props.text;
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) el.setAttribute(k, v);
  for (const c of children) if (c) el.append(c);
  return el;
}

// ---------------------------------------------------------------- Slider
export interface SliderOptions {
  label: string;
  min: number;
  max: number;
  step?: number;
  value: number;
  unit?: string;
  decimals?: number;
  /** Custom readout formatter (overrides decimals). */
  format?: (v: number) => string;
  onInput?: (v: number) => void;
}
export interface SliderControl {
  el: HTMLElement;
  input: HTMLInputElement;
  get(): number;
  /** Set value programmatically (does not fire onInput). */
  set(v: number): void;
  setRange(min: number, max: number, step?: number): void;
  setUnit(unit: string): void;
  setDisabled(d: boolean): void;
}

export function slider(o: SliderOptions): SliderControl {
  let unit = o.unit ?? '';
  const input = h('input', {
    class: 'slider',
    attrs: { type: 'range', min: String(o.min), max: String(o.max), step: String(o.step ?? 1), 'aria-label': o.label },
  });
  input.value = String(o.value);
  const val = h('span', { class: 'field-value' });
  const fmt = (v: number): string => (o.format ? o.format(v) : v.toFixed(o.decimals ?? 0));
  const refresh = (): void => {
    const v = Number(input.value);
    const pct = ((v - Number(input.min)) / (Number(input.max) - Number(input.min) || 1)) * 100;
    input.style.setProperty('--pct', `${pct}%`);
    val.textContent = fmt(v);
    if (unit) val.append(h('small', { text: unit }));
  };
  input.addEventListener('input', () => {
    refresh();
    o.onInput?.(Number(input.value));
  });
  const el = h('div', { class: 'field' }, [
    h('div', { class: 'field-head' }, [h('span', { class: 'field-label', text: o.label }), val]),
    input,
  ]);
  refresh();
  return {
    el,
    input,
    get: () => Number(input.value),
    set: (v) => {
      input.value = String(v);
      refresh();
    },
    setRange: (min, max, step) => {
      input.min = String(min);
      input.max = String(max);
      if (step !== undefined) input.step = String(step);
      refresh();
    },
    setUnit: (u) => {
      unit = u;
      refresh();
    },
    setDisabled: (d) => {
      input.disabled = d;
    },
  };
}

// ---------------------------------------------------------------- Toggle
export interface ToggleOptions {
  label: string;
  checked?: boolean;
  onChange?: (checked: boolean) => void;
}
export interface ToggleControl {
  el: HTMLElement;
  input: HTMLInputElement;
  get(): boolean;
  /** Set programmatically (does not fire onChange). */
  set(v: boolean): void;
}

export function toggle(o: ToggleOptions): ToggleControl {
  const input = h('input', { attrs: { type: 'checkbox', role: 'switch', 'aria-label': o.label } });
  input.checked = !!o.checked;
  input.addEventListener('change', () => o.onChange?.(input.checked));
  const el = h('label', { class: 'toggle' }, [input, h('span', { class: 'toggle-track' }), h('span', { class: 'toggle-text', text: o.label })]);
  return { el, input, get: () => input.checked, set: (v) => (input.checked = v) };
}

// ------------------------------------------------------------- Segmented
export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
}
export interface SegmentedOptions<T extends string = string> {
  options: SegmentedOption<T>[];
  value: T;
  ariaLabel: string;
  onChange?: (value: T) => void;
}
export interface SegmentedControl<T extends string = string> {
  el: HTMLElement;
  get(): T;
  /** Set programmatically (does not fire onChange). */
  set(v: T): void;
}

export function segmented<T extends string = string>(o: SegmentedOptions<T>): SegmentedControl<T> {
  let cur = o.value;
  const el = h('div', { class: 'segmented', attrs: { role: 'group', 'aria-label': o.ariaLabel } });
  const buttons = o.options.map((opt) => {
    const b = h('button', { text: opt.label, attrs: { type: 'button' } });
    b.addEventListener('click', () => {
      if (cur === opt.value) return;
      cur = opt.value;
      sync();
      o.onChange?.(cur);
    });
    el.append(b);
    return { b, value: opt.value };
  });
  const sync = (): void => {
    for (const { b, value } of buttons) b.setAttribute('aria-pressed', String(value === cur));
  };
  sync();
  return {
    el,
    get: () => cur,
    set: (v) => {
      cur = v;
      sync();
    },
  };
}

// ------------------------------------------------------------ Buttons
export interface IconButtonOptions {
  /** Inline SVG markup (see `icons`) or short text. */
  icon: string;
  /** Required accessible name (Korean). */
  label: string;
  onClick?: (ev: MouseEvent) => void;
  active?: boolean;
  /** Also show the label text next to the icon. */
  showLabel?: boolean;
}
export interface ButtonControl {
  el: HTMLButtonElement;
  setActive(a: boolean): void;
  setIcon(svg: string): void;
  setLabel(label: string): void;
}

export function iconButton(o: IconButtonOptions): ButtonControl {
  const el = h('button', { class: 'btn' + (o.showLabel ? '' : ' btn-icon'), attrs: { type: 'button', 'aria-label': o.label, title: o.label } });
  const ico = h('span', { attrs: { 'aria-hidden': 'true' } });
  ico.style.display = 'inline-flex';
  ico.innerHTML = o.icon;
  const txt = o.showLabel ? h('span', { text: o.label }) : null;
  el.append(ico);
  if (txt) el.append(txt);
  if (o.active !== undefined) el.setAttribute('aria-pressed', String(o.active));
  if (o.onClick) el.addEventListener('click', o.onClick);
  return {
    el,
    setActive: (a) => el.setAttribute('aria-pressed', String(a)),
    setIcon: (svg) => (ico.innerHTML = svg),
    setLabel: (l) => {
      el.setAttribute('aria-label', l);
      el.title = l;
      if (txt) txt.textContent = l;
    },
  };
}

/** Text button. `variant: 'primary'` = orange filled. */
export function button(label: string, onClick: (ev: MouseEvent) => void, variant: 'default' | 'primary' = 'default'): HTMLButtonElement {
  const b = h('button', { class: 'btn' + (variant === 'primary' ? ' btn-primary' : ''), text: label, attrs: { type: 'button' } });
  b.addEventListener('click', onClick);
  return b;
}

/** Common 16px icons (fill: currentColor). */
export const icons = {
  play: '<svg viewBox="0 0 16 16"><path d="M4 2.5v11l9-5.5z"/></svg>',
  pause: '<svg viewBox="0 0 16 16"><path d="M3.5 2.5h3v11h-3zM9.5 2.5h3v11h-3z"/></svg>',
  reset: '<svg viewBox="0 0 16 16"><path d="M8 2a6 6 0 1 0 5.7 4h-1.7A4.3 4.3 0 1 1 8 3.7V6l4-3.3L8 0z"/></svg>',
  step: '<svg viewBox="0 0 16 16"><path d="M3 2.5v11l7-5.5zM11 2.5h2.5v11H11z"/></svg>',
};

// ---------------------------------------------------------- Phase stepper
export interface PhaseStep {
  label: string;
  sub?: string;
}
export interface PhaseStepper {
  el: HTMLElement;
  /** Highlight step `i` (or -1 for none). Does not fire onSelect. */
  setActive(i: number): void;
  get(): number;
}

export function phaseStepper(steps: PhaseStep[], onSelect: (index: number) => void): PhaseStepper {
  const el = h('div', { class: 'stepper', attrs: { role: 'list' } });
  let active = -1;
  const btns = steps.map((s, i) => {
    const b = h('button', { attrs: { type: 'button', role: 'listitem' } }, [
      h('span', { class: 'step-num', text: String(i + 1).padStart(2, '0') }),
      h('span', { class: 'step-label', text: s.label }),
      s.sub ? h('span', { class: 'step-sub', text: s.sub }) : null,
    ]);
    b.addEventListener('click', () => onSelect(i));
    el.append(b);
    return b;
  });
  return {
    el,
    get: () => active,
    setActive(i) {
      if (i === active) return;
      active = i;
      btns.forEach((b, k) => (k === i ? b.setAttribute('aria-current', 'step') : b.removeAttribute('aria-current')));
    },
  };
}

// ----------------------------------------------------------------- Card
export interface Card {
  el: HTMLElement;
  body: HTMLElement;
  setTitle(t: string): void;
}

/** Rail card with a mono caption header. */
export function card(title: string, index?: string): Card {
  const t = h('span', { class: 'card-title' }, [index ? h('b', { text: index }) : null, document.createTextNode(title)]);
  const body = h('div', { class: 'card-body' });
  const el = h('section', { class: 'card' }, [h('div', { class: 'card-head' }, [t]), body]);
  return {
    el,
    body,
    setTitle: (s) => {
      t.lastChild!.textContent = s;
    },
  };
}

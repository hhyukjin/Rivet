import { h } from '../../ui/controls';

/** Control axes, each in [-1, 1]. */
export interface Axes {
  /** +1 = slew left (counter-clockwise). */
  slew: number;
  /** +1 = trolley out. */
  trolley: number;
  /** +1 = hoist up. */
  hoist: number;
}

const newAxes = (): Axes => ({ slew: 0, trolley: 0, hoist: 0 });

export interface Joystick {
  el: HTMLElement;
  x: number;
  /** +y = up (away from the operator). */
  y: number;
  dispose(): void;
}

export interface JoystickLabels {
  up: string;
  down: string;
  left: string;
  right: string;
}

function lbl(cls: string, text: string): HTMLElement {
  const e = h('span', { class: 'cr-joy-l cr-joy-' + cls });
  e.innerHTML = text;
  return e;
}

/** Virtual joystick usable with mouse, touch and pen (pointer events). */
export function createJoystick(title: string, labels: JoystickLabels): Joystick {
  const knob = h('div', { class: 'cr-joy-knob' });
  const base = h('div', { class: 'cr-joy-base' }, [lbl('up', labels.up), lbl('down', labels.down), lbl('left', labels.left), lbl('right', labels.right), knob]);
  const el = h('div', { class: 'cr-joy', attrs: { role: 'group', 'aria-label': title } }, [base, h('div', { class: 'cr-joy-title', text: title })]);
  const state: Joystick = { el, x: 0, y: 0, dispose: () => undefined };
  let pid = -1;
  const move = (ev: PointerEvent): void => {
    const r = base.getBoundingClientRect();
    const rad = r.width / 2;
    let dx = (ev.clientX - (r.left + rad)) / (rad * 0.62);
    let dy = (ev.clientY - (r.top + rad)) / (rad * 0.62);
    const m = Math.hypot(dx, dy);
    if (m > 1) {
      dx /= m;
      dy /= m;
    }
    state.x = dx;
    state.y = -dy;
    knob.style.transform = `translate(${dx * rad * 0.62}px, ${dy * rad * 0.62}px)`;
  };
  const release = (): void => {
    pid = -1;
    state.x = 0;
    state.y = 0;
    knob.style.transform = 'translate(0px, 0px)';
    base.classList.remove('is-held');
  };
  const down = (ev: PointerEvent): void => {
    if (pid !== -1) return;
    pid = ev.pointerId;
    base.setPointerCapture(pid);
    base.classList.add('is-held');
    move(ev);
    ev.preventDefault();
  };
  const mv = (ev: PointerEvent): void => {
    if (ev.pointerId === pid) move(ev);
  };
  const up = (ev: PointerEvent): void => {
    if (ev.pointerId === pid) release();
  };
  base.addEventListener('pointerdown', down);
  base.addEventListener('pointermove', mv);
  base.addEventListener('pointerup', up);
  base.addEventListener('pointercancel', up);
  base.addEventListener('lostpointercapture', up);
  state.dispose = () => {
    base.removeEventListener('pointerdown', down);
    base.removeEventListener('pointermove', mv);
    base.removeEventListener('pointerup', up);
    base.removeEventListener('pointercancel', up);
    base.removeEventListener('lostpointercapture', up);
  };
  return state;
}

export interface InputHandlers {
  onCamera(): void;
  onReset(): void;
  onHelp(): void;
  onHook(): void;
  onWind(): void;
}

const KEY_AXIS: Record<string, true> = { KeyQ: true, KeyE: true, KeyW: true, KeyS: true, KeyI: true, KeyK: true };

/** Keyboard + virtual joysticks -> smoothed control axes. */
export class InputController {
  readonly axes: Axes = newAxes();
  /** 1 normally, 0.3 while Shift is held (fine control). */
  fine = 1;
  private readonly target: Axes = newAxes();
  private readonly keys = new Set<string>();
  private left: Joystick | null = null;
  private right: Joystick | null = null;
  private readonly cleanups: Array<() => void> = [];

  constructor(private readonly handlers: InputHandlers) {
    const kd = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && (e.target as HTMLInputElement).type === 'text')) return;
      const c = e.code;
      if (c === 'ShiftLeft' || c === 'ShiftRight') {
        this.fine = 0.3;
        return;
      }
      if (KEY_AXIS[c]) {
        this.keys.add(c);
        e.preventDefault();
        return;
      }
      if (e.repeat) {
        if (c === 'Space') e.preventDefault();
        return;
      }
      if (c === 'KeyC') this.handlers.onCamera();
      else if (c === 'KeyR') this.handlers.onReset();
      else if (c === 'KeyH' || e.key === '?') this.handlers.onHelp();
      else if (c === 'Space') this.handlers.onHook();
      else if (c === 'KeyF') this.handlers.onWind();
      else return;
      e.preventDefault();
    };
    const ku = (e: KeyboardEvent): void => {
      if (e.code === 'ShiftLeft' || e.code === 'ShiftRight') this.fine = 1;
      this.keys.delete(e.code);
    };
    const clear = (): void => {
      this.keys.clear();
      this.fine = 1;
    };
    window.addEventListener('keydown', kd);
    window.addEventListener('keyup', ku);
    window.addEventListener('blur', clear);
    this.cleanups.push(() => {
      window.removeEventListener('keydown', kd);
      window.removeEventListener('keyup', ku);
      window.removeEventListener('blur', clear);
    });
  }

  attachJoysticks(left: Joystick, right: Joystick): void {
    this.left = left;
    this.right = right;
  }

  private static ramp(cur: number, target: number, dt: number): number {
    const rate = target === 0 ? 8 : 4;
    const d = target - cur;
    const step = rate * dt;
    return d > step ? cur + step : d < -step ? cur - step : target;
  }

  update(dt: number): void {
    const k = this.keys;
    const t = this.target;
    const key = (a: string, b: string): number => (k.has(a) ? 1 : 0) - (k.has(b) ? 1 : 0);
    const lx = this.left ? this.left.x : 0;
    const ly = this.left ? this.left.y : 0;
    const ry = this.right ? this.right.y : 0;
    const pick = (kv: number, jv: number): number => (Math.abs(jv) > 0.06 ? jv : kv);
    const c = (v: number): number => Math.max(-1, Math.min(1, v));
    // W = trolley out (away from the mast), S = trolley in; stick up = out
    t.slew = pick(c(key('KeyQ', 'KeyE')), -lx);
    t.trolley = pick(c(key('KeyW', 'KeyS')), ly);
    t.hoist = pick(c(key('KeyI', 'KeyK')), ry);
    const a = this.axes;
    a.slew = InputController.ramp(a.slew, t.slew, dt);
    a.trolley = InputController.ramp(a.trolley, t.trolley, dt);
    a.hoist = InputController.ramp(a.hoist, t.hoist, dt);
  }

  get active(): boolean {
    const t = this.target;
    return Math.abs(t.slew) + Math.abs(t.trolley) + Math.abs(t.hoist) > 0.05;
  }

  dispose(): void {
    for (const c of this.cleanups) c();
    this.cleanups.length = 0;
    this.keys.clear();
  }
}

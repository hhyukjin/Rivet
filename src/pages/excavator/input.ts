import { h } from '../../ui/controls';

/** Semantic control axes, each in [-1, 1]. */
export interface Axes {
  /** +1 = swing left (CCW seen from above). */
  swing: number;
  /** +1 = arm out (push / extend). */
  arm: number;
  /** +1 = bucket open (dump). */
  bucket: number;
  /** +1 = boom up. */
  boom: number;
  /** +1 = forward. */
  drive: number;
  /** +1 = turn left. */
  turn: number;
}

const newAxes = (): Axes => ({ swing: 0, arm: 0, bucket: 0, boom: 0, drive: 0, turn: 0 });

export interface Joystick {
  el: HTMLElement;
  /** -1..1, +x right. */
  x: number;
  /** -1..1, +y up (away from the operator). */
  y: number;
  dispose(): void;
}

export interface JoystickLabels {
  up: string;
  down: string;
  left: string;
  right: string;
}

/** Virtual joystick usable with mouse, touch and pen (pointer events). */
function lbl(cls: string, text: string): HTMLElement {
  const e = h('span', { class: 'joy-l joy-' + cls });
  e.innerHTML = text;
  return e;
}

export function createJoystick(title: string, labels: JoystickLabels): Joystick {
  const knob = h('div', { class: 'joy-knob' });
  const base = h('div', { class: 'joy-base' }, [
    lbl('up', labels.up),
    lbl('down', labels.down),
    lbl('left', labels.left),
    lbl('right', labels.right),
    knob,
  ]);
  const el = h('div', { class: 'joy', attrs: { role: 'group', 'aria-label': title } }, [base, h('div', { class: 'joy-title', text: title })]);
  const state: Joystick = { el, x: 0, y: 0, dispose: () => undefined };
  let pid = -1;

  const move = (ev: PointerEvent): void => {
    const r = base.getBoundingClientRect();
    const rad = r.width / 2;
    let dx = (ev.clientX - (r.left + rad)) / (rad * 0.62);
    let dy = (ev.clientY - (r.top + rad)) / (rad * 0.62);
    const m = Math.hypot(dx, dy);
    if (m > 1) { dx /= m; dy /= m; }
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

type PadKey = 'fwd' | 'back' | 'left' | 'right';

export interface InputHandlers {
  onCamera(): void;
  onReset(): void;
  onHelp(): void;
}

/** Keyboard + virtual joysticks + drive pad -> smoothed control axes. */
export class InputController {
  /** Smoothed, combined axes (read-only for consumers). */
  readonly axes: Axes = newAxes();
  private readonly target: Axes = newAxes();
  private readonly keys = new Set<string>();
  private readonly pad: Record<PadKey, boolean> = { fwd: false, back: false, left: false, right: false };
  private left: Joystick | null = null;
  private right: Joystick | null = null;
  private readonly cleanups: Array<() => void> = [];

  constructor(private readonly handlers: InputHandlers) {
    const kd = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || (tag === 'INPUT' && (e.target as HTMLInputElement).type === 'text')) return;
      const c = e.code;
      if (KEY_AXIS[c]) {
        this.keys.add(c);
        e.preventDefault();
        return;
      }
      if (e.repeat) return;
      if (c === 'KeyC') this.handlers.onCamera();
      else if (c === 'KeyR') this.handlers.onReset();
      else if (c === 'KeyH' || e.key === '?') this.handlers.onHelp();
      else return;
      e.preventDefault();
    };
    const ku = (e: KeyboardEvent): void => {
      this.keys.delete(e.code);
    };
    const clear = (): void => {
      this.keys.clear();
      this.pad.fwd = this.pad.back = this.pad.left = this.pad.right = false;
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

  /** Create the drive buttons (W/A/S/D pad). */
  createDrivePad(): HTMLElement {
    const mk = (key: PadKey, text: string, label: string, cls: string): HTMLButtonElement => {
      const b = h('button', { class: `pad-btn ${cls}`, text, attrs: { type: 'button', 'aria-label': label, title: label } });
      const on = (e: PointerEvent): void => {
        this.pad[key] = true;
        b.setPointerCapture(e.pointerId);
        b.classList.add('is-held');
        e.preventDefault();
      };
      const off = (): void => {
        this.pad[key] = false;
        b.classList.remove('is-held');
      };
      b.addEventListener('pointerdown', on);
      b.addEventListener('pointerup', off);
      b.addEventListener('pointercancel', off);
      b.addEventListener('lostpointercapture', off);
      this.cleanups.push(() => {
        b.removeEventListener('pointerdown', on);
        b.removeEventListener('pointerup', off);
        b.removeEventListener('pointercancel', off);
        b.removeEventListener('lostpointercapture', off);
      });
      return b;
    };
    return h('div', { class: 'drive-pad', attrs: { role: 'group', 'aria-label': '주행 버튼' } }, [
      mk('fwd', '▲', '전진', 'pad-up'),
      mk('left', '◀', '좌회전', 'pad-left'),
      mk('back', '▼', '후진', 'pad-down'),
      mk('right', '▶', '우회전', 'pad-right'),
      h('span', { class: 'pad-cap', text: '주행' }),
    ]);
  }

  private static ramp(cur: number, target: number, dt: number): number {
    const rate = target === 0 ? 7 : Math.abs(target) > Math.abs(cur) ? 3.2 : 6;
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
    const rx = this.right ? this.right.x : 0;
    const ry = this.right ? this.right.y : 0;
    const pick = (kv: number, jv: number): number => (Math.abs(jv) > 0.06 ? jv : kv);
    t.swing = pick(key('KeyQ', 'KeyE'), -lx);
    t.arm = pick(key('KeyL', 'KeyJ'), ly);
    t.bucket = pick(key('KeyO', 'KeyU'), rx);
    t.boom = pick(key('KeyI', 'KeyK'), -ry);
    t.drive = key('KeyW', 'KeyS') + (this.pad.fwd ? 1 : 0) - (this.pad.back ? 1 : 0);
    t.turn = key('KeyA', 'KeyD') + (this.pad.left ? 1 : 0) - (this.pad.right ? 1 : 0);
    t.drive = Math.max(-1, Math.min(1, t.drive));
    t.turn = Math.max(-1, Math.min(1, t.turn));
    const a = this.axes;
    a.swing = InputController.ramp(a.swing, t.swing, dt);
    a.arm = InputController.ramp(a.arm, t.arm, dt);
    a.bucket = InputController.ramp(a.bucket, t.bucket, dt);
    a.boom = InputController.ramp(a.boom, t.boom, dt);
    a.drive = InputController.ramp(a.drive, t.drive, dt);
    a.turn = InputController.ramp(a.turn, t.turn, dt);
  }

  /** Any stick / key actively commanded (used to start the mission timer). */
  get active(): boolean {
    const t = this.target;
    return Math.abs(t.swing) + Math.abs(t.arm) + Math.abs(t.bucket) + Math.abs(t.boom) + Math.abs(t.drive) + Math.abs(t.turn) > 0.05;
  }

  dispose(): void {
    for (const c of this.cleanups) c();
    this.cleanups.length = 0;
    this.keys.clear();
  }
}

const KEY_AXIS: Record<string, true> = {
  KeyW: true, KeyS: true, KeyA: true, KeyD: true,
  KeyQ: true, KeyE: true, KeyI: true, KeyK: true,
  KeyJ: true, KeyL: true, KeyU: true, KeyO: true,
};

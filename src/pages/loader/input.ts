import { h } from '../../ui/controls';

/** Semantic control axes, each in [-1, 1]. */
export interface Axes {
  /** +1 = accelerate forward, -1 = reverse / brake. */
  drive: number;
  /** +1 = steer left (articulate hinge left). */
  turn: number;
  /** +1 = boom (lift arms) up. */
  boom: number;
  /** +1 = bucket roll-back (curl), -1 = dump. */
  bucket: number;
  /** 1 while the service brake (Space) is held. */
  brake: number;
}

const newAxes = (): Axes => ({ drive: 0, turn: 0, boom: 0, bucket: 0, brake: 0 });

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

function lbl(cls: string, text: string): HTMLElement {
  const e = h('span', { class: 'ldr-joy-l ldr-joy-' + cls });
  e.innerHTML = text;
  return e;
}

/** Virtual joystick usable with mouse, touch and pen (pointer events). */
export function createJoystick(title: string, labels: JoystickLabels): Joystick {
  const knob = h('div', { class: 'ldr-joy-knob' });
  const base = h('div', { class: 'ldr-joy-base' }, [
    lbl('up', labels.up),
    lbl('down', labels.down),
    lbl('left', labels.left),
    lbl('right', labels.right),
    knob,
  ]);
  const el = h('div', { class: 'ldr-joy', attrs: { role: 'group', 'aria-label': title } }, [base, h('div', { class: 'ldr-joy-title', text: title })]);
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

export interface InputHandlers {
  onCamera(): void;
  onReset(): void;
  onHelp(): void;
}

const KEY_AXIS: Record<string, true> = {
  KeyW: true, KeyS: true, KeyA: true, KeyD: true,
  KeyI: true, KeyK: true, KeyU: true, KeyO: true, Space: true,
};

/** Keyboard + virtual joysticks -> smoothed control axes. */
export class InputController {
  /** Smoothed, combined axes (read-only for consumers). */
  readonly axes: Axes = newAxes();
  private readonly target: Axes = newAxes();
  private readonly keys = new Set<string>();
  private left: Joystick | null = null;
  private right: Joystick | null = null;
  private readonly cleanups: Array<() => void> = [];
  /** true: steering returns to centre on release; false (default): the articulation angle is held. */
  autoCenter = false;

  constructor(private readonly handlers: InputHandlers) {
    const kd = (e: KeyboardEvent): void => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'SELECT' || (tag === 'INPUT' && (e.target as HTMLInputElement).type === 'text')) return;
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
    t.drive = pick(key('KeyW', 'KeyS'), ly);
    t.turn = pick(key('KeyA', 'KeyD'), -lx);
    // real articulated loaders keep their angle when the wheel/lever is released
    const turnCmd = this.autoCenter || Math.abs(t.turn) > 0.04 ? t.turn : this.axes.turn;
    t.boom = pick(key('KeyI', 'KeyK'), ry);
    t.bucket = pick(key('KeyU', 'KeyO'), rx);
    t.brake = k.has('Space') ? 1 : 0;
    const a = this.axes;
    a.drive = InputController.ramp(a.drive, t.drive, dt);
    // steering follows a bit slower so the hinge visibly swings
    a.turn = InputController.ramp(a.turn, turnCmd, dt * 0.75);
    a.boom = InputController.ramp(a.boom, t.boom, dt);
    a.bucket = InputController.ramp(a.bucket, t.bucket, dt);
    a.brake = t.brake;
  }

  /** Forget the held steering angle (mission reset). */
  resetSteer(): void {
    this.axes.turn = 0;
  }

  /** Any stick / key actively commanded (used to start the mission timer). */
  get active(): boolean {
    const t = this.target;
    return Math.abs(t.drive) + Math.abs(t.turn) + Math.abs(t.boom) + Math.abs(t.bucket) > 0.05;
  }

  dispose(): void {
    for (const c of this.cleanups) c();
    this.cleanups.length = 0;
    this.keys.clear();
  }
}

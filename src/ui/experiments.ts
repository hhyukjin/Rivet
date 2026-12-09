import { h } from './controls';

export interface ExperimentItem {
  id: string;
  title: string;
  hint: string;
  /** Evaluated every frame until it first returns true. */
  check(): boolean;
  /** Called once when check() passes; the returned string is frozen and persisted. */
  result(): string;
}

export interface Experiments {
  el: HTMLElement;
  /** Evaluate pending experiments (call once per frame). */
  update(): void;
  dispose(): void;
}

const PREFIX = 'rivet.exp.';

function load(key: string): Record<string, string> {
  try {
    const raw = localStorage.getItem(PREFIX + key);
    const o = raw ? (JSON.parse(raw) as unknown) : null;
    return o && typeof o === 'object' ? (o as Record<string, string>) : {};
  } catch {
    return {};
  }
}

function save(key: string, data: Record<string, string>): void {
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(data));
  } catch {
    /* storage unavailable: progress lasts for this visit only */
  }
}

/** Checklist of measured experiments. Results come from the live simulation and persist in localStorage. */
export function experiments(items: ExperimentItem[], storeKey: string): Experiments {
  const done = load(storeKey);
  const root = h('div', { class: 'exps' });
  const count = h('span', { class: 'exps-count' });
  const reset = h('button', { class: 'exps-reset', text: '기록 지우기', attrs: { type: 'button' } });
  const rows = items.map((it) => {
    const mark = h('span', { class: 'exp-mark', attrs: { 'aria-hidden': 'true' } });
    const res = h('div', { class: 'exp-result' });
    const el = h('li', { class: 'exp' }, [
      mark,
      h('div', { class: 'exp-body' }, [h('b', { class: 'exp-title', text: it.title }), h('p', { class: 'exp-hint', text: it.hint }), res]),
    ]);
    return { it, el, mark, res };
  });
  const paint = (): void => {
    let n = 0;
    for (const r of rows) {
      const v = done[r.it.id];
      const ok = v !== undefined;
      if (ok) n++;
      r.el.classList.toggle('is-done', ok);
      r.mark.textContent = ok ? '✓' : '';
      r.res.textContent = ok ? v : '';
      r.el.setAttribute('aria-label', `${r.it.title} ${ok ? '완료' : '미완료'}`);
    }
    count.textContent = `${n} / ${rows.length} 완료`;
    reset.hidden = n === 0;
  };
  const onReset = (): void => {
    for (const k of Object.keys(done)) delete done[k];
    save(storeKey, done);
    paint();
  };
  reset.addEventListener('click', onReset);
  root.append(
    h('div', { class: 'exps-head' }, [count, reset]),
    h('ol', { class: 'exps-list' }, rows.map((r) => r.el)),
    h('div', { class: 'exps-live', attrs: { 'aria-live': 'polite' } }),
  );
  paint();
  return {
    el: root,
    update(): void {
      let changed = false;
      for (const r of rows) {
        if (done[r.it.id] !== undefined) continue;
        if (r.it.check()) {
          done[r.it.id] = r.it.result();
          changed = true;
        }
      }
      if (changed) {
        save(storeKey, done);
        paint();
      }
    },
    dispose(): void {
      reset.removeEventListener('click', onReset);
    },
  };
}

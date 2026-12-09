import { h } from './controls';

export interface LayoutOptions {
  /** Rail heading, e.g. "4행정 가솔린 엔진". */
  title: string;
  subtitle?: string;
  /** Mono kicker above the title, e.g. "MODULE 01". */
  kicker?: string;
}

export interface PageLayout {
  /** The `.page` element mounted into the router root. */
  readonly el: HTMLElement;
  /** Full-bleed host for `new Viewer(canvasHost)`. */
  readonly canvasHost: HTMLElement;
  /** Scrollable rail content; append cards/gauges/charts here (after the built-in header). */
  readonly rail: HTMLElement;
  /** Top-left overlay for stage tags (use `hudTag`). */
  readonly hud: HTMLElement;
  /** Bottom floating control bar. */
  readonly controlBar: HTMLElement;
  setRailOpen(open: boolean): void;
  /** Remove the layout from the DOM. */
  dispose(): void;
}

/** True on phone-width screens (≤600px); pages use it to default 3D labels to off. */
export const isPhone = (): boolean => typeof matchMedia === 'function' && matchMedia('(max-width: 600px)').matches;

/** Build the standard page shell (canvas + rail + HUD + control bar) inside `root`. */
export function createLayout(root: HTMLElement, opts: LayoutOptions): PageLayout {
  const canvasHost = h('div', { class: 'canvas-host' });
  const hud = h('div', { class: 'hud' });
  const controlBar = h('div', { class: 'control-bar', attrs: { role: 'toolbar', 'aria-label': '시뮬레이션 컨트롤' } });
  const stage = h('div', { class: 'stage' }, [canvasHost, hud, controlBar]);

  const head = h('div', { class: 'rail-head' }, [
    opts.kicker ? h('div', { class: 'rail-kicker', text: opts.kicker }) : '',
    h('h1', { class: 'rail-title', text: opts.title }),
    opts.subtitle ? h('p', { class: 'rail-sub', text: opts.subtitle }) : '',
  ]);
  const rail = h('div', { class: 'rail-scroll' }, [head]);

  const handle = h(
    'button',
    { class: 'rail-handle', attrs: { type: 'button', 'aria-expanded': 'false', 'aria-label': '정보 패널 펼치기/접기' } },
    [h('span', { class: 'rail-handle-title', text: opts.title }), h('span', { class: 'rail-handle-chev', text: '▲' })],
  );
  const aside = h('aside', { class: 'rail', attrs: { 'aria-label': '정보 패널' } }, [handle, rail]);

  const page = h('div', { class: 'page' }, [stage, aside]);
  page.dataset.rail = 'closed';

  const setRailOpen = (open: boolean): void => {
    page.dataset.rail = open ? 'open' : 'closed';
    handle.setAttribute('aria-expanded', String(open));
  };
  const onHandle = (): void => setRailOpen(page.dataset.rail !== 'open');
  handle.addEventListener('click', onHandle);

  root.appendChild(page);

  // scroll hint: mark which edges of the control bar have hidden content (CSS draws a fade there)
  const updateFade = (): void => {
    const el = controlBar;
    const mx = el.scrollWidth - el.clientWidth;
    const my = el.scrollHeight - el.clientHeight;
    const set = (k: string, on: boolean): void => {
      if (on) el.dataset[k] = '1';
      else delete el.dataset[k];
    };
    set('fadeL', mx > 2 && el.scrollLeft > 2);
    set('fadeR', mx > 2 && el.scrollLeft < mx - 2);
    set('fadeT', my > 2 && el.scrollTop > 2);
    set('fadeB', my > 2 && el.scrollTop < my - 2);
  };
  controlBar.addEventListener('scroll', updateFade, { passive: true });
  const fadeRO = typeof ResizeObserver === 'function' ? new ResizeObserver(updateFade) : null;
  fadeRO?.observe(controlBar);
  const fadeMO = new MutationObserver(updateFade);
  fadeMO.observe(controlBar, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
  addEventListener('resize', updateFade);
  updateFade();

  return {
    el: page,
    canvasHost,
    rail,
    hud,
    controlBar,
    setRailOpen,
    dispose: () => {
      handle.removeEventListener('click', onHandle);
      controlBar.removeEventListener('scroll', updateFade);
      removeEventListener('resize', updateFade);
      fadeRO?.disconnect();
      fadeMO.disconnect();
      page.remove();
    },
  };
}

/** A small mono HUD tag, e.g. `hudTag('CYL 1', '폭발')`. Returns element + updater. */
export function hudTag(label: string, value = ''): { el: HTMLElement; set(label: string, value?: string): void } {
  const b = h('b', { text: label });
  const v = h('span', { text: value });
  const el = h('div', { class: 'hud-tag' }, [b, v]);
  return {
    el,
    set(l, val = '') {
      if (b.textContent !== l) b.textContent = l;
      if (v.textContent !== val) v.textContent = val;
    },
  };
}

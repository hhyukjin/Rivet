/** Every page module default-exports `create(): Page`. */
export interface Page {
  mount(root: HTMLElement): void | Promise<void>;
  /** Must stop the loop, remove listeners and dispose all GPU resources. */
  unmount(): void;
}

type PageModule = { default: () => Page };

interface Route {
  title: string;
  load: () => Promise<PageModule>;
}

const routes: Record<string, Route> = {
  '/': { title: 'RIVET — 움직이는 기계의 원리', load: () => import('./pages/home/index') },
  '/engine': { title: '엔진 — RIVET', load: () => import('./pages/engine/index') },
  '/jet': { title: '제트 엔진 — RIVET', load: () => import('./pages/jet/index') },
  '/excavator': { title: '굴착기 — RIVET', load: () => import('./pages/excavator/index') },
  '/gears': { title: '변속기 & 차동기어 — RIVET', load: () => import('./pages/gears/index') },
  '/crane': { title: '타워크레인 — RIVET', load: () => import('./pages/crane/index') },
  '/loader': { title: '휠로더 — RIVET', load: () => import('./pages/loader/index') },
  '/glossary': { title: '용어 사전 — RIVET', load: () => import('./pages/glossary/index') },
  '/heli': { title: '헬리콥터 로터 — RIVET', load: () => import('./pages/heli/index') },
};

/** Learning order for the prev/next module footer (home excluded). */
const MODULE_ORDER: Array<{ path: string; num: string; name: string }> = [
  { path: '/engine', num: '01', name: '4행정 엔진' },
  { path: '/jet', num: '02', name: '제트 엔진' },
  { path: '/excavator', num: '03', name: '굴착기 시뮬레이터' },
  { path: '/gears', num: '04', name: '변속기 & 차동기어' },
  { path: '/crane', num: '05', name: '타워크레인 시뮬레이터' },
  { path: '/heli', num: '06', name: '헬리콥터 로터 & 사판' },
  { path: '/loader', num: '07', name: '휠로더 시뮬레이터' },
];

/** Append a prev/next module card to the page's info rail (CSS `order` keeps it last even if cards are added later). */
function appendModuleNav(root: HTMLElement, path: string): void {
  const rail = root.querySelector<HTMLElement>('.rail-scroll');
  const i = MODULE_ORDER.findIndex((m) => m.path === path);
  if (!rail || i < 0) return;
  const nav = document.createElement('nav');
  nav.className = 'module-nav';
  nav.setAttribute('aria-label', '모듈 이동');
  const link = (m: (typeof MODULE_ORDER)[number] | undefined, dir: 'prev' | 'next'): HTMLElement => {
    if (!m) {
      const a = document.createElement('a');
      a.className = `module-nav-${dir}`;
      a.href = '#/';
      a.innerHTML = `<small>${dir === 'prev' ? '← 처음으로' : '처음으로 →'}</small><b>전체 모듈</b>`;
      return a;
    }
    const a = document.createElement('a');
    a.className = `module-nav-${dir}`;
    a.href = `#${m.path}`;
    const small = document.createElement('small');
    small.textContent = dir === 'prev' ? `← 이전 · ${m.num}` : `다음 · ${m.num} →`;
    const b = document.createElement('b');
    b.textContent = m.name;
    a.append(small, b);
    return a;
  };
  nav.append(link(MODULE_ORDER[i - 1], 'prev'), link(MODULE_ORDER[i + 1], 'next'));
  rail.append(nav);
}

function currentPath(): string {
  const raw = location.hash.replace(/^#/, '').split('?')[0];
  const path = raw.length > 1 ? raw.replace(/\/+$/, '') : raw || '/';
  return path in routes ? path : '/';
}

function highlightNav(path: string): void {
  document.querySelectorAll<HTMLAnchorElement>('.nav-links a[data-route]').forEach((a) => {
    if (a.dataset.route === path) {
      a.setAttribute('aria-current', 'page');
      a.scrollIntoView?.({ inline: 'center', block: 'nearest' });
    }
    else a.removeAttribute('aria-current');
  });
}

/** Start the hash router. Navigations are serialized so mount/unmount never interleave. */
export function startRouter(root: HTMLElement): void {
  let active: Page | null = null;
  let activePath: string | null = null;
  let queue: Promise<void> = Promise.resolve();

  const go = async (): Promise<void> => {
    const path = currentPath();
    if (path === activePath) return;
    if (location.hash && !(location.hash.replace(/^#/, '').split('?')[0] in routes) && path === '/') {
      history.replaceState(null, '', '#/');
    }
    highlightNav(path);

    if (active) {
      try {
        active.unmount();
      } catch (e) {
        console.error('[router] unmount failed', e);
      }
      active = null;
    }
    root.replaceChildren();
    activePath = path;
    const route = routes[path];
    document.title = route.title;

    try {
      const mod = await route.load();
      const page = mod.default();
      active = page;
      await page.mount(root);
      if (activePath === path) appendModuleNav(root, path);
    } catch (e) {
      console.error('[router] mount failed', e);
      const err = document.createElement('div');
      err.className = 'route-error';
      err.innerHTML = '<strong>페이지를 불러오지 못했습니다</strong><span>새로고침 후 다시 시도해 주세요.</span>';
      root.replaceChildren(err);
    }
  };

  const enqueue = (): void => {
    queue = queue.then(go);
  };
  window.addEventListener('hashchange', enqueue);
  enqueue();
}

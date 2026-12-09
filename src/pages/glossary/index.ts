import type { Page } from '../../router';
import { h } from '../../ui/controls';
import { CATEGORIES, MODULES, TERMS, type Category, type Term } from './terms';
import './glossary.css';

const CHO = ['ㄱ', 'ㄲ', 'ㄴ', 'ㄷ', 'ㄸ', 'ㄹ', 'ㅁ', 'ㅂ', 'ㅃ', 'ㅅ', 'ㅆ', 'ㅇ', 'ㅈ', 'ㅉ', 'ㅊ', 'ㅋ', 'ㅌ', 'ㅍ', 'ㅎ'];
const GROUP_OF: Record<string, string> = { ㄲ: 'ㄱ', ㄸ: 'ㄷ', ㅃ: 'ㅂ', ㅆ: 'ㅅ', ㅉ: 'ㅈ' };
const JAMO_ONLY = /^[ㄱ-ㅎ\s]+$/;

/** 한글 음절 → 초성 문자열 (한글 외 문자는 그대로). */
function chosung(s: string): string {
  let out = '';
  for (const ch of s) {
    const c = ch.charCodeAt(0);
    out += c >= 0xac00 && c <= 0xd7a3 ? CHO[Math.floor((c - 0xac00) / 588)] : ch;
  }
  return out;
}
const squash = (s: string) => s.toLowerCase().replace(/\s+/g, '');

interface Entry {
  term: Term;
  card: HTMLElement;
  ko: string;
  en: string;
  def: string;
  cho: string;
  group: string;
}

export default function create(): Page {
  let host: HTMLElement | null = null;
  let cleanup: Array<() => void> = [];

  return {
    mount(root) {
      const keyOf = (ko: string) => ko.replace('4행정', '사행정').replace('P-V', '피브이');
      const sorted = [...TERMS].sort((a, b) => keyOf(a.ko).localeCompare(keyOf(b.ko), 'ko'));
      const entries: Entry[] = sorted.map((term) => {
        const first = chosung(keyOf(term.ko)[0] ?? '');
        const group = GROUP_OF[first] ?? first;
        const mods = h(
          'div',
          { class: 'gl-mods' },
          term.mods.map((n) =>
            h('a', { class: 'gl-mod', attrs: { href: MODULES[n].href, title: `모듈 ${String(n).padStart(2, '0')} · ${MODULES[n].name}` } }, [
              h('b', { text: String(n).padStart(2, '0') }),
              document.createTextNode(MODULES[n].name),
            ]),
          ),
        );
        const card = h('article', { class: 'gl-card' }, [
          h('div', { class: 'gl-term' }, [
            h('h3', { text: term.ko }),
            h('span', { class: 'gl-cat', text: term.cat, attrs: { 'data-cat': term.cat } }),
          ]),
          h('div', { class: 'gl-en', text: term.en }),
          h('p', { class: 'gl-def', text: term.def }),
          mods,
        ]);
        return { term, card, ko: squash(term.ko), en: squash(term.en), def: squash(term.def), cho: squash(chosung(term.ko)), group };
      });

      // --- header
      const header = h('header', { class: 'gl-head' }, [
        h('div', { class: 'gl-kicker', text: 'GLOSSARY' }),
        h('h1', { text: '용어 사전' }),
        h('p', {
          text: '엔진부터 타워 크레인까지, 모듈에서 만나는 핵심 용어를 한곳에 모았습니다. 한글·영문·초성(예: ㅍㅅㅌ)으로 검색해 보세요.',
        }),
      ]);

      // --- toolbar
      const input = h('input', {
        class: 'gl-search',
        attrs: { type: 'search', placeholder: '용어 검색 (한글 · English · 초성)', 'aria-label': '용어 검색', autocomplete: 'off', spellcheck: 'false' },
      });
      const kbd = h('kbd', { text: '/' });
      const count = h('span', { class: 'gl-count' });
      const chips = h('div', { class: 'gl-chips', attrs: { role: 'group', 'aria-label': '카테고리 필터' } });
      const toolbar = h('div', { class: 'gl-toolbar' }, [h('div', { class: 'gl-search-wrap' }, [input, kbd, count]), chips]);

      let activeCat: Category | null = null;
      const chipEls = new Map<Category | null, HTMLButtonElement>();
      const addChip = (cat: Category | null) => {
        const n = cat ? TERMS.filter((x) => x.cat === cat).length : TERMS.length;
        const b = h('button', { class: 'gl-chip', attrs: { type: 'button' } }, [document.createTextNode(cat ?? '전체'), h('em', { text: String(n) })]);
        b.addEventListener('click', () => {
          activeCat = cat;
          apply();
        });
        chipEls.set(cat, b);
        chips.append(b);
      };
      addChip(null);
      CATEGORIES.forEach(addChip);

      // --- grid groups
      const body = h('div', { class: 'gl-body' });
      const groups = new Map<string, { sec: HTMLElement; entries: Entry[] }>();
      for (const e of entries) {
        let g = groups.get(e.group);
        if (!g) {
          const grid = h('div', { class: 'gl-grid' });
          const sec = h('section', { class: 'gl-group' }, [h('h2', { class: 'gl-letter', text: e.group }), grid]);
          g = { sec, entries: [] };
          groups.set(e.group, g);
          body.append(sec);
        }
        g.entries.push(e);
        g.sec.querySelector('.gl-grid')!.append(e.card);
      }
      const empty = h('div', { class: 'gl-empty', attrs: { hidden: '' } }, [
        h('strong', { text: '일치하는 용어가 없습니다' }),
        document.createTextNode('다른 검색어를 입력하거나 카테고리 필터를 해제해 보세요.'),
      ]);

      host = h('div', { class: 'gl' }, [h('div', { class: 'gl-inner' }, [header, toolbar, body, empty])]);
      root.append(host);

      function matches(e: Entry, q: string): boolean {
        if (q === '') return true;
        if (JAMO_ONLY.test(q)) return e.cho.includes(q) || e.en.includes(q);
        return e.ko.includes(q) || e.en.includes(q) || e.def.includes(q);
      }

      function apply(syncUrl = true) {
        const q = squash(input.value);
        let shown = 0;
        for (const e of entries) {
          const ok = (activeCat === null || e.term.cat === activeCat) && matches(e, q);
          e.card.hidden = !ok;
          if (ok) shown++;
        }
        for (const g of groups.values()) g.sec.hidden = g.entries.every((e) => e.card.hidden);
        empty.hidden = shown > 0;
        count.textContent = `${shown} / ${TERMS.length}`;
        for (const [c, b] of chipEls) b.classList.toggle('is-active', c === activeCat);
        if (syncUrl) {
          const p = new URLSearchParams();
          if (input.value.trim()) p.set('q', input.value.trim());
          if (activeCat) p.set('cat', activeCat);
          const s = p.toString();
          history.replaceState(null, '', location.pathname + location.search + '#/glossary' + (s ? '?' + s : ''));
        }
      }

      const readHash = () => {
        const qs = new URLSearchParams(location.hash.split('?')[1] ?? '');
        input.value = qs.get('q') ?? '';
        const c = qs.get('cat') as Category | null;
        activeCat = c && CATEGORIES.includes(c) ? c : null;
        apply(false);
      };
      readHash();
      const onHash = () => location.hash.startsWith('#/glossary') && readHash();
      window.addEventListener('hashchange', onHash);

      const onInput = () => apply();
      const onKey = (ev: KeyboardEvent) => {
        const t = ev.target as HTMLElement | null;
        const typing = t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable);
        if (ev.key === '/' && !typing && !ev.metaKey && !ev.ctrlKey && !ev.altKey) {
          ev.preventDefault();
          input.focus();
          input.select();
        } else if (ev.key === 'Escape' && t === input) {
          if (input.value) {
            input.value = '';
            apply();
          } else input.blur();
        }
      };
      input.addEventListener('input', onInput);
      window.addEventListener('keydown', onKey);
      cleanup = [() => window.removeEventListener('hashchange', onHash), () => input.removeEventListener('input', onInput), () => window.removeEventListener('keydown', onKey)];
    },
    unmount() {
      cleanup.forEach((f) => f());
      cleanup = [];
      host?.remove();
      host = null;
    },
  };
}

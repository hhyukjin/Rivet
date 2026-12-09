import { h } from './controls';

export interface QuizQuestion {
  q: string;
  choices: string[];
  /** index of the correct choice */
  answer: number;
  explain: string;
}

export interface QuizOptions {
  title?: string;
  onAnswer?(i: number, correct: boolean): void;
}

export interface Quiz {
  el: HTMLElement;
  reset(): void;
  dispose(): void;
}

/** Multiple-choice quiz: one question at a time, instant feedback + explanation, score summary. */
/** Return a copy of the question with its choices in random order (answer index remapped). */
function shuffled(q: QuizQuestion): QuizQuestion {
  const order = q.choices.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  return { ...q, choices: order.map((i) => q.choices[i]), answer: order.indexOf(q.answer) };
}

export function quiz(source: QuizQuestion[], opts: QuizOptions = {}): Quiz {
  // Choices are shuffled per run so the answer position can't be memorised (or guessed from authoring order).
  let questions = source.map(shuffled);
  const root = h('div', { class: 'quiz' });
  const live = h('div', { class: 'quiz-live', attrs: { 'aria-live': 'polite', role: 'status' } });
  let idx = 0;
  let score = 0;
  let answered = -1;
  const disposers: Array<() => void> = [];
  const on = (el: HTMLElement, ev: string, fn: (e: Event) => void): void => {
    el.addEventListener(ev, fn);
    disposers.push(() => el.removeEventListener(ev, fn));
  };
  const clearListeners = (): void => {
    for (const d of disposers.splice(0)) d();
  };

  const render = (): void => {
    clearListeners();
    root.textContent = '';
    answered = -1;
    if (idx >= questions.length) {
      renderSummary();
      return;
    }
    const Q = questions[idx];
    const head = h('div', { class: 'quiz-head' }, [
      h('span', { class: 'quiz-no', text: `Q${idx + 1}/${questions.length}` }),
      opts.title ? h('span', { class: 'quiz-title', text: opts.title }) : null,
    ]);
    const bar = h('div', { class: 'quiz-bar', attrs: { 'aria-hidden': 'true' } });
    for (let i = 0; i < questions.length; i++) bar.append(h('i', { class: i < idx ? 'done' : i === idx ? 'cur' : '' }));
    const qEl = h('p', { class: 'quiz-q', text: Q.q, attrs: { id: `quiz-q-${uid}-${idx}` } });
    const list = h('div', { class: 'quiz-choices', attrs: { role: 'group', 'aria-labelledby': qEl.id } });
    const btns = Q.choices.map((c, i) => {
      const b = h('button', { class: 'quiz-choice', attrs: { type: 'button' } }, [
        h('span', { class: 'quiz-key', text: String.fromCharCode(65 + i) }),
        h('span', { class: 'quiz-text', text: c }),
        h('span', { class: 'quiz-mark', attrs: { 'aria-hidden': 'true' } }),
      ]);
      list.append(b);
      return b;
    });
    const fb = h('div', { class: 'quiz-fb' });
    const next = h('button', { class: 'btn btn-sm quiz-next', text: idx + 1 < questions.length ? '다음 문제' : '결과 보기', attrs: { type: 'button' } });
    next.hidden = true;
    root.append(head, bar, qEl, list, fb, next, live);

    btns.forEach((b, i) =>
      on(b, 'click', () => {
        if (answered >= 0) return;
        answered = i;
        const ok = i === Q.answer;
        if (ok) score++;
        btns.forEach((x, k) => {
          x.disabled = true;
          const mark = x.querySelector('.quiz-mark') as HTMLElement;
          if (k === Q.answer) {
            x.classList.add('is-correct');
            mark.textContent = '✓';
          } else if (k === i) {
            x.classList.add('is-wrong');
            mark.textContent = '✗';
          } else x.classList.add('is-dim');
        });
        fb.className = `quiz-fb ${ok ? 'ok' : 'bad'}`;
        fb.textContent = '';
        fb.append(
          h('b', { text: ok ? '✓ 정답입니다' : `✗ 오답 — 정답은 ${String.fromCharCode(65 + Q.answer)}` }),
          h('span', { text: ' ' + Q.explain }),
        );
        live.textContent = (ok ? '정답입니다. ' : `오답입니다. 정답은 ${String.fromCharCode(65 + Q.answer)}번. `) + Q.explain;
        next.hidden = false;
        next.focus();
        opts.onAnswer?.(i, ok);
      }),
    );
    on(next, 'click', () => {
      idx++;
      render();
      (root.querySelector('.quiz-choice') as HTMLElement | null)?.focus({ preventScroll: true });
    });
    on(root, 'keydown', (e) => {
      const ke = e as KeyboardEvent;
      if (answered >= 0 || ke.ctrlKey || ke.metaKey || ke.altKey) return;
      const n = ke.key.length === 1 ? ke.key.toUpperCase().charCodeAt(0) - 65 : -1;
      const num = Number(ke.key) - 1;
      const k = n >= 0 && n < btns.length ? n : num >= 0 && num < btns.length ? num : -1;
      if (k >= 0) {
        ke.stopPropagation();
        btns[k].click();
      }
    });
  };

  const renderSummary = (): void => {
    const total = questions.length;
    const msg = score === total ? '완벽합니다.' : score >= total - 1 ? '거의 다 맞혔어요.' : '해설을 다시 읽고 도전해 보세요.';
    const retry = h('button', { class: 'btn btn-sm btn-primary', text: '다시 풀기', attrs: { type: 'button' } });
    on(retry, 'click', () => {
      questions = source.map(shuffled);
      idx = 0;
      score = 0;
      render();
    });
    root.append(
      h('div', { class: 'quiz-score' }, [h('small', { text: 'SCORE' }), h('b', { text: `${score} / ${total}` }), h('span', { text: msg })]),
      retry,
      live,
    );
    live.textContent = `퀴즈 완료. ${total}문제 중 ${score}문제 정답.`;
  };

  const uid = ++quizSeq;
  render();
  return {
    el: root,
    reset() {
      questions = source.map(shuffled);
      idx = 0;
      score = 0;
      live.textContent = '';
      render();
    },
    dispose() {
      clearListeners();
      root.remove();
    },
  };
}
let quizSeq = 0;

import * as THREE from 'three';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { GearVoice } from './audio';
import { Viewer } from '../../core/Viewer';
import { easeInOut, damp } from '../../core/math';
import { createLayout, hudTag, isPhone, type PageLayout } from '../../ui/layout';
import { h, slider, iconButton, icons, segmented, card } from '../../ui/controls';
import { disposeGearCache } from './gearGeo';
import type { Section, LabelMode } from './common';
import { createSectionA } from './sectionA';
import { createSectionB } from './sectionB';
import { createSectionC } from './sectionC';
import { quiz } from '../../ui/quiz';
import { QUIZ, SECTION_TABS } from './content';
import './gears.css';

type Id = Section['id'];
const OFFSET: Record<Id, number> = { ratio: 0, box: 6, diff: 12 };

export default function create(): Page {
  let dead = false;
  const snd = audio.attach((c, o) => new GearVoice(c, o));
  let layout: PageLayout | null = null;
  let viewer: Viewer | null = null;
  const sections: Section[] = [];
  const cleanups: (() => void)[] = [];

  return {
    async mount(root) {
      layout = createLayout(root, { kicker: 'MODULE 03', title: '변속기 & 차동기어', subtitle: '엔진 회전을 바퀴로 — 기어비와 차동장치' });
      const lay = layout;
      const v = new Viewer(lay.canvasHost, { fov: 38, grid: true, gridSize: 14 });
      viewer = v;
      v.scene.fog = new THREE.Fog(0x0d1013, 1.8, 3.6); // fades the far grid so it doesn't read as diagonal stripes
      v.controls.minDistance = 0.15;
      v.controls.maxDistance = 6;
      v.camera.position.set(0.05, 0.42, 1.1);
      v.controls.target.set(0, 0, 0);
      v.controls.update();

      const loading = h('div', { class: 'empty-note' }, [h('strong', { text: '모델 불러오는 중…' }), 'brepkit 부품(GLB)과 인볼류트 기어를 준비하고 있습니다.']);
      lay.rail.append(loading);

      const A = createSectionA();
      const B = createSectionB();
      sections.push(A, B);
      const C = await createSectionC();
      sections.push(C);
      if (dead) {
        for (const s of sections.splice(0)) s.dispose();
        disposeGearCache();
        return;
      }
      loading.remove();
      for (const s of sections) s.bind?.({ viewer: v, flyTo: (p, t, d) => flyToLocal(s, p, t, d) });
      const byId: Record<Id, Section> = { ratio: A, box: B, diff: C };
      for (const s of sections) {
        s.group.position.x = OFFSET[s.id];
        v.scene.add(s.group);
        s.setActive(false);
      }

      // ------------------------------------------------ state
      let cur: Section = A;
      let leaving: Section | null = null;
      let playing = true;
      let speed = 1;
      let hover: string | null = null;
      let selected: string | null = null;
      let gridX = 0;
      let gridYTarget = A.gridY;
      v.grid.position.y = A.gridY;

      // ------------------------------------------------ camera tween
      const camFrom = new THREE.Vector3();
      const camTo = new THREE.Vector3();
      const tgtFrom = new THREE.Vector3();
      const tgtTo = new THREE.Vector3();
      let tw = 1;
      let twDur = 1.2;
      const flyToLocal = (s: Section, pos: readonly [number, number, number], target: readonly [number, number, number], seconds = 1.2): void => {
        twDur = seconds;
        camFrom.copy(v.camera.position);
        tgtFrom.copy(v.controls.target);
        camTo.set(pos[0] + OFFSET[s.id], pos[1], pos[2]);
        tgtTo.set(target[0] + OFFSET[s.id], target[1], target[2]);
        tw = 0;
      };
      const flyTo = (s: Section): void => flyToLocal(s, s.cam.pos, s.cam.target);
      const cancelTween = (): void => {
        tw = 1;
      };
      v.controls.addEventListener('start', cancelTween);
      cleanups.push(() => v.controls.removeEventListener('start', cancelTween));
      // initial camera for section A
      v.camera.position.set(A.cam.pos[0], A.cam.pos[1], A.cam.pos[2]);
      v.controls.target.set(A.cam.target[0], A.cam.target[1], A.cam.target[2]);
      v.controls.update();
      A.setActive(true);

      // ------------------------------------------------ rail
      const tabs = segmented<Id>({
        ariaLabel: '섹션 선택',
        options: SECTION_TABS.map((t) => ({ value: t.value as Id, label: t.label })),
        value: 'ratio',
        onChange: (id) => switchTo(byId[id]),
      });
      let labMode: LabelMode = isPhone() ? 'off' : 'key';
      const labSeg = segmented<LabelMode>({
        ariaLabel: '라벨 표시',
        options: [
          { value: 'key', label: '핵심' },
          { value: 'all', label: '전체' },
          { value: 'off', label: '끔' },
        ],
        value: labMode,
        onChange: (m) => {
          labMode = m;
          for (const s of sections) s.setLabelMode(m);
        },
      });
      for (const s of sections) s.setLabelMode(labMode);
      const labWrap = h('div', { class: 'field gx-labfield' }, [h('div', { class: 'field-head' }, [h('span', { class: 'field-label', text: '라벨' })]), labSeg.el]);
      const sw = h('div', { class: 'gx-switch' }, [tabs.el, labWrap]);
      lay.rail.append(sw);

      const partCard = card('부품 정보 · PART', '00');
      const renderPart = (id: string | null): void => {
        partCard.body.replaceChildren();
        const info = id ? cur.info(id) : null;
        if (!id || !info) {
          partCard.body.append(h('p', { class: 'gx-hint', text: '3D 모델의 기어·축에 마우스를 올리거나 클릭해 보세요. 클릭하면 선택이 유지됩니다.' }));
          return;
        }
        partCard.body.append(
          h('h3', { class: 'gx-part-name', text: info.name }),
          h('p', { text: info.role }),
          h('dl', { class: 'kv' }, [...(info.material ? [h('dt', { text: '재질' }), h('dd', { text: info.material })] : []), h('dt', { text: '사양' }), h('dd', { text: info.spec })]),
        );
        if (info.fact) partCard.body.append(h('div', { class: 'fact', text: info.fact }));
      };
      let shown: string | null | undefined;
      const refreshPart = (): void => {
        const id = hover ?? selected;
        if (id === shown) return;
        shown = id;
        renderPart(id);
      };
      refreshPart();
      lay.rail.append(partCard.el);
      let panelEl: HTMLElement = A.panel;
      lay.rail.append(panelEl);
      const quizCard = card('확인 퀴즈', '04');
      const quizCtl = quiz(QUIZ, { title: '개념 확인' });
      quizCard.body.append(quizCtl.el);
      cleanups.push(() => quizCtl.dispose());
      lay.rail.append(quizCard.el);

      // card numbers follow DOM order (01, 02, ...)
      const renumber = (): void => {
        let n = 0;
        lay.rail.querySelectorAll<HTMLElement>(':scope > .card, :scope > .gx-panel > .card').forEach((c) => {
          const b = c.querySelector('.card-title > b');
          if (b) b.textContent = String(++n).padStart(2, '0');
        });
      };
      renumber();

      // ------------------------------------------------ HUD
      const tag = hudTag('섹션', 'A · 기어비');
      lay.hud.append(tag.el);
      const TAGS: Record<Id, string> = { ratio: 'A · 기어비', box: 'B · 5단 변속기', diff: 'C · 차동기어' };
      // phones: the HUD tag doubles as a chip that cycles A -> B -> C without opening the bottom sheet
      tag.el.classList.add('hud-tag-cycle');
      tag.el.setAttribute('role', 'button');
      tag.el.setAttribute('tabindex', '0');
      tag.el.setAttribute('aria-label', '섹션 바꾸기');
      const cycleSection = (): void => {
        if (!isPhone()) return;
        const order: Id[] = ['ratio', 'box', 'diff'];
        switchTo(byId[order[(order.indexOf(cur.id) + 1) % order.length]]);
      };
      tag.el.addEventListener('click', cycleSection);
      tag.el.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          cycleSection();
        }
      });

      // ------------------------------------------------ control bar
      const playBtn = iconButton({
        icon: icons.pause,
        label: '일시정지',
        onClick: () => {
          playing = !playing;
          playBtn.setIcon(playing ? icons.pause : icons.play);
          playBtn.setLabel(playing ? '일시정지' : '재생');
        },
      });
      const spd = slider({ label: '재생 속도', min: 0.25, max: 2, step: 0.25, value: 1, format: (x) => `${x.toFixed(2)}×`, onInput: (x) => (speed = x) });
      const resetCam = iconButton({ icon: icons.reset, label: '카메라 초기화', onClick: () => flyTo(cur) });
      const shared = [h('div', { class: 'control-sep' }), playBtn.el, spd.el, resetCam.el];
      const buildBar = (s: Section): void => {
        lay.controlBar.replaceChildren(...s.controls, ...shared);
      };
      buildBar(A);

      // ------------------------------------------------ switching
      const clearPick = (): void => {
        hover = null;
        selected = null;
        for (const s of sections) {
          s.hl.setHover(null);
          s.hl.setSelected(null);
        }
        shown = undefined;
        refreshPart();
      };
      function switchTo(next: Section): void {
        if (next === cur) return;
        if (leaving) leaving.setActive(false);
        leaving = cur;
        leaving.labels.forEach((l) => l.setVisible(false));
        cur = next;
        cur.setActive(true);
        clearPick();
        tabs.set(cur.id);
        panelEl.replaceWith(cur.panel);
        panelEl = cur.panel;
        renumber();
        buildBar(cur);
        tag.set('섹션', TAGS[cur.id]);
        gridYTarget = cur.gridY;
        v.grid.visible = cur.id !== 'diff';
        flyTo(cur);
        lay.rail.scrollTo?.({ top: 0 });
      }

      // ------------------------------------------------ picking
      const dom = v.renderer.domElement;
      let lastMove = 0;
      let down: { x: number; y: number } | null = null;
      const pick = (e: PointerEvent): string | null => {
        const hit = v.pickAt(e.clientX, e.clientY, cur.hl.all);
        return hit ? cur.hl.idOf(hit.object) : null;
      };
      const setHover = (id: string | null): void => {
        if (id === hover) return;
        hover = id;
        cur.hl.setHover(id);
        dom.style.cursor = id ? 'pointer' : '';
        refreshPart();
      };
      const onMove = (e: PointerEvent): void => {
        if (e.buttons) return;
        const now = performance.now();
        if (now - lastMove < 40) return;
        lastMove = now;
        setHover(pick(e));
      };
      const onLeave = (): void => setHover(null);
      const onDown = (e: PointerEvent): void => {
        down = { x: e.clientX, y: e.clientY };
      };
      const onUp = (e: PointerEvent): void => {
        if (!down) return;
        const moved = Math.hypot(e.clientX - down.x, e.clientY - down.y);
        down = null;
        if (moved > 5) return;
        const id = pick(e);
        selected = id && id !== selected ? id : null;
        cur.hl.setSelected(selected);
        refreshPart();
      };
      dom.addEventListener('pointermove', onMove);
      dom.addEventListener('pointerleave', onLeave);
      dom.addEventListener('pointerdown', onDown);
      dom.addEventListener('pointerup', onUp);
      cleanups.push(() => {
        dom.removeEventListener('pointermove', onMove);
        dom.removeEventListener('pointerleave', onLeave);
        dom.removeEventListener('pointerdown', onDown);
        dom.removeEventListener('pointerup', onUp);
      });

      // ------------------------------------------------ frame loop
      const unsub = v.onUpdate((dt) => {
        if (tw < 1) {
          tw = Math.min(1, tw + dt / twDur);
          const k = easeInOut(tw);
          v.camera.position.lerpVectors(camFrom, camTo, k);
          v.controls.target.lerpVectors(tgtFrom, tgtTo, k);
          if (tw >= 1 && leaving) {
            leaving.setActive(false);
            leaving = null;
          }
        }
        gridX = damp(gridX, OFFSET[cur.id], 6, dt);
        v.grid.position.x = gridX;
        v.grid.position.y = damp(v.grid.position.y, gridYTarget, 6, dt);
        const sdt = playing ? dt * speed : 0;
        cur.update(sdt);
        snd.v?.update(cur.id, playing ? speed : 0);
        if (leaving) leaving.update(sdt);
      });
      cleanups.push(unsub);

      v.setLabelsVisible(true);
      if (window.innerWidth <= 900) lay.setRailOpen(false);
    },

    unmount() {
      dead = true;
      snd.dispose();
      for (const c of cleanups.splice(0)) c();
      for (const s of sections.splice(0)) s.dispose();
      disposeGearCache();
      viewer?.dispose();
      viewer = null;
      layout?.dispose();
      layout = null;
    },
  };
}

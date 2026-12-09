import * as THREE from 'three';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { JetVoice } from './audio';
import { Viewer } from '../../core/Viewer';
import { easeInOut } from '../../core/math';
import { createLayout, hudTag, isPhone, type PageLayout } from '../../ui/layout';
import { h, slider, toggle, button, iconButton, icons, phaseStepper, card, segmented } from '../../ui/controls';
import { circularGauge, type Gauge } from '../../ui/gauge';
import { MiniChart, type ChartPath } from '../../ui/chart';
import { quiz } from '../../ui/quiz';
import { QUIZ, STAGES, BYPASS_CARD, BRAYTON_NOTE, SEGMENT_NAMES, partInfo, stageInfo, TYPE_NAMES, TYPE_DESC, COMPARE, type PartId, type EngineType } from './content';
import { buildJet, CAMS, N2_REV, type JetModel } from './scene';
import { EngineSim, IDLE_THROTTLE, MAX_THRUST, GEAR_RATIO, CYCLE_POINTS, fillCycle, cycleLeg, overallPressureRatio, tcAt, titAt, CYCLE_LEGS } from './sim';
import './jet.css';

const LEG_COLORS = ['#4FC3F7', '#FF4D2E', '#FFB547', '#9AA3A8'];

const BYPASS_SVG = `
<svg class="jet-svg" viewBox="0 0 320 112" role="img" aria-label="바이패스비 다이어그램: 바이패스 공기 약 90퍼센트, 코어 공기 약 10퍼센트">
  <text x="0" y="10">공기 흐름 (질량)</text>
  <rect x="0" y="16" width="288" height="16" fill="#4FC3F7" opacity="0.85"/>
  <path d="M288 12 L312 24 L288 36 Z" fill="#4FC3F7" opacity="0.85"/>
  <text x="6" y="28" fill="#0D1013" style="fill:#0D1013">바이패스 ≈ 90 %</text>
  <rect x="0" y="40" width="32" height="16" fill="#FF7A1A"/>
  <path d="M32 36 L56 48 L32 60 Z" fill="#FF7A1A"/>
  <text x="64" y="52">코어 ≈ 10 %</text>
  <text x="0" y="82">추력 기여</text>
  <rect x="0" y="88" width="256" height="16" fill="#4FC3F7" opacity="0.85"/>
  <rect x="256" y="88" width="64" height="16" fill="#FF7A1A"/>
  <text x="6" y="100" style="fill:#0D1013">팬 ≈ 80 %</text>
  <text x="262" y="100" style="fill:#0D1013">코어 20</text>
</svg>`;

export default function create(): Page {
  let dead = false;
  const snd = audio.attach((c, o) => new JetVoice(c, o));
  let layout: PageLayout | null = null;
  let viewer: Viewer | null = null;
  let model: JetModel | null = null;
  let chart: MiniChart | null = null;
  const cleanups: (() => void)[] = [];

  return {
    async mount(root) {
      layout = createLayout(root, { kicker: 'MODULE 02', title: '터보팬 제트 엔진', subtitle: '공기가 추력으로 바뀌는 브레이튼 사이클' });
      const lay = layout;
      const v = new Viewer(lay.canvasHost, { fov: 38, grid: true, gridSize: 14 });
      viewer = v;
      v.renderer.localClippingEnabled = true;
      v.grid.position.y = -1.3;
      v.camera.position.set(...CAMS.overview.pos);
      v.controls.target.set(...CAMS.overview.target);
      v.controls.minDistance = 0.6;
      v.controls.maxDistance = 14;
      v.controls.update();

      const loading = h('div', { class: 'empty-note' }, [h('strong', { text: '모델 불러오는 중…' }), 'brepkit 부품(GLB)을 로드하고 있습니다.']);
      lay.rail.append(loading);

      const m = await buildJet();
      if (dead) {
        m.dispose();
        return;
      }
      model = m;
      loading.remove();
      v.scene.add(m.root);

      const sim = new EngineSim();
      let speedPct = 60;
      let hover: PartId | null = null;
      let selected: PartId | null = null;
      let focusStage = -1;

      // ---------------------------------------------------------- camera tween
      const camFrom = new THREE.Vector3();
      const camTo = new THREE.Vector3();
      const tgtFrom = new THREE.Vector3();
      const tgtTo = new THREE.Vector3();
      let tw = 1;
      // Narrow (phone portrait) screens: fit the engine's bounding sphere into the view, keeping the default direction.
      const fitBox = new THREE.Box3();
      const fitSph = new THREE.Sphere();
      const fitDir = new THREE.Vector3();
      const overviewCam = (): { pos: readonly number[]; target: readonly number[] } => {
        const w = v.renderer.domElement.clientWidth;
        const hh = v.renderer.domElement.clientHeight;
        if (w < 1 || hh < 1 || w / hh >= 0.75) return CAMS.overview;
        fitBox.setFromObject(m.root);
        if (fitBox.isEmpty()) return CAMS.overview;
        fitBox.getBoundingSphere(fitSph);
        const vf = THREE.MathUtils.degToRad(v.camera.fov);
        const hf = 2 * Math.atan(Math.tan(vf / 2) * (w / hh));
        const d = (fitSph.radius / Math.sin(Math.min(vf, hf) / 2)) * 1.05;
        const o = CAMS.overview;
        fitDir.set(o.pos[0] - o.target[0], o.pos[1] - o.target[1], o.pos[2] - o.target[2]).normalize();
        const c = fitSph.center;
        return { pos: [c.x + fitDir.x * d, c.y + fitDir.y * d, c.z + fitDir.z * d], target: [c.x, c.y, c.z] };
      };
      const flyTo = (pos: readonly number[], tgt: readonly number[]): void => {
        camFrom.copy(v.camera.position);
        tgtFrom.copy(v.controls.target);
        camTo.set(pos[0], pos[1], pos[2]);
        tgtTo.set(tgt[0], tgt[1], tgt[2]);
        tw = 0;
      };
      let userMoved = false;
      const isNarrow = (): boolean => {
        const w = v.renderer.domElement.clientWidth;
        const hh = v.renderer.domElement.clientHeight;
        return w > 0 && hh > 0 && w / hh < 0.75;
      };
      const cancelTween = (): void => {
        tw = 1;
        userMoved = true;
      };
      v.controls.addEventListener('start', cancelTween);
      cleanups.push(() => v.controls.removeEventListener('start', cancelTween));

      // ---------------------------------------------------------- rail: gauges
      // ---------------------------------------------------------- rail: engine type
      const typeCard = card('엔진 형식 · ENGINE TYPE', '01');
      const typeDesc = h('p', { class: 'jet-part-hint', text: TYPE_DESC.turbofan });
      const abToggle = toggle({
        label: '애프터버너 (AB)',
        checked: false,
        onChange: (c) => {
          sim.afterburner = c;
        },
      });
      abToggle.el.classList.add('jet-ab');
      abToggle.el.style.display = 'none';
      const typeSeg = segmented<EngineType>({
        ariaLabel: '엔진 형식',
        value: 'turbofan',
        options: (['turbojet', 'turbofan', 'turboprop'] as EngineType[]).map((t) => ({ value: t, label: TYPE_NAMES[t] })),
        onChange: (t) => setType(t),
      });
      typeCard.body.append(typeSeg.el, h('div', { attrs: { style: 'height:8px' } }), typeDesc, abToggle.el);
      lay.rail.append(typeCard.el);

      // ---------------------------------------------------------- rail: gauges
      const gaugeCard = card('계기 · INSTRUMENTS', '02');
      const hot = (f: number): string => (f > 0.9 ? 'var(--hot)' : 'var(--warm)'); // EGT
      const rpmColor = (f: number): string => (f > 1 ? 'var(--hot)' : 'var(--cold)');
      const gaugeRow = h('div', { class: 'gauge-row' });
      let gN1: Gauge | null = null;
      let gN2!: Gauge;
      let gEgt!: Gauge;
      let gThr!: Gauge;
      let gFuel!: Gauge;
      const buildGauges = (t: EngineType): void => {
        gN1 = t === 'turbojet' ? null : t === 'turboprop'
          ? circularGauge({ label: '프롭 rpm', min: 0, max: 1300, unit: 'rpm', decimals: 0, color: rpmColor })
          : circularGauge({ label: 'N1 (팬)', min: 0, max: 100, unit: '%', decimals: 1, color: rpmColor });
        gN2 = circularGauge({ label: t === 'turbojet' ? 'N (단축)' : t === 'turboprop' ? 'Ng (가스발생기)' : 'N2 (코어)', min: 0, max: 100, unit: '%', decimals: 1, color: rpmColor });
        gEgt = circularGauge({ label: 'EGT', min: 0, max: 1000, unit: '°C', color: hot });
        gThr = circularGauge({ label: t === 'turboprop' ? '추력 (환산)' : '추력', min: 0, max: Math.ceil(MAX_THRUST[t] * (t === 'turbojet' ? 1.6 : 1.1) / 10) * 10, unit: 'kN', decimals: 1, color: 'var(--ok)' });
        gFuel = circularGauge({ label: '연료 유량', min: 0, max: t === 'turbojet' ? 20000 : t === 'turboprop' ? 1500 : 5000, unit: 'kg/h', color: 'var(--warm)' });
        gaugeRow.replaceChildren(...([gN1, gN2, gEgt, gThr, gFuel].filter(Boolean) as Gauge[]).map((g) => g.el));
      };
      buildGauges('turbofan');
      // thrust composition bar + SFC
      const mixFan = h('div', { class: 'jet-mix-a' });
      const mixCore = h('div', { class: 'jet-mix-b' });
      const mixBar = h('div', { class: 'jet-mix-bar', attrs: { role: 'img', 'aria-label': '추력 구성' } }, [mixFan, mixCore]);
      const mixLabel = h('div', { class: 'jet-mix-label' });
      const sfcLabel = h('div', { class: 'jet-mix-label' });
      const mixHead = h('div', { class: 'jet-mix-head', text: '추력 구성' });
      gaugeCard.body.append(gaugeRow, mixHead, mixBar, mixLabel, sfcLabel);
      lay.rail.append(gaugeCard.el);
      let mixKey = '';
      const updateMix = (): void => {
        const tot = sim.thrustKN;
        const fs = tot > 0.5 ? sim.fanShare : 0;
        const nm = sim.type === 'turboprop' ? '프롭' : '팬';
        const key = `${sim.type}|${fs.toFixed(2)}|${tot.toFixed(0)}|${sim.tsfc.toFixed(1)}|${sim.ab.toFixed(1)}`;
        if (key === mixKey) return;
        mixKey = key;
        mixFan.style.width = `${fs * 100}%`;
        mixCore.style.width = `${tot > 0.5 ? (1 - fs) * 100 : 0}%`;
        mixLabel.textContent = tot > 0.5 ? (fs > 0 ? `${nm} ${(fs * 100).toFixed(0)}% · 코어 ${((1 - fs) * 100).toFixed(0)}%` : '코어 배기 100%') : '추력 없음';
        sfcLabel.textContent = Number.isNaN(sim.tsfc) ? '연료소비율 (TSFC) --' : `연료소비율 (TSFC) ${sim.tsfc.toFixed(1)} kg/(kN·h)`;
      };

      // ---------------------------------------------------------- rail: stages
      const stageCard = card('단계 · 5 STAGES', '03');
      const stageBody = h('div', { class: 'jet-stage-body' });
      const stageHint = '단계를 선택하면 카메라가 해당 구간으로 이동하고 부품이 강조됩니다. 한 번 더 누르면 해제됩니다.';
      const renderStage = (i: number): void => {
        stageBody.replaceChildren();
        if (i < 0) {
          stageBody.append(h('p', { class: 'jet-part-hint', text: stageHint }));
          return;
        }
        const s = stageInfo(sim.type, i);
        stageBody.append(
          h('h3', { text: s.title }),
          ...s.body.map((t) => h('p', { text: t })),
          h('div', { class: 'jet-keys' }, [h('b', { text: '핵심 포인트' }), h('ul', {}, s.keys.map((k) => h('li', { text: k })))]),
          h('div', { class: 'fact', text: s.fact }),
        );
      };
      const syncHighlight = (): void => {
        m.setHighlight(hover, selected, focusStage >= 0 ? stageInfo(sim.type, focusStage).parts : []);
      };
      const stepper = phaseStepper(
        STAGES.map((s) => ({ label: s.label, sub: s.sub })),
        (i) => {
          if (focusStage === i) {
            focusStage = -1;
            stepper.setActive(-1);
            { const oc = overviewCam(); flyTo(oc.pos, oc.target); }
          } else {
            focusStage = i;
            stepper.setActive(i);
            flyTo(CAMS.stages[i].pos, CAMS.stages[i].target);
          }
          renderStage(focusStage);
          syncHighlight();
        },
      );
      renderStage(-1);
      stageCard.body.append(stepper.el, h('div', { attrs: { style: 'height:10px' } }), stageBody);
      lay.rail.append(stageCard.el);

      // ---------------------------------------------------------- rail: part card
      const partCard = card('부품 정보 · PART', '04');
      const renderPart = (id: PartId | null): void => {
        partCard.body.replaceChildren();
        if (!id) {
          partCard.body.append(h('p', { class: 'jet-part-hint', text: '3D 모델의 부품에 마우스를 올리거나 클릭해 보세요. 클릭하면 선택이 유지됩니다.' }));
          return;
        }
        const p = partInfo(sim.type, id);
        partCard.body.append(
          h('h3', { class: 'jet-part-name', text: p.name }),
          h('p', { text: p.role }),
          h('dl', { class: 'kv' }, [h('dt', { text: '재질' }), h('dd', { text: p.material }), h('dt', { text: '사양' }), h('dd', { text: p.spec })]),
          h('div', { class: 'fact', text: p.fact }),
        );
      };
      let shownPart: PartId | null | undefined;
      let shownType = '';
      const refreshPart = (): void => {
        const id = hover ?? selected;
        if (id === shownPart && shownType === sim.type) return;
        shownPart = id;
        shownType = sim.type;
        renderPart(id);
      };
      refreshPart();
      lay.rail.append(partCard.el);

      // ---------------------------------------------------------- rail: Brayton T-s
      const tsCard = card('브레이튼 사이클 · T-s', '05');
      const ch = new MiniChart({ xMin: -0.1, xMax: 1.1, yMin: 200, yMax: 1900, xLabel: '엔트로피 s →', yLabel: '온도 T (K)' });
      chart = ch;
      ch.setAriaLabel('브레이튼 사이클 T-s 선도: 점선은 최대 출력, 실선은 현재 스로틀');
      const curPts = new Float64Array(2 * CYCLE_POINTS);
      const refPts = new Float64Array(2 * CYCLE_POINTS);
            fillCycle(curPts, 240, 970);
      // 4 leg views (shared buffer, no per-update allocation); leg i runs to the first point of leg i+1 so the line stays continuous
      const legViews: Float64Array[] = [];
      const legPaths: ChartPath[] = [];
      let legStart = 0;
      for (let i = 0; i < 4; i++) {
        const n = CYCLE_LEGS[i];
        const end = legStart + n;
        // the last leg ends at point 0 (closed loop): use a separate 1-point-longer buffer for it
        const view = i < 3 ? curPts.subarray(2 * legStart, 2 * (end + 1)) : new Float64Array(2 * (n + 1));
        legViews.push(view);
        legPaths.push({ points: view, color: LEG_COLORS[i], width: 2 });
        legStart = end;
      }
      const lastLeg = legViews[3];
      const fillPath: ChartPath = { points: curPts, color: 'rgba(0,0,0,0)', width: 1, closed: true, fill: 'rgba(255,122,26,0.12)' };
      const refPath: ChartPath = { points: refPts, color: '#76838C', dash: [4, 4], width: 1.25, closed: true };
      const allPaths: ChartPath[] = [refPath, fillPath, ...legPaths];
      const pushChart = (): void => {
        lastLeg.set(curPts.subarray(2 * (CYCLE_POINTS - CYCLE_LEGS[3])));
        lastLeg[lastLeg.length - 2] = curPts[0];
        lastLeg[lastLeg.length - 1] = curPts[1];
        ch.setPaths(allPaths);
      };
      const refreshRef = (t: EngineType): void => fillCycle(refPts, tcAt(t, 1), titAt(t, 1));
      refreshRef('turbofan');
      pushChart();
      const legend = h(
        'div',
        { class: 'jet-legend' },
        SEGMENT_NAMES.map((n, i) => {
          const s = h('span', {}, [h('i'), n]);
          (s.firstChild as HTMLElement).style.background = LEG_COLORS[i];
          return s;
        }),
      );
      const segInfo = h('div', { class: 'jet-seg' });
      const segName = h('b', { text: '엔진 정지' });
      const segOpr = h('span', { text: '' });
      segInfo.append(segName, segOpr);
      tsCard.body.append(ch.el, legend, segInfo, h('p', { class: 'jet-note', text: BRAYTON_NOTE }));
      lay.rail.append(tsCard.el);

      // ---------------------------------------------------------- rail: bypass ratio
      const bpCard = card('바이패스비 · BYPASS', '06');
      const svgHost = h('div');
      svgHost.innerHTML = BYPASS_SVG;
      bpCard.body.append(h('h3', { text: BYPASS_CARD.title }), svgHost, ...BYPASS_CARD.paragraphs.map((t) => h('p', { text: t })), h('div', { class: 'fact', text: BYPASS_CARD.fact }));
      lay.rail.append(bpCard.el);

      const cmpCard = card('엔진 형식 비교 · COMPARE', '07');
      const types: EngineType[] = ['turbojet', 'turbofan', 'turboprop'];
      const cmpCells: Record<EngineType, HTMLElement[]> = { turbojet: [], turbofan: [], turboprop: [] };
      const tbl = h('table', { class: 'jet-cmp' });
      const thead = h('tr', {}, [h('th'), ...types.map((t) => {
        const th = h('th', { text: TYPE_NAMES[t] });
        cmpCells[t].push(th);
        return th;
      })]);
      tbl.append(thead);
      for (const row of COMPARE) {
        tbl.append(h('tr', {}, [h('th', { text: row.head }), ...types.map((t) => {
          const td = h('td', { text: row.cells[t] });
          cmpCells[t].push(td);
          return td;
        })]));
      }
      cmpCard.body.append(tbl, h('p', { class: 'jet-note', text: '선택한 엔진 형식의 열이 강조됩니다. 형식은 "엔진 형식" 카드에서 바꿀 수 있습니다.' }));
      lay.rail.append(cmpCard.el);

      const quizCard = card('확인 퀴즈', '08');
      const quizCtl = quiz(QUIZ, { title: '개념 확인' });
      quizCard.body.append(quizCtl.el);
      cleanups.push(() => quizCtl.dispose());
      lay.rail.append(quizCard.el);

      // ---------------------------------------------------------- HUD
      const tagState = hudTag('엔진', '정지');
      const tagSpool = hudTag('N1 / N2', '0 / 0 %');
      lay.hud.append(tagState.el, tagSpool.el);

      // station strip: live T / P at stations 0,2,3,4,5,9
      const STATIONS = [
        { id: '0', name: '대기' },
        { id: '2', name: '팬 입구' },
        { id: '3', name: '압축 출구' },
        { id: '4', name: '터빈 입구' },
        { id: '5', name: '터빈 출구' },
        { id: '9', name: '노즐' },
      ] as const;
      const PART_STATION: Record<PartId, number> = { fan: 1, bypass: 1, lpc: 1, spool: 2, hpc: 2, combustor: 3, hpt: 3, lpt: 4, nozzle: 5, gearbox: 1, prop: 0, afterburner: 5 };
      const STAGE_STATION = [1, 2, 3, 4, 5];
      const stEls = STATIONS.map((st) => {
        const tv = h('span', { class: 'jet-st-t', text: '--' });
        const pv = h('span', { class: 'jet-st-p', text: '--' });
        const el = h('div', { class: 'jet-st', attrs: { title: st.name } }, [h('b', { text: `ST ${st.id}` }), tv, pv]);
        const k = Number(st.id);
        el.addEventListener('pointerenter', (e) => {
          stPick = k;
          m.showStation(k);
          syncStPick();
          if (e.pointerType === 'touch') m.hideStation(4);
        });
        el.addEventListener('pointerleave', (e) => {
          if (e.pointerType === 'touch') return;
          stPick = -1;
          m.hideStation(0.3);
          syncStPick();
        });
        el.addEventListener('click', () => {
          stPick = k;
          m.showStation(k);
          m.hideStation(4);
          syncStPick();
        });
        return { el, tv, pv };
      });
      let stPick = -1;
      const syncStPick = (): void => stEls.forEach((e, i) => e.el.classList.toggle('is-pick', Number(STATIONS[i].id) === stPick));
      const strip = h('div', { class: 'jet-stations', attrs: { 'aria-label': '스테이션별 온도 압력' } }, stEls.map((e) => e.el));
      lay.hud.append(strip);
      const P0 = 1.013;
      let stHi = -2;
      const updateStations = (): void => {
        const opr = overallPressureRatio(sim.tc);
        const x = Math.max(0, (opr - 1) / 35);
        const p3 = P0 * opr;
        const p4 = p3 - 0.05 * (p3 - P0); // 5 % combustor loss applies to gauge pressure only
        // st2: static temp drops slightly with the ~2 % static-pressure drop at the fan face; st9: reheat adds ~1,000 K when the afterburner is lit
        const T = [15, 15 - 2 * sim.n1 * sim.n1, sim.tc, sim.tb, sim.egt, 15 + (sim.egt - 15) * 0.96 + 1000 * sim.ab];
        const P = [P0, P0 * (1 - 0.02 * sim.n1 * sim.n1), p3, p4, P0 * (1 + 0.45 * x), P0 * (1 + 0.3 * x)];
        for (let i = 0; i < stEls.length; i++) {
          stEls[i].tv.textContent = `${T[i].toFixed(0)}°C`;
          stEls[i].pv.textContent = `${P[i].toFixed(P[i] < 10 ? 2 : 1)} bar`;
        }
        const hi = hover ? PART_STATION[hover] : selected ? PART_STATION[selected] : focusStage >= 0 ? STAGE_STATION[focusStage] : -1;
        if (hi !== stHi) {
          stHi = hi;
          stEls.forEach((e, i) => e.el.classList.toggle('is-hi', i === hi));
        }
      };

      // ---------------------------------------------------------- type switching
      const railTitle = lay.rail.querySelector('.rail-title');
      const handleTitle = document.querySelector('.rail-handle-title');
      let typeReady = false;
      function setType(t: EngineType): void {
        sim.type = t;
        typeSeg.set(t);
        typeDesc.textContent = TYPE_DESC[t];
        abToggle.el.style.display = t === 'turbojet' ? '' : 'none';
        if (t !== 'turbojet') {
          sim.afterburner = false;
          abToggle.set(false);
        }
        buildGauges(t);
        bpCard.el.style.display = t === 'turbofan' ? '' : 'none';
        for (const tt of types) for (const c of cmpCells[tt]) c.classList.toggle('is-cur', tt === t);
        const title = t === 'turbofan' ? '터보팬 제트 엔진' : `${TYPE_NAMES[t]} 엔진`;
        if (railTitle) railTitle.textContent = title;
        if (handleTitle) handleTitle.textContent = title;
        const subs = stepper.el.querySelectorAll('.step-sub');
        for (let i = 0; i < subs.length; i++) subs[i].textContent = stageInfo(t, i).sub ?? '';
        const cmpNo = cmpCard.el.querySelector('.card-title b');
        const quizNo = quizCard.el.querySelector('.card-title b');
        if (cmpNo) cmpNo.textContent = t === 'turbofan' ? '07' : '06';
        if (quizNo) quizNo.textContent = t === 'turbofan' ? '08' : '07';
        refreshRef(t);
        renderStage(focusStage);
        syncHighlight();
        shownPart = undefined;
        refreshPart();
        mixKey = '';
        if (isNarrow() && focusStage < 0 && typeReady) {
          const oc = overviewCam();
          flyTo(oc.pos, oc.target);
        }
      }
      setType('turbofan');
      typeSeg.set('turbofan');
      typeReady = true;
      const snapOverview = (): void => {
        const oc = overviewCam();
        v.camera.position.set(oc.pos[0], oc.pos[1], oc.pos[2]);
        v.controls.target.set(oc.target[0], oc.target[1], oc.target[2]);
        v.controls.update();
        tw = 1;
      };
      if (isNarrow()) snapOverview();
      const fitRO = new ResizeObserver(() => {
        if (isNarrow() && focusStage < 0 && !userMoved) snapOverview();
      });
      fitRO.observe(lay.canvasHost);
      cleanups.push(() => fitRO.disconnect());
      if (import.meta.env.DEV) (window as unknown as { __jet?: unknown }).__jet = { setType, sim };

      // ---------------------------------------------------------- control bar
      let btnText = '';
      const startBtn = button('시동 (START)', () => {
        if (sim.state === 'off' || (sim.state === 'stopping' && sim.canStart)) sim.start();
        else sim.stop();
      }, 'primary');
      startBtn.setAttribute('aria-label', '엔진 시동 또는 정지');
      const thr = slider({
        label: '스로틀',
        min: IDLE_THROTTLE * 100,
        max: 100,
        step: 1,
        value: IDLE_THROTTLE * 100,
        format: (x) => (x <= 20 ? 'IDLE' : x >= 100 ? 'TO' : `${Math.round(x)}%`),
        onInput: (x) => (sim.throttle = x / 100),
      });
      const slow = slider({
        label: '슬로모션 (실제 대비)',
        min: 5,
        max: 80,
        step: 5,
        value: speedPct,
        format: (x) => `1/${Math.round(200 / ((N2_REV * x) / 100))}`,
        onInput: (x) => (speedPct = x),
      });
      const tCut = toggle({
        label: '반단면',
        checked: true,
        onChange: (c) => m.setCutaway(c),
      });
      const tLabels = toggle({ label: '라벨', checked: !isPhone(), onChange: (c) => v.setLabelsVisible(c) });
      const resetCam = iconButton({
        icon: icons.reset,
        label: '카메라 초기화',
        onClick: () => {
          focusStage = -1;
          userMoved = false;
          stepper.setActive(-1);
          renderStage(-1);
          syncHighlight();
          { const oc = overviewCam(); flyTo(oc.pos, oc.target); }
        },
      });
      lay.controlBar.append(startBtn, h('div', { class: 'control-sep' }), thr.el, slow.el, h('div', { class: 'control-sep' }), tCut.el, tLabels.el, resetCam.el);
      m.setCutaway(true);

      // ---------------------------------------------------------- picking
      const dom = v.renderer.domElement;
      let lastMove = 0;
      let down: { x: number; y: number } | null = null;
      const setHover = (id: PartId | null): void => {
        if (id === hover) return;
        hover = id;
        dom.style.cursor = id ? 'pointer' : '';
        syncHighlight();
        refreshPart();
      };
      const onMove = (e: PointerEvent): void => {
        if (e.buttons) return;
        const now = performance.now();
        if (now - lastMove < 50) return;
        lastMove = now;
        setHover(m.pick(e.clientX, e.clientY, v.camera, dom));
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
        const id = m.pick(e.clientX, e.clientY, v.camera, dom);
        selected = id && id !== selected ? id : null;
        syncHighlight();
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

      m.onLabelClick((id) => {
        selected = id !== selected ? id : null;
        syncHighlight();
        refreshPart();
      });

      // ---------------------------------------------------------- frame loop
      let chartT = 0;
      let dotU = 0;
      let lastState = '';
      const unsub = v.onUpdate((dt, t) => {
        sim.step(dt);
        snd.v?.update(sim.n1, sim.n2, sim.thrustKN, sim.state, sim.type, sim.ab, MAX_THRUST[sim.type]);
        m.update(sim, dt, t, speedPct / 100);
        m.arrangeLabels(v.camera, v.renderer.domElement.clientWidth, v.renderer.domElement.clientHeight, dt);

        if (tw < 1) {
          tw = Math.min(1, tw + dt / 1.1);
          const k = easeInOut(tw);
          v.camera.position.lerpVectors(camFrom, camTo, k);
          v.controls.target.lerpVectors(tgtFrom, tgtTo, k);
        }

        if (gN1) gN1.set(sim.type === 'turboprop' ? sim.propRpm : sim.n1 * 100);
        gN2.set(sim.n2 * 100);
        gEgt.set(sim.egt);
        gThr.set(sim.thrustKN);
        gFuel.set(sim.fuelKgH);
        updateMix();

        const stText =
          sim.state === 'off' ? '정지' : sim.state === 'stopping' ? '정지 중 (연료 차단)' : sim.state === 'starting' ? (sim.lit ? '점화 · 가속' : '스타터 구동') : sim.throttle <= IDLE_THROTTLE + 0.005 ? '아이들' : '가동';
        tagState.set('엔진', stText);
        updateStations();
        tagSpool.set(sim.type === 'turboprop' ? '프롭 / Ng' : sim.type === 'turbojet' ? 'N' : 'N1 / N2', sim.type === 'turboprop' ? `${sim.propRpm.toFixed(0)} rpm / ${(sim.n2 * 100).toFixed(0)} %` : sim.type === 'turbojet' ? `${(sim.n2 * 100).toFixed(0)} %` : `${(sim.n1 * 100).toFixed(0)} / ${(sim.n2 * 100).toFixed(0)} %`);

        const want = sim.state === 'off' ? '시동 (START)' : sim.state === 'stopping' && sim.canStart ? '재시동 (RELIGHT)' : sim.state === 'stopping' ? '정지 중…' : '정지 (STOP)';
        if (want !== btnText) {
          btnText = want;
          startBtn.textContent = want;
          startBtn.disabled = sim.state === 'stopping' && !sim.canStart;
          startBtn.classList.toggle('btn-primary', sim.state === 'off' || sim.canStart);
        }
        if (sim.state !== lastState) {
          lastState = sim.state;
          startBtn.disabled = sim.state === 'stopping' && !sim.canStart;
        }

        // T-s chart (~20 Hz)
        chartT += dt;
        if (chartT > 0.05) {
          const dtc = chartT;
          chartT = 0;
          const running = sim.state !== 'off';
          const tc = running ? sim.tc : tcAt(sim.type, 0.62);
          const tb = running ? sim.tb : titAt(sim.type, 0.62);
          fillCycle(curPts, tc, tb);
          pushChart();
          if (running && sim.n2 > 0.05) {
            dotU = (dotU + dtc * (0.1 + 0.5 * sim.n2) * CYCLE_POINTS * 0.35) % CYCLE_POINTS;
            const i0 = Math.floor(dotU);
            const i1 = (i0 + 1) % CYCLE_POINTS;
            const f = dotU - i0;
            const leg = cycleLeg(i0);
            ch.setDot(curPts[2 * i0] + (curPts[2 * i1] - curPts[2 * i0]) * f, curPts[2 * i0 + 1] + (curPts[2 * i1 + 1] - curPts[2 * i0 + 1]) * f, LEG_COLORS[leg]);
            segName.textContent = `현재 구간 ${SEGMENT_NAMES[leg]}`;
            segOpr.textContent = `OPR ${overallPressureRatio(tc).toFixed(1)} · TIT ${tb.toFixed(0)}°C`;
          } else {
            ch.clearDot();
            segName.textContent = '엔진 정지 · 아이들 사이클 미리보기';
            segOpr.textContent = '';
          }
        }
      });
      cleanups.push(unsub);

      v.setLabelsVisible(!isPhone());
      if (window.innerWidth <= 900) lay.setRailOpen(false);
    },

    unmount() {
      dead = true;
      snd.dispose();
      for (const c of cleanups.splice(0)) c();
      model?.dispose();
      model = null;
      chart?.dispose();
      chart = null;
      viewer?.dispose();
      viewer = null;
      layout?.dispose();
      layout = null;
    },
  };
}

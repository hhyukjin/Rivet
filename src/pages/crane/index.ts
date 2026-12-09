import * as THREE from 'three';
import './crane.css';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { MachineSound } from '../../core/machineAudio';
import { Viewer } from '../../core/Viewer';
import { clamp, damp } from '../../core/math';
import { createLayout, hudTag } from '../../ui/layout';
import { quiz } from '../../ui/quiz';
import { experiments } from '../../ui/experiments';
import { card, h, segmented, toggle, button, iconButton, icons } from '../../ui/controls';
import { barGauge, circularGauge } from '../../ui/gauge';
import { MiniChart } from '../../ui/chart';
import { CraneScene, SKY_HORIZON } from './scene';
import { createJoystick, InputController } from './input';
import {
  CraneSim, Load, ratedLoad, MAST_H, R_MIN, R_MAX, CW_MASS, CW_ARM, CW_MOMENT, LAND_LIMIT, LOAD_SPECS, COUNTER_LEN, ZONE, BUILDING,
} from './sim';
import { QUIZ, PARTS, KEY_ROWS, MISSION, SWING_TIP, LMI_NOTES, FACTS } from './content';

type CamMode = 'orbit' | 'cab' | 'hook';

const fmtTime = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const utilColor = (f: number): string => (f < 0.9 ? 'var(--ok)' : f < 1 ? 'var(--warm)' : 'var(--hot)');
const SVGNS = 'http://www.w3.org/2000/svg';

export default function create(): Page {
  let viewer: Viewer | null = null;
  let layout: ReturnType<typeof createLayout> | null = null;
  let input: InputController | null = null;
  const snd = audio.attach((c, o) => new MachineSound(c, o, false));
  let unsub: (() => void) | null = null;
  let disposed = false;
  const cleanups: Array<() => void> = [];

  function mount(root: HTMLElement): void {
    // ------------------------------------------------------------------ shell
    const lay = createLayout(root, { kicker: 'MODULE 07', title: '타워크레인 시뮬레이터', subtitle: '선회·트롤리·호이스트와 부하 모멘트' });
    layout = lay;
    lay.el.classList.add('cr-page');
    const stage = lay.canvasHost.parentElement as HTMLElement;
    const v = new Viewer(lay.canvasHost, { shadows: true, fov: 42, background: SKY_HORIZON });
    viewer = v;
    v.camera.far = 1200;
    v.camera.updateProjectionMatrix();
    v.scene.fog = new THREE.Fog(SKY_HORIZON, 150, 340);
    v.scene.environmentIntensity = 0.6;
    v.scene.add(new THREE.HemisphereLight(0xdfeaff, 0x3b3226, 0.5));
    v.keyLight.intensity = 2.4;
    v.keyLight.position.set(70, 95, 55);
    v.keyLight.target.position.set(12, 0, 0);
    const sc = v.keyLight.shadow.camera;
    sc.left = sc.bottom = -75;
    sc.right = sc.top = 75;
    sc.near = 10;
    sc.far = 260;
    sc.updateProjectionMatrix();
    v.keyLight.shadow.mapSize.set(4096, 4096);
    v.keyLight.shadow.bias = -0.0003;
    v.keyLight.shadow.normalBias = 0.06;
    v.controls.maxPolarAngle = Math.PI / 2 - 0.03;
    v.controls.minDistance = 4;
    v.controls.maxDistance = 220;

    // ------------------------------------------------------------------ world + state
    const model = new CraneScene();
    v.scene.add(model.root);

    const S = {
      cam: 'orbit' as CamMode,
      timer: 0,
      started: false,
      done: false,
      hits: 0,
      landing: 0,
      placed: 0,
      score: 0,
      toastT: 0,
      uiT: 0,
      lastBanner: '',
    };
    let toast: HTMLElement | null = null;
    const sim = new CraneSim({
      onImpact: (l: Load, speed: number, hard: boolean) => {
        S.landing = speed;
        if (hard) {
          S.hits++;
          flash(`충격! 착지 ${speed.toFixed(1)} m/s (> ${LAND_LIMIT} m/s)  −100점`, true);
        } else flash(`${l.spec.name} 착지 ${speed.toFixed(2)} m/s`, false);
      },
      onPlaced: (l: Load) => {
        S.placed = sim.loads.filter((x) => x.placed).length;
        flash(`${l.spec.name} 배치 완료 (${S.placed}/${sim.loads.length})`, false);
        if (S.placed === sim.loads.length) complete();
      },
    });

    // ------------------------------------------------------------------ input + overlays
    const inp = new InputController({
      onCamera: () => cycleCamera(),
      onReset: () => fullReset(),
      onHelp: () => toggleHelp(),
      onHook: () => doHook(),
      onWind: () => setWind(!windToggle.get()),
    });
    input = inp;
    const joyL = createJoystick('왼쪽 레버', { up: '트롤리 밖', down: '트롤리 안', left: '선회 좌', right: '선회 우' });
    const joyR = createJoystick('오른쪽 레버', { up: '호이스트 ↑', down: '호이스트 ↓', left: '', right: '' });
    inp.attachJoysticks(joyL, joyR);
    const joyWrap = h('div', { class: 'cr-joys' }, [joyL.el, joyR.el]);
    const hookBtn = h('button', { class: 'cr-hook-btn', attrs: { type: 'button', 'aria-label': '후크 걸기 또는 풀기' } });
    hookBtn.append('후크 걸기 / 풀기', h('span', { class: 'kbd-hint', text: ' (Space)' }));
    hookBtn.addEventListener('click', () => doHook());
    const banner = h('div', { class: 'cr-banner', attrs: { role: 'alert', 'data-level': '0' } });
    const evToast = h('div', { class: 'cr-evtoast', attrs: { role: 'status' } });
    stage.append(joyWrap, hookBtn, banner, evToast);
    cleanups.push(() => {
      joyL.dispose();
      joyR.dispose();
    });

    const help = h('div', { class: 'cr-help', attrs: { role: 'dialog', 'aria-label': '키 안내' } }, [
      h('div', { class: 'cr-help-head' }, [h('b', { text: '키보드 조작' }), h('span', { class: 'cr-help-sub', text: 'H 로 열기/닫기' })]),
      h('div', { class: 'cr-help-grid' }, KEY_ROWS.flatMap((r) => [h('kbd', { text: r.keys }), h('span', { text: r.label })])),
      h('div', { class: 'cr-help-note', text: '화면의 두 레버는 마우스·터치로 사용할 수 있습니다.' }),
    ]);
    const helpClose = h('button', { class: 'cr-help-close', text: '닫기', attrs: { type: 'button', 'aria-label': '키 안내 닫기' } });
    helpClose.addEventListener('click', () => toggleHelp(false));
    help.append(helpClose);
    stage.append(help);
    function toggleHelp(force?: boolean): void {
      const open = force ?? help.dataset.open !== 'true';
      help.dataset.open = String(open);
      helpBtn.setActive(open);
      try { localStorage.setItem('rivet.help.crane', open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
    }

    // ------------------------------------------------------------------ HUD + control bar
    const camTag = hudTag('CAM', '궤도');
    const hookTag = hudTag('HOOK', '비어 있음');
    const posTag = hudTag('반경 / 로프', '');
    const landTag = hudTag('LANDING', '—');
    const windTag = hudTag('WIND', 'OFF');
    camTag.el.classList.add('is-minor');
    windTag.el.classList.add('is-minor');
    lay.hud.append(camTag.el, hookTag.el, posTag.el, landTag.el, windTag.el);

    const camLabel: Record<CamMode, string> = { orbit: '궤도', cab: '운전실', hook: '후크 추적' };
    const camSeg = segmented<CamMode>({
      options: [
        { value: 'orbit', label: '궤도' },
        { value: 'cab', label: '운전실' },
        { value: 'hook', label: '후크' },
      ],
      value: 'orbit',
      ariaLabel: '카메라 모드',
      onChange: (m) => setCamera(m),
    });
    const windToggle = toggle({ label: '바람', checked: false, onChange: (on) => setWind(on) });
    const helpBtn = iconButton({ icon: '?', label: '키 안내', showLabel: true, active: true, onClick: () => toggleHelp() });
    const resetBtn = iconButton({ icon: icons.reset, label: '초기화', showLabel: true, onClick: () => fullReset() });
    resetBtn.el.querySelector('span:last-child')?.append(h('span', { class: 'kbd-hint', text: ' (R)' }));
    resetBtn.el.setAttribute('aria-label', '초기화');
    lay.controlBar.append(camSeg.el, h('span', { class: 'control-sep' }), windToggle.el, h('span', { class: 'control-sep' }), helpBtn.el, resetBtn.el);
    // R14-13: first visit opens the help, later visits start closed (state persisted)
    let helpSaved: string | null = null;
    try { helpSaved = localStorage.getItem('rivet.help.crane'); } catch { /* storage unavailable */ }
    const helpStartOpen = helpSaved === null || helpSaved === 'open';
    help.dataset.open = String(helpStartOpen);
    helpBtn.setActive(helpStartOpen);
    try { if (helpSaved === null) localStorage.setItem('rivet.help.crane', 'closed'); } catch { /* storage unavailable */ }
    if (!helpStartOpen) helpBtn.el.classList.add('cr-help-pulse');
    if (window.matchMedia('(max-width: 900px)').matches) toggleHelp(false);

    // ------------------------------------------------------------------ rail
    // 01 mission
    const mCard = card(MISSION.title, '01');
    const mProg = barGauge({ label: '옥상 배치', min: 0, max: LOAD_SPECS.length, unit: ' / 3', decimals: 0, color: 'var(--accent)' });
    const mTimeV = h('dd', { text: '00:00' });
    const mScoreV = h('dd', { text: '0' });
    const mHitV = h('dd', { text: '0' });
    const mKv = h('dl', { class: 'kv' }, [h('dt', { text: '경과 시간' }), mTimeV, h('dt', { text: '점수' }), mScoreV, h('dt', { text: '충격(감점)' }), mHitV]);
    const loadRows = LOAD_SPECS.map((s) => {
      const st = h('span', { class: 'cr-ls', text: '지상' });
      return { st, el: h('li', {}, [h('b', { text: s.name }), h('em', { text: `${s.mass.toFixed(1)} t` }), st]) };
    });
    const mList = h('ul', { class: 'cr-loads' }, loadRows.map((r) => r.el));
    const mSteps = h('ol', { class: 'cr-steps' }, MISSION.steps.map((s) => h('li', { text: s })));
    mCard.body.append(mProg.el, mKv, mList, button('미션 다시 시작', () => fullReset(), 'primary'), mSteps, h('p', { class: 'cr-note', text: MISSION.scoring }));

    // 02 LMI
    const lCard = card('LMI · 하중 모멘트 지시계', '02');
    const gLoad = circularGauge({ label: '인양 하중', min: 0, max: 12, unit: 't', decimals: 1, color: 'var(--accent)' });
    const gRad = circularGauge({ label: '작업 반경', min: 0, max: 50, unit: 'm', decimals: 1, color: 'var(--cold)' });
    const gRated = circularGauge({ label: '정격 하중', min: 0, max: 12, unit: 't', decimals: 1, color: 'var(--text-2)' });
    const gUtil = circularGauge({ label: '사용률', min: 0, max: 110, unit: '%', decimals: 0, color: (f) => utilColor((f * 110) / 100) });
    const lmiMsg = h('div', { class: 'cr-lmi-msg', attrs: { 'data-level': '0' }, text: '정상' });
    const slewRow = h('div', { class: 'cr-note', text: '' });
    const chart = new MiniChart({ xMin: 0, xMax: 50, yMin: 0, yMax: 14, xLabel: '반경 (m)', yLabel: '정격 (t)', grid: 5 });
    const curve: number[] = [];
    for (let r = 3; r <= 50; r += 1) curve.push(r, ratedLoad(r));
    chart.setPaths([{ points: curve, color: '#FFC21A', width: 2 }]);
    cleanups.push(() => chart.dispose());
    lCard.body.append(
      h('div', { class: 'gauge-row cr-gauges' }, [gLoad.el, gRad.el, gRated.el, gUtil.el]),
      lmiMsg,
      slewRow,
      chart.el,
      h('p', { class: 'cr-note', text: '노란 곡선이 반경별 정격하중, 주황 점이 현재 하중입니다. 점이 곡선 위로 올라가면 과부하입니다.' }),
    );

    // 03 seesaw
    const sCard = card('모멘트 시소 · 하중×반경 vs 카운터웨이트', '03');
    const seeDiv = h('div', { class: 'cr-see' });
    const PX = 4;
    const PIV = 70;
    seeDiv.innerHTML = `
      <svg viewBox="0 0 340 150" role="img" aria-label="하중 모멘트와 카운터웨이트 모멘트를 비교하는 시소 도해">
        <polygon points="${PIV - 12},132 ${PIV + 12},132 ${PIV},96" class="se-pivot"/>
        <line x1="0" y1="132" x2="340" y2="132" class="se-ground"/>
        <g id="se-beam">
          <rect x="${PIV - COUNTER_LEN * PX}" y="92" width="${(COUNTER_LEN + 50) * PX}" height="5" class="se-beam"/>
          <rect id="se-cw" x="${PIV - CW_ARM * PX - 16}" y="62" width="32" height="30" class="se-cw"/>
          <text x="${PIV - CW_ARM * PX}" y="82" class="se-t" text-anchor="middle">${CW_MASS} t</text>
          <line id="se-rope" x1="0" y1="97" x2="0" y2="112" class="se-rope"/>
          <rect id="se-ld" x="0" y="112" width="14" height="14" class="se-ld"/>
          <text id="se-ldt" x="0" y="140" class="se-t" text-anchor="middle"></text>
        </g>
        <text x="4" y="52" class="se-t dim" text-anchor="start">카운터웨이트 ${CW_ARM} m</text>
        <text x="${PIV}" y="148" class="se-t dim" text-anchor="middle">마스트</text>
      </svg>`;
    void SVGNS;
    const seeBeam = seeDiv.querySelector<SVGGElement>('#se-beam')!;
    const seeRope = seeDiv.querySelector<SVGLineElement>('#se-rope')!;
    const seeLd = seeDiv.querySelector<SVGRectElement>('#se-ld')!;
    const seeLdT = seeDiv.querySelector<SVGTextElement>('#se-ldt')!;
    const sLoadM = h('dd', { text: '-' });
    const sLimM = h('dd', { text: '-' });
    const sCwM = h('dd', { text: `${CW_MOMENT.toFixed(0)} t·m` });
    const sMargin = h('dd', { text: '-' });
    sCard.body.append(
      seeDiv,
      h('dl', { class: 'kv' }, [
        h('dt', { text: '하중 모멘트 (하중×반경)' }), sLoadM,
        h('dt', { text: '정격 모멘트 한계' }), sLimM,
        h('dt', { text: '카운터웨이트 모멘트' }), sCwM,
        h('dt', { text: '한계까지 여유' }), sMargin,
      ]),
      h('p', { class: 'cr-note', text: '시소처럼 하중×반경(오른쪽)이 커지면 균형이 앞으로 기웁니다. 카운터웨이트는 항상 뒤쪽을 무겁게 유지해 전도를 막습니다.' }),
    );

    // 04 swing tip
    const tCard = card(SWING_TIP.title, '04');
    tCard.body.append(h('div', { class: 'fact cr-tip', text: SWING_TIP.lead }), h('ul', { class: 'cr-ul' }, SWING_TIP.steps.map((s) => h('li', { text: s }))));
    const swingV = h('dd', { text: '0.0 m' });
    const periodV = h('dd', { text: '-' });
    tCard.body.append(h('dl', { class: 'kv' }, [h('dt', { text: '후크 흔들림 (수평 편차)' }), swingV, h('dt', { text: '진자 주기 (현재 로프)' }), periodV]));

    // 05 parts
    const pCard = card('타워크레인의 구조', '05');
    for (const p of PARTS) {
      pCard.body.append(
        h('details', { class: 'cr-part' }, [h('summary', {}, [h('span', { text: p.name }), h('small', { text: p.en })]), h('p', { text: p.desc })]),
      );
    }

    // 06 lmi theory
    const nCard = card('LMI 와 정격하중표', '06');
    for (const s of LMI_NOTES) nCard.body.append(h('p', { text: s }));
    for (const f of FACTS) nCard.body.append(h('div', { class: 'fact', text: f }));

    // experiments (R16-12): measured from the live sim
    const expS = { run: false, kind: '', t: 0, prevW: 0, empty: NaN, emptyK: 1, heavy: NaN, heavyK: 1 };
    const expL = { r: 0, util: 0, load: 0, rated: 0, name: '' };
    const checkSlew = (axSlew: number, dt: number): void => {
      const w = Math.abs(sim.wSlew);
      const att = sim.attachedLoad;
      const kind = att === null ? 'empty' : att.spec.id === 'container' ? 'heavy' : '';
      if (Math.abs(sim.r - 30) > 3 || !kind || (expS.run && (kind !== expS.kind || Math.abs(axSlew) < 0.02))) {
        expS.run = false;
      } else if (!expS.run) {
        if (w <= 0.002 && Math.abs(axSlew) > 0.02) { expS.run = true; expS.kind = kind; expS.t = 0; } // timing starts from rest
      } else {
        expS.t += dt;
        if (Math.abs(axSlew) >= 0.9 && Math.abs(w - expS.prevW) < 1e-7 && w > 0.01) {
          if (kind === 'empty') { expS.empty = expS.t; expS.emptyK = sim.slewInertiaRatio; }
          else { expS.heavy = expS.t; expS.heavyK = sim.slewInertiaRatio; }
          expS.run = false;
        }
      }
      expS.prevW = w;
    };
    const exps = experiments([
      {
        id: 'slew-inertia',
        title: '① 짐이 무거우면 선회가 얼마나 늦게 최고속에 도달할까?',
        hint: '반경 약 30 m에서 선회 레버(Q/E)를 끝까지 당겨 정지 상태에서 최고속까지 걸리는 시간을 재세요. 빈 후크와 컨테이너(4.5 t)를 건 상태, 두 번 해야 합니다.',
        check: () => Number.isFinite(expS.empty) && Number.isFinite(expS.heavy),
        result: () => `빈 후크 ${expS.empty.toFixed(1)} s (가속 ×${expS.emptyK.toFixed(2)}) → 컨테이너 ${expS.heavy.toFixed(1)} s (가속 ×${expS.heavyK.toFixed(2)}), ${(expS.heavy / expS.empty).toFixed(1)}배 느림`,
      },
      {
        id: 'lmi-warn',
        title: '② 컨테이너를 걸고 LMI 90% 경고가 뜰 때까지 트롤리를 내보면?',
        hint: '컨테이너를 후크에 걸고 트롤리를 바깥으로(W) 내보내 LMI 경고(주황)가 뜨는 반경을 읽으세요. 바닥 링의 색이 바뀌는 지점과 같습니다.',
        check: () => {
          const att = sim.attachedLoad;
          if (!att || att.spec.id !== 'container' || sim.lmi.level < 1) return false;
          expL.r = sim.lmi.radius; expL.util = sim.lmi.util; expL.load = sim.lmi.load; expL.rated = sim.lmi.rated; expL.name = att.spec.name;
          return true;
        },
        result: () => `${expL.name} ${expL.load.toFixed(1)} t: 반경 ${expL.r.toFixed(1)} m에서 LMI ${(expL.util * 100).toFixed(0)}% 경고 (정격 ${expL.rated.toFixed(1)} t, 허용 반경 ${(203.57 / (expL.load + 1.571)).toFixed(1)} m)`,
      },
    ], 'crane');
    cleanups.push(() => exps.dispose());
    const expCard = card('실험해 보기', '07');
    expCard.body.append(exps.el);

    const quizCard = card('확인 퀴즈', '08');
    const quizCtl = quiz(QUIZ, { title: '개념 확인' });
    quizCard.body.append(quizCtl.el);
    cleanups.push(() => quizCtl.dispose());
    lay.rail.append(mCard.el, lCard.el, sCard.el, tCard.el, pCard.el, nCard.el, expCard.el, quizCard.el);

    // ------------------------------------------------------------------ camera
    const eye = new THREE.Vector3();
    const look = new THREE.Vector3();
    const tgt = new THREE.Vector3();
    let camInit = false;
    function placeOrbitCamera(): void {
      v.camera.position.set(-36, 56, 98);
      v.controls.target.set(10, 16, 6);
      v.controls.update();
    }
    function setCamera(m: CamMode): void {
      S.cam = m;
      camSeg.set(m);
      camTag.set('CAM', camLabel[m]);
      v.controls.enabled = m === 'orbit';
      v.camera.fov = m === 'cab' ? 68 : 42;
      v.camera.updateProjectionMatrix();
      if (m === 'orbit') placeOrbitCamera();
      camInit = false;
    }
    function cycleCamera(): void {
      setCamera(S.cam === 'orbit' ? 'cab' : S.cam === 'cab' ? 'hook' : 'orbit');
    }
    placeOrbitCamera();

    function updateCamera(dt: number): void {
      if (S.cam === 'orbit') return;
      if (S.cam === 'cab') {
        const s = Math.sin(sim.theta);
        const c = Math.cos(sim.theta);
        tgt.set(1.9 * c + 2.35 * s, MAST_H + 1.55, -1.9 * s + 2.35 * c);
        look.copy(sim.P);
        look.x += c * 2;
        look.z -= s * 2;
        if (!camInit) {
          eye.copy(tgt);
          camInit = true;
        }
        v.camera.position.copy(tgt);
        // gentle look-at smoothing so rope sway doesn't jitter the view
        const k = 1 - Math.exp(-6 * dt);
        v.controls.target.x += (look.x - v.controls.target.x) * k;
        v.controls.target.y += (look.y - v.controls.target.y) * k;
        v.controls.target.z += (look.z - v.controls.target.z) * k;
        v.camera.lookAt(v.controls.target);
      } else {
        const hx = -sim.P.x;
        const hz = -sim.P.z;
        const hl = Math.hypot(hx, hz) || 1;
        const ux = hx / hl;
        const uz = hz / hl;
        const down = Math.max(0, 14 - sim.P.y * 0.2);
        tgt.set(sim.P.x + ux * 9 - uz * 6, Math.max(sim.P.y + 4.5 + down * 0.1, 3), sim.P.z + uz * 9 + ux * 6);
        look.set(sim.P.x, sim.P.y - 2.5, sim.P.z);
        if (!camInit) {
          eye.copy(tgt);
          v.controls.target.copy(look);
          camInit = true;
        }
        eye.x = damp(eye.x, tgt.x, 3.5, dt);
        eye.y = damp(eye.y, tgt.y, 3.5, dt);
        eye.z = damp(eye.z, tgt.z, 3.5, dt);
        v.controls.target.x = damp(v.controls.target.x, look.x, 6, dt);
        v.controls.target.y = damp(v.controls.target.y, look.y, 6, dt);
        v.controls.target.z = damp(v.controls.target.z, look.z, 6, dt);
        v.camera.position.copy(eye);
        v.camera.lookAt(v.controls.target);
      }
    }

    // ------------------------------------------------------------------ mission
    function flash(text: string, bad: boolean): void {
      evToast.textContent = text;
      evToast.dataset.bad = String(bad);
      evToast.dataset.show = 'true';
      S.toastT = 2.6;
    }
    function hideToast(): void {
      toast?.remove();
      toast = null;
    }
    function bonus(): number {
      return Math.round(clamp(400 - S.timer * 1.5, 0, 400));
    }
    function complete(): void {
      S.done = true;
      hideToast();
      toast = h('div', { class: 'cr-toast', attrs: { role: 'status' } }, [
        h('b', { text: '미션 완료!' }),
        h('span', { text: `자재 ${sim.loads.length}개 배치 · 기록 ${fmtTime(S.timer)} · 충격 ${S.hits}회` }),
        h('span', { text: `최종 점수 ${computeScore()}` }),
        button('다시 하기', () => fullReset(), 'primary'),
      ]);
      stage.append(toast);
    }
    function computeScore(): number {
      return S.placed * 300 + (S.done ? bonus() : 0) - S.hits * 100;
    }
    function doHook(): void {
      const r = sim.toggleHook();
      if (r === 'attached') {
        S.placed = sim.loads.filter((x) => x.placed).length;
        flash(`${sim.attachedLoad?.spec.name ?? '화물'} 결속`, false);
      } else if (r === 'released') flash('후크 해제', false);
      else flash('고리가 1 m 이내에 없습니다', true);
    }
    function setWind(on: boolean): void {
      sim.windOn = on;
      windToggle.set(on);
      windTag.set('WIND', on ? 'ON' : 'OFF');
    }
    function fullReset(): void {
      hideToast();
      sim.reset();
      S.timer = 0;
      S.started = false;
      S.done = false;
      S.hits = 0;
      S.landing = 0;
      S.placed = 0;
      S.score = 0;
      S.toastT = 0;
      evToast.dataset.show = 'false';
      camInit = false;
      if (S.cam === 'orbit') placeOrbitCamera();
    }

    // ------------------------------------------------------------------ frame
    const frame = (dt: number, t: number): void => {
      inp.update(dt);
      if (!S.started && !S.done && inp.active) S.started = true;
      if (S.started && !S.done) S.timer += dt;
      const a = inp.axes;
      if (dt > 0) sim.step(dt, a, inp.fine); // dt = 0 on the very first frame would make the hook velocity 0/0 = NaN
      checkSlew(a.slew, dt);
      exps.update();
      snd.v?.update(dt, {
        rpm01: clamp(0.2 + 0.5 * Math.max(Math.abs(a.slew), Math.abs(a.trolley), Math.abs(a.hoist)), 0, 1),
        flow01: Math.max(Math.abs(a.slew), Math.abs(a.trolley)) * 0.6,
        soil: 0,
        winch: a.hoist,
      });
      const cand = sim.attachCandidate();
      model.update(sim, t, S.cam === 'cab', cand);
      updateCamera(dt);
      if (S.toastT > 0) {
        S.toastT -= dt;
        if (S.toastT <= 0) evToast.dataset.show = 'false';
      }
      S.uiT += dt;
      if (S.uiT > 0.066) {
        S.uiT = 0;
        refreshUi(cand);
      }
    };

    // ------------------------------------------------------------------ UI refresh
    const setText = (el: Node, s: string): void => {
      if (el.textContent !== s) el.textContent = s;
    };
    function refreshUi(cand: number): void {
      const L = sim.lmi;
      const att = sim.attachedLoad;
      S.score = computeScore();
      mProg.set(S.placed);
      setText(mTimeV, fmtTime(S.timer));
      setText(mScoreV, String(S.score));
      setText(mHitV, `${S.hits}`);
      for (let i = 0; i < loadRows.length; i++) {
        const l = sim.loads[i];
        const st = l.placed ? '옥상 ✓' : l.attached ? '인양 중' : l.pos.y - l.spec.hy > 1 ? '공중/적치' : '지상';
        setText(loadRows[i].st, st);
        loadRows[i].st.dataset.s = l.placed ? 'ok' : l.attached ? 'carry' : 'idle';
      }
      setText(hookTag.el.lastElementChild as Node, att ? `연결 · ${att.spec.name}` : cand >= 0 ? `걸기 가능 · SPACE` : '비어 있음');
      posTag.set('반경 / 로프', `${sim.r.toFixed(1)} m / ${sim.L.toFixed(1)} m`);
      landTag.set('LANDING', S.landing > 0 ? `${S.landing.toFixed(2)} m/s` : '—');

      gLoad.set(L.load);
      gRad.set(L.radius);
      gRated.set(L.rated);
      gUtil.set(L.util * 100);
      chart.setDot(L.radius, L.load, L.level === 2 ? '#FF4D2E' : L.level === 1 ? '#FFB547' : '#FF7A1A');
      const msg = L.level === 2 ? '과부하 — 호이스트 올림 · 트롤리 밖 차단' : L.level === 1 ? '경고 — 정격의 90% 이상' : '정상';
      setText(lmiMsg, msg);
      lmiMsg.dataset.level = String(L.level);
      setText(slewRow, `선회 가속 ×${sim.slewInertiaRatio.toFixed(2)} (I₀ / (I₀ + m·r²))`);
      const bt = L.level === 2 ? '⚠ 과부하 (LMI 100%+): 호이스트 올림·트롤리 밖 잠금. 트롤리를 안쪽(S)으로 당기세요.' : L.level === 1 ? '⚠ LMI 경고: 정격하중의 90% 이상입니다.' : '';
      if (bt !== S.lastBanner) {
        S.lastBanner = bt;
        banner.textContent = bt;
        banner.dataset.level = String(L.level);
      }

      // seesaw
      const mLoad = L.momentLoad;
      const lim = L.rated * L.radius;
      const ang = -12 * (1 - Math.min(1, mLoad / CW_MOMENT));
      seeBeam.setAttribute('transform', `rotate(${ang.toFixed(2)} ${PIV} 96)`);
      const lx = PIV + L.radius * PX;
      const sz = 10 + L.load * 2.2;
      seeRope.setAttribute('x1', lx.toFixed(1));
      seeRope.setAttribute('x2', lx.toFixed(1));
      seeRope.setAttribute('y2', String(100 + 6));
      seeLd.setAttribute('x', (lx - sz / 2).toFixed(1));
      seeLd.setAttribute('y', '106');
      seeLd.setAttribute('width', sz.toFixed(1));
      seeLd.setAttribute('height', sz.toFixed(1));
      seeLd.setAttribute('class', 'se-ld' + (L.level === 2 ? ' bad' : L.level === 1 ? ' warn' : ''));
      seeLdT.setAttribute('x', lx.toFixed(1));
      seeLdT.setAttribute('y', (106 + sz + 11).toFixed(1));
      setText(seeLdT, `${L.load.toFixed(1)} t × ${L.radius.toFixed(0)} m`);
      setText(sLoadM, `${mLoad.toFixed(1)} t·m`);
      setText(sLimM, `${lim.toFixed(0)} t·m`);
      setText(sMargin, `${(lim - mLoad).toFixed(0)} t·m`);

      // swing
      const sw = Math.hypot(sim.P.x - sim.T.x, sim.P.z - sim.T.z);
      setText(swingV, `${sw.toFixed(2)} m`);
      const Lr = Math.max(0.5, sim.T.y - sim.P.y);
      setText(periodV, `${(2 * Math.PI * Math.sqrt(Lr / 9.81)).toFixed(1)} s`);
    }

    // ------------------------------------------------------------------ go
    if (import.meta.env.DEV) {
      // dev-only test hook: teleport a load onto the roof target zone
      (window as unknown as { __crane?: unknown }).__crane = {
        sim,
        state: S,
        place: (i: number) => {
          const l = sim.loads[i];
          if (l.attached) sim.toggleHook();
          l.pos.set(ZONE.cx + (i - 1) * 0.5, BUILDING.roof + l.spec.hy + 0.01, ZONE.cz + (i - 1) * 0.3);
          l.vel.set(0, 0, 0);
          l.updateRing();
        },
      };
    }
    unsub = v.onUpdate(frame);
    void R_MIN;
    void R_MAX;
    refreshUi(-1);
  }

  function unmount(): void {
    disposed = true;
    snd.dispose();
    void disposed;
    unsub?.();
    unsub = null;
    input?.dispose();
    input = null;
    for (const c of cleanups) c();
    cleanups.length = 0;
    viewer?.dispose();
    viewer = null;
    layout?.dispose();
    layout = null;
  }

  return { mount, unmount };
}

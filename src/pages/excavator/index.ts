import * as THREE from 'three';
import './excavator.css';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { MachineSound } from '../../core/machineAudio';
import { Viewer } from '../../core/Viewer';
import { clamp, damp } from '../../core/math';
import { createLayout, hudTag } from '../../ui/layout';
import { quiz } from '../../ui/quiz';
import { experiments } from '../../ui/experiments';
import { card, h, segmented, slider, button, iconButton, icons, toggle } from '../../ui/controls';
import { barGauge, circularGauge } from '../../ui/gauge';
import { Terrain } from './terrain';
import { ExcavatorModel, DumpTruck, SoilParticles, DustPuffs, SkyDome } from './scene';
import { createCircuit } from './circuit';
import { createJoystick, InputController } from './input';
import {
  Pose, LIM, RATE, MAX_LOAD, SOIL_DENSITY, CYL, STROKE, RELIEF_BAR, RPM_MIN, RPM_MAX, SWING_LPM, TRAVEL_LPM,
  pumpFlow, cylFlow, dLboom, dLarm, dLbucket, computeLoads, newLoad, newFlow, areaHead, areaRod,
} from './hydraulics';
import { QUIZ, PARTS, HYDRO_STEPS, ISO_ROWS, ISO_NOTE, KEY_ROWS, MISSION, FACTS } from './content';

type CamMode = 'orbit' | 'follow' | 'cab';

const VP = 0.012; // m3 per soil particle
const VMAX = 1.3; // m/s track speed
const TRACK_GAUGE = 2.0;
const GRAVITY = 9.81;
const Y_AXIS = new THREE.Vector3(0, 1, 0);

const fmtTime = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const pressureColor = (f: number): string => (f < 0.55 ? 'var(--ok)' : f < 0.8 ? 'var(--warm)' : 'var(--hot)');

export default function create(): Page {
  let viewer: Viewer | null = null;
  let layout: ReturnType<typeof createLayout> | null = null;
  let input: InputController | null = null;
  const snd = audio.attach((c, o) => new MachineSound(c, o));
  let unsub: (() => void) | null = null;
  let disposed = false;
  const cleanups: Array<() => void> = [];

  function mount(root: HTMLElement): void {
    // ------------------------------------------------------------------ shell
    const lay = createLayout(root, { kicker: 'MODULE 05', title: '굴착기 시뮬레이터', subtitle: '유압으로 움직이는 중장비를 직접 조종' });
    layout = lay;
    lay.el.classList.add('exc-page');
    const stage = lay.canvasHost.parentElement as HTMLElement;
    const v = new Viewer(lay.canvasHost, { shadows: true, fov: 40 });
    viewer = v;
    // subtle dusk sky: warm grey-blue horizon -> near-black zenith, fog matched to the horizon colour
    const SKY_H = 0x2a3540;
    v.scene.background = new THREE.Color(SKY_H);
    v.scene.fog = new THREE.Fog(SKY_H, 34, 88);
    const sky = new SkyDome(SKY_H, 0x0d1013);
    v.scene.add(sky.mesh);
    v.scene.environmentIntensity = 0.55;
    const hemi = new THREE.HemisphereLight(0xdfeaff, 0x3b3226, 0.45);
    v.scene.add(hemi);
    v.keyLight.intensity = 2.3;
    const sc = v.keyLight.shadow.camera;
    sc.left = sc.bottom = -17;
    sc.right = sc.top = 17;
    sc.near = 1;
    sc.far = 70;
    sc.updateProjectionMatrix();
    v.keyLight.shadow.mapSize.set(2048, 2048);
    v.keyLight.shadow.bias = -0.0004;
    v.keyLight.shadow.normalBias = 0.04;
    v.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    v.controls.minDistance = 3;
    v.controls.maxDistance = 45;

    // ------------------------------------------------------------------ world
    const terrain = new Terrain();
    const model = new ExcavatorModel();
    // truck on the machine's right side (swing -90 deg); bed centre ~7.4 m from the swing axis
    const truck = new DumpTruck(7.4, 0.4);
    const particles = new SoilParticles(260);
    const dust = new DustPuffs(40);
    v.scene.add(terrain.mesh, model.root, truck.group, particles.mesh, dust.group);

    // ------------------------------------------------------------------ state
    const pose = new Pose();
    const flow = newFlow();
    const loads = newLoad();
    const S = {
      px: 0, pz: 0, yaw: 0, y: 0, pitch: 0, roll: 0, swing: 0,
      vL: 0, vR: 0,
      rpm: 1800,
      load: 0, truckLoad: 0,
      round: 1, best: -1, phase: 'ready' as 'ready' | 'leaving' | 'arriving', phaseT: 0, tz: 0, tv: 0,
      timer: 0, started: false, done: false,
      cam: 'orbit' as CamMode,
      digging: false, dumping: false,
      digF: 0, digY: 0,
      pBoom: 20, pArm: 20, pBucket: 20,
      rateBoom: 0, rateArm: 0, rateBucket: 0,
      carry: 0,
      uiT: 0,
    };
    const tipPrev = new THREE.Vector3();
    const mouthPrev = new THREE.Vector3();
    const vTip = new THREE.Vector3();
    const vJ = new THREE.Vector3();
    /** World position of a boom/arm joint given in the upper-frame (f, y) plane. */
    const jointWorld = (f: number, y: number): THREE.Vector3 =>
      vJ.set(0, y, -f).applyAxisAngle(Y_AXIS, S.swing).applyQuaternion(model.root.quaternion).add(model.root.position);
    const vMouth = new THREE.Vector3();
    const vN = new THREE.Vector3();
    const vEye = new THREE.Vector3();
    const vLook = new THREE.Vector3();
    const camLook = new THREE.Vector3();
    let tipPrevF = 0;
    let tipPrevY = 0;
    let havePrev = false;
    let toast: HTMLElement | null = null;
    let tipEl: HTMLElement | null = null;
    let tipTimer = 0;
    const tipsShown = new Set<string>();
    let dustT = 0;
    const sPrev = { th: 0, ta: 0, tk: 0, sw: 0 };
    if (import.meta.env.DEV) (window as unknown as { __exc?: unknown }).__exc = { S, pose, model, truck, terrain, vN };

    function resetPose(): void {
      pose.th = 0.55;
      pose.ta = -1.5;
      pose.tk = -1.2;
      pose.solve();
    }
    resetPose();

    // ------------------------------------------------------------------ input + overlays
    const inp = new InputController({
      onCamera: () => cycleCamera(),
      onReset: () => fullReset(),
      onHelp: () => toggleHelp(),
    });
    input = inp;
    const joyL = createJoystick('왼쪽 레버', { up: '암 밀기', down: '암 당김', left: '좌 선회', right: '우 선회' });
    const joyR = createJoystick('오른쪽 레버', { up: '붐 ↓', down: '붐 ↑', left: '컬', right: '덤프' });
    inp.attachJoysticks(joyL, joyR);
    const joyWrap = h('div', { class: 'exc-joys' }, [joyL.el, joyR.el]);
    const pad = inp.createDrivePad();
    stage.append(joyWrap, pad);
    cleanups.push(() => {
      joyL.dispose();
      joyR.dispose();
    });

    // key help overlay
    const help = h('div', { class: 'exc-help', attrs: { role: 'dialog', 'aria-label': '키 안내' } }, [
      h('div', { class: 'exc-help-head' }, [h('b', { text: '키보드 조작' }), h('span', { class: 'exc-help-sub', text: 'H 로 열기/닫기' })]),
      h('div', { class: 'exc-help-grid' }, KEY_ROWS.flatMap((r) => [h('kbd', { text: r.keys }), h('span', { text: r.label })])),
      h('div', { class: 'exc-help-note', text: '화면의 두 레버(ISO)와 주행 버튼은 마우스·터치로 사용할 수 있습니다.' }),
    ]);
    const helpClose = h('button', { class: 'exc-help-close', text: '닫기', attrs: { type: 'button', 'aria-label': '키 안내 닫기' } });
    helpClose.addEventListener('click', () => toggleHelp(false));
    help.append(helpClose);
    stage.append(help);
    function toggleHelp(force?: boolean): void {
      const open = force ?? help.dataset.open !== 'true';
      help.dataset.open = String(open);
      helpBtn.setActive(open);
      try { localStorage.setItem('rivet.help.excavator', open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
    }

    // ------------------------------------------------------------------ HUD + control bar
    const camTag = hudTag('CAM', '궤도');
    const bucketTag = hudTag('BUCKET', '0.00 / 0.80 m³');
    const truckTag = hudTag('TRUCK', '0.00 / 5.0 m³');
    const flowTag = hudTag('FLOW', '100%');
    camTag.el.classList.add('is-minor');
    flowTag.el.classList.add('is-minor');
    lay.hud.append(camTag.el, bucketTag.el, truckTag.el, flowTag.el);

    const camLabel: Record<CamMode, string> = { orbit: '궤도', follow: '추적', cab: '운전석' };
    const camSeg = segmented<CamMode>({
      options: [
        { value: 'orbit', label: '궤도' },
        { value: 'follow', label: '추적' },
        { value: 'cab', label: '운전석' },
      ],
      value: 'orbit',
      ariaLabel: '카메라 모드',
      onChange: (m) => setCamera(m),
    });
    const helpBtn = iconButton({ icon: '?', label: '키 안내', showLabel: true, active: true, onClick: () => toggleHelp() });
    const resetBtn = iconButton({ icon: icons.reset, label: '초기화', showLabel: true, onClick: () => fullReset() });
    resetBtn.el.lastElementChild?.append(h('span', { class: 'kbd-hint', text: ' (R)' }));
    lay.controlBar.append(camSeg.el, h('span', { class: 'control-sep' }), helpBtn.el, resetBtn.el);
    // R14-13: first visit opens the help, later visits start closed (state persisted)
    let helpSaved: string | null = null;
    try { helpSaved = localStorage.getItem('rivet.help.excavator'); } catch { /* storage unavailable */ }
    const helpStartOpen = helpSaved === null || helpSaved === 'open';
    help.dataset.open = String(helpStartOpen);
    helpBtn.setActive(helpStartOpen);
    try { if (helpSaved === null) localStorage.setItem('rivet.help.excavator', 'closed'); } catch { /* storage unavailable */ }
    if (!helpStartOpen) helpBtn.el.classList.add('exc-help-pulse');
    if (window.matchMedia('(max-width: 900px)').matches) toggleHelp(false);

    // ------------------------------------------------------------------ rail
    // 01 mission
    const mCard = card(MISSION.title, '01');
    const mProg = barGauge({ label: '트럭 적재량', min: 0, max: MISSION.target, unit: ' m³', decimals: 2, color: 'var(--accent)' });
    const mTimeV = h('dd', { text: '00:00' });
    const mBucketV = h('dd', { text: '0.00 m³' });
    const mStateV = h('dd', { text: '대기' });
    const mRoundV = h('dd', { text: '1' });
    const mBestV = h('dd', { text: '-' });
    const mKv = h('dl', { class: 'kv' }, [h('dt', { text: '경과 시간' }), mTimeV, h('dt', { text: '버킷 적재' }), mBucketV, h('dt', { text: '상태' }), mStateV, h('dt', { text: '라운드' }), mRoundV, h('dt', { text: '최고 기록' }), mBestV]);
    const mSteps = h('ol', { class: 'exc-steps' }, MISSION.steps.map((s) => h('li', { text: s })));
    mCard.body.append(mProg.el, mKv, button('미션 다시 시작', () => fullReset(), 'primary'), mSteps);

    // 02 pump
    const pCard = card('엔진 · 유압 펌프', '02');
    const rpmSlider = slider({
      label: '엔진 회전수 (펌프 유량)', min: RPM_MIN, max: RPM_MAX, step: 50, value: S.rpm, unit: 'rpm',
      onInput: (val) => { S.rpm = val; },
    });
    const qGauge = circularGauge({ label: '펌프 토출 유량', min: 0, max: pumpFlow(RPM_MAX), unit: 'L/min', decimals: 0, color: 'var(--cold)' });
    const scaleGauge = circularGauge({ label: '속도 배율', min: 0, max: 100, unit: '%', decimals: 0, color: (f) => (f > 0.95 ? 'var(--ok)' : f > 0.6 ? 'var(--warm)' : 'var(--hot)') });
    const demandBars = {
      boom: barGauge({ label: '붐 요구 유량', min: 0, max: 300, unit: ' L/min', color: 'var(--accent)' }),
      arm: barGauge({ label: '암 요구 유량', min: 0, max: 300, unit: ' L/min', color: 'var(--accent)' }),
      bucket: barGauge({ label: '버킷 요구 유량', min: 0, max: 300, unit: ' L/min', color: 'var(--accent)' }),
      swing: barGauge({ label: '선회 모터', min: 0, max: 300, unit: ' L/min', color: 'var(--accent)' }),
      travel: barGauge({ label: '주행 모터', min: 0, max: 300, unit: ' L/min', color: 'var(--accent)' }),
    };
    const pNote = h('p', { class: 'exc-note', text: '여러 레버를 동시에 움직여 요구 유량의 합이 펌프 유량을 넘으면, 모든 동작이 같은 비율로 느려집니다.' });
    pCard.body.append(
      rpmSlider.el,
      h('div', { class: 'gauge-row exc-gauges' }, [qGauge.el, scaleGauge.el]),
      h('div', { class: 'exc-bars' }, Object.values(demandBars).map((b) => b.el)),
      pNote,
    );

    // 03 hydraulic circuit
    const hcCard = card('유압 회로도', '03');
    const circuit = createCircuit();
    if (import.meta.env.DEV) (window as unknown as { __exc: Record<string, unknown> }).__exc.circuit = circuit;
    const hcA = (c: typeof CYL.boom): string => `${(areaHead(c) * 1e4).toFixed(0)} cm² / ${(areaRod(c) * 1e4).toFixed(0)} cm²`;
    hcCard.body.append(
      circuit.el,
      h('div', { class: 'exc-circuit-legend' }, [h('span', { text: '저압' }), h('i'), h('span', { text: '고압 350 bar' })]),
      h('p', { class: 'exc-note', text: '스풀 밸브: 레버를 움직이면 밸브 속 스풀(막대)이 옆으로 밀려, 펌프 기름이 지나는 구멍(포트)의 연결이 바뀝니다. 가운데에서는 길이 모두 막혀 실린더가 그 자리에 멈추고, 오른쪽으로 밀리면 기름이 헤드측(H)으로, 왼쪽이면 로드측(R)으로 들어가며 반대쪽 기름은 탱크로 돌아갑니다. 점선은 기름이 흐르는 방향과 속도, 색은 압력입니다.' }),
      h('p', { class: 'exc-note', text: `같은 압력이라도 힘은 F = P × A 입니다. 헤드측은 피스톤 전체 면적이, 로드측은 로드가 차지한 만큼 줄어든 환형 면적이 기름을 받습니다(붐: ${hcA(CYL.boom)}). 그래서 밀 때(굴착·들어올림)가 당길 때보다 힘이 크고, 같은 유량이면 면적이 작은 당길 때가 더 빠릅니다. 압력이 350 bar에 닿으면 릴리프 밸브가 열려 남는 기름을 탱크로 보내 회로를 보호합니다.` }),
    );

    // 03 cylinders
    const cCard = card('유압 실린더 · 압력', '04');
    const mkCyl = (name: string, spec: typeof CYL.boom): { el: HTMLElement; p: ReturnType<typeof circularGauge>; ext: ReturnType<typeof barGauge>; side: HTMLElement } => {
      const p = circularGauge({ label: name, min: 0, max: RELIEF_BAR, unit: 'bar', decimals: 0, color: pressureColor });
      const ext = barGauge({ label: '신장', min: 0, max: 100, unit: ' %', decimals: 0, color: 'var(--cold)' });
      const side = h('div', { class: 'exc-side', text: 'Ø' + Math.round(spec.bore * 1000) + '/' + Math.round(spec.rod * 1000) + ' × ' + spec.count });
      return { el: h('div', { class: 'exc-cyl' }, [p.el, ext.el, side]), p, ext, side };
    };
    const cylBoom = mkCyl('붐', CYL.boom);
    const cylArm = mkCyl('암', CYL.arm);
    const cylBucket = mkCyl('버킷', CYL.bucket);
    let pressColor = true;
    const pressToggle = toggle({ label: '3D 압력 색', checked: true, onChange: (v) => (pressColor = v) });
    cCard.body.append(
      pressToggle.el,
      h('div', { class: 'exc-cyls' }, [cylBoom.el, cylArm.el, cylBucket.el]),
      h('p', { class: 'exc-note', text: '압력은 버킷의 흙 무게와 붐·암 자세(중력 모멘트)로 계산됩니다. 암을 멀리 뻗고 흙을 가득 담으면 붐 압력이 가장 높아집니다.' }),
    );

    // 04 Pascal
    const pasCard = card('파스칼의 원리 · F = P × A', '05');
    const svgNS = 'http://www.w3.org/2000/svg';
    const pasDiv = h('div', { class: 'exc-pascal' });
    pasDiv.innerHTML = `
      <svg viewBox="0 0 280 130" role="img" aria-label="작은 피스톤과 큰 피스톤 비교 도해">
        <rect x="30" y="62" width="26" height="60" class="pc-wall"/>
        <rect x="31" y="78" width="24" height="42" class="pc-fluid"/>
        <rect x="26" y="70" width="34" height="8" class="pc-piston"/>
        <line x1="43" y1="70" x2="43" y2="30" class="pc-rod"/>
        <rect x="150" y="38" width="100" height="84" class="pc-wall"/>
        <rect x="151" y="78" width="98" height="42" class="pc-fluid"/>
        <rect x="146" y="70" width="108" height="8" class="pc-piston"/>
        <line x1="200" y1="70" x2="200" y2="16" class="pc-rod"/>
        <path d="M56 112 H150" class="pc-pipe"/>
        <line id="pc-a1" x1="43" y1="6" x2="43" y2="28" class="pc-arrow"/>
        <line id="pc-a2" x1="200" y1="4" x2="200" y2="14" class="pc-arrow big"/>
        <text x="43" y="16" class="pc-t" text-anchor="middle" dx="-18">F₁</text>
        <text x="200" y="12" class="pc-t" text-anchor="middle" dx="-26">F₂</text>
        <text x="43" y="128" class="pc-t dim" text-anchor="middle">A₁ 작은 피스톤</text>
        <text x="200" y="128" class="pc-t dim" text-anchor="middle">A₂ 붐 실린더</text>
        <text x="103" y="106" class="pc-t" text-anchor="middle" id="pc-p">P</text>
      </svg>`;
    const pasA1 = pasDiv.querySelector<SVGLineElement>('#pc-a1')!;
    const pasA2 = pasDiv.querySelector<SVGLineElement>('#pc-a2')!;
    const pasP = pasDiv.querySelector<SVGTextElement>('#pc-p')!;
    void svgNS;
    const pv = (): HTMLElement => h('dd', { text: '-' });
    const pvP = pv(); const pvSide = pv(); const pvA1 = pv(); const pvA2 = pv(); const pvF1 = pv(); const pvF2 = pv(); const pvGain = pv(); const pvV = pv();
    const SMALL_D = 0.02;
    const A1 = (Math.PI * SMALL_D * SMALL_D) / 4;
    pasCard.body.append(
      pasDiv,
      h('dl', { class: 'kv' }, [
        h('dt', { text: '압력 P (붐 실린더)' }), pvP,
        h('dt', { text: '작용 면' }), pvSide,
        h('dt', { text: '작은 피스톤 A₁ (Ø20)' }), pvA1,
        h('dt', { text: '큰 피스톤 A₂' }), pvA2,
        h('dt', { text: 'F₁ = P·A₁' }), pvF1,
        h('dt', { text: 'F₂ = P·A₂ (실린더 1개)' }), pvF2,
        h('dt', { text: '힘 증폭 A₂/A₁' }), pvGain,
        h('dt', { text: '로드 속도 v = Q/A' }), pvV,
      ]),
      h('p', { class: 'exc-note', text: '압력은 어디서나 같으므로, 면적이 36배 큰 피스톤은 36배의 힘을 냅니다. 숫자는 지금 자세·적재량에서 실시간으로 계산됩니다.' }),
    );

    // 05 controls / ISO
    const isoCard = card('조종 레버 · ISO 패턴', '06');
    const isoTable = h('div', { class: 'exc-iso' });
    for (const r of ISO_ROWS) isoTable.append(h('b', { text: r.stick }), h('span', { text: r.motion }), h('kbd', { text: r.key }));
    isoCard.body.append(isoTable, h('p', { class: 'exc-note', text: ISO_NOTE }));

    // 06 parts
    const partsCard = card('굴착기의 구조', '07');
    for (const p of PARTS) {
      const d = h('details', { class: 'exc-part' }, [
        h('summary', {}, [h('span', { text: p.name }), h('small', { text: p.en })]),
        h('p', { text: p.desc }),
      ]);
      partsCard.body.append(d);
    }

    // 07 hydraulics
    const hyCard = card('유압은 어떻게 힘을 키울까', '08');
    for (const s of HYDRO_STEPS) hyCard.body.append(h('h3', { class: 'exc-h3', text: s.title }), h('p', { text: s.body }));
    hyCard.body.append(h('div', { class: 'fact', text: FACTS[0] }), h('div', { class: 'fact', text: FACTS[1] }), h('div', { class: 'fact', text: FACTS[2] }));

    // experiments (R16-12): measured from the live flow-sharing state
    const expMeas = { v1000: NaN, v1800: NaN, boomOnlyT: 0, comboT: 0, comboScale: 1, comboDemand: 0, comboPump: 0 };
    const exps = experiments([
      {
        id: 'rpm-boom',
        title: '① 엔진 회전수가 붐 속도를 바꿀까?',
        hint: '엔진을 약 1000 rpm과 1800 rpm으로 맞추고(슬라이더), 각각 붐만 올려 보세요(I 키, 0.5초 이상). 붐 실린더 속도를 mm/s로 잽니다.',
        check: () => Number.isFinite(expMeas.v1000) && Number.isFinite(expMeas.v1800),
        result: () => {
          const lo = expMeas.v1000;
          const hi = expMeas.v1800;
          const same = Math.abs(hi - lo) < 2;
          return `1800 rpm ${hi.toFixed(0)} mm/s → 1000 rpm ${lo.toFixed(0)} mm/s` + (same ? ' (같음: 붐 하나는 유량이 남아 속도가 같다. 레버를 겹쳐 보자)' : ` (${((lo / hi) * 100).toFixed(0)}%: 펌프 유량이 모자라 느려짐)`);
        },
      },
      {
        id: 'flow-share',
        title: '② 붐과 선회를 동시에 쓰면 유량은 어떻게 나뉠까?',
        hint: '붐(I)과 선회(Q/E)를 1초 이상 함께 조작하세요. 엔진을 낮추면 FLOW 분배가 더 잘 보입니다.',
        check: () => expMeas.comboT >= 1,
        result: () => `붐+선회 ${expMeas.comboDemand.toFixed(0)} L/min 요구 vs 펌프 ${expMeas.comboPump.toFixed(0)} L/min → FLOW ${Math.round(expMeas.comboScale * 100)}%` + (expMeas.comboScale < 0.999 ? ' (모든 동작이 같은 비율로 느려짐)' : ' (유량 충분, 분배 없음)'),
      },
    ], 'excavator');
    cleanups.push(() => exps.dispose());
    const expCard = card('실험해 보기', '09');
    expCard.body.append(exps.el);

    const quizCard = card('확인 퀴즈', '10');
    const quizCtl = quiz(QUIZ, { title: '개념 확인' });
    quizCard.body.append(quizCtl.el);
    cleanups.push(() => quizCtl.dispose());
    lay.rail.append(mCard.el, pCard.el, hcCard.el, cCard.el, pasCard.el, isoCard.el, partsCard.el, hyCard.el, expCard.el, quizCard.el);

    // ------------------------------------------------------------------ camera
    function placeOrbitCamera(): void {
      // shows the machine, the soil pile (ahead, -Z) and the truck (right, +X) together
      v.camera.position.set(S.px - 8, 10.5, S.pz + 17);
      v.controls.target.set(S.px + 4.4, 1.0, S.pz - 3.0);
      v.controls.update();
    }
    function setCamera(m: CamMode): void {
      S.cam = m;
      camSeg.set(m);
      camTag.set('CAM', camLabel[m]);
      v.controls.enabled = m === 'orbit';
      model.setCabView(m === 'cab');
      v.camera.fov = m === 'cab' ? 66 : 40;
      v.camera.updateProjectionMatrix();
      if (m === 'orbit') placeOrbitCamera();
      if (m === 'follow') havePrevCam = false;
    }
    let havePrevCam = false;
    function cycleCamera(): void {
      setCamera(S.cam === 'orbit' ? 'follow' : S.cam === 'follow' ? 'cab' : 'orbit');
    }
    placeOrbitCamera();

    // ------------------------------------------------------------------ mission / reset
    function hideToast(): void {
      toast?.remove();
      toast = null;
    }
    function showTip(id: string, text: string): void {
      if (tipsShown.has(id) || S.done) return;
      tipsShown.add(id);
      tipEl?.remove();
      tipEl = h('div', { class: 'exc-tip', attrs: { role: 'status' } }, [h('b', { text: '작업 팁' }), h('span', { text })]);
      stage.append(tipEl);
      tipTimer = 7;
    }
    function updateTips(dt: number): void {
      if (tipEl) {
        tipTimer -= dt;
        if (tipTimer <= 0) { tipEl.remove(); tipEl = null; }
      }
      if (S.started) showTip('start', '앞쪽 흙더미에 버킷 날을 대고, 암을 당기며(J) 버킷을 오므려(U) 흙을 퍼 보세요.');
      if (S.load >= MAX_LOAD * 0.6) showTip('filled', '붐을 올리고(I) E 키로 트럭 쪽(오른쪽)으로 선회하세요.');
      if (tipsShown.has('filled') && Math.abs(S.swing + Math.PI / 2) < 0.4 && S.load > 0.1 && S.phase === 'ready') {
        const b = truck.bed;
        const over = vMouth.x > b.x0 - 0.1 && vMouth.x < b.x1 + 0.1 && vMouth.z > b.z0 - 0.1 && vMouth.z < b.z1 + 0.1;
        if (!over) showTip('reach', '버킷이 적재함에 닿지 않아요. 암을 밀어(L) 팔을 뻗고 붐을 조절해 적재함 위에 맞추세요.');
        else showTip('dump', '버킷을 펼치면(O) 기울어진 만큼 흙이 쏟아집니다. 트럭 적재함 위에서 펼치세요.');
      }
      if (S.truckLoad > 0.05) showTip('truck', '잘했어요! Q 키로 되돌아 선회해 반복하세요. 트럭 적재 5 m³가 목표입니다.');
    }
    function complete(): void {
      S.done = true;
      const rec = S.timer;
      if (S.best < 0 || rec < S.best) S.best = rec;
      hideToast();
      toast = h('div', { class: 'exc-toast', attrs: { role: 'status' } }, [
        h('b', { text: `라운드 ${S.round} 완료!` }),
        h('span', { text: `덤프트럭에 ${S.truckLoad.toFixed(1)} m³ 적재 · 기록 ${fmtTime(rec)} · 최고 ${fmtTime(S.best)}` }),
        h('span', { text: '트럭이 출발합니다. 빈 트럭이 오면 다음 라운드를 이어서 진행하세요.' }),
        button('처음부터 다시', () => fullReset()),
      ]);
      stage.append(toast);
      S.phase = 'leaving';
      S.phaseT = 0;
      S.tv = 0;
      S.tz = 0;
    }
    const LEAVE_Z = -58;
    const ARRIVE_Z = 48;
    /** Truck departure / arrival animation (drives forward = -Z; new truck comes in from +Z). */
    function updateTruckPhase(dt: number): void {
      if (S.phase === 'ready') return;
      S.phaseT += dt;
      if (S.phase === 'leaving') {
        if (S.phaseT < 1.4) return;
        S.tv = Math.min(14, S.tv + 4 * dt);
        S.tz -= S.tv * dt;
        truck.spinWheels(S.tv * dt);
        if (S.tz < LEAVE_Z) {
          truck.clear();
          S.truckLoad = 0;
          S.phase = 'arriving';
          S.tz = ARRIVE_Z;
          S.phaseT = 0;
        }
      } else {
        S.tv = Math.max(0.6, Math.min(14, Math.sqrt(2 * 3.2 * Math.abs(S.tz))));
        const step = Math.min(S.tv * dt, Math.abs(S.tz));
        S.tz -= step;
        truck.spinWheels(step);
        if (Math.abs(S.tz) < 1e-3) {
          S.tz = 0;
          S.phase = 'ready';
          S.round += 1;
          S.timer = 0;
          S.started = inp.active;
          S.done = false;
          hideToast();
          showTip('round' + S.round, `라운드 ${S.round} 시작 — 새 트럭이 도착했습니다. 다시 5 m³를 채워 보세요.`);
        }
      }
      truck.setOffset(0, S.tz);
    }
    function fullReset(): void {
      hideToast();
      tipEl?.remove(); tipEl = null; tipsShown.clear();
      dust.clear();
      S.px = 0; S.pz = 0; S.yaw = 0; S.swing = 0; S.vL = 0; S.vR = 0;
      S.load = 0; S.truckLoad = 0; S.timer = 0; S.started = false; S.done = false;
      S.round = 1; S.best = -1; S.phase = 'ready'; S.tz = 0; S.tv = 0; S.phaseT = 0;
      truck.setOffset(0, 0);
      truck.clear();
      S.digging = false; S.dumping = false; S.digF = 0; S.digY = 0; S.carry = 0;
      resetPose();
      particles.clear();
      terrain.reset();
      model.setSoil(0);
      havePrev = false;
      S.y = terrain.heightAt(0, 0);
      S.pitch = 0; S.roll = 0;
      if (S.cam === 'orbit') placeOrbitCamera();
    }
    S.y = terrain.heightAt(0, 0);

    // ------------------------------------------------------------------ simulation frame
    const resolveTruck = (): void => {
      const b = truck.body;
      const R = 2.3;
      const cx = clamp(S.px, b.x0, b.x1);
      const cz = clamp(S.pz, b.z0, b.z1);
      const dx = S.px - cx;
      const dz = S.pz - cz;
      const d = Math.hypot(dx, dz);
      if (d >= R) return;
      if (d > 1e-4) {
        S.px = cx + (dx / d) * R;
        S.pz = cz + (dz / d) * R;
      } else {
        // centre inside the box: push out through the nearest side
        const dl = S.px - b.x0;
        const dr = b.x1 - S.px;
        const df = S.pz - b.z0;
        const db = b.z1 - S.pz;
        const m = Math.min(dl, dr, df, db);
        if (m === dl) S.px = b.x0 - R;
        else if (m === dr) S.px = b.x1 + R;
        else if (m === df) S.pz = b.z0 - R;
        else S.pz = b.z1 + R;
      }
    };

    /** Simple solid test for the bucket tip: truck bed floor / walls / chassis, and a maximum dig depth. */
    const tipBlocked = (p: THREE.Vector3): boolean => {
      if (p.y < S.y - 1.5) return true;
      const b = truck.bed;
      const T = 0.22;
      const outer = p.x > b.x0 - T && p.x < b.x1 + T && p.z > b.z0 - T && p.z < b.z1 + T;
      if (outer) {
        const inner = p.x > b.x0 && p.x < b.x1 && p.z > b.z0 && p.z < b.z1;
        if (inner) return p.y < truck.heapY(p.x, p.z) + 0.02;
        return p.y < b.wallY + 0.1;
      }
      const t = truck.body;
      if (p.x > t.x0 && p.x < t.x1 && p.z > t.z0 && p.z < t.z1) return p.y < 1.4 || (p.z < b.z0 - 0.3 && p.y < 2.9);
      return false;
    };

    const frame = (dt: number, t: number): void => {
      inp.update(dt);
      const a = inp.axes;
      if (!S.started && !S.done && inp.active) S.started = true;
      if (S.started && !S.done) S.timer += dt;

      // ---- joint stops
      let ub = a.boom;
      let ua = a.arm;
      let uk = a.bucket;
      if ((ub > 0 && pose.th >= LIM.boom.max) || (ub < 0 && pose.th <= LIM.boom.min)) ub = 0;
      if ((ua > 0 && pose.ta >= LIM.arm.max) || (ua < 0 && pose.ta <= LIM.arm.min)) ua = 0;
      if ((uk > 0 && pose.tk >= LIM.bucket.max) || (uk < 0 && pose.tk <= LIM.bucket.min)) uk = 0;

      // bucket rams out faster near the open (dump) limit so a full dump is quick
      const bkF = uk > 0 ? (1 + 0.9 * clamp((pose.tk - (LIM.bucket.max - 0.7)) / 0.5, 0, 1)) * (S.dumping ? 1.7 : 1.15) : 1;
      const bkRate = RATE.bucket * bkF;

      // ---- hydraulic flow sharing (one pump, many actuators)
      flow.pump = pumpFlow(S.rpm);
      flow.boom = Math.abs(ub) > 0.01 ? cylFlow(CYL.boom, dLboom(pose.th), ub * RATE.boom) : 0;
      flow.arm = Math.abs(ua) > 0.01 ? cylFlow(CYL.arm, dLarm(pose.ta), ua * RATE.arm) : 0;
      flow.bucket = Math.abs(uk) > 0.01 ? cylFlow(CYL.bucket, dLbucket(pose.tk), uk * bkRate) : 0;
      flow.swing = Math.abs(a.swing) * SWING_LPM;
      flow.travel = Math.min(1, Math.abs(a.drive) + Math.abs(a.turn) * 0.6) * TRAVEL_LPM;
      flow.demand = flow.boom + flow.arm + flow.bucket + flow.swing + flow.travel;
      flow.scale = flow.demand > flow.pump ? flow.pump / flow.demand : 1;
      const k = flow.scale;
      {
        const cs = circuit.state;
        cs.pump = flow.pump; cs.demand = flow.demand; cs.rpm = S.rpm;
        cs.cmd[0] = Math.abs(ub) > 0.01 ? (ub * dLboom(pose.th) > 0 ? 1 : -1) : 0;
        cs.cmd[1] = Math.abs(ua) > 0.01 ? (ua * dLarm(pose.ta) > 0 ? 1 : -1) : 0;
        cs.cmd[2] = Math.abs(uk) > 0.01 ? (uk * dLbucket(pose.tk) > 0 ? 1 : -1) : 0;
        cs.cmd[3] = Math.abs(a.swing) > 0.01 ? (a.swing > 0 ? 1 : -1) : 0;
        cs.flow[0] = flow.boom * k; cs.flow[1] = flow.arm * k; cs.flow[2] = flow.bucket * k; cs.flow[3] = flow.swing * k;
        cs.bar[3] = 40 + 140 * Math.abs(a.swing) * k;
      }

      sPrev.th = pose.th; sPrev.ta = pose.ta; sPrev.tk = pose.tk; sPrev.sw = S.swing;
      pose.th = clamp(pose.th + ub * RATE.boom * k * dt, LIM.boom.min, LIM.boom.max);
      pose.ta = clamp(pose.ta + ua * RATE.arm * k * dt, LIM.arm.min, LIM.arm.max);
      pose.tk = clamp(pose.tk + uk * bkRate * k * dt, LIM.bucket.min, LIM.bucket.max);
      S.rateBoom = ub * RATE.boom * k;
      {
        const only = ub > 0.5 && flow.boom > 0 && flow.demand - flow.boom < 1;
        expMeas.boomOnlyT = only ? expMeas.boomOnlyT + dt : 0;
        if (only && expMeas.boomOnlyT > 0.5) {
          const vr = Math.abs(dLboom(pose.th) * ub * RATE.boom * k) * 1000;
          if (Math.abs(S.rpm - 1000) <= 100) expMeas.v1000 = vr;
          else if (Math.abs(S.rpm - 1800) <= 100) expMeas.v1800 = vr;
        }
        if (Math.abs(ub) > 0.5 && flow.swing > 0.3 * SWING_LPM) {
          expMeas.comboT += dt;
          expMeas.comboScale = flow.scale; expMeas.comboDemand = flow.demand; expMeas.comboPump = flow.pump;
        } else expMeas.comboT = 0;
        exps.update();
      }
      S.rateArm = ua * RATE.arm * k;
      S.rateBucket = uk * bkRate * k;
      S.swing += a.swing * RATE.swing * k * dt;
      if (S.swing > Math.PI) S.swing -= Math.PI * 2;
      else if (S.swing < -Math.PI) S.swing += Math.PI * 2;

      // ---- travel (track differential)
      const vLt = clamp(a.drive - a.turn * 0.4, -1, 1) * VMAX * k; // spin turn ≈ 0.52 rad/s (≈12 s per turn, real 10–15 s)
      const vRt = clamp(a.drive + a.turn * 0.4, -1, 1) * VMAX * k; // spin turn ≈ 0.52 rad/s (≈12 s per turn, real 10–15 s)
      S.vL = damp(S.vL, vLt, 6, dt);
      S.vR = damp(S.vR, vRt, 6, dt);
      const vf = (S.vL + S.vR) / 2;
      S.yaw += ((S.vR - S.vL) / TRACK_GAUGE) * dt;
      S.px += -Math.sin(S.yaw) * vf * dt;
      S.pz += -Math.cos(S.yaw) * vf * dt;
      S.px = clamp(S.px, -27, 27);
      S.pz = clamp(S.pz, -27, 27);
      resolveTruck();
      if (Math.abs(S.vL) > 1e-3 || Math.abs(S.vR) > 1e-3) model.advanceTracks(S.vL * dt, S.vR * dt);

      // ---- sit on terrain: height from four track-contact samples -> y, pitch, roll
      const sy = Math.sin(S.yaw);
      const cy = Math.cos(S.yaw);
      const fx = -sy, fz = -cy, rx = cy, rz = -sy;
      const hFL = terrain.heightAt(S.px + fx * 1.5 - rx, S.pz + fz * 1.5 - rz);
      const hFR = terrain.heightAt(S.px + fx * 1.5 + rx, S.pz + fz * 1.5 + rz);
      const hBL = terrain.heightAt(S.px - fx * 1.5 - rx, S.pz - fz * 1.5 - rz);
      const hBR = terrain.heightAt(S.px - fx * 1.5 + rx, S.pz - fz * 1.5 + rz);
      const lam = 12;
      S.y = damp(S.y, (hFL + hFR + hBL + hBR) / 4, lam, dt);
      S.pitch = damp(S.pitch, Math.atan2((hFL + hFR - hBL - hBR) / 2, 3.0), lam, dt);
      S.roll = damp(S.roll, Math.atan2((hFR + hBR - hFL - hBL) / 2, 2.0), lam, dt);
      const root = model.root;
      root.position.set(S.px, S.y, S.pz);
      root.rotation.set(S.pitch, S.yaw, S.roll);

      // ---- kinematics + visuals
      pose.solve();
      model.applyPose(pose, S.swing);
      root.updateMatrixWorld(true);
      model.tipAnchor.getWorldPosition(vTip);
      const jointBuried = (f: number, y: number, depth: number): boolean => {
        const j = jointWorld(f, y);
        return j.y < S.y - depth;
      };
      if (tipBlocked(vTip) || jointBuried(pose.Ef, pose.Ey, 0.8) || jointBuried(pose.A1f, pose.A1y, 1.7)) {
        // bucket tip would enter the truck bed shell / frame or dig too deep: undo this frame's joint motion
        pose.th = sPrev.th; pose.ta = sPrev.ta; pose.tk = sPrev.tk; S.swing = sPrev.sw;
        S.rateBoom = S.rateArm = S.rateBucket = 0;
        pose.solve();
        model.applyPose(pose, S.swing);
        root.updateMatrixWorld(true);
        model.tipAnchor.getWorldPosition(vTip);
      }
      model.mouthAnchor.getWorldPosition(vMouth);
      vN.set(0, pose.nY, -pose.nF).applyAxisAngle(Y_AXIS, S.swing).applyQuaternion(root.quaternion);
      if (!havePrev) {
        tipPrev.copy(vTip);
        mouthPrev.copy(vMouth);
        tipPrevF = pose.tipF;
        tipPrevY = pose.tipY;
        havePrev = true;
      }
      const invDt = dt > 1e-5 ? 1 / dt : 0;
      const tipSpeed = vTip.distanceTo(tipPrev) * invDt;
      const dF = (pose.tipF - tipPrevF) * invDt;
      const dY = (pose.tipY - tipPrevY) * invDt;

      // ---- digging
      S.digging = false;
      const gh = terrain.heightAt(vTip.x, vTip.z);
      if (vTip.y < gh - 0.02 && tipSpeed > 0.1 && vN.y > -0.3 && S.load < MAX_LOAD - 1e-4 && dt > 0) {
        const maxVol = Math.min(MAX_LOAD - S.load, tipSpeed * dt * 0.2);
        const dv = terrain.dig(vTip.x, vTip.y, vTip.z, 0.5, maxVol, 0.04);
        if (dv > 0) {
          S.load = Math.min(MAX_LOAD, S.load + dv);
          S.digging = true;
          dustT -= dt;
          if (dustT <= 0) {
            dustT = 0.07;
            dust.spawn(vTip.x + (Math.random() - 0.5) * 0.5, gh + 0.1, vTip.z + (Math.random() - 0.5) * 0.5, 0.8, 0, 0.5, 0);
          }
        }
      }
      // soil resistance force at the tip (opposes motion) for the pressure estimate
      const sp = Math.hypot(dF, dY);
      // resistance grows with penetration depth (soil gets harder / more material to shear): 20 kN down to 0.8 m, then +50 kN per metre up to 100 kN when buried deep
      const resist = Math.min(100000, 20000 + 50000 * Math.max(0, gh - vTip.y - 0.8));
      const wantF = S.digging && sp > 1e-3 ? (-dF / sp) * resist : 0;
      const wantY = S.digging && sp > 1e-3 ? (-dY / sp) * resist : 0;
      S.digF = damp(S.digF, wantF, 10, dt);
      S.digY = damp(S.digY, wantY, 10, dt);

      // ---- dumping: progressive, driven by how far the mouth points downward (world space)
      S.dumping = false;
      const tilt = -vN.y; // 1 = mouth straight down
      const DUMP_T = 0.02;
      if (S.load > 0.002 && tilt > DUMP_T) {
        S.dumping = true;
        const frac = clamp((tilt - DUMP_T) / 0.4, 0, 1);
        S.carry += (0.12 + 0.9 * frac) * dt; // m3/s (full bucket in ~1.5 s when fully open)
        const yawT = S.yaw + S.swing;
        const rX = Math.cos(yawT);
        const rZ = -Math.sin(yawT);
        const mvx = clamp((vMouth.x - mouthPrev.x) * invDt, -3, 3);
        const mvy = clamp((vMouth.y - mouthPrev.y) * invDt, -3, 3);
        const mvz = clamp((vMouth.z - mouthPrev.z) * invDt, -3, 3);
        while (S.carry >= VP && S.load >= VP * 0.5) {
          const j = (Math.random() - 0.5) * 0.7;
          const id = particles.spawn(
            vMouth.x + vN.x * 0.2 + rX * j + (Math.random() - 0.5) * 0.15,
            vMouth.y + vN.y * 0.2,
            vMouth.z + vN.z * 0.2 + rZ * j + (Math.random() - 0.5) * 0.15,
            mvx + vN.x * 0.6 + (Math.random() - 0.5) * 0.4, mvy + vN.y * 0.6, mvz + vN.z * 0.6 + (Math.random() - 0.5) * 0.4,
          );
          if (id < 0) { S.carry = VP; break; }
          S.carry -= VP;
          S.load = Math.max(0, S.load - VP);
        }
      } else {
        S.carry = 0;
      }
      if (S.load < 0.0015 && !S.digging) S.load = 0;
      model.setSoil(S.load);
      snd.v?.update(dt, {
        rpm01: clamp((S.rpm - RPM_MIN) / (RPM_MAX - RPM_MIN), 0, 1),
        flow01: Math.min(1, (flow.demand * flow.scale) / Math.max(1, flow.pump)),
        soil: S.dumping ? 0.9 : S.digging ? 0.6 : 0,
      });

      // ---- particles
      const bed = truck.bed;
      const pcs = particles;
      for (let i = 0; i < pcs.count; i++) {
        if (!pcs.active[i]) continue;
        pcs.vy[i] -= GRAVITY * dt;
        pcs.vx[i] *= 1 - 0.4 * dt;
        pcs.vz[i] *= 1 - 0.4 * dt;
        const x = (pcs.px[i] += pcs.vx[i] * dt);
        const y = (pcs.py[i] += pcs.vy[i] * dt);
        const z = (pcs.pz[i] += pcs.vz[i] * dt);
        const inBed = x > bed.x0 && x < bed.x1 && z > bed.z0 && z < bed.z1;
        if (inBed && y <= truck.heapY(x, z)) {
          if (S.phase === 'ready') {
            truck.deposit(x, z, VP);
            S.truckLoad += VP;
          }
          if (Math.random() < 0.06) dust.spawn(x, y + 0.1, z, 0.9, 0, 0.6, 0);
          pcs.kill(i);
        } else if (!inBed && x > truck.body.x0 && x < truck.body.x1 && z > truck.body.z0 && z < truck.body.z1 && y < 1.4) {
          pcs.kill(i); // landed on the truck frame: spilled
        } else if (y <= terrain.heightAt(x, z)) {
          terrain.deposit(x, z, VP);
          if (Math.random() < 0.06) dust.spawn(x, y + 0.1, z, 0.9, 0, 0.6, 0);
          pcs.kill(i);
        } else if (y < -12) {
          pcs.kill(i);
        }
      }
      pcs.writeMatrices(t);
      dust.update(dt);
      updateTips(dt);
      if (terrain.hasDirty) terrain.flush();
      truck.update();
      truck.setGuide(S.load, vTip, t);
      updateTruckPhase(dt);
      sky.follow(v.camera.position);
      if (!S.done && S.phase === 'ready' && S.truckLoad >= MISSION.target) complete();

      tipPrev.copy(vTip);
      mouthPrev.copy(vMouth);
      tipPrevF = pose.tipF;
      tipPrevY = pose.tipY;

      // ---- loads / pressure
      computeLoads(pose, S.load * SOIL_DENSITY, S.digF, S.digY, loads);
      S.pBoom = damp(S.pBoom, loads.pBoom, 10, dt);
      S.pArm = damp(S.pArm, loads.pArm, 10, dt);
      S.pBucket = damp(S.pBucket, loads.pBucket, 10, dt);
      {
        const cs = circuit.state;
        cs.bar[0] = S.pBoom; cs.bar[1] = S.pArm; cs.bar[2] = S.pBucket;
        cs.rod[0] = loads.rodBoom ? 1 : 0; cs.rod[1] = loads.rodArm ? 1 : 0; cs.rod[2] = loads.rodBucket ? 1 : 0;
        cs.ext[0] = clamp((pose.lenB - STROKE.boom.min) / (STROKE.boom.max - STROKE.boom.min), 0, 1);
        cs.ext[1] = clamp((pose.lenA - STROKE.arm.min) / (STROKE.arm.max - STROKE.arm.min), 0, 1);
        cs.ext[2] = clamp((pose.lenK - STROKE.bucket.min) / (STROKE.bucket.max - STROKE.bucket.min), 0, 1);
        circuit.update(dt);
      }

      // ---- light follows the machine
      v.keyLight.target.position.set(S.px, 0, S.pz);
      v.keyLight.position.set(S.px + 9, 17, S.pz + 7);
      v.keyLight.target.updateMatrixWorld();

      updateCamera(dt);

      S.uiT += dt;
      if (S.uiT > 0.08) {
        S.uiT = 0;
        refreshUi();
      }
    };

    let lastPx = 0;
    let lastPz = 0;
    let lastPy = 0;
    function updateCamera(dt: number): void {
      const cam = v.camera;
      if (S.cam === 'orbit') {
        const dx = S.px - lastPx;
        const dz = S.pz - lastPz;
        const dy = S.y - lastPy;
        cam.position.x += dx; cam.position.y += dy; cam.position.z += dz;
        v.controls.target.x += dx; v.controls.target.y += dy; v.controls.target.z += dz;
      } else if (S.cam === 'follow') {
        const yawT = S.yaw + S.swing;
        const bx = Math.sin(yawT);
        const bz = Math.cos(yawT);
        vEye.set(S.px + bx * 13.5, S.y + 7.2, S.pz + bz * 13.5);
        vLook.set(S.px - bx * 3.5, S.y + 2.4, S.pz - bz * 3.5);
        if (!havePrevCam) {
          cam.position.copy(vEye);
          camLook.copy(vLook);
          havePrevCam = true;
        }
        const lm = 1 - Math.exp(-4 * dt);
        cam.position.lerp(vEye, lm);
        camLook.lerp(vLook, lm);
        const g = terrain.heightAt(cam.position.x, cam.position.z) + 0.8;
        if (cam.position.y < g) cam.position.y = g;
        cam.lookAt(camLook);
        v.controls.target.copy(camLook);
      } else {
        model.eyeAnchor.getWorldPosition(vEye);
        model.eyeTarget.getWorldPosition(vLook);
        cam.position.copy(vEye);
        cam.lookAt(vLook);
        v.controls.target.copy(vLook);
      }
      lastPx = S.px;
      lastPz = S.pz;
      lastPy = S.y;
    }

    // ------------------------------------------------------------------ UI refresh (~12 Hz)
    let lastTruckTxt = '';
    function refreshUi(): void {
      mProg.set(S.truckLoad);
      mTimeV.textContent = fmtTime(S.timer);
      mBucketV.textContent = `${S.load.toFixed(2)} m³`;
      mRoundV.textContent = String(S.round);
      mBestV.textContent = S.best >= 0 ? fmtTime(S.best) : '-';
      mStateV.textContent = S.done ? '완료' : S.started ? (S.digging ? '굴착 중' : S.dumping ? '하역 중' : '진행 중') : '대기 (조작하면 시작)';
      bucketTag.set('BUCKET', `${S.load.toFixed(2)} / ${MAX_LOAD.toFixed(2)} m³`);
      const tt = `${S.truckLoad.toFixed(2)} / ${MISSION.target.toFixed(1)} m³`;
      if (tt !== lastTruckTxt) {
        lastTruckTxt = tt;
        truckTag.set('TRUCK', tt);
      }
      flowTag.set('FLOW', `${Math.round(flow.scale * 100)}%`);

      qGauge.set(flow.pump);
      scaleGauge.set(flow.scale * 100);
      demandBars.boom.set(flow.boom);
      demandBars.arm.set(flow.arm);
      demandBars.bucket.set(flow.bucket);
      demandBars.swing.set(flow.swing);
      demandBars.travel.set(flow.travel);
      demandBars.boom.el.classList.toggle('over', flow.demand > flow.pump && flow.boom > 0);

      model.setPressures(
        S.pBoom / RELIEF_BAR, S.pArm / RELIEF_BAR, S.pBucket / RELIEF_BAR,
        loads.rodBoom, loads.rodArm, loads.rodBucket, performance.now() / 1000, pressColor,
      );
      cylBoom.p.set(S.pBoom);
      cylArm.p.set(S.pArm);
      cylBucket.p.set(S.pBucket);
      const ext = (len: number, s: { min: number; max: number }): number => ((len - s.min) / (s.max - s.min)) * 100;
      cylBoom.ext.set(ext(pose.lenB, STROKE.boom));
      cylArm.ext.set(ext(pose.lenA, STROKE.arm));
      cylBucket.ext.set(ext(pose.lenK, STROKE.bucket));
      cylBoom.side.textContent = `Ø${Math.round(CYL.boom.bore * 1000)}/${Math.round(CYL.boom.rod * 1000)} ×2 · ${loads.rodBoom ? '로드측' : '헤드측'}`;
      cylArm.side.textContent = `Ø${Math.round(CYL.arm.bore * 1000)}/${Math.round(CYL.arm.rod * 1000)} · ${loads.rodArm ? '로드측' : '헤드측'}`;
      cylBucket.side.textContent = `Ø${Math.round(CYL.bucket.bore * 1000)}/${Math.round(CYL.bucket.rod * 1000)} · ${loads.rodBucket ? '로드측' : '헤드측'}`;

      // Pascal card: live numbers from the boom cylinder
      const aBig = loads.rodBoom ? areaRod(CYL.boom) : areaHead(CYL.boom);
      const pBar = S.pBoom;
      const f2 = pBar * 1e5 * aBig;
      const f1 = pBar * 1e5 * A1;
      const vRod = dLboom(pose.th) * S.rateBoom;
      pvP.textContent = `${pBar.toFixed(0)} bar`;
      pvSide.textContent = loads.rodBoom ? '로드측(환형)' : '헤드측(전체)';
      pvA1.textContent = `${(A1 * 1e4).toFixed(2)} cm²`;
      pvA2.textContent = `${(aBig * 1e4).toFixed(0)} cm²`;
      pvF1.textContent = `${f1.toFixed(0)} N`;
      pvF2.textContent = `${(f2 / 1000).toFixed(0)} kN`;
      pvGain.textContent = `× ${(aBig / A1).toFixed(0)}`;
      pvV.textContent = `${(Math.abs(vRod) * 1000).toFixed(0)} mm/s`;
      pasP.textContent = `P = ${pBar.toFixed(0)} bar`;
      const pf = clamp(pBar / RELIEF_BAR, 0, 1);
      pasA1.setAttribute('y1', String(28 - 22 * (0.15 + 0.85 * pf)));
      pasA2.setAttribute('y1', String(14 - 10 * (0.2 + 0.8 * pf)));
      pasDiv.style.setProperty('--pf', String(0.25 + 0.75 * pf));
    }

    // ------------------------------------------------------------------ go
    unsub = v.onUpdate(frame);
    void model.ready.then(() => {
      if (disposed) return;
      model.advanceTracks(0, 0);
    });
    refreshUi();
  }

  function unmount(): void {
    disposed = true;
    snd.dispose();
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

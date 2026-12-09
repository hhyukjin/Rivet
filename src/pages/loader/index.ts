import * as THREE from 'three';
import './loader.css';
import type { Page } from '../../router';
import { audio } from '../../core/audio';
import { MachineSound } from '../../core/machineAudio';
import { Viewer } from '../../core/Viewer';
import { clamp, damp } from '../../core/math';
import { createLayout, hudTag } from '../../ui/layout';
import { quiz } from '../../ui/quiz';
import { experiments } from '../../ui/experiments';
import { card, h, segmented, button, iconButton, icons, toggle } from '../../ui/controls';
import { barGauge } from '../../ui/gauge';
import { MiniChart } from '../../ui/chart';
import { Terrain } from './terrain';
import { DumpTruck, SoilParticles, DustPuffs, SkyDome } from './world';
import { LoaderModel } from './model';
import { createJoystick, InputController } from './input';
import {
  Pose, GEO, LIM, RATE, MAX_LOAD, VMAX, LIFT_STROKE, TILT_STROKE, lenSteer, tiltLever, turnRadii, type TurnRadii,
} from './kinematics';
import { QUIZ, PARTS, CONTROL_ROWS, KEY_ROWS, MISSION, VPATTERN, ARTIC_TEXT, ZBAR_STEPS, FACTS } from './content';

type CamMode = 'orbit' | 'follow' | 'cab';

const VP = 0.03; // m3 per gravel particle
const GRAVITY = 9.81;
const TRUCK_X = 11.8;
const TRUCK_Z = -5.2;
const PILE_X = -0.5;
const PILE_Z = -14.5;
const TRACK_HALF = GEO.track / 2;
const TILT_PRESSURE = 250e5; // Pa, for the breakout estimate
const TILT_BORE = 0.16; // m
const PEN_MIN = 0.12; // m, cutting edge must be this deep inside the pile
const CROWD_MIN = 0.3; // m/s, forward speed of the cutting edge needed to penetrate
const FILL_K = 0.25; // fill = K * penetration depth * distance * bucket width
const ROLL_FILL = 0.85; // m3/s extra while rolling back inside the pile
const CARRY_FLOOR = 0.15; // bucket floor slope (y component) above which the load is held

const fmtTime = (s: number): string => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')}`;
const DEG = 180 / Math.PI;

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
    const lay = createLayout(root, { kicker: 'MODULE 06', title: '휠로더 시뮬레이터', subtitle: '굴절 조향과 Z-bar 링키지' });
    layout = lay;
    lay.el.classList.add('ldr-page');
    const stage = lay.canvasHost.parentElement as HTMLElement;
    const v = new Viewer(lay.canvasHost, { shadows: true, fov: 40 });
    viewer = v;
    const SKY_H = 0x2a3540;
    v.scene.background = new THREE.Color(SKY_H);
    v.scene.fog = new THREE.Fog(SKY_H, 38, 95);
    const sky = new SkyDome(SKY_H, 0x0d1013);
    v.scene.add(sky.mesh);
    v.scene.environmentIntensity = 0.55;
    v.scene.add(new THREE.HemisphereLight(0xdfeaff, 0x3b3226, 0.45));
    v.keyLight.intensity = 2.3;
    const sc = v.keyLight.shadow.camera;
    sc.left = sc.bottom = -20;
    sc.right = sc.top = 20;
    sc.near = 1;
    sc.far = 80;
    sc.updateProjectionMatrix();
    v.keyLight.shadow.mapSize.set(2048, 2048);
    v.keyLight.shadow.bias = -0.0004;
    v.keyLight.shadow.normalBias = 0.04;
    v.controls.maxPolarAngle = Math.PI / 2 - 0.04;
    v.controls.minDistance = 4;
    v.controls.maxDistance = 55;

    // ------------------------------------------------------------------ world
    const terrain = new Terrain();
    const model = new LoaderModel();
    model.root.rotation.order = 'YXZ';
    const truck = new DumpTruck(TRUCK_X, TRUCK_Z);
    const particles = new SoilParticles(360);
    const dust = new DustPuffs(40);
    v.scene.add(terrain.mesh, model.root, truck.group, particles.mesh, dust.group);

    // ------------------------------------------------------------------ state
    const pose = new Pose();
    const radii: TurnRadii = { axle: Infinity, hinge: Infinity, outer: Infinity, bucket: Infinity };
    const S = {
      px: 0, pz: 0, yaw: 0, gamma: 0, v: 0, vF: 0, y: 0, pitch: 0, roll: 0,
      load: 0, truckLoad: 0,
      round: 1, best: -1, phase: 'ready' as 'ready' | 'leaving' | 'arriving', phaseT: 0, tz: 0, tv: 0,
      timer: 0, started: false, done: false,
      cam: 'orbit' as CamMode,
      digging: false, dumping: false, carry: 0, spilling: false, spillAcc: 0, spillBase: 0,
      gear: 'N' as 'F' | 'N' | 'R',
      uiT: 0,
    };
    const tipPrev = new THREE.Vector3();
    const spillPrev = new THREE.Vector3();
    const vTip = new THREE.Vector3();
    const vTipL = new THREE.Vector3();
    const vTipR = new THREE.Vector3();
    const vHeel = new THREE.Vector3();
    const vPin = new THREE.Vector3();
    const vSpill = new THREE.Vector3();
    const vEye = new THREE.Vector3();
    const vLook = new THREE.Vector3();
    const camLook = new THREE.Vector3();
    let havePrev = false;
    let havePrevCam = false;
    let toast: HTMLElement | null = null;
    let tipEl: HTMLElement | null = null;
    let tipTimer = 0;
    const tipsShown = new Set<string>();
    let dustT = 0;
    let lastPx = 0;
    let lastPz = 0;
    let lastPy = 0;
    if (import.meta.env.DEV) (window as unknown as { __ldr?: unknown }).__ldr = { S, pose, model, truck, terrain, particles };

    function resetPose(): void {
      pose.th = -18 * (Math.PI / 180);
      pose.lc = 2.42;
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
    const joyL = createJoystick('주행 · 조향', { up: '전진', down: '후진', left: '좌 조향', right: '우 조향' });
    const joyR = createJoystick('붐 · 버킷', { up: '붐 ↑', down: '붐 ↓', left: '덤프', right: '롤백' });
    inp.attachJoysticks(joyL, joyR);
    stage.append(h('div', { class: 'ldr-joys' }, [joyL.el, joyR.el]));
    cleanups.push(() => {
      joyL.dispose();
      joyR.dispose();
    });

    // gear + speed panel
    const gearSpans = (['F', 'N', 'R'] as const).map((g) => h('span', { text: g, attrs: { 'aria-label': g === 'F' ? '전진' : g === 'R' ? '후진' : '중립' } }));
    const speedNum = h('span', { text: '0' });
    const gearPanel = h('div', { class: 'ldr-gear', attrs: { role: 'status', 'aria-label': '기어와 속도' } }, [
      h('div', { class: 'ldr-gear-letters' }, gearSpans),
      h('div', { class: 'ldr-gear-speed' }, [speedNum, h('small', { text: 'km/h' })]),
    ]);
    stage.append(gearPanel);

    // key help overlay
    const help = h('div', { class: 'ldr-help', attrs: { role: 'dialog', 'aria-label': '키 안내' } }, [
      h('div', { class: 'ldr-help-head' }, [h('b', { text: '키보드 조작' }), h('span', { class: 'ldr-help-sub', text: 'H 로 열기/닫기' })]),
      h('div', { class: 'ldr-help-grid' }, KEY_ROWS.flatMap((r) => [h('kbd', { text: r.keys }), h('span', { text: r.label })])),
      h('div', { class: 'ldr-help-note', text: '화면의 두 레버(주행·조향 / 붐·버킷)는 마우스·터치로 사용할 수 있습니다.' }),
    ]);
    const helpClose = h('button', { class: 'ldr-help-close', text: '닫기', attrs: { type: 'button', 'aria-label': '키 안내 닫기' } });
    helpClose.addEventListener('click', () => toggleHelp(false));
    help.append(helpClose);
    stage.append(help);
    function toggleHelp(force?: boolean): void {
      const open = force ?? help.dataset.open !== 'true';
      help.dataset.open = String(open);
      helpBtn.setActive(open);
      try { localStorage.setItem('rivet.help.loader', open ? 'open' : 'closed'); } catch { /* storage unavailable */ }
    }

    // ------------------------------------------------------------------ HUD + control bar
    const camTag = hudTag('CAM', '궤도');
    const bucketTag = hudTag('BUCKET', `0.00 / ${MAX_LOAD.toFixed(2)} m³`);
    const truckTag = hudTag('TRUCK', `0.00 / ${MISSION.target.toFixed(1)} m³`);
    const hingeTag = hudTag('HINGE', '0°');
    camTag.el.classList.add('is-minor');
    hingeTag.el.classList.add('is-minor');
    lay.hud.append(camTag.el, bucketTag.el, truckTag.el, hingeTag.el);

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
    try { helpSaved = localStorage.getItem('rivet.help.loader'); } catch { /* storage unavailable */ }
    const helpStartOpen = helpSaved === null || helpSaved === 'open';
    help.dataset.open = String(helpStartOpen);
    helpBtn.setActive(helpStartOpen);
    try { if (helpSaved === null) localStorage.setItem('rivet.help.loader', 'closed'); } catch { /* storage unavailable */ }
    if (!helpStartOpen) helpBtn.el.classList.add('ldr-help-pulse');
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
    const mSteps = h('ol', { class: 'ldr-steps' }, MISSION.steps.map((s) => h('li', { text: s })));
    const autoCtr = toggle({ label: '조향 자동 복귀', checked: false, onChange: (c) => { inp.autoCenter = c; } });
    const autoNote = h('p', { class: 'ldr-note', text: '꺼두면 실제 굴절식 로더처럼 레버를 놓아도 조향 각이 유지됩니다. 반대로 조향해 직진으로 되돌리세요.' });
    mCard.body.append(mProg.el, mKv, button('미션 다시 시작', () => fullReset(), 'primary'), autoCtr.el, autoNote, mSteps);

    // 02 articulated steering
    const aCard = card('굴절 조향 · 탑뷰', '02');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const TOP_W = 340;
    const TOP_H = 230;
    const topCv = h('canvas', { class: 'ldr-canvas', attrs: { role: 'img', 'aria-label': '앞뒤 프레임과 회전 반경을 보여주는 탑뷰' } });
    topCv.width = TOP_W * dpr;
    topCv.height = TOP_H * dpr;
    const topCtx = topCv.getContext('2d')!;
    const aHinge = h('dd', { text: '0.0°' });
    const aCylL = h('dd', { text: '-' });
    const aCylR = h('dd', { text: '-' });
    const aRad = h('dd', { text: '직진' });
    const aOuter = h('dd', { text: '-' });
    const aBkt = h('dd', { text: '-' });
    const aKv = h('dl', { class: 'kv' }, [
      h('dt', { text: '힌지 각 γ' }), aHinge,
      h('dt', { text: '좌 조향 실린더' }), aCylL,
      h('dt', { text: '우 조향 실린더' }), aCylR,
      h('dt', { text: '회전 반경 R (차축 중심)' }), aRad,
      h('dt', { text: '바깥 타이어 반경' }), aOuter,
      h('dt', { text: '버킷 바깥 모서리 반경' }), aBkt,
    ]);
    aCard.body.append(
      topCv,
      h('div', { class: 'ldr-legend' }, [
        h('span', {}, [h('i', { attrs: { style: 'background:#FFC21A' } }), h('span', { text: '앞·뒤 프레임' })]),
        h('span', {}, [h('i', { attrs: { style: 'background:#FF7A1A' } }), h('span', { text: '조향 실린더' })]),
        h('span', {}, [h('i', { attrs: { style: 'background:#4FC3F7' } }), h('span', { text: '회전 반경 원' })]),
      ]),
      aKv,
      h('div', { class: 'ldr-math', text: 'R = (Lr·cosγ + Lf) / sinγ   (Lr = Lf = L/2 이면  R = (L/2) / tan(γ/2))' }),
      ...ARTIC_TEXT.map((t) => h('p', { class: 'ldr-note', text: t })),
    );

    // 03 Z-bar
    const zCard = card('Z-bar 링키지 · 실시간', '03');
    const SIDE_W = 340;
    const SIDE_H = 232;
    const sideCv = h('canvas', { class: 'ldr-canvas', attrs: { role: 'img', 'aria-label': '리프트 암, 벨크랭크, 틸트 링크, 버킷의 측면 링키지 도해' } });
    sideCv.width = SIDE_W * dpr;
    sideCv.height = SIDE_H * dpr;
    const sideCtx = sideCv.getContext('2d')!;
    const liftBar = barGauge({ label: '리프트 실린더 신장', min: 0, max: 100, unit: ' %', decimals: 0, color: 'var(--cold)' });
    const tiltBar = barGauge({ label: '틸트 실린더 신장', min: 0, max: 100, unit: ' %', decimals: 0, color: 'var(--accent)' });
    const zLift = h('dd', { text: '-' });
    const zTilt = h('dd', { text: '-' });
    const zArm = h('dd', { text: '-' });
    const zBkt = h('dd', { text: '-' });
    const zPin = h('dd', { text: '-' });
    const zLever = h('dd', { text: '-' });
    const zBreak = h('dd', { text: '-' });
    const zKv = h('dl', { class: 'kv' }, [
      h('dt', { text: '리프트 실린더 길이' }), zLift,
      h('dt', { text: '틸트 실린더 길이' }), zTilt,
      h('dt', { text: '리프트 암 각도' }), zArm,
      h('dt', { text: '버킷 각도 (수평 기준)' }), zBkt,
      h('dt', { text: '버킷 핀 높이' }), zPin,
      h('dt', { text: '유효 레버 dL/dα' }), zLever,
      h('dt', { text: '날 끝 롤백 힘 (250 bar)' }), zBreak,
    ]);
    zCard.body.append(
      sideCv,
      h('div', { class: 'ldr-legend' }, [
        h('span', {}, [h('i', { attrs: { style: 'background:#FFC21A' } }), h('span', { text: '리프트 암' })]),
        h('span', {}, [h('i', { attrs: { style: 'background:#FF7A1A' } }), h('span', { text: '실린더' })]),
        h('span', {}, [h('i', { attrs: { style: 'background:#7BD389' } }), h('span', { text: '벨크랭크' })]),
        h('span', {}, [h('i', { attrs: { style: 'background:#4FC3F7' } }), h('span', { text: '틸트 링크' })]),
      ]),
      liftBar.el, tiltBar.el, zKv,
    );
    // Bucket angle vs lift-arm angle at fixed tilt-cylinder length (R16-09)
    const ZC_N = 34;
    const zcPose = new Pose();
    const zcPts = new Float32Array(ZC_N * 2);
    const zcZero = new Float32Array([-28, 0, 38, 0]);
    let zcLc = NaN;
    const zChart = new MiniChart({
      xMin: -28, xMax: 38, yMin: -10, yMax: 40,
      xTicks: [-28, -10, 0, 10, 20, 38], yTicks: [-10, 0, 10, 20, 30, 40],
      xLabel: '리프트 암 각 (°)', yLabel: '버킷 각 (°)',
    });
    zChart.setAriaLabel('틸트 실린더 길이를 고정하고 리프트 암을 올렸을 때 버킷 각도 곡선');
    const zChartPaths = [
      { points: zcZero, color: '#76838C', width: 1, dash: [4, 4] },
      { points: zcPts, color: '#FFC21A', width: 2 },
    ];
    const updateZChart = (): void => {
      if (Math.abs(pose.lenTilt - zcLc) < 0.005) return;
      zcLc = pose.lenTilt;
      zcPose.lc = zcLc;
      let n = 0;
      for (let i = 0; i < ZC_N; i++) {
        zcPose.th = LIM.th.min + ((LIM.th.max - LIM.th.min) * i) / (ZC_N - 1);
        if (!zcPose.solve()) continue;
        zcPts[n++] = zcPose.th * DEG;
        zcPts[n++] = zcPose.ab * DEG;
      }
      zChartPaths[1].points = n === zcPts.length ? zcPts : zcPts.subarray(0, n);
      zChart.setPaths(zChartPaths);
    };
    zCard.body.append(
      h('h3', { class: 'ldr-h3', text: '리프트 암 각 vs 버킷 각' }),
      zChart.el,
      h('p', { class: 'ldr-note', text: '실린더 길이를 그대로 두고 붐만 올렸을 때 버킷 각 (점선: 수평 0°). U/O로 틸트를 바꾸면 곡선 전체가 위아래로 움직입니다.' }),
    );
    for (const s of ZBAR_STEPS) zCard.body.append(h('h3', { class: 'ldr-h3', text: s.title }), h('p', { text: s.body }));

    // 04 V pattern + controls
    const vCard = card('V자 적재 패턴 · 조종', '04');
    vCard.body.append(h('ol', { class: 'ldr-steps' }, VPATTERN.map((s) => h('li', { text: s }))));
    const ctl = h('div', { class: 'ldr-iso' });
    for (const r of CONTROL_ROWS) ctl.append(h('b', { text: r.stick }), h('span', { text: r.motion }), h('kbd', { text: r.key }));
    vCard.body.append(ctl);

    // 05 parts
    const partsCard = card('휠로더의 구조', '05');
    for (const p of PARTS) {
      partsCard.body.append(
        h('details', { class: 'ldr-part' }, [h('summary', {}, [h('span', { text: p.name }), h('small', { text: p.en })]), h('p', { text: p.desc })]),
      );
    }
    for (const f of FACTS) partsCard.body.append(h('div', { class: 'fact', text: f }));

    // experiments (R16-12): measured from the live pose
    const expZ = { armed: false, lc0: 0, ab0: 0, ab1: 0, th1: 0 };
    const expR = { r: 0, outer: 0, bucket: 0, g: 0 };
    const exps = experiments([
      {
        id: 'zbar-tilt',
        title: '① 틸트를 건드리지 않고 붐만 끝까지 올리면 버킷 각은?',
        hint: '붐을 맨 아래로 내린 뒤(틸트 레버는 그대로) 맨 위까지 올려 보세요. 틸트 실린더 길이가 고정이면 Z-bar가 버킷 각을 얼마나 바꾸는지 위 곡선과 비교됩니다.',
        check: () => {
          const th = pose.th;
          if (th <= LIM.th.min + 1 * (Math.PI / 180)) {
            expZ.armed = true;
            expZ.lc0 = pose.lc;
            expZ.ab0 = pose.ab;
          } else if (expZ.armed && Math.abs(pose.lc - expZ.lc0) > 0.004) expZ.armed = false;
          if (expZ.armed && th >= LIM.th.max - 1 * (Math.PI / 180)) {
            expZ.ab1 = pose.ab;
            expZ.th1 = th;
            return true;
          }
          return false;
        },
        result: () => {
          const a0 = expZ.ab0 * DEG;
          const a1 = expZ.ab1 * DEG;
          return `틸트 실린더 ${(expZ.lc0 * 1000).toFixed(0)} mm 고정: 버킷 ${a0.toFixed(1)}° → ${a1.toFixed(1)}° (${a1 - a0 >= 0 ? '+' : ''}${(a1 - a0).toFixed(1)}° ${a1 - a0 > 0 ? '롤백' : '덤프'}, 붐 ${LIM.th.min * DEG | 0}° → ${(expZ.th1 * DEG).toFixed(0)}°)`;
        },
      },
      {
        id: 'steer-radius',
        title: '② 최대 조향(±40°)에서 회전 반경은?',
        hint: '차를 정지한 채로도 되고, 천천히 굴리며 A/D(조향)를 끝까지 유지하세요. 조향 카드의 반경을 읽습니다.',
        check: () => {
          if (Math.abs(S.gamma) < LIM.steer * 0.985) return false;
          turnRadii(S.gamma, pose.tipF - GEO.Lf, radii);
          expR.g = Math.abs(S.gamma) * DEG;
          expR.r = radii.axle; expR.outer = radii.outer; expR.bucket = radii.bucket;
          return Number.isFinite(expR.r);
        },
        result: () => `조향 ${expR.g.toFixed(0)}°: 회전 반경 ${expR.r.toFixed(2)} m (바깥 바퀴 ${expR.outer.toFixed(2)} m, 버킷 ${expR.bucket.toFixed(2)} m)`,
      },
    ], 'loader');
    cleanups.push(() => exps.dispose());
    const expCard = card('실험해 보기', '06');
    expCard.body.append(exps.el);

    const quizCard = card('확인 퀴즈', '07');
    const quizCtl = quiz(QUIZ, { title: '개념 확인' });
    quizCard.body.append(quizCtl.el);
    cleanups.push(() => quizCtl.dispose());
    lay.rail.append(mCard.el, aCard.el, zCard.el, vCard.el, partsCard.el, expCard.el, quizCard.el);

    // ------------------------------------------------------------------ camera
    function placeOrbitCamera(): void {
      v.camera.position.set(S.px - 12, 11, S.pz + 13);
      v.controls.target.set(S.px + 4.5, 1.0, S.pz - 6.5);
      v.controls.update();
    }
    function setCamera(m: CamMode): void {
      S.cam = m;
      camSeg.set(m);
      camTag.set('CAM', camLabel[m]);
      v.controls.enabled = m === 'orbit';
      model.setCabView(m === 'cab');
      v.camera.fov = m === 'cab' ? 68 : 40;
      v.camera.updateProjectionMatrix();
      if (m === 'orbit') placeOrbitCamera();
      if (m === 'follow') havePrevCam = false;
    }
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
      tipEl = h('div', { class: 'ldr-tip', attrs: { role: 'status' } }, [h('b', { text: '작업 팁' }), h('span', { text })]);
      stage.append(tipEl);
      tipTimer = 8;
    }
    function updateTips(dt: number): void {
      if (tipEl) {
        tipTimer -= dt;
        if (tipTimer <= 0) { tipEl.remove(); tipEl = null; }
      }
      if (S.started) showTip('start', '붐을 내리고(K) 버킷을 평평하게 펴(O) 날 끝을 지면에 댄 채, 자갈 더미로 전진(W)하세요.');
      if (S.load > 0.3 && S.digging) showTip('roll', '날 끝이 더미에 박혔어요. 계속 전진(크라우딩)하면서 버킷을 롤백(U)해 자갈을 말아 담으세요. 롤백 없이 붐만 들면 쏟아집니다.');
      if (S.load >= MAX_LOAD * 0.7) showTip('filled', '버킷을 롤백한 채 후진(S)하며 트럭 쪽으로 조향(A/D)하세요. V자 경로가 가장 빠릅니다.');
      if (tipsShown.has('filled') && S.load > 0.3 && S.phase === 'ready') {
        const b = truck.bed;
        const over = vTip.x > b.x0 - 0.2 && vTip.x < b.x1 + 0.2 && vTip.z > b.z0 - 1 && vTip.z < b.z1 + 1 && vTip.y > 2.4;
        if (over) showTip('dump', '버킷이 적재함 위에 왔어요. 버킷을 덤프(O)하세요.');
        else showTip('lift', '트럭에 다가가며 붐을 올리세요(I). 날 끝이 적재함 벽(약 2.7 m)보다 높아야 합니다.');
      }
      if (S.truckLoad > 0.05) showTip('truck', '잘했어요! 후진해 더미로 돌아가 반복하세요. 트럭 적재 10 m³가 목표입니다.');
    }
    function complete(): void {
      S.done = true;
      const rec = S.timer;
      if (S.best < 0 || rec < S.best) S.best = rec;
      hideToast();
      toast = h('div', { class: 'ldr-toast', attrs: { role: 'status' } }, [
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
          showTip('round' + S.round, `라운드 ${S.round} 시작 — 새 트럭이 도착했습니다. 다시 10 m³를 채워 보세요.`);
        }
      }
      truck.setOffset(0, S.tz);
    }
    function fullReset(): void {
      hideToast();
      tipEl?.remove(); tipEl = null; tipsShown.clear();
      dust.clear();
      S.px = 0; S.pz = 0; S.yaw = 0; S.gamma = 0; S.v = 0; S.vF = 0; inp.resetSteer();
      S.load = 0; S.truckLoad = 0; S.timer = 0; S.started = false; S.done = false;
      S.round = 1; S.best = -1; S.phase = 'ready'; S.tz = 0; S.tv = 0; S.phaseT = 0;
      truck.setOffset(0, 0);
      truck.clear();
      S.digging = false; S.dumping = false; S.carry = 0;
      resetPose();
      particles.clear();
      terrain.reset();
      model.setSoil(0);
      havePrev = false;
      S.y = terrain.heightAt(0, 0);
      S.pitch = 0; S.roll = 0;
      lastPx = 0; lastPz = 0; lastPy = S.y;
      if (S.cam === 'orbit') placeOrbitCamera();
    }
    S.y = terrain.heightAt(0, 0);
    lastPy = S.y;

    // ------------------------------------------------------------------ collisions
    /** Push a circle (centre = machine position + offset, radius R) out of the truck's body box. */
    const pushTruck = (ox: number, oz: number, R: number): void => {
      const b = truck.body;
      const x = S.px + ox;
      const z = S.pz + oz;
      const cx = clamp(x, b.x0, b.x1);
      const cz = clamp(z, b.z0, b.z1);
      const dx = x - cx;
      const dz = z - cz;
      const d = Math.hypot(dx, dz);
      if (d >= R) return;
      if (d > 1e-4) {
        S.px += (dx / d) * (R - d);
        S.pz += (dz / d) * (R - d);
      } else {
        const dl = x - b.x0;
        const dr = b.x1 - x;
        const df = z - b.z0;
        const db = b.z1 - z;
        const m = Math.min(dl, dr, df, db);
        if (m === dl) S.px -= dl + R;
        else if (m === dr) S.px += dr + R;
        else if (m === df) S.pz -= df + R;
        else S.pz += db + R;
      }
    };

    /** Solid test for bucket points: truck bed floor / walls / chassis, and a maximum dig depth. */
    const tipBlocked = (p: THREE.Vector3): boolean => {
      if (p.y < S.y - 0.3 && p.y < tipPrev.y - 1e-4) return true;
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
    const anyBlocked = (): boolean => tipBlocked(vTip) || tipBlocked(vTipL) || tipBlocked(vTipR) || tipBlocked(vPin);
    const readAnchors = (): void => {
      model.tipC.getWorldPosition(vTip);
      model.tipL.getWorldPosition(vTipL);
      model.tipR.getWorldPosition(vTipR);
      model.heel.getWorldPosition(vHeel);
      model.pinK.getWorldPosition(vPin);
    };

    // ------------------------------------------------------------------ simulation frame
    const frame = (dt: number, t: number): void => {
      inp.update(dt);
      const a = inp.axes;
      if (!S.started && !S.done && inp.active) S.started = true;
      if (S.started && !S.done) S.timer += dt;

      // ---- articulation (steering) with rate limit
      const gPrev = S.gamma;
      const gT = clamp(a.turn, -1, 1) * LIM.steer;
      const gStep = RATE.steer * dt;
      S.gamma += clamp(gT - S.gamma, -gStep, gStep);
      const gdot = dt > 1e-6 ? (S.gamma - gPrev) / dt : 0;
      const cg = Math.cos(S.gamma);
      const sg = Math.sin(S.gamma);

      // ---- speed (gear F/N/R)
      let tv = a.drive * (a.drive > 0 ? VMAX : VMAX * 0.75);
      if (S.digging && tv > 1.8) tv = 1.8;
      let rate: number;
      if (a.brake > 0.5) { tv = 0; rate = 8; }
      else if (Math.abs(tv) < 0.05) rate = 1.4;
      else if (tv * S.v < -0.01) rate = 5.5;
      else if (Math.abs(tv) < Math.abs(S.v)) rate = 2.6;
      else rate = Math.max(0.7, 2.7 * (1.1 - Math.abs(S.v) / VMAX));
      S.v += clamp(tv - S.v, -rate * dt, rate * dt);

      // ---- steep ground ahead blocks the machine (cannot climb the pile with the tyres)
      {
        const sy0 = Math.sin(S.yaw);
        const cy0 = Math.cos(S.yaw);
        const yf0 = S.yaw + S.gamma;
        const hx = S.px - sy0 * GEO.Lr;
        const hz = S.pz - cy0 * GEO.Lr;
        const fx = hx - Math.sin(yf0) * GEO.Lf;
        const fz = hz - Math.cos(yf0) * GEO.Lf;
        if (S.v > 0.05) {
          const hA = terrain.heightAt(fx - Math.sin(yf0) * 1.4, fz - Math.cos(yf0) * 1.4);
          if (hA - terrain.heightAt(fx, fz) > 0.8) S.v = Math.min(S.v, 0);
        } else if (S.v < -0.05) {
          const hA = terrain.heightAt(S.px + sy0 * 1.4, S.pz + cy0 * 1.4);
          if (hA - terrain.heightAt(S.px, S.pz) > 0.8) S.v = Math.max(S.v, 0);
        }
      }

      // ---- articulated kinematics: both frames follow their own axles
      const yawRate = (S.v * sg - GEO.Lf * gdot) / (GEO.Lr * cg + GEO.Lf);
      const hx0 = S.px - Math.sin(S.yaw) * GEO.Lr;
      const hz0 = S.pz - Math.cos(S.yaw) * GEO.Lr;
      S.yaw += yawRate * dt;
      S.px += -Math.sin(S.yaw) * S.v * dt;
      S.pz += -Math.cos(S.yaw) * S.v * dt;
      {
        // at standstill both frames pivot about the hinge pin (it does not slide); fades out above ~0.4 m/s
        const w = 1 - clamp(Math.abs(S.v) / 0.4, 0, 1);
        if (w > 0) {
          S.px += (hx0 + Math.sin(S.yaw) * GEO.Lr - S.px) * w;
          S.pz += (hz0 + Math.cos(S.yaw) * GEO.Lr - S.pz) * w;
        }
      }
      S.vF = S.v * cg + GEO.Lr * yawRate * sg;
      S.px = clamp(S.px, -27, 27);
      S.pz = clamp(S.pz, -27, 27);
      const sy = Math.sin(S.yaw);
      const cy = Math.cos(S.yaw);
      const yf = S.yaw + S.gamma;
      const syf = Math.sin(yf);
      const cyf = Math.cos(yf);
      for (let it = 0; it < 2; it++) {
        const hox = -sy * GEO.Lr;
        const hoz = -cy * GEO.Lr;
        pushTruck(hox - syf * GEO.Lf, hoz - cyf * GEO.Lf, 1.3); // front axle
        pushTruck(hox, hoz, 1.2); // hinge
        pushTruck(0, 0, 1.4); // rear axle
      }
      model.spinWheels(S.v * dt, S.vF * dt);

      // gear selector
      if (a.drive > 0.05) S.gear = 'F';
      else if (a.drive < -0.05) S.gear = 'R';
      else if (Math.abs(S.v) < 0.25) S.gear = 'N';
      else S.gear = S.v > 0 ? 'F' : 'R';

      // ---- sit on terrain: two axles, four tyre contact samples
      const hox = -sy * GEO.Lr;
      const hoz = -cy * GEO.Lr;
      const fxw = S.px + hox - syf * GEO.Lf;
      const fzw = S.pz + hoz - cyf * GEO.Lf;
      const rrx = cy * TRACK_HALF;
      const rrz = -sy * TRACK_HALF;
      const frx = cyf * TRACK_HALF;
      const frz = -syf * TRACK_HALF;
      const hRL = terrain.heightAt(S.px - rrx, S.pz - rrz);
      const hRR = terrain.heightAt(S.px + rrx, S.pz + rrz);
      const hFL = terrain.heightAt(fxw - frx, fzw - frz);
      const hFR = terrain.heightAt(fxw + frx, fzw + frz);
      const lam = 12;
      const hRm = (hRL + hRR) / 2;
      S.y = damp(S.y, hRm, lam, dt);
      S.pitch = damp(S.pitch, Math.atan2((hFL + hFR) / 2 - hRm, GEO.Lr + GEO.Lf * cg), lam, dt);
      S.roll = damp(S.roll, Math.atan2(hRR - hRL + (hFR - hFL), 2 * GEO.track), lam, dt);
      const rt = model.root;
      rt.position.set(S.px, S.y, S.pz);
      rt.rotation.set(S.pitch, S.yaw, S.roll);

      // ---- lift / tilt (cylinder driven) with a 4-bar solve every frame
      const pTh = pose.th;
      const pLc = pose.lc;
      let ub = a.boom;
      let uk = a.bucket;
      if ((ub > 0 && pose.th >= LIM.th.max) || (ub < 0 && pose.th <= LIM.th.min)) ub = 0;
      if ((uk > 0 && pose.lc >= LIM.lc.max) || (uk < 0 && pose.lc <= LIM.lc.min)) uk = 0;
      const loadF = 1 - 0.22 * (S.load / MAX_LOAD);
      pose.th = clamp(pose.th + ub * RATE.lift * loadF * dt, LIM.th.min, LIM.th.max);
      pose.lc = clamp(pose.lc + uk * RATE.tilt * (uk < 0 ? 1.25 : 1) * dt, LIM.lc.min, LIM.lc.max);
      if (!pose.solve()) {
        pose.th = pTh;
        pose.lc = pLc;
        pose.solve();
      }
      model.applyPose(pose, S.gamma);
      rt.updateMatrixWorld(true);
      readAnchors();
      if (anyBlocked()) {
        pose.th = pTh;
        pose.lc = pLc;
        pose.solve();
        model.applyPose(pose, S.gamma);
        rt.updateMatrixWorld(true);
        readAnchors();
      }
      model.spill.getWorldPosition(vSpill);
      if (!havePrev) {
        tipPrev.copy(vTip);
        spillPrev.copy(vSpill);
        havePrev = true;
      }
      const invDt = dt > 1e-5 ? 1 / dt : 0;
      const tipSpeed = vTip.distanceTo(tipPrev) * invDt;
      // bucket floor direction (heel -> tip): y component < 0 means tip down
      const fdx = vTip.x - vHeel.x;
      const fdy = vTip.y - vHeel.y;
      const fdz = vTip.z - vHeel.z;
      const fl = Math.hypot(fdx, fdy, fdz) || 1;
      const floorY = fdy / fl;
      const lx = Math.cos(yf);
      const lz = -Math.sin(yf);

      // ---- digging: penetration needs the edge deep inside the pile AND forward (crowding) speed;
      // fill ~ depth x distance x width, roll-back inside the pile adds more
      S.digging = false;
      const gh = terrain.heightAt(vTip.x, vTip.z);
      const pen = gh - vTip.y;
      const fwdX = -Math.sin(yf);
      const fwdZ = -Math.cos(yf);
      const crowd = ((vTip.x - tipPrev.x) * fwdX + (vTip.z - tipPrev.z) * fwdZ) * invDt;
      const rolling = pose.lc !== pLc && a.bucket > 0.05 ? a.bucket : 0;
      if (pen > PEN_MIN && gh - S.y > 0.3 && terrain.gravelAt(vTip.x, vTip.z) > 0.4 && floorY > -0.35 && S.load < MAX_LOAD - 1e-4 && dt > 0 && (crowd > CROWD_MIN || rolling > 0)) {
        let want = 0;
        if (crowd > CROWD_MIN) want += FILL_K * Math.min(pen, 0.6) * crowd * dt * GEO.width;
        want += ROLL_FILL * rolling * dt;
        const dv = terrain.digWide(vTip.x, vTip.z, lx, lz, vTip.y, Math.min(MAX_LOAD - S.load, want), 0.05);
        if (dv > 0) {
          S.load = Math.min(MAX_LOAD, S.load + dv);
          S.digging = true;
          dustT -= dt;
          if (dustT <= 0) {
            dustT = 0.06;
            dust.spawn(vTip.x + (Math.random() - 0.5) * 2.4 * lx, gh + 0.1, vTip.z + (Math.random() - 0.5) * 2.4 * lz, 1.0, 0, 0.5, 0);
          }
        }
      }

      // ---- spill: lifting a loaded bucket that has not been rolled back sheds material over the lip
      S.spilling = false;
      if (S.digging || S.dumping || S.load < 0.05) S.spillBase = 0;
      else if (S.spillBase === 0 && S.load > 0.25) S.spillBase = S.load;
      if (!S.digging && S.load > Math.max(0.25, S.spillBase * 0.6) && a.boom > 0.05 && floorY < CARRY_FLOOR && vTip.y - gh > 0.4) {
        const rate = Math.min(0.9, 0.3 + (CARRY_FLOOR - floorY) * 2) * a.boom; // m3/s
        S.spillAcc += rate * dt;
        S.spilling = true;
        while (S.spillAcc >= VP && S.load >= VP) {
          const j = (Math.random() - 0.5) * (GEO.width - 0.3);
          const id = particles.spawn(
            vSpill.x + lx * j, vSpill.y + 0.05, vSpill.z + lz * j,
            (vSpill.x - spillPrev.x) * invDt * 0.5 + fwdX * (0.4 + Math.random() * 0.5), 0.3 + Math.random() * 0.5, (vSpill.z - spillPrev.z) * invDt * 0.5 + fwdZ * (0.4 + Math.random() * 0.5),
          );
          if (id < 0) { S.spillAcc = VP; break; }
          S.spillAcc -= VP;
          S.load -= VP;
        }
        showTip('spill', '롤백 없이 붐을 올리면 자갈이 쏟아집니다. 먼저 버킷을 롤백(U)해 날 끝을 세운 뒤 들어 올리세요.');
      } else {
        S.spillAcc = 0;
      }

      // ---- dumping: progressive, driven by how far the floor tips forward-down
      S.dumping = false;
      const DUMP_T = 0.34;
      if (S.load > 0.002 && -floorY > DUMP_T) {
        S.dumping = true;
        const frac = clamp((-floorY - DUMP_T) / 0.45, 0, 1);
        S.carry += (0.3 + 2.4 * frac) * dt; // m3/s
        const mvx = clamp((vSpill.x - spillPrev.x) * invDt, -4, 4);
        const mvy = clamp((vSpill.y - spillPrev.y) * invDt, -4, 4);
        const mvz = clamp((vSpill.z - spillPrev.z) * invDt, -4, 4);
        const sp = 0.8 + 1.4 * frac;
        while (S.carry >= VP && S.load >= VP * 0.5) {
          const j = (Math.random() - 0.5) * (GEO.width - 0.3);
          const id = particles.spawn(
            vSpill.x + lx * j + (Math.random() - 0.5) * 0.2,
            vSpill.y + 0.1,
            vSpill.z + lz * j + (Math.random() - 0.5) * 0.2,
            mvx + (fdx / fl) * sp + (Math.random() - 0.5) * 0.5, mvy + (fdy / fl) * sp, mvz + (fdz / fl) * sp + (Math.random() - 0.5) * 0.5,
          );
          if (id < 0) { S.carry = VP; break; }
          S.carry -= VP;
          S.load = Math.max(0, S.load - VP);
        }
      } else {
        S.carry = 0;
      }
      if (S.load < 0.004 && !S.digging) S.load = 0;
      model.setSoil(S.load);
      snd.v?.update(dt, {
        rpm01: clamp(0.15 + 0.6 * Math.max(Math.abs(a.drive), Math.abs(a.boom), Math.abs(a.bucket)) + (S.digging ? 0.25 : 0), 0, 1),
        flow01: Math.max(Math.abs(a.boom), Math.abs(a.bucket), Math.abs(a.turn) * 0.6),
        soil: S.dumping || S.spilling ? 0.9 : S.digging ? 0.6 : 0,
        gravel: true,
      });
      model.setBeacon(t);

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
          if (Math.random() < 0.05) dust.spawn(x, y + 0.1, z, 0.9, 0, 0.6, 0);
          pcs.kill(i);
        } else if (!inBed && x > truck.body.x0 && x < truck.body.x1 && z > truck.body.z0 && z < truck.body.z1 && y < 1.4) {
          pcs.kill(i); // landed on the truck frame: spilled
        } else if (y <= terrain.heightAt(x, z)) {
          terrain.deposit(x, z, VP);
          if (Math.random() < 0.05) dust.spawn(x, y + 0.1, z, 0.9, 0, 0.6, 0);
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
      spillPrev.copy(vSpill);

      // ---- light follows the machine
      v.keyLight.target.position.set(S.px, 0, S.pz);
      v.keyLight.position.set(S.px + 10, 18, S.pz + 8);
      v.keyLight.target.updateMatrixWorld();

      updateCamera(dt);

      exps.update();
      S.uiT += dt;
      if (S.uiT > 0.08) {
        S.uiT = 0;
        refreshUi();
      }
    };

    function updateCamera(dt: number): void {
      const cam = v.camera;
      if (S.cam === 'orbit') {
        const dx = S.px - lastPx;
        const dz = S.pz - lastPz;
        const dy = S.y - lastPy;
        cam.position.x += dx; cam.position.y += dy; cam.position.z += dz;
        v.controls.target.x += dx; v.controls.target.y += dy; v.controls.target.z += dz;
      } else if (S.cam === 'follow') {
        const yawT = S.yaw + S.gamma * 0.5;
        const bx = Math.sin(yawT);
        const bz = Math.cos(yawT);
        const hx = S.px - Math.sin(S.yaw) * GEO.Lr;
        const hz = S.pz - Math.cos(S.yaw) * GEO.Lr;
        vEye.set(hx + bx * 15, S.y + 8, hz + bz * 15);
        vLook.set(hx - bx * 4, S.y + 1.6, hz - bz * 4);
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

    // ------------------------------------------------------------------ canvases
    const C_ACC = '#FF7A1A';
    const C_YEL = '#FFC21A';
    const C_COLD = '#4FC3F7';
    const C_OK = '#7BD389';
    const C_LINE = '#2A353C';
    const C_TXT = '#AEB9C0';

    function drawTop(): void {
      const g = topCtx;
      const sc2 = 19;
      const cx = TOP_W / 2;
      const cy0 = 138; // hinge pin on screen
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, TOP_W, TOP_H);
      g.lineJoin = 'round';
      // grid
      g.strokeStyle = C_LINE;
      g.lineWidth = 1;
      g.beginPath();
      for (let x = cx % sc2; x < TOP_W; x += sc2) { g.moveTo(x, 0); g.lineTo(x, TOP_H); }
      for (let y = cy0 % sc2; y < TOP_H; y += sc2) { g.moveTo(0, y); g.lineTo(TOP_W, y); }
      g.globalAlpha = 0.35;
      g.stroke();
      g.globalAlpha = 1;
      const gam = S.gamma;
      // turning circle
      if (Math.abs(gam) > 0.01) {
        const R = radii.axle;
        const sgn = gam > 0 ? -1 : 1; // left turn: centre on the left (-x)
        const icx = cx + sgn * R * sc2;
        const icy = cy0 + GEO.Lr * sc2;
        g.save();
        g.beginPath();
        g.rect(0, 0, TOP_W, TOP_H);
        g.clip();
        g.strokeStyle = C_COLD;
        g.lineWidth = 1.5;
        g.setLineDash([5, 4]);
        g.beginPath();
        g.arc(icx, icy, R * sc2, 0, Math.PI * 2);
        g.stroke();
        g.setLineDash([]);
        g.globalAlpha = 0.5;
        g.beginPath();
        g.arc(icx, icy, radii.outer * sc2, 0, Math.PI * 2);
        g.stroke();
        g.globalAlpha = 1;
        g.beginPath();
        g.moveTo(icx - 5, icy); g.lineTo(icx + 5, icy);
        g.moveTo(icx, icy - 5); g.lineTo(icx, icy + 5);
        g.stroke();
        g.restore();
      }
      const px = (m: number): number => m * sc2;
      // rear frame (local: x right, z back = screen down)
      g.save();
      g.translate(cx, cy0);
      const wheel = (wx: number, wz: number): void => {
        g.fillStyle = '#10151a';
        g.strokeStyle = '#4b5a63';
        g.lineWidth = 1;
        g.beginPath();
        g.rect(px(wx - GEO.tireW / 2), px(wz - GEO.wheelR), px(GEO.tireW), px(GEO.wheelR * 2));
        g.fill();
        g.stroke();
      };
      g.fillStyle = '#6b5b12';
      g.strokeStyle = C_YEL;
      g.lineWidth = 1.5;
      g.beginPath();
      g.rect(px(-0.85), px(0), px(1.7), px(3.4));
      g.fill();
      g.stroke();
      g.fillStyle = '#3a4650';
      g.fillRect(px(-0.85), px(2.9), px(1.7), px(0.5)); // counterweight
      g.fillStyle = 'rgba(159,214,238,0.35)';
      g.fillRect(px(-0.8), px(0.55), px(1.6), px(1.5)); // cab
      wheel(-TRACK_HALF, GEO.Lr);
      wheel(TRACK_HALF, GEO.Lr);
      // steering cylinders
      g.strokeStyle = C_ACC;
      g.lineWidth = 3;
      g.beginPath();
      for (let i = 0; i < 2; i++) {
        const side = i === 0 ? -1 : 1;
        const fx = side * GEO.steerF[0];
        const fz = GEO.steerF[1];
        const qx = fx * Math.cos(gam) + fz * Math.sin(gam);
        const qz = -fx * Math.sin(gam) + fz * Math.cos(gam);
        g.moveTo(px(side * GEO.steerR[0]), px(GEO.steerR[1]));
        g.lineTo(px(qx), px(qz));
      }
      g.stroke();
      // front frame (rotated about the hinge)
      g.rotate(-gam);
      g.fillStyle = '#6b5b12';
      g.strokeStyle = C_YEL;
      g.lineWidth = 1.5;
      g.beginPath();
      g.rect(px(-0.65), px(-GEO.Lf - 0.35), px(1.3), px(GEO.Lf + 0.35));
      g.fill();
      g.stroke();
      wheel(-TRACK_HALF, -GEO.Lf);
      wheel(TRACK_HALF, -GEO.Lf);
      // lift arms + bucket (live reach)
      g.strokeStyle = C_YEL;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(px(-1.0), px(-GEO.A[0]));
      g.lineTo(px(-1.0), px(-pose.Kf));
      g.moveTo(px(1.0), px(-GEO.A[0]));
      g.lineTo(px(1.0), px(-pose.Kf));
      g.stroke();
      g.fillStyle = 'rgba(150,160,166,0.55)';
      g.strokeStyle = '#c9d1d6';
      g.lineWidth = 1.5;
      g.beginPath();
      g.rect(px(-GEO.width / 2), px(-pose.tipF), px(GEO.width), px(pose.tipF - pose.Kf));
      g.fill();
      g.stroke();
      g.restore();
      // hinge pin + angle text
      g.fillStyle = '#E9EEF1';
      g.beginPath();
      g.arc(cx, cy0, 4, 0, Math.PI * 2);
      g.fill();
      g.fillStyle = C_TXT;
      g.font = '11px "JetBrains Mono", monospace';
      g.textAlign = 'left';
      g.fillText(`γ = ${(gam * DEG).toFixed(1)}°`, 8, 16);
      g.fillText(Number.isFinite(radii.axle) ? `R = ${radii.axle.toFixed(1)} m` : 'R = ∞ (직진)', 8, 31);
      g.textAlign = 'right';
      g.fillText('앞', TOP_W - 8, 16);
      g.fillText('▲ 진행 방향(앞 프레임)', TOP_W - 8, 31);
    }

    function drawSide(): void {
      const g = sideCtx;
      const sc2 = 44;
      const ox = 22;
      const gy = SIDE_H - 20;
      const X = (f: number): number => ox + f * sc2;
      const Y = (y: number): number => gy - y * sc2;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, SIDE_W, SIDE_H);
      g.lineJoin = 'round';
      g.lineCap = 'round';
      // ground + wheel
      g.strokeStyle = C_LINE;
      g.lineWidth = 2;
      g.beginPath();
      g.moveTo(0, gy);
      g.lineTo(SIDE_W, gy);
      g.stroke();
      g.strokeStyle = '#4b5a63';
      g.lineWidth = 1.5;
      g.beginPath();
      g.arc(X(GEO.Lf), Y(GEO.wheelR), GEO.wheelR * sc2, 0, Math.PI * 2);
      g.stroke();
      // frame outline + tower
      g.fillStyle = '#3a4650';
      g.fillRect(X(0), Y(1.4), 1.7 * sc2, 0.8 * sc2);
      g.fillRect(X(GEO.A[0]) - 5, Y(2.35), 10, 1.0 * sc2);
      g.fillRect(X(GEO.T[0]) - 4, Y(GEO.T[1]), 8, 0.55 * sc2);
      const line = (x0: number, y0: number, x1: number, y1: number, col: string, w: number): void => {
        g.strokeStyle = col;
        g.lineWidth = w;
        g.beginPath();
        g.moveTo(X(x0), Y(y0));
        g.lineTo(X(x1), Y(y1));
        g.stroke();
      };
      const dot = (f: number, y: number, r: number, col: string): void => {
        g.fillStyle = col;
        g.beginPath();
        g.arc(X(f), Y(y), r, 0, Math.PI * 2);
        g.fill();
      };
      // bucket polygon
      const ca = Math.cos(pose.ab);
      const sa = Math.sin(pose.ab);
      const bp = (lf: number, ly: number, out: number): number => (out === 0 ? pose.Kf + ca * lf - sa * ly : pose.Ky + sa * lf + ca * ly);
      g.fillStyle = 'rgba(150,160,166,0.45)';
      g.strokeStyle = '#c9d1d6';
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(X(bp(GEO.heel[0], GEO.heel[1], 0)), Y(bp(GEO.heel[0], GEO.heel[1], 1)));
      g.lineTo(X(bp(GEO.tip[0], GEO.tip[1], 0)), Y(bp(GEO.tip[0], GEO.tip[1], 1)));
      g.lineTo(X(bp(GEO.top[0], GEO.top[1], 0)), Y(bp(GEO.top[0], GEO.top[1], 1)));
      g.closePath();
      g.fill();
      g.stroke();
      // lift arm: A -> C-ish -> K
      const A = GEO.A;
      line(A[0], A[1], pose.Cf, pose.Cy, C_YEL, 5);
      line(pose.Cf, pose.Cy, pose.Kf, pose.Ky, C_YEL, 5);
      // cylinders
      line(GEO.S[0], GEO.S[1], pose.Qf, pose.Qy, C_ACC, 4);
      line(GEO.T[0], GEO.T[1], pose.Df, pose.Dy, C_ACC, 4);
      // bellcrank + link
      line(pose.Df, pose.Dy, pose.Cf, pose.Cy, C_OK, 4);
      line(pose.Cf, pose.Cy, pose.Ef, pose.Ey, C_OK, 4);
      line(pose.Ef, pose.Ey, pose.Gf, pose.Gy, C_COLD, 3);
      line(pose.Gf, pose.Gy, pose.Kf, pose.Ky, '#c9d1d6', 2);
      // pins
      for (const [f, y] of [[A[0], A[1]], [pose.Cf, pose.Cy], [pose.Kf, pose.Ky], [pose.Df, pose.Dy], [pose.Ef, pose.Ey], [pose.Gf, pose.Gy], [GEO.T[0], GEO.T[1]], [GEO.S[0], GEO.S[1]], [pose.Qf, pose.Qy]] as const) {
        dot(f, y, 3.5, '#E9EEF1');
      }
      g.fillStyle = C_TXT;
      g.font = '10px "JetBrains Mono", monospace';
      g.textAlign = 'left';
      g.fillText('A', X(A[0]) + 6, Y(A[1]) - 6);
      g.fillText('C', X(pose.Cf) + 5, Y(pose.Cy) - 7);
      g.fillText('D', X(pose.Df) + 5, Y(pose.Dy) + 12);
      g.fillText('E', X(pose.Ef) - 4, Y(pose.Ey) - 7);
      g.fillText('G', X(pose.Gf) - 4, Y(pose.Gy) - 7);
      g.fillText('K', X(pose.Kf) + 6, Y(pose.Ky) + 12);
      g.fillText('T', X(GEO.T[0]) - 4, Y(GEO.T[1]) - 8);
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
      hingeTag.set('HINGE', `${(S.gamma * DEG).toFixed(0)}°`);

      // gear + speed
      for (let i = 0; i < 3; i++) gearSpans[i].classList.toggle('on', 'FNR'[i] === S.gear);
      speedNum.textContent = Math.abs(S.v * 3.6).toFixed(0);

      // articulated steering card
      turnRadii(S.gamma, pose.tipF - GEO.Lf, radii);
      aHinge.textContent = `${(S.gamma * DEG).toFixed(1)}° ${S.gamma > 0.01 ? '(좌)' : S.gamma < -0.01 ? '(우)' : ''}`;
      aCylL.textContent = `${(lenSteer(-1, S.gamma) * 1000).toFixed(0)} mm`;
      aCylR.textContent = `${(lenSteer(1, S.gamma) * 1000).toFixed(0)} mm`;
      const fin = Number.isFinite(radii.axle);
      aRad.textContent = fin ? `${radii.axle.toFixed(2)} m` : '직진 (∞)';
      aOuter.textContent = fin ? `${radii.outer.toFixed(2)} m` : '-';
      aBkt.textContent = fin ? `${radii.bucket.toFixed(2)} m` : '-';
      drawTop();

      // Z-bar card
      liftBar.set(((pose.lenLift - LIFT_STROKE.min) / (LIFT_STROKE.max - LIFT_STROKE.min)) * 100);
      tiltBar.set(((pose.lenTilt - TILT_STROKE.min) / (TILT_STROKE.max - TILT_STROKE.min)) * 100);
      zLift.textContent = `${(pose.lenLift * 1000).toFixed(0)} mm`;
      zTilt.textContent = `${(pose.lenTilt * 1000).toFixed(0)} mm`;
      zArm.textContent = `${(pose.th * DEG).toFixed(1)}°`;
      updateZChart();
      zChart.setDot(pose.th * DEG, pose.ab * DEG);
      zBkt.textContent = `${(pose.ab * DEG).toFixed(1)}° ${pose.ab > 0.02 ? '(롤백)' : pose.ab < -0.02 ? '(덤프)' : '(수평)'}`;
      zPin.textContent = `${(pose.Ky + 0).toFixed(2)} m`;
      const lever = tiltLever(pose);
      zLever.textContent = `${lever.toFixed(2)} m/rad`;
      const fCyl = TILT_PRESSURE * ((Math.PI * TILT_BORE * TILT_BORE) / 4);
      const reachK = Math.hypot(GEO.tip[0], GEO.tip[1]);
      zBreak.textContent = `${((fCyl * lever) / reachK / 1000).toFixed(0)} kN`;
      drawSide();
    }

    // ------------------------------------------------------------------ go
    unsub = v.onUpdate(frame);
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
    if (import.meta.env.DEV) delete (window as unknown as { __ldr?: unknown }).__ldr;
  }

  return { mount, unmount };
}

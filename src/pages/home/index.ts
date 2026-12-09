import * as THREE from 'three';
import type { Page } from '../../router';
import { Viewer } from '../../core/Viewer';
import { steel, bronze, castIron, glass, titanium } from '../../core/materials';
import { h } from '../../ui/controls';

/** Hero mini scene: single-cylinder crank + connecting rod + piston (r = 1 unit). */
function buildMiniEngine(): { group: THREE.Group; update(angle: number): void } {
  const R = 1; // crank radius
  const L = 3.4; // rod length
  const group = new THREE.Group();

  const alongX = (g: THREE.BufferGeometry) => g.rotateZ(Math.PI / 2);
  const cylX = (r: number, len: number) => alongX(new THREE.CylinderGeometry(r, r, len, 32));

  // --- crank (rotates about X)
  const crank = new THREE.Group();
  const crankMat = steel();
  const add = (parent: THREE.Object3D, geo: THREE.BufferGeometry, mat: THREE.Material, x = 0, y = 0, z = 0) => {
    const m = new THREE.Mesh(geo, mat);
    m.position.set(x, y, z);
    parent.add(m);
    return m;
  };
  add(crank, cylX(0.42, 3.6), crankMat);
  for (const sx of [-0.62, 0.62]) {
    add(crank, cylX(0.8, 0.24), crankMat, sx, 0, 0); // web
    add(crank, cylX(0.52, 0.24), crankMat, sx, R, 0); // pin boss
    add(crank, cylX(1.0, 0.24), castIron({ color: 0x4a545a }), sx, -0.55, 0); // counterweight
  }
  add(crank, cylX(0.38, 1.1), crankMat, 0, R, 0); // crank pin
  group.add(crank);

  // --- connecting rod
  const rod = new THREE.Group();
  const rodMat = bronze();
  add(rod, cylX(0.6, 0.72), rodMat); // big end
  const shank = new THREE.CylinderGeometry(0.2, 0.3, L, 16);
  shank.translate(0, L / 2, 0);
  add(rod, shank, rodMat);
  add(rod, cylX(0.34, 0.8), rodMat, 0, L, 0); // small end
  group.add(rod);

  // --- piston
  const piston = new THREE.Group();
  const pistonMat = steel({ color: 0xc9d1d6, roughness: 0.35 });
  add(piston, new THREE.CylinderGeometry(0.98, 0.98, 1.5, 40), pistonMat, 0, 0.1, 0);
  add(piston, cylX(0.26, 1.9), castIron({ color: 0x2e363b }), 0, 0, 0); // wrist pin
  const ringMat = new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff7a1a, emissiveIntensity: 0.6, roughness: 0.4 });
  for (const y of [0.62, 0.42, 0.22]) {
    const ring = new THREE.Mesh(new THREE.TorusGeometry(0.985, 0.03, 8, 48), ringMat);
    ring.rotation.x = Math.PI / 2;
    ring.position.y = y;
    piston.add(ring);
  }
  group.add(piston);

  // --- cylinder sleeve (ghost) + dimension rings
  const sleeve = new THREE.Mesh(new THREE.CylinderGeometry(1.08, 1.08, 4.6, 48, 1, true), glass({ opacity: 0.1 }));
  sleeve.position.y = 3.7;
  group.add(sleeve);
  const edge = new THREE.LineBasicMaterial({ color: 0xff7a1a, transparent: true, opacity: 0.75 });
  for (const y of [1.4, 6.0]) {
    const pts: THREE.Vector3[] = [];
    for (let i = 0; i <= 64; i++) pts.push(new THREE.Vector3(Math.cos((i / 64) * Math.PI * 2) * 1.08, y, Math.sin((i / 64) * Math.PI * 2) * 1.08));
    group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), edge));
  }
  // crank circle guide (YZ plane)
  const guidePts: THREE.Vector3[] = [];
  for (let i = 0; i <= 64; i++) guidePts.push(new THREE.Vector3(0.95, Math.cos((i / 64) * Math.PI * 2) * R, Math.sin((i / 64) * Math.PI * 2) * R));
  group.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(guidePts), new THREE.LineBasicMaterial({ color: 0x3a4850 })));

  return {
    group,
    update(a: number) {
      crank.rotation.x = a;
      // pin at (y = R cos a, z = R sin a); wrist pin on the Y axis.
      const py = R * Math.cos(a);
      const pz = R * Math.sin(a);
      const yp = py + Math.sqrt(L * L - pz * pz);
      rod.position.set(0, py, pz);
      rod.rotation.x = Math.atan2(-pz, yp - py);
      piston.position.y = yp;
    },
  };
}

type Group = 'explain' | 'sim';

type MiniScene = { group: THREE.Group; update(dt: number, t: number): void };

/** Hero mini scene: turbofan fan stage (spinner + 16 blades + nacelle ring), axis = Z. */
function buildMiniFan(): MiniScene {
  const group = new THREE.Group();
  const rotor = new THREE.Group();
  const blade = titanium();
  const N = 16;
  const hubR = 0.75;
  const tipR = 3.0;
  // spinner (lathe cone)
  const prof = [new THREE.Vector2(0, 1.5), new THREE.Vector2(0.28, 1.3), new THREE.Vector2(0.55, 0.95), new THREE.Vector2(hubR, 0.45), new THREE.Vector2(hubR, -0.35), new THREE.Vector2(0, -0.35)];
  const spinner = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), steel({ roughness: 0.28 }));
  spinner.rotation.x = Math.PI / 2;
  rotor.add(spinner);
  const stripe = new THREE.Mesh(
    new THREE.TorusGeometry(0.62, 0.035, 8, 40),
    new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff7a1a, emissiveIntensity: 0.6, roughness: 0.4 }),
  );
  stripe.position.z = 0.78;
  rotor.add(stripe);
  // blades: twisted flat plates, chord along tangent, span along radius
  const span = tipR - hubR + 0.05;
  const geo = new THREE.BoxGeometry(0.62, span, 0.05, 1, 1, 1);
  for (let i = 0; i < N; i++) {
    const a = (i / N) * Math.PI * 2;
    const pitch = new THREE.Group();
    const m = new THREE.Mesh(geo, blade);
    m.rotation.y = 0.62; // pitch around radial axis
    m.position.y = hubR - 0.05 + span / 2;
    pitch.add(m);
    pitch.rotation.z = a;
    pitch.position.z = 0.1;
    rotor.add(pitch);
  }
  group.add(rotor);
  // nacelle ring + faint disc
  const ring = new THREE.Mesh(new THREE.TorusGeometry(tipR + 0.2, 0.1, 12, 64), castIron({ color: 0x4a545a }));
  group.add(ring);
  const lip = new THREE.Mesh(new THREE.TorusGeometry(tipR + 0.2, 0.025, 8, 64), new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff7a1a, emissiveIntensity: 0.6 }));
  lip.position.z = 0.12;
  group.add(lip);
  const disc = new THREE.Mesh(new THREE.CircleGeometry(tipR + 0.1, 48), glass({ opacity: 0.06 }));
  disc.position.z = 0.1;
  group.add(disc);
  group.rotation.set(0.15, -0.45, 0);
  return {
    group,
    update(_dt, t) {
      rotor.rotation.z = -t * 3.2;
    },
  };
}

/** Spur gear (axis Z): N teeth, module 0.2 (pitch radius = N * 0.1), thickness th. */
function spurGear(N: number, th: number, mat: THREE.Material): THREE.Mesh {
  const rp = N * 0.1;
  const rr = rp - 0.16;
  const ro = rp + 0.12;
  const a = (Math.PI * 2) / N;
  const sh = new THREE.Shape();
  const P = (r: number, ang: number) => [Math.cos(ang) * r, Math.sin(ang) * r] as const;
  for (let i = 0; i < N; i++) {
    const c = i * a;
    const pts = [P(rr, c - 0.32 * a), P(ro, c - 0.17 * a), P(ro, c + 0.17 * a), P(rr, c + 0.32 * a)];
    pts.forEach(([x, y], k) => (i === 0 && k === 0 ? sh.moveTo(x, y) : sh.lineTo(x, y)));
  }
  sh.closePath();
  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.3, 0, Math.PI * 2, true);
  sh.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(sh, { depth: th, bevelEnabled: false, curveSegments: 6 });
  g.translate(0, 0, -th / 2);
  return new THREE.Mesh(g, mat);
}

/** Hero mini scene: two meshing spur gears 20T : 14T. */
function buildMiniGears(): MiniScene {
  const group = new THREE.Group();
  const N1 = 20;
  const N2 = 14;
  const x1 = -1.7;
  const x2 = x1 + (N1 + N2) * 0.1;
  const g1 = new THREE.Group();
  g1.position.x = x1;
  g1.add(spurGear(N1, 0.7, steel({ roughness: 0.35 })));
  const g2 = new THREE.Group();
  g2.position.x = x2;
  g2.add(spurGear(N2, 0.7, bronze()));
  const accent = new THREE.MeshStandardMaterial({ color: 0xff7a1a, emissive: 0xff7a1a, emissiveIntensity: 0.5, roughness: 0.4 });
  for (const [g, r] of [[g1, 0.2], [g2, 0.2]] as const) {
    const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 1.3, 24), castIron({ color: 0x2e363b }));
    hub.rotation.x = Math.PI / 2;
    g.add(hub);
    const mark = new THREE.Mesh(new THREE.TorusGeometry(g === g1 ? 1.3 : 0.8, r * 0.2, 8, 48), accent);
    mark.position.z = 0.36;
    g.add(mark);
  }
  group.add(g1, g2);
  group.rotation.set(0.35, -0.35, 0);
  const phase = Math.PI / 2;
  return {
    group,
    update(_dt, t) {
      const th = t * 1.1;
      g1.rotation.z = th;
      g2.rotation.z = phase - th * (N1 / N2);
    },
  };
}

/** Collects every material under `root` so the whole scene can be crossfaded. */
function fadeMaterials(root: THREE.Object3D): { mat: THREE.Material; base: number }[] {
  const seen = new Set<THREE.Material>();
  const list: { mat: THREE.Material; base: number }[] = [];
  root.traverse((o) => {
    const mm = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
    if (!mm) return;
    for (const m of Array.isArray(mm) ? mm : [mm]) {
      if (seen.has(m)) continue;
      seen.add(m);
      m.transparent = true;
      list.push({ mat: m, base: m.opacity });
    }
  });
  return list;
}

const HERO_SCENES = [
  { cap: '01 · PISTON / CRANK', a: 'Ø86 · STROKE 86 mm', b: 'r = 43 mm · l = 145 mm' },
  { cap: '02 · FAN STAGE', a: 'FAN Ø 1.8 m · 22 BLADES', b: 'N1 ≈ 3 000 rpm' },
  { cap: '04 · SPUR GEARS', a: 'Z1 = 20 · Z2 = 14', b: 'i = Z2/Z1 = 0.70 (INPUT 20T)' },
];
const HERO_CYCLE_S = 6;
const HERO_FADE_S = 1.0;

const MODULES: { num: string; href: string; title: string; en: string; desc: string; tags: string[]; art: string; group: Group }[] = [
  {
    num: '01',
    group: 'explain',
    href: '#/engine',
    title: '4행정 엔진',
    en: 'FOUR-STROKE ENGINE',
    desc: '직렬 4기통의 피스톤, 크랭크, 밸브가 어떻게 폭발 에너지를 회전으로 바꾸는지 단면으로 들여다봅니다. 가솔린과 디젤 모드를 비교해 보세요.',
    tags: ['흡입·압축·폭발·배기', 'P-V 선도', '점화순서 1-3-4-2'],
    art: '<svg viewBox="0 0 120 84" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="42" y="4" width="36" height="46" rx="2"/><rect x="45" y="22" width="30" height="16"/><path d="M60 38 L72 66"/><circle cx="72" cy="68" r="12" stroke-dasharray="3 3"/><circle cx="72" cy="68" r="3" fill="currentColor"/><path d="M50 4v-3M70 4v-3"/></svg>',
  },
  {
    num: '02',
    group: 'explain',
    href: '#/jet',
    title: '제트 엔진 (터보팬·제트·프롭)',
    en: 'TURBOFAN JET ENGINE',
    desc: '팬이 빨아들인 공기가 압축·연소·팽창을 거쳐 추력이 되는 과정을 온도 색으로 따라갑니다.',
    tags: ['브레이튼 사이클', '2축 스풀', '바이패스비'],
    art: '<svg viewBox="0 0 160 84" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M6 14 Q20 6 52 8 L130 22 L154 36 L154 48 L130 62 L52 76 Q20 78 6 70 Z"/><path d="M20 24v36M32 22v40M44 20v44M56 26v32M68 30v24"/><path d="M92 32v20M104 30v24" stroke-dasharray="2 2"/><path d="M130 30 Q146 42 130 54"/></svg>',
  },
  {
    num: '03',
    group: 'sim',
    href: '#/excavator',
    title: '굴착기 시뮬레이터',
    en: 'EXCAVATOR SIMULATOR',
    desc: '붐·암·버킷을 직접 조종하며 유압 실린더와 파스칼의 원리를 체험하고 덤프트럭에 흙을 싣습니다.',
    tags: ['유압 · 파스칼', '굴착 미션', '키보드 / 조이스틱'],
    art: '<svg viewBox="0 0 160 84" fill="none" stroke="currentColor" stroke-width="1.5"><rect x="8" y="62" width="62" height="14" rx="7"/><rect x="18" y="42" width="38" height="18" rx="2"/><path d="M50 46 L84 18 L124 40 L134 66 L116 70"/><path d="M60 52 L88 34" stroke-dasharray="3 2"/><circle cx="84" cy="18" r="3" fill="currentColor"/><circle cx="124" cy="40" r="3" fill="currentColor"/></svg>',
  },
  {
    num: '04',
    group: 'explain',
    href: '#/gears',
    title: '변속기 & 차동기어',
    en: 'GEARBOX & DIFFERENTIAL',
    desc: '잇수에 따라 속도와 힘이 바뀌는 기어비부터, 코너에서 좌우 바퀴가 다르게 도는 차동장치까지.',
    tags: ['기어비 · 토크', '5단 수동', '오픈 디퍼렌셜'],
    art: '<svg viewBox="0 0 160 84" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="52" cy="44" r="28" stroke-dasharray="4 3"/><circle cx="52" cy="44" r="20"/><circle cx="52" cy="44" r="4" fill="currentColor"/><circle cx="104" cy="44" r="18" stroke-dasharray="4 3"/><circle cx="104" cy="44" r="12"/><circle cx="104" cy="44" r="3" fill="currentColor"/><path d="M134 44h20M140 38l8 6-8 6"/></svg>',
  },
  {
    num: '05',
    group: 'sim',
    href: '#/crane',
    title: '타워크레인 시뮬레이터',
    en: 'TOWER CRANE SIMULATOR',
    desc: '선회·트롤리·호이스트로 자재를 옥상에 옮기며 화물 흔들림과 부하 모멘트를 직접 느껴봅니다.',
    tags: ['진자 운동', '부하 모멘트', '양중 미션'],
    art: '<svg viewBox="0 0 160 84" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M40 82V14M48 82V14M40 22l8 8M48 30l-8 8M40 38l8 8M48 46l-8 8M40 54l8 8"/><path d="M14 14h140M14 20h140" /><rect x="14" y="20" width="14" height="10"/><path d="M118 20v34" stroke-dasharray="2 2"/><path d="M112 54h12l-6 8z"/></svg>',
  },
  {
    num: '06',
    group: 'explain',
    href: '#/heli',
    title: '헬리콥터 로터 & 사판',
    en: 'HELICOPTER SWASHPLATE',
    desc: '조종간을 기울이면 회전하는 블레이드의 피치가 어떻게 바뀌고, 왜 90° 앞에서 미리 바꿔야 하는지 봅니다.',
    tags: ['컬렉티브 · 사이클릭', '위상 지연 90°', '반토크'],
    art: '<svg viewBox="0 0 160 84" fill="none" stroke="currentColor" stroke-width="1.5"><path d="M10 14h140" /><path d="M80 14v20"/><ellipse cx="80" cy="36" rx="18" ry="4"/><ellipse cx="80" cy="44" rx="20" ry="4" stroke-dasharray="3 2"/><path d="M66 46v14M80 48v14M94 46v14"/><path d="M62 60h36"/><path d="M80 14l-6 -6M80 14l6 -6"/></svg>',
  },
  {
    num: '07',
    group: 'sim',
    href: '#/loader',
    title: '휠로더 시뮬레이터',
    en: 'WHEEL LOADER SIMULATOR',
    desc: '허리가 꺾이는 굴절 조향과 Z-bar 링키지로 자갈을 퍼 담아 V자 패턴으로 트럭에 싣습니다.',
    tags: ['굴절 조향', 'Z-bar 링키지', '적재 미션'],
    art: '<svg viewBox="0 0 160 84" fill="none" stroke="currentColor" stroke-width="1.5"><circle cx="36" cy="66" r="12"/><circle cx="96" cy="66" r="12"/><path d="M20 54V34h26l6 20M52 54h40"/><path d="M66 50l4 -8"/><path d="M92 50 L122 30 L144 40 L138 60 L120 58"/><circle cx="66" cy="52" r="3" fill="currentColor"/></svg>',
  },
];

export default function create(): Page {
  let viewer: Viewer | null = null;
  let host: HTMLElement | null = null;
  let io: IntersectionObserver | null = null;

  return {
    mount(root) {
      const dimA = h('div', { class: 'dim dim-a', text: HERO_SCENES[0].a });
      const dimB = h('div', { class: 'dim dim-b', text: HERO_SCENES[0].b });
      const caption = h('div', { class: 'hero-cap mono', text: HERO_SCENES[0].cap, attrs: { 'aria-live': 'polite' } });
      const dots = HERO_SCENES.map((s, i) =>
        h('button', { class: 'hero-dot' + (i === 0 ? ' is-active' : ''), attrs: { type: 'button', 'aria-label': s.cap } }),
      );
      const stage = h('div', { class: 'hero-stage' }, [
        dimA,
        dimB,
        h('div', { class: 'hero-tour' }, [caption, h('div', { class: 'hero-dots' }, dots)]),
      ]);
      const canvasHost = h('div', { class: 'canvas-host', attrs: { 'aria-label': '피스톤·팬·기어 3D 모델이 순환하는 장면', role: 'img' } });
      stage.prepend(canvasHost);

      const hero = h('section', { class: 'hero' }, [
        h('div', { class: 'hero-copy' }, [
          h('div', { class: 'hero-eyebrow', text: 'RIVET / INTERACTIVE MECHANICAL ATLAS' }),
          (() => {
            const t = h('h1', { class: 'hero-title' });
            t.append('기계는 어떻게', document.createElement('br'), h('em', { text: '움직이는가' }));
            return t;
          })(),
          h('p', {
            class: 'hero-lead',
            text: '엔진 속 피스톤부터 제트 엔진의 터빈, 굴착기의 유압 실린더까지. 3D 모델을 돌려 보고, 멈추고, 직접 조종하며 원리를 눈으로 확인하세요.',
          }),
          (() => {
            const cta = h('div', { class: 'hero-cta' });
            const a = h('a', { class: 'btn btn-primary', text: '엔진부터 시작하기 →', attrs: { href: '#/engine' } });
            const b = h('a', { class: 'btn', text: '굴착기 조종해 보기', attrs: { href: '#/excavator' } });
            cta.append(a, b);
            return cta;
          })(),
          h('div', { class: 'hero-meta mono' }, [
            h('div', {}, ['MODULES', h('b', { text: String(MODULES.length).padStart(2, '0') })]),
            h('div', {}, ['RENDER', h('b', { text: 'WebGL2' })]),
            h('div', {}, ['PARTS KERNEL', h('b', { text: 'B-Rep' })]),
          ]),
        ]),
        stage,
      ]);

      const total = String(MODULES.length).padStart(2, '0');
      const card = (m: (typeof MODULES)[number]) => {
        const sim = m.group === 'sim';
        const art = h('div', { class: 'mod-art', attrs: { 'aria-hidden': 'true' } });
        art.innerHTML = m.art;
        return h('a', { class: 'mod-card' + (sim ? ' is-sim' : ''), attrs: { href: m.href } }, [
          h('div', { class: 'mod-num', text: `${m.num} / ${total}` }),
          art,
          h('div', { class: 'mod-en', text: m.en }),
          h('h3', { class: 'mod-title', text: m.title }),
          h('p', { class: 'mod-desc', text: m.desc }),
          ...(sim ? [h('div', { class: 'mod-ctrl mono', text: '조작: 키보드 · 조이스틱' })] : []),
          h('div', { class: 'mod-tags' }, m.tags.map((t) => h('span', { text: t }))),
          h('div', { class: 'mod-open' }, [h('span', { text: sim ? '시작하기' : '열기' }), h('i', { text: '→' })]),
        ]);
      };
      const group = (g: Group, ko: string, en: string) => {
        const items = MODULES.filter((m) => m.group === g);
        return h('div', { class: 'mod-group' + (g === 'sim' ? ' is-sim' : '') }, [
          h('div', { class: 'mod-group-head' }, [
            h('h3', {}, [ko, h('span', { class: 'mono', text: ` · ${en}` })]),
            h('span', { class: 'mono', text: String(items.length).padStart(2, '0') }),
          ]),
          h('div', { class: 'mod-grid' }, items.map(card)),
        ]);
      };

      const modules = h('section', { class: 'modules' }, [
        h('div', { class: 'section-head' }, [h('h2', { text: '탐험할 기계' }), h('span', { text: 'SELECT MODULE' })]),
        group('explain', '원리 탐구', 'EXPLAINERS'),
        group('sim', '시뮬레이터', 'SIMULATORS'),
      ]);
      const foot = h('footer', { class: 'home-foot' }, [
        h('span', { text: '부품 모델은 brepkit B-Rep 커널로 생성했습니다.' }),
        h('span', { class: 'mono', text: 'RIVET · three.js · Vite' }),
      ]);

      host = h('div', { class: 'home' }, [hero, modules, foot]);
      root.append(host);

      // Mini 3D scene: three procedural scenes crossfading in one Viewer.
      const v = new Viewer(canvasHost, { transparent: true, fov: 30 });
      viewer = v;
      const engine = buildMiniEngine();
      engine.group.position.y = -3; // centre the piston stack on the origin
      const engWrap = new THREE.Group();
      engWrap.add(engine.group);
      const fan = buildMiniFan();
      const gears = buildMiniGears();
      const wraps: THREE.Object3D[] = [engWrap, fan.group, gears.group];
      const mats = wraps.map(fadeMaterials);
      v.scene.add(...wraps);
      v.camera.position.set(9, 4.5, 11);
      v.controls.target.set(0, 0, 0);
      v.frame(engWrap, 1.15);
      const c = v.controls;
      c.autoRotate = true;
      c.autoRotateSpeed = 1.1;
      c.enableZoom = false;
      c.enablePan = false;
      c.minPolarAngle = 0.7;
      c.maxPolarAngle = 1.75;

      const weight = [1, 0, 0]; // eased 0..1 visibility per scene
      let current = 0;
      let sinceSwitch = 0;
      const select = (i: number) => {
        if (i === current) return;
        current = i;
        sinceSwitch = 0;
        dots.forEach((d, k) => d.classList.toggle('is-active', k === i));
        for (const el of [caption, dimA, dimB]) el.classList.add('is-swap');
        window.setTimeout(() => {
          caption.textContent = HERO_SCENES[i].cap;
          dimA.textContent = HERO_SCENES[i].a;
          dimB.textContent = HERO_SCENES[i].b;
          for (const el of [caption, dimA, dimB]) el.classList.remove('is-swap');
        }, 260);
      };
      dots.forEach((d, i) => d.addEventListener('click', () => select(i)));

      let eAng = 0;
      let simT = 0;
      v.onUpdate((dt) => {
        simT += dt;
        eAng += dt * 1.6;
        sinceSwitch += dt;
        if (sinceSwitch > HERO_CYCLE_S) select((current + 1) % wraps.length);
        for (let i = 0; i < wraps.length; i++) {
          const target = i === current ? 1 : 0;
          const step = dt / HERO_FADE_S;
          weight[i] += Math.max(-step, Math.min(step, target - weight[i]));
          const w = weight[i];
          const e = w * w * (3 - 2 * w); // smoothstep
          const vis = w > 0.004;
          wraps[i].visible = vis;
          if (!vis) continue;
          wraps[i].scale.setScalar(0.82 + 0.18 * e);
          for (const { mat, base } of mats[i]) mat.opacity = base * e;
        }
        if (weight[0] > 0.004) engine.update(eAng);
        if (weight[1] > 0.004) fan.update(dt, simT);
        if (weight[2] > 0.004) gears.update(dt, simT);
      });
      engine.update(0);

      // Pause the render loop while the hero is scrolled out of view.
      io = new IntersectionObserver(([e]) => {
        v.setPaused(!e.isIntersecting);
      });
      io.observe(canvasHost);
    },
    unmount() {
      io?.disconnect();
      io = null;
      viewer?.dispose();
      viewer = null;
      host?.remove();
      host = null;
    },
  };
}

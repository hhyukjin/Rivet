// Rivet CAD parts generator. Builds solids with brepkit-wasm (B-rep kernel) and
// writes Y-up / meters GLB files + manifest.json into public/models.
// brepkit is AGPL-3.0: used here as a build tool only.
import { createRequire } from 'node:module';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const { BrepKernel } = require('brepkit-wasm');
const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'models');
mkdirSync(OUT, { recursive: true });

const k = new BrepKernel();
const D2R = Math.PI / 180;

// ---------- matrix helpers (row-major 4x4, column-vector convention) ----------
const T = (x, y, z) => [1,0,0,x, 0,1,0,y, 0,0,1,z, 0,0,0,1];
const RX = (d) => { const c = Math.cos(d*D2R), s = Math.sin(d*D2R); return [1,0,0,0, 0,c,-s,0, 0,s,c,0, 0,0,0,1]; };
const RY = (d) => { const c = Math.cos(d*D2R), s = Math.sin(d*D2R); return [c,0,s,0, 0,1,0,0, -s,0,c,0, 0,0,0,1]; };
const RZ = (d) => { const c = Math.cos(d*D2R), s = Math.sin(d*D2R); return [c,-s,0,0, s,c,0,0, 0,0,1,0, 0,0,0,1]; };
const move = (s, ...ms) => { for (const m of ms) k.transformSolid(s, m); return s; };
const copy = (s, ...ms) => { let c = k.copyAndTransformSolid(s, ms[0] ?? T(0,0,0)); for (const m of ms.slice(1)) k.transformSolid(c, m); return c; };

// ---------- primitive helpers ----------
const box = (cx, cy, cz, sx, sy, sz) => move(k.makeBox(sx, sy, sz), T(cx - sx/2, cy - sy/2, cz - sz/2));
// cylinder with given axis ('x'|'y'|'z'), centred at (cx,cy,cz)
const cyl = (axis, cx, cy, cz, r, h) => {
  const s = k.makeCylinder(r, h);
  move(s, T(0, 0, -h/2));
  if (axis === 'x') move(s, RY(90)); else if (axis === 'y') move(s, RX(-90));
  return move(s, T(cx, cy, cz));
};
const cone = (axis, cx, cy, cz, r0, r1, h) => { // r0 at -h/2, r1 at +h/2 along axis
  const s = k.makeCone(r0, r1, h);
  move(s, T(0, 0, -h/2));
  if (axis === 'x') move(s, RY(90)); else if (axis === 'y') move(s, RX(-90));
  return move(s, T(cx, cy, cz));
};
const fuse = (...ss) => {
  if (ss.length === 1) return ss[0];
  try { return k.fuseAll(ss); } catch (e) {
    let r = ss[0];
    for (let i = 1; i < ss.length; i++) {
      try { r = k.fuse(r, ss[i]); } catch (e2) { console.warn(`    fuse step ${i}/${ss.length - 1} failed: ${e2?.message ?? e2}`); throw e2; }
    }
    return r;
  }
};
const cut = (a, ...bs) => { for (const b of bs) a = k.cut(a, b); return a; };
const flat = (pts) => pts.flat();
// polygon (2D) in a plane, extruded. plane 'XY' pts=(x,y) ext +z ; 'YZ' pts=(y,z) ext +x ; 'XZ' pts=(x,z) ext +y
const prism = (pts, plane, offset, thick) => {
  const p3 = pts.map(([a, b]) => plane === 'XY' ? [a, b, offset] : plane === 'YZ' ? [offset, a, b] : [a, offset, b]);
  const f = k.makePolygon(flat(p3));
  const d = plane === 'XY' ? [0,0,1] : plane === 'YZ' ? [1,0,0] : [0,1,0];
  return k.extrude(f, d[0], d[1], d[2], thick);
};
// centered prism: extrusion symmetric about offset
const prismC = (pts, plane, c, thick) => prism(pts, plane, c - thick/2, thick);
const revolveY = (pts) => k.revolve(k.makePolygon(flat(pts.map(([r, y]) => [r, y, 0]))), 0,0,0, 0,1,0, 360);
const revolveX = (pts) => k.revolve(k.makePolygon(flat(pts.map(([x, r]) => [x, r, 0]))), 0,0,0, 1,0,0, 360);
const circ = (n, r, a0 = 0) => Array.from({ length: n }, (_, i) => [r*Math.cos(a0 + 2*Math.PI*i/n), r*Math.sin(a0 + 2*Math.PI*i/n)]);

// ---------- GLB writer (from tessellation; no axis conversion, Y-up meters) ----------
function buildGlb(mesh) {
  const pos = new Float32Array(mesh.positions), nor = new Float32Array(mesh.normals), idx = new Uint32Array(mesh.indices);
  const mn = [Infinity, Infinity, Infinity], mx = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < pos.length; i += 3) for (let a = 0; a < 3; a++) { mn[a] = Math.min(mn[a], pos[i+a]); mx[a] = Math.max(mx[a], pos[i+a]); }
  const bin = Buffer.concat([Buffer.from(pos.buffer), Buffer.from(nor.buffer), Buffer.from(idx.buffer)]);
  const json = {
    asset: { version: '2.0', generator: 'brepkit-wasm 4.12.7' },
    scene: 0, scenes: [{ nodes: [0] }], nodes: [{ mesh: 0 }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0, NORMAL: 1 }, indices: 2, mode: 4 }] }],
    buffers: [{ byteLength: bin.length }],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: pos.byteLength, target: 34962 },
      { buffer: 0, byteOffset: pos.byteLength, byteLength: nor.byteLength, target: 34962 },
      { buffer: 0, byteOffset: pos.byteLength + nor.byteLength, byteLength: idx.byteLength, target: 34963 },
    ],
    accessors: [
      { bufferView: 0, componentType: 5126, count: pos.length/3, type: 'VEC3', min: mn, max: mx },
      { bufferView: 1, componentType: 5126, count: nor.length/3, type: 'VEC3' },
      { bufferView: 2, componentType: 5125, count: idx.length, type: 'SCALAR' },
    ],
  };
  let js = Buffer.from(JSON.stringify(json));
  js = Buffer.concat([js, Buffer.alloc((4 - js.length % 4) % 4, 0x20)]);
  const b = Buffer.concat([bin, Buffer.alloc((4 - bin.length % 4) % 4)]);
  const total = 12 + 8 + js.length + 8 + b.length;
  const h = Buffer.alloc(12); h.writeUInt32LE(0x46546C67, 0); h.writeUInt32LE(2, 4); h.writeUInt32LE(total, 8);
  const c1 = Buffer.alloc(8); c1.writeUInt32LE(js.length, 0); c1.writeUInt32LE(0x4E4F534A, 4);
  const c2 = Buffer.alloc(8); c2.writeUInt32LE(b.length, 0); c2.writeUInt32LE(0x004E4942, 4);
  return { glb: Buffer.concat([h, c1, js, c2, b]), min: mn, max: mx, tris: idx.length / 3 };
}

// ======================================================================
// PARTS
// ======================================================================
const parts = {};
const notes = {};

// ---- piston: origin = pin centre, crown top at +Y (y=+0.035), skirt bottom y=-0.025, axis Y, pin axis X
parts.piston = { defl: 0.0004, build() {
  const R = 0.043, top = 0.035, bot = -0.025;
  const g = (y0, y1, depth = 0.003) => [[R - depth, y0], [R - depth, y1]];
  const prof = [[0, top], [R, top]];
  // top land, 3 ring grooves (2 compression, 1 oil), lands between
  for (const [y0, y1] of [[0.0295, 0.0275], [0.0235, 0.0215], [0.0165, 0.0125]]) {
    prof.push([R, y1 + (y0 - y1) + 0.0], [R - 0.003, y0], [R - 0.003, y1], [R, y1]);
  }
  prof.push([R, bot], [0, bot]);
  // fix ordering: top-down list
  const pts = [[0, top], [R, top], [R, 0.0295], [R-0.003, 0.0295], [R-0.003, 0.0275], [R, 0.0275],
    [R, 0.0235], [R-0.003, 0.0235], [R-0.003, 0.0215], [R, 0.0215],
    [R, 0.0165], [R-0.003, 0.0165], [R-0.003, 0.0125], [R, 0.0125],
    [R, bot], [0, bot]];
  let p = revolveY(pts);
  // hollow skirt, keep crown 12mm thick above pin region
  p = cut(p, cyl('y', 0, (bot - 0.001 + 0.006)/2, 0, 0.0365, 0.006 - bot + 0.001));
  // pin bosses
  const boss = cyl('x', 0, 0, 0, 0.0175, 0.072);
  const web = box(0, 0.006, 0, 0.072, 0.012, 0.03);
  p = fuse(p, boss, web);
  p = cut(p, cyl('x', 0, 0, 0, 0.011, 0.2));
  // 4 valve reliefs in crown: one per valve at x=+-0.02, z=+-0.021 (VALVE_DX/VALVE_Z in scene.ts),
  // r = 17 mm valve head + 1 mm, flat bottom 1.75 mm deep (cylinder centred on crown plane, half above is void)
  const rel = [];
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) rel.push(cyl('y', sx * 0.02, top, sz * 0.021, 0.018, 0.0035));
  p = cut(p, ...rel);
  return p;
}, notes: 'Origin = piston pin centre. Crown top at y=+0.035, skirt bottom y=-0.025 (60 mm). Radius 0.043. Pin bore axis = X (r 0.011). 3 ring grooves, 4 flat-bottom valve reliefs on crown (centres x=+-0.02, z=+-0.021, r 18 mm, 1.75 mm deep; match valve positions).' };

// ---- conrod: big-end centre origin, small end +Y 0.145; thickness along X; bores axis X
parts.conrod = { defl: 0.0004, build() {
  const L = 0.145, t = 0.022;
  // build in XY (thickness z), rotate later
  let s = fuse(
    cyl('z', 0, 0, 0, 0.034, t),
    cyl('z', 0, L, 0, 0.017, t),
    prismC([[-0.022, 0.025], [0.022, 0.025], [0.0125, L - 0.010], [-0.0125, L - 0.010]], 'XY', 0, t),
    // big-end bolt bosses
    box(-0.038, -0.004, 0, 0.014, 0.03, 0.016), box(0.038, -0.004, 0, 0.014, 0.03, 0.016),
  );
  // I-beam pockets from both faces (web 5 mm), flanges 3.5 mm
  const pk = (z) => prismC([[-0.0165, 0.043], [0.0165, 0.043], [0.0085, 0.112], [-0.0085, 0.112]], 'XY', z, 0.0085);
  s = cut(s, pk(t/2 - 0.0085/2 + 0.0005), pk(-t/2 + 0.0085/2));
  s = cut(s, cyl('z', 0, 0, 0, 0.024, 0.05), cyl('z', 0, L, 0, 0.011, 0.05));
  move(s, RY(90)); // thickness z -> x
  return s;
}, notes: 'Origin = big-end bore centre; small end at +Y 0.145; I-beam shank (pockets both faces, web 5mm); thickness along X (0.022); both bores axis X (big r 0.024, small r 0.011); bolt bosses at y~-0.012.' };

// ---- crankshaft: axis X; cylinder1 at x=0; pitch 0.091; throw 0deg=+Y
parts.crankshaft = { defl: 0.0005, build() {
  const P = 0.091, Rj = 0.025, Rp = 0.024, Rt = 0.043;
  const items = [];
  // main journals (5)
  for (let i = 0; i < 5; i++) items.push(cyl('x', -P/2 + i*P, 0, 0, Rj, 0.036));
  const web = (x) => {
    // web shape in YZ plane for throw at +Y: round nose around pin + counterweight sector opposite
    const nose = circ(24, 0.031).map(([a, b]) => [a + Rt, b]);
    const hubr = circ(24, 0.034);
    const cw = [];
    for (let a = 180 - 62; a <= 180 + 62; a += 8) cw.push([0.074*Math.cos(a*D2R), 0.074*Math.sin(a*D2R)]);
    const w = fuse(
      prismC(nose, 'YZ', x, 0.014),
      prismC(hubr, 'YZ', x, 0.014),
      prismC([[0.0, -0.028], [Rt, -0.026], [Rt, 0.026], [0.0, 0.028]], 'YZ', x, 0.014),
      prismC([[0, -0.03], ...cw, [0, 0.03]].map(([y, z]) => [y, z]), 'YZ', x, 0.014),
    );
    return w;
  };
  const phases = [0, 180, 180, 0];
  for (let i = 0; i < 4; i++) {
    const x = i*P;
    const throwSolids = [cyl('x', x, Rt, 0, Rp, 0.026), web(x - 0.020), web(x + 0.020)];
    const ph = phases[i];
    if (ph) for (const s of throwSolids) move(s, RX(ph));
    items.push(...throwSolids);
  }
  items.push(cyl('x', -0.0455 - 0.026, 0, 0, 0.02, 0.03));          // nose
  items.push(cyl('x', 4*P - P/2 + 0.018 + 0.010, 0, 0, 0.045, 0.02)); // flywheel flange
  return fuse(...items);
}, notes: 'Axis = X, cylinder 1 throw at x=0, pitch 0.091, 5 mains (x=-0.0455+0.091i, r 0.025) and 4 pins (r 0.024, throw radius 0.043). Throw phases 0/180/180/0 deg, 0 deg = +Y; angles rotate about +X right-handed (+Y toward +Z). Counterweights on all 8 webs. Nose toward -X, flywheel flange toward +X.' };

// ---- cylinder block: crank centre origin, bores axis +Y, 4 bores at x=0,0.091,0.182,0.273
parts.cylinder_block = { defl: 0.0008, build() {
  const P = 0.091, x0 = -0.0575, x1 = 0.3305, yTop = 0.2, yBot = -0.09, hz = 0.075;
  let b = box((x0 + x1)/2, (yTop + yBot)/2, 0, x1 - x0, yTop - yBot, 2*hz);
  // crankcase cavity (open to bottom)
  // crankcase skirt flare (big end sweeps r 0.077 > block half-width) + cavity ceiling raised above the rod's bore-wall contact zone
  b = fuse(b, box((x0 + x1)/2, (0.06 + yBot)/2, 0, x1 - x0, 0.06 - yBot, 0.19));
  b = cut(b, box((x0 + x1)/2, (yBot - 0.01 + 0.085)/2, 0, (x1 - x0) - 0.016, 0.085 - yBot + 0.01, 0.125));
  // per-throw crank clearance bays (r 0.085 clears big end 0.077 and counterweights 0.074)
  b = cut(b, ...[0,1,2,3].map(i => cyl('x', i*P, 0, 0, 0.085, 0.075)));
  // main-bearing bulkheads
  const bulk = [];
  for (let i = 0; i < 5; i++) bulk.push(box(-P/2 + i*P, -0.02, 0, 0.012, 0.13, 0.13));
  b = fuse(b, ...bulk);
  b = cut(b, ...[0,1,2,3,4].map(i => cyl('x', -P/2 + i*P, 0, 0, 0.0285, 0.02)));
  // bores
  b = cut(b, ...[0,1,2,3].map(i => cyl('y', i*P, 0.12, 0, 0.043, 0.16 + 0.05)));
  // water jacket recesses (simplified): shallow pockets in side walls
  const wj = [];
  for (let i = 0; i < 4; i++) for (const sgn of [-1, 1]) wj.push(box(i*P, 0.12, sgn*hz, 0.07, 0.12, 0.008));
  b = cut(b, ...wj);
  // head bolt holes at deck
  const holes = [];
  for (let i = 0; i < 5; i++) for (const z of [-0.055, 0.055]) holes.push(cyl('y', -P/2 + i*P, yTop - 0.02, z, 0.0055, 0.04));
  b = cut(b, ...holes);
  return b;
}, notes: 'Origin = crankshaft axis centre (x position of cyl1 = 0). Bores Ø86 (r 0.043) axis +Y at x=0,0.091,0.182,0.273, z=0. Deck at y=0.2, bottom y=-0.09; block x -0.0575..0.3305, z +-0.075. Open crankcase cavity (ceiling y=0.085, skirt flared to z +-0.095, r 0.085 crank bays) with 5 main bulkheads (bore r 0.0285 on X axis).' };

// ---- camshafts
function camshaft(kind) {
  const P = 0.091, base = 0.0135, lift = 0.0075;
  const centre = kind === 'intake' ? 470 : 250; // max-lift crank deg after own firing TDC (IVO 340/IVC 600, EVO 120/EVC 380)
  const peakDir = kind === 'intake' ? 155 : 205; // nose direction (deg from +Y toward +Z) at max lift: down the 25 deg tilted valve axis
  const peakCrank = (F) => ((F + centre) % 720);
  const F = [0, 540, 180, 360]; // firing TDC (crank deg) for cyl1,2,3,4 (order 1-3-4-2)
  const nose = F.map(f => (((peakDir - peakCrank(f) / 2) % 360) + 360) % 360);
  const items = [cyl('x', 1.5*P - 0.0, 0, 0, 0.011, 4*P + 0.04)];
  // shaft spans from x=-0.065 to 0.3
  items[0] = cyl('x', (-0.065 + 0.30)/2, 0, 0, 0.011, 0.365);
  for (let i = -1; i < 4; i++) items.push(cyl('x', i*P + P/2, 0, 0, 0.0155, 0.014)); // journals
  for (let c = 0; c < 4; c++) for (const dx of [-0.02, 0.02]) {
    const n = nose[c] * D2R;
    // flat-follower lobe: base circle + nose circle joined by tangent flanks (convex), opening half-width 65 cam deg
    // => crank duration 260. Flat-tappet lift = support function = lift*(cos(phi)-cos(al))/(1-cos(al)), phi = angle from nose.
    const al = 65*D2R, rn = (base - (lift*Math.cos(al))/(1-Math.cos(al))), cn = lift + base - rn;
    const loc = [];
    for (let j = 0; j <= 24; j++) { const t = -al + (2*al*j)/24; loc.push([cn + rn*Math.cos(t), rn*Math.sin(t)]); }
    for (let j = 0; j <= 48; j++) { const t = al + ((2*Math.PI - 2*al)*j)/48; loc.push([base*Math.cos(t), base*Math.sin(t)]); }
    const pts = loc.map(([u, v]) => [u*Math.cos(n) - v*Math.sin(n), u*Math.sin(n) + v*Math.cos(n)]); // (y,z)
    items.push(prismC(pts, 'YZ', c*P + dx, 0.012));
  }
  const lobes = F.map((f, c) => ({ cylinder: c + 1, x: c*P, noseDegAtCrank0: nose[c] }));
  notes['camshaft_' + kind] = `Axis X, origin at cyl1 (x=0); shaft centred on y=z=0. 2 lobes per cylinder at x=c*0.091+-0.02 (8 lobes). Lobe nose direction = +Y rotated about +X (right-handed, +Y toward +Z) by angle phi. Static phi values (cam angle 0 == crank angle 0 == cyl1 firing TDC): cyl1 ${nose[0]}, cyl2 ${nose[1]}, cyl3 ${nose[2]}, cyl4 ${nose[3]} deg. Cam rotates +about X at half crank speed; the valve opens max when the rotated nose points down its axis toward the valve (155 deg intake / 205 deg exhaust, i.e. valve tilted 25 deg about X). Cam axis in the scene lies ON the valve axis: seat + 0.1195*(cos25,-/+sin25) = (y 0.3458, z -/+0.0715) for intake/exhaust. Firing order 1-3-4-2 (firing TDC crank deg: cyl1 0, cyl3 180, cyl4 360, cyl2 540); max lift at ${centre} crank deg after own firing TDC. Base circle r ${base}, lift ${lift}, shaft r 0.011.`;
  return fuse(...items);
}
parts.camshaft_intake = { defl: 0.0004, build: () => camshaft('intake'), notes: '' };
parts.camshaft_exhaust = { defl: 0.0004, build: () => camshaft('exhaust'), notes: '' };

// ---- valve: head face centre origin, stem +Y, length 0.1
parts.valve = { defl: 0.0002, build() {
  const pts = [[0, 0], [0.017, 0], [0.017, 0.0018], [0.0155, 0.0035], [0.0085, 0.009], [0.0045, 0.016], [0.003, 0.02],
    [0.003, 0.0885], [0.0023, 0.0885], [0.0023, 0.0905], [0.003, 0.0905], [0.003, 0.0925], [0.0023, 0.0925], [0.0023, 0.0945], [0.003, 0.0945], [0.003, 0.1], [0, 0.1]];
  return revolveY(pts);
}, notes: 'Origin = valve head face centre (face at y=0, faces -Y); stem along +Y, length 0.1; head r 0.017, stem r 0.003 with keeper grooves near top.' };

// ---- blade machinery
function airfoil(chord, thick, camber) {
  const N = 7, up = [], lo = [];
  for (let i = 0; i <= N; i++) {
    const u = -0.5 + i/N; const s = 1 - (2*u)**2; const h = thick*chord*0.5*Math.pow(Math.max(s, 0), 0.6);
    const cm = camber*chord*s*0.5;
    up.push([u*chord, cm + h]);
    if (i > 0 && i < N) lo.unshift([u*chord, cm - h]);
  }
  return [...up, ...lo.reverse().reverse()];
}
// blade along +Y from rIn to rOut: sections [{r, chord, thick, stagger, camber}]
function bladeLoft(secs, xOff = 0) {
  const faces = secs.map(sc => {
    const pts = airfoil(sc.chord, sc.thick, sc.camber ?? 0.05).map(([a, b]) => {
      const g = sc.stagger * D2R;
      return [xOff + a*Math.cos(g) + b*Math.sin(g), sc.r, -a*Math.sin(g) + b*Math.cos(g)];
    });
    return k.makePolygon(flat(pts));
  });
  return k.loft(faces);
}
function bladeBox(secs, xOff = 0) { // fallback: thin twisted-ish box
  const a = secs[0], z = secs[secs.length - 1];
  const s = box(0, (a.r + z.r)/2, 0, z.chord*0.9, z.r - a.r, a.thick*a.chord*1.5);
  return move(s, RY(-(a.stagger + z.stagger)/2), T(xOff, 0, 0));
}
function bladeRing(hub, n, secs, xOff = 0, label = '') {
  const proto = (() => { try { return bladeLoft(secs, xOff); } catch (e) { console.warn(`  [${label}] loft failed (${e}); using boxes`); return bladeBox(secs, xOff); } })();
  const bl = [hub];
  for (let i = 0; i < n; i++) bl.push(copy(proto, RX(i*360/n)));
  try { return k.fuseAll(bl); } catch (e) {
    console.warn(`  [${label}] fuseAll failed (${e}); sequential fuse`);
    let r = bl[0]; for (let i = 1; i < bl.length; i++) r = k.fuse(r, bl[i]); return r;
  }
}

parts.fan_disc = { defl: 0.002, build() {
  const hub = revolveX([[-0.09, 0], [-0.09, 0.19], [-0.05, 0.215], [0.07, 0.215], [0.10, 0.19], [0.10, 0.17], [0.12, 0.15], [0.45, 0.0]]);
  // spinner cone toward +X is tip; plus rear tapered nose toward -X is flat disc face
  const secs = [
    { r: 0.19, chord: 0.20, thick: 0.14, stagger: 62, camber: 0.08 },
    { r: 0.40, chord: 0.26, thick: 0.10, stagger: 50, camber: 0.07 },
    { r: 0.65, chord: 0.30, thick: 0.07, stagger: 38, camber: 0.06 },
    { r: 0.90, chord: 0.31, thick: 0.045, stagger: 28, camber: 0.04 },
  ];
  const r = bladeRing(hub, 22, secs, 0, 'fan');
  return cut(r, cyl('x', 0, 0, 0, 0.04, 0.3));
}, notes: 'Axis X, origin = hub centre (hub x -0.09..0.10), radius 0.9 (blade tip), 22 twisted lofted blades (stagger 62 root to 28 tip deg), spinner cone tip at x=+0.45 (front = +X), center bore r 0.04.' };

parts.compressor_rotor = { defl: 0.006, build() {
  const hub = revolveX([[-0.12, 0], [-0.12, 0.30], [-0.06, 0.40], [0.06, 0.455], [0.12, 0.44], [0.12, 0.30], [0.16, 0.14], [0.16, 0]]);
  const secs = [
    { r: 0.42, chord: 0.18, thick: 0.10, stagger: 52, camber: 0.07 },
    { r: 0.70, chord: 0.18, thick: 0.07, stagger: 40, camber: 0.06 },
    { r: 1.00, chord: 0.17, thick: 0.045, stagger: 30, camber: 0.04 },
  ];
  return cut(bladeRing(hub, 32, secs, 0, 'compressor'), cyl('x', 0, 0, 0, 0.09, 0.5));
}, notes: 'Axis X, normalized blade tip radius 1.0, origin = rotor centre; hub r<=0.455, 32 twisted blades, axial chord ~0.18, centre bore r 0.09.' };

parts.turbine_rotor = { defl: 0.006, build() {
  const hub = revolveX([[-0.12, 0], [-0.12, 0.40], [-0.07, 0.53], [0.07, 0.58], [0.12, 0.50], [0.12, 0.40], [0.16, 0.14], [0.16, 0]]);
  const secs = [
    { r: 0.55, chord: 0.24, thick: 0.20, stagger: 48, camber: 0.10 },
    { r: 0.78, chord: 0.22, thick: 0.15, stagger: 38, camber: 0.09 },
    { r: 1.00, chord: 0.20, thick: 0.10, stagger: 28, camber: 0.07 },
  ];
  return cut(bladeRing(hub, 18, secs, 0, 'turbine'), cyl('x', 0, 0, 0, 0.09, 0.5));
}, notes: 'Axis X, normalized blade tip radius 1.0, origin = rotor centre; hub r<=0.58, 18 thicker twisted blades, centre bore r 0.09.' };

// ---- bucket: arm pin centre origin, opening toward -Z, width 1.0 along X, 5 teeth
parts.bucket = { defl: 0.003, build() {
  const W = 1.0, th = 0.035;
  // back-plate centreline-ish outer curve in (y, z); interior lies toward (-0.2, -0.4)
  const O = [[0.16, -0.05], [0.13, 0.11], [0.0, 0.17], [-0.15, 0.13], [-0.30, 0.03], [-0.42, -0.15], [-0.50, -0.38], [-0.54, -0.62], [-0.55, -0.88]];
  const I = O.map(([y, z], i) => {
    const a = O[Math.max(i - 1, 0)], b = O[Math.min(i + 1, O.length - 1)];
    let ty = b[0] - a[0], tz = b[1] - a[1]; const l = Math.hypot(ty, tz); ty /= l; tz /= l;
    let ny = -tz, nz = ty; // normal; flip toward interior
    if (ny*(-0.2 - y) + nz*(-0.4 - z) < 0) { ny = -ny; nz = -nz; }
    return [y + ny*th, z + nz*th];
  });
  const plate = [...O, ...I.slice().reverse()];
  const items = [prismC(plate, 'YZ', 0, W)];
  // side plates (closed D-shaped regions)
  for (const x of [-W/2 + 0.0175, W/2 - 0.0175]) items.push(prismC(O, 'YZ', x, 0.035));
  // cutting-edge lip
  items.push(prismC([[-0.515, -0.84], [-0.555, -0.84], [-0.56, -0.96], [-0.52, -0.96]], 'YZ', 0, W));
  // 5 teeth
  for (let i = 0; i < 5; i++) {
    items.push(prismC([[-0.51, -0.93], [-0.555, -0.93], [-0.575, -1.10], [-0.55, -1.14], [-0.51, -1.0]], 'YZ', -0.40 + i*0.2, 0.09));
  }
  // pin ears + bosses
  for (const x of [-0.17, 0.17]) {
    items.push(cyl('x', x, 0, 0, 0.075, 0.05));
    items.push(prismC([[-0.075, 0.0], [0.0, -0.075], [0.075, 0.0], [0.15, 0.06], [0.12, 0.13], [0.0, 0.18], [-0.1, 0.14]], 'YZ', x, 0.05));
  }
  let r = fuse(...items);
  r = cut(r, cyl('x', 0, 0, 0, 0.032, 1.2));
  return r;
}, notes: 'Origin = arm pin centre (pin bore axis X, r 0.032). Bucket width 1.0 along X (x -0.5..0.5); open scoop facing -Z (back plate curves from rim near pin at +Z down to cutting lip at y~-0.55, z~-0.9); teeth tips reach z~-1.14; 5 teeth at x=-0.4,-0.2,0,0.2,0.4; pin ears at x=+-0.17.' };

// ---- track shoe: centre origin; plate 0.6 (X) x 0.2 (Z), thickness along Y, grousers down (-Y)
parts.track_shoe = { defl: 0.0008, build() {
  let s = fuse(
    box(0, 0, 0, 0.6, 0.016, 0.2),
    box(0, -0.0175, -0.06, 0.6, 0.019, 0.016), box(0, -0.0175, 0.0, 0.6, 0.019, 0.016), box(0, -0.0175, 0.06, 0.6, 0.019, 0.016),
    // track-pin lugs (alternating tabs) front/back
    box(-0.22, 0.014, 0.104, 0.12, 0.028, 0.032), box(0.22, 0.014, 0.104, 0.12, 0.028, 0.032), box(0.0, 0.014, 0.104, 0.12, 0.028, 0.032),
    box(-0.11, 0.014, -0.104, 0.12, 0.028, 0.032), box(0.11, 0.014, -0.104, 0.12, 0.028, 0.032),
    // centre guide ridge
    box(0, 0.016, 0, 0.1, 0.016, 0.1),
  );
  s = fuse(s, cyl('x', -0.22, 0.016, 0.104, 0.016, 0.12), cyl('x', 0.22, 0.016, 0.104, 0.016, 0.12), cyl('x', 0, 0.016, 0.104, 0.016, 0.12),
    cyl('x', -0.11, 0.016, -0.104, 0.016, 0.12), cyl('x', 0.11, 0.016, -0.104, 0.016, 0.12));
  s = cut(s, cyl('x', 0, 0.016, 0.104, 0.0085, 0.7), cyl('x', 0, 0.016, -0.104, 0.0085, 0.7));
  const holes = [];
  for (const x of [-0.2, 0.2]) for (const z of [-0.05, 0.05]) holes.push(cyl('y', x, 0, z, 0.009, 0.1));
  return cut(s, ...holes);
}, notes: 'Origin = shoe centre. Plate 0.6 (X, across track) x 0.2 (Z, along track) x 0.016 (Y); 3 grouser ribs on -Y side (ground side, to y=-0.027); pin lugs at z=+-0.104 with pin bores along X (r 0.0085); 4 bolt holes; centre guide on +Y.' };

// ======================================================================
// Differential bevel gears (module 6 mm, 20 deg pressure angle, straight bevel, Tredgold-ish approximation).
// Canonical frame for ALL diff gear parts: axis = +Z, origin = pitch-cone apex, big end (heel) at z = a0,
// teeth span z = a1..a0, tooth #0 is centred on +X local direction, hub/back-body beyond a0 (z > a0).
// Teeth are lofted between a full-size involute profile at the heel and a scaled copy at the toe
// (scale = a/a0, so tooth flanks converge on the apex, as on a real straight-bevel gear).
// ======================================================================
const DM = 0.006, PA = 20 * D2R;
const invf = (a) => Math.tan(a) - a;
function gearOutline(z, m, flank = 4, backlash = 0.04) {
  const rp = m * z / 2, rb = rp * Math.cos(PA), ra = rp + m, rf = rp - 1.25 * m;
  const r0 = Math.max(rb, rf);
  const half = (r) => Math.PI / (2 * z) + invf(PA) - invf(Math.acos(Math.min(1, rb / r))) - backlash * m / rp / 2;
  const pts = [];
  for (let i = 0; i < z; i++) {
    const c = 2 * Math.PI * i / z;
    const P = (r, a) => [r * Math.cos(c + a), r * Math.sin(c + a)];
    if (rf < rb) pts.push(P(rf, -half(rb)));
    for (let j = 0; j <= flank; j++) pts.push(P(r0 + (ra - r0) * j / flank, -half(r0 + (ra - r0) * j / flank)));
    for (let j = flank; j >= 0; j--) pts.push(P(r0 + (ra - r0) * j / flank, half(r0 + (ra - r0) * j / flank)));
    if (rf < rb) pts.push(P(rf, half(rb)));
    // root arc midpoint
    pts.push(P(rf, Math.PI / z));
  }
  return pts;
}
// pitch half-angle delta (deg, rad) of a bevel gear z with mate zm on a 90 deg shaft angle: tan(d) = z/zm
function bevel({ z, zm, a0, faceZ, hubR = 0, hubLen = 0, boreR = 0, back = 0.006, backR = 0, shaft = null }) {
  const rp = DM * z / 2;
  const prof = gearOutline(z, DM);
  const a1 = a0 - faceZ;
  const sect = (a) => k.makePolygon(flat(prof.map(([x, y]) => [x * a / a0, y * a / a0, a])));
  let solid = k.loft([sect(a1), sect(a0)]);
  // back disc (below the root circle) so the gear has body behind the heel
  const rr = (rp - 1.25 * DM);
  const parts_ = [solid];
  if (back > 0) parts_.push(cyl('z', 0, 0, a0 + back / 2 - 0.0005, backR || rr, back + 0.001));
  if (hubR > 0) parts_.push(cyl('z', 0, 0, a0 + back + hubLen / 2 - 0.0005, hubR, hubLen + 0.001));
  if (shaft) parts_.push(cyl('z', 0, 0, a0 + shaft.len / 2, shaft.r, shaft.len));
  let r = fuse(...parts_);
  if (boreR > 0) r = cut(r, cyl('z', 0, 0, a0 + 0.02, boreR, 0.2 + a0));
  return r;
}
const zAxisCyl = (r, z0, z1) => cyl('z', 0, 0, (z0 + z1) / 2, r, z1 - z0);
// k.makeCylinder axis for 'z' is native (no rotation); cyl() leaves it untouched.

// ---- ring gear: z=41 (mate drive pinion z=11, shaft angle 90deg): delta = atan(41/11) = 75.0 deg
parts.diff_ring_gear = { defl: 0.0002, ang: 0.12, build() {
  const z = 41, zm = 11, rp = DM * z / 2, a0 = rp / (z / zm);   // a0 = rp / tan(delta) = 0.033
  // teeth loft + thin back flange (z a0..a0+0.012) with a big centre bore for the case boss (r 0.071)
  const flangeBack = 0.012;
  const g = bevel({ z, zm, a0, faceZ: 0.0075, back: 0.0, boreR: 0 });
  const web = k.revolve(k.makePolygon(flat([[0.0735, a0 - 0.0005], [0.108, a0 - 0.0005], [0.108, a0 + flangeBack], [0.0735, a0 + flangeBack]].map(([r, zz]) => [r, 0, zz]))), 0,0,0, 0,0,1, 360);
  let r = fuse(g, web);
  r = cut(r, zAxisCyl(0.0735, a0 - 0.04, a0 + 0.03));
  // 8 bolt holes in the flange
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; r = cut(r, cyl('z', 0.0895 * Math.cos(a), 0.0895 * Math.sin(a), a0 + 0.006, 0.0035, 0.03)); }
  return r;
}, notes: 'Bevel ring (crown) gear z=41, module 6 mm, 20deg PA, pitch cone half-angle 75deg (mate: diff_drive_pinion z=11 on a 90deg shaft angle). Canonical frame: axis +Z, origin = pitch-cone apex, heel (big end) at z=0.033, pitch radius 0.123, teeth between z=0.0255 and 0.033 (tooth #0 centred on +X), bolt flange z=0.033..0.045 with centre bore r 0.0735 (seats on the case sphere) and 8 bolt holes. Straight teeth lofted heel->toe (toe scaled toward apex). In the page: rotate canonical +Z onto the axle axis +X.' };

// ---- side gear: z=14 (mate spider z=10): delta = atan(14/10)=54.46deg
parts.diff_side_gear = { defl: 0.0002, ang: 0.12, build() {
  const z = 14, zm = 10, rp = DM * z / 2, a0 = rp / (z / zm); // 0.030
  return bevel({ z, zm, a0, faceZ: 0.0165, back: 0.006, backR: 0.032, hubR: 0.026, hubLen: 0.022, boreR: 0.0125 });
}, notes: 'Bevel side (axle) gear z=14, module 6 mm, pitch cone half-angle 54.46deg (mates diff_pinion z=10 on a 90deg shaft angle). Canonical frame: axis +Z, origin = pitch-cone apex, heel at z=0.030, pitch radius 0.042, teeth z=0.0165..0.030 (tooth #0 on +X), back disc to z=0.036, splined hub r 0.026 to z=0.058, axle bore r 0.0125. In the page: orient canonical +Z to +X (right gear) / -X (left gear).' };

// ---- spider (differential) pinion: z=10 (mate side gear z=14): delta = atan(10/14) = 35.54deg
parts.diff_pinion = { defl: 0.0002, ang: 0.12, build() {
  const z = 10, zm = 14, rp = DM * z / 2, a0 = rp / (z / zm); // 0.042
  return bevel({ z, zm, a0, faceZ: 0.0145, back: 0.005, backR: 0.024, hubR: 0.016, hubLen: 0.006, boreR: 0.0065 });
}, notes: 'Differential spider pinion z=10, module 6 mm, pitch cone half-angle 35.54deg (mates diff_side_gear). Canonical frame: axis +Z (= cross-pin axis), origin = pitch-cone apex, heel at z=0.042, pitch radius 0.030, teeth z=0.0275..0.042 (tooth #0 on +X), back to z=0.047, hub r 0.016 to z=0.053, cross-pin bore r 0.0065 through. In the page: orient canonical +Z to +/-Y; spins about that axis.' };

// ---- drive pinion: z=11 mating the ring gear (delta = 15.0 deg) with integral shaft
parts.diff_drive_pinion = { defl: 0.0002, ang: 0.12, build() {
  const z = 11, zm = 41, rp = DM * z / 2, a0 = rp / (z / zm); // 0.1227
  return bevel({ z, zm, a0, faceZ: 0.026, back: 0.01, backR: 0.026, shaft: { r: 0.016, len: 0.17 } });
}, notes: 'Drive (input) pinion z=11, module 6 mm, pitch cone half-angle 15.0deg, mates diff_ring_gear. Canonical frame: axis +Z, origin = pitch-cone apex, heel at z=0.1227, pitch radius 0.033, teeth z=0.0996..0.1227 (tooth #0 on +X), integral shaft r 0.016 from z=0.1227 to 0.2927 (towards the driveshaft). Assembly: pinion apex and ring-gear apex coincide; canonical +Z of both -> pinion +Z, ring +X.' };

// ---- differential case: axis X, origin = spider/side-gear apex (centre)
parts.diff_case = { defl: 0.0008, build() {
  // sphere-ish shell: revolve half-profile about X
  const R = 0.078, Ri = 0.064;
  const N = 14;
  // simple robust outer: sphere via arc points between angle 150deg and 30deg (x = R cos, r = R sin)
  const arc = [];
  for (let i = 0; i <= N; i++) { const a = (150 - 120 * i / N) * D2R; arc.push([R * Math.cos(a), R * Math.sin(a)]); }
  // arc goes from x=-0.0675 (a=150) to +0.0675 (a=30)
  const pts = [[-0.088, 0], [-0.088, 0.038], [-0.0675, 0.038], ...arc.map(([x, r]) => [x, r]), [0.0675, 0.038], [0.088, 0.038], [0.088, 0]];
  let body = revolveX(pts);
  // inner cavity (sphere approx by revolve), leaving boss walls
  const cav = [[-0.052, 0]];
  for (let i = 0; i <= N; i++) { const a = (155 - 130 * i / N) * D2R; cav.push([Ri * Math.cos(a), Ri * Math.sin(a)]); }
  cav.push([0.052, 0]);
  body = cut(body, revolveX(cav));
  // axle bores through bosses
  body = cut(body, cyl('x', 0, 0, 0, 0.0265, 0.3));
  // large windows facing +/-Z so the gears are visible (and +/-... the drive pinion side)
  body = cut(body, box(0, 0, 0, 0.076, 0.108, 0.3));
  // cross-pin bosses along Y
  body = fuse(body, cyl('y', 0, 0.0715, 0, 0.012, 0.03), cyl('y', 0, -0.0715, 0, 0.012, 0.03));
  body = cut(body, cyl('y', 0, 0, 0, 0.0065, 0.2));
  return body;
}, notes: 'Differential case (carrier). Axis = X, origin = centre of the side-gear / spider apex. Spherical shell (outer r 0.078, cavity r 0.064), axle bosses r 0.038 out to x=+/-0.088 (axle bore r 0.0265), large open windows toward +/-Z (|x|<0.038, |y|<0.054 so gears are visible), seat for diff_ring_gear: place the ring with its apex at x=-0.007 so its flange spans x=0.026..0.038 around the sphere, cross-pin bore along Y (r 0.0065) with bosses at y=+/-0.0715.' };

// ======================================================================
const manifest = { generator: 'brepkit-wasm 4.12.7', parts: {} };
const rows = [];
const t0 = Date.now();
const only = process.argv.slice(2);
for (const [name, def] of Object.entries(parts)) {
  if (only.length && !only.includes(name)) continue;
  const t = Date.now();
  try {
    const solid = def.build();
    const mesh = k.tessellateSolid(solid, def.defl, def.ang ?? 0.25);
    const { glb, min, max, tris } = buildGlb(mesh);
    if (!tris) throw new Error('empty mesh');
    if (tris > 60000) console.warn(`  [${name}] ${tris} tris (>60k)`);
    writeFileSync(join(OUT, name + '.glb'), glb);
    const r = (v) => v.map(x => +x.toFixed(5));
    manifest.parts[name] = { file: name + '.glb', triangles: tris, bounds: { min: r(min), max: r(max) }, notes: notes[name] || def.notes };
    rows.push([name, tris, r(min).join(','), r(max).join(','), ((Date.now() - t)/1000).toFixed(1) + 's']);
  } catch (e) {
    console.warn(`FAILED ${name}: ${e?.message ?? e}`);
    rows.push([name, 'FAILED', String(e?.message ?? e).slice(0, 60), '', '']);
  }
}
if (!only.length) writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.table(rows.map(([name, tris, min, max, t]) => ({ name, tris, min, max, t })));
console.log(`total ${(Date.now() - t0)/1000}s`);

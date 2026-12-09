# Core API (Phase 1 실제 구현 요약) — 상세는 소스 참조

- router: `export interface Page { mount(root): void|Promise<void>; unmount(): void }`; pages: `export default function create(): Page`
- Viewer (src/core/Viewer.ts): `new Viewer(container, {background?, fov?, shadows?, grid?, gridSize?, transparent?})`;
  members scene, camera, renderer, controls, keyLight, grid, labelRenderer; `onUpdate((dt,t)=>void) => unsubscribe`; `frame(obj, padding=1.2)`;
  `setClipping(planes|null)` (GLOBAL renderer.clippingPlanes — clips everything incl. particles; for per-object clipping set material.clippingPlanes yourself and pass null globally); `setLabelsVisible(bool)`; `pick(ndcX,ndcY,objects)`, `pickAt(clientX,clientY,objects)`; `dispose()`; also `disposeObject3D(root)`.
- labels: `addLabel(target, index, text, offset?, {leader?:{dx,dy}, className?}) => Label{object, element, setText, setVisible, setActive, dispose}`
- materials: castIron, steel, bronze, titanium, hotEmissive(intensity,o?), yellowPaint, darkPaint, glass — each `(overrides?) => new MeshStandardMaterial`
- parts: `loadPart(name, fallback) : Promise<Object3D>` (never throws, GLB clone), `hasPart(name)`, `getManifest()`, `setPartMaterial(obj, material, shadows?)`
- flow: `new FlowSystem({count,size?,blending?:'normal'|'additive',opacity?,detail?})`; `.mesh`, `setParticleXYZ(i,x,y,z,r,g,b,scale)`, `setParticle(i,pos,color,scale)`, `hide(i)`, `commit()`, `setActiveCount(n)`, `dispose()`
- math: TAU, DEG, clamp, clamp01, lerp, inverseLerp, remap, damp(cur,target,lambda,dt), smoothstep, easeInOut, degToRad, radToDeg, wrap, angleDiff
- ui/layout: `createLayout(root,{title,subtitle?,kicker?}) => {el, canvasHost, rail, hud, controlBar, setRailOpen, dispose}`; `hudTag(label,value?)`
- ui/controls: `h(tag,{class,text,attrs},children)`, `slider({label,min,max,step,value,unit,decimals,format,onInput})`, `toggle({label,checked,onChange})`, `segmented({options,value,ariaLabel,onChange})`, `iconButton({icon,label,onClick,active,showLabel})`, `button(label,onClick,variant)`, `icons.{play,pause,reset,step}`, `phaseStepper(steps,onSelect) => {el,setActive,get}`, `card(title,index?) => {el,body,setTitle}`
- ui/gauge: `circularGauge({label,min,max,unit,decimals,value,color})`, `barGauge(...)` → `{el,set(v)}`; `.gauge-row` grid
- ui/chart: `new MiniChart({xMin,xMax,yMin,yMax,xLabel,yLabel,grid})` → `.el, setPaths([{points:[x,y,...],color,width,dash,closed,fill}]), setDot(x,y,color), clearDot(), setBounds(), dispose()`
- Viewer.setPaused(bool): explicit loop pause (off-screen); visibility handler respects it
- ui/quiz: quiz(questions,{title,onAnswer}) → {el,reset,dispose}; choices auto-shuffled per run

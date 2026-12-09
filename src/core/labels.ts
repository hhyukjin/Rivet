import * as THREE from 'three';
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js';
import type { Viewer } from './Viewer';

export interface LabelOptions {
  /** Leader line vector in screen pixels from anchor to the tag. Default (36, -28). */
  leader?: { dx: number; dy: number };
  /** CSS class added to the root for page specific styling. */
  className?: string;
}

export interface Label {
  /** The CSS2D object (child of the target). */
  readonly object: CSS2DObject;
  readonly element: HTMLElement;
  setText(text: string): void;
  setVisible(visible: boolean): void;
  /** Force the hover/highlight (orange) state, e.g. when the part is selected. */
  setActive(active: boolean): void;
  /** Remove from the scene graph. */
  dispose(): void;
}

/**
 * Attach a callout label ("01 · 피스톤") to `target`. The anchor dot sits at
 * `target`'s origin + `offset` (in target-local space); a 1px leader line leads
 * to the text tag. Rendered by the Viewer's CSS2DRenderer overlay.
 */
export function addLabel(
  target: THREE.Object3D,
  index: number | string,
  text: string,
  offset: THREE.Vector3 = new THREE.Vector3(),
  opts: LabelOptions = {},
): Label {
  const { dx, dy } = opts.leader ?? { dx: 36, dy: -28 };
  const len = Math.hypot(dx, dy);
  const ang = Math.atan2(dy, dx);

  const root = document.createElement('div');
  root.className = 'cl' + (opts.className ? ' ' + opts.className : '');

  const dot = document.createElement('span');
  dot.className = 'cl-dot';

  const line = document.createElement('span');
  line.className = 'cl-line';
  line.style.width = `${len}px`;
  line.style.transform = `rotate(${ang}rad)`;

  const tag = document.createElement('span');
  tag.className = 'cl-tag';
  tag.style.left = `${dx}px`;
  tag.style.top = `${dy}px`;
  // Right-side tags grow rightwards, left-side tags leftwards; both centred on the line end.
  tag.style.transform = dx >= 0 ? 'translate(0, -50%)' : 'translate(-100%, -50%)';

  const idx = document.createElement('b');
  idx.className = 'cl-idx';
  idx.textContent = typeof index === 'number' ? String(index).padStart(2, '0') : index;
  const sep = document.createElement('span');
  sep.setAttribute('aria-hidden', 'true');
  sep.textContent = '·';
  sep.style.color = 'var(--muted)';
  const txt = document.createElement('span');
  txt.textContent = text;
  if (index === '') tag.append(txt);
  else tag.append(idx, sep, txt);

  root.append(line, dot, tag);

  const object = new CSS2DObject(root);
  object.position.copy(offset);
  target.add(object);

  return {
    object,
    element: root,
    setText: (t) => {
      txt.textContent = t;
    },
    setVisible: (v) => root.classList.toggle('is-hidden', !v),
    setActive: (a) => root.classList.toggle('is-active', a),
    dispose: () => {
      object.removeFromParent();
      root.remove();
    },
  };
}

/** Show/hide the entire label layer of a viewer (labels on/off toggle). */
export function setLabelsVisible(viewer: Viewer, visible: boolean): void {
  viewer.setLabelsVisible(visible);
}

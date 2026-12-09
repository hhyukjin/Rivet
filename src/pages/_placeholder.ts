import * as THREE from 'three';
import type { Page } from '../router';
import { Viewer } from '../core/Viewer';
import { createLayout, type PageLayout } from '../ui/layout';
import { h } from '../ui/controls';

export interface PlaceholderInfo {
  kicker: string;
  title: string;
  subtitle: string;
}

/** Shared "준비 중" page used until a module is implemented. Replace the page file entirely when building the real one. */
export function createPlaceholderPage(info: PlaceholderInfo): Page {
  let layout: PageLayout | null = null;
  let viewer: Viewer | null = null;

  return {
    mount(root) {
      layout = createLayout(root, info);
      layout.rail.append(
        h('div', { class: 'empty-note' }, [h('strong', { text: '준비 중' }), document.createTextNode('이 모듈은 곧 공개됩니다.')]),
      );
      viewer = new Viewer(layout.canvasHost, { grid: true });
      const mesh = new THREE.Mesh(
        new THREE.TorusKnotGeometry(0.5, 0.14, 160, 20),
        new THREE.MeshStandardMaterial({ color: 0x3a4850, metalness: 0.8, roughness: 0.4, wireframe: true }),
      );
      mesh.position.y = 0.9;
      viewer.scene.add(mesh);
      viewer.camera.position.set(2.2, 1.8, 3);
      viewer.frame(mesh, 1.8);
      viewer.onUpdate((dt) => {
        mesh.rotation.y += dt * 0.4;
      });
    },
    unmount() {
      viewer?.dispose();
      viewer = null;
      layout?.dispose();
      layout = null;
    },
  };
}

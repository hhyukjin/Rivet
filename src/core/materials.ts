import * as THREE from 'three';

/**
 * Shared PBR palette (spec §3). Every call returns a NEW material so pages can
 * tweak/dispose them independently. Pass `overrides` to adjust any parameter.
 */
export type MatOverrides = THREE.MeshStandardMaterialParameters;

const std = (base: MatOverrides, o?: MatOverrides): THREE.MeshStandardMaterial =>
  new THREE.MeshStandardMaterial({ ...base, ...o });

/** Cast-iron engine block `#5B656C`. */
export const castIron = (o?: MatOverrides) => std({ color: 0x5b656c, metalness: 0.6, roughness: 0.55 }, o);

/** Machined steel parts `#B9C2C8`. */
export const steel = (o?: MatOverrides) => std({ color: 0xb9c2c8, metalness: 1, roughness: 0.3 }, o);

/** Copper / bronze `#C58A4A`. */
export const bronze = (o?: MatOverrides) => std({ color: 0xc58a4a, metalness: 0.9, roughness: 0.38 }, o);

/** Titanium blades `#9FA9B3`. */
export const titanium = (o?: MatOverrides) => std({ color: 0x9fa9b3, metalness: 1, roughness: 0.35 }, o);

/** Hot parts: dark metal with orange emissive. Drive `emissiveIntensity` per frame. */
export const hotEmissive = (intensity = 1, o?: MatOverrides) =>
  std(
    {
      color: 0x3a2a24,
      metalness: 0.7,
      roughness: 0.5,
      emissive: new THREE.Color(0xff5a1a),
      emissiveIntensity: intensity,
    },
    o,
  );

/** Heavy-equipment yellow paint `#F2B705`. */
export const yellowPaint = (o?: MatOverrides) => std({ color: 0xf2b705, metalness: 0.3, roughness: 0.5 }, o);

/** Hazard black `#22272B`. */
export const darkPaint = (o?: MatOverrides) => std({ color: 0x22272b, metalness: 0.4, roughness: 0.6 }, o);

/** Cheap glass (no transmission pass): translucent, double sided, no depth write. */
export const glass = (o?: MatOverrides) =>
  std(
    {
      color: 0x9fd6ee,
      metalness: 0,
      roughness: 0.05,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
    },
    o,
  );

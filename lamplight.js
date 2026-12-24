import * as THREE from './vendor/three.module.js';
import { onQualityChange, quality } from './quality.js';

// Artificial light. A grid laid over the campus lists the lamps near each cell, so every lit material
// can ask for the few that matter to it: a thousand lamps cost each pixel a dozen lookups at most.
// Moving vehicles add a handful of headlight beams.

const X0 = -1400, Z0 = -1130, CELL = 16, COLS = 184, ROWS = 142, SLOTS = 12, BEAMS = 8;
export const LAMP = { lantern: 1, street: 2, flood: 3, globe: 4, shop: 5 };
const RANGE = [0, 40, 46, 50, 36, 18];

const POWER = [0, 15, 40, 9, 9, 2.6];
const cells = new Float32Array(COLS * SLOTS * ROWS * 4);
const grid = new THREE.DataTexture(cells, COLS * SLOTS, ROWS, THREE.RGBAFormat, THREE.FloatType);
grid.needsUpdate = true;
grid.clone = () => grid; // three copies the built-in uniforms for each material; this one stays shared

/**
 * All that every built-in material needs to know about this frame, sent in one piece: conditions; the ground's
 * light (skylight.js, 2 rows); headlights, where and whither (8 + 8); the shadow maps (shadows.js, 11);
 * how many of the nearest lamps count.
 */
export const frameData = new Float32Array(31 * 4);
/** night, wet, golden hour, snow. */
export const conditions = frameData.subarray(0, 4);
const count = () => { frameData[30 * 4] = { high: SLOTS, medium: 8, low: 6 }[quality.level]; };
count(); onQualityChange(count);
const beamAt = frameData.subarray(3 * 4, 11 * 4), beamTo = frameData.subarray(11 * 4, 19 * 4);

const lamps = [];
let pending = false;
/** list: [x, y, z, kind, strength = 1] for each lamp, at its light source. */
export function addLamps(list) {
  lamps.push(...list);
  if (pending) return;
  pending = true;
  queueMicrotask(fill);
}
function fill() {
  pending = false;
  const near = Array.from({ length: COLS * ROWS }, () => []);
  for (const l of lamps) {
    const reach = RANGE[l[3]] + CELL * 0.71, i0 = Math.floor((l[0] - reach - X0) / CELL), i1 = Math.floor((l[0] + reach - X0) / CELL);
    for (let i = Math.max(0, i0); i <= Math.min(COLS - 1, i1); i++) {
      for (let j = Math.max(0, Math.floor((l[2] - reach - Z0) / CELL)); j <= Math.min(ROWS - 1, Math.floor((l[2] + reach - Z0) / CELL)); j++) {
        const d = Math.hypot(l[0] - X0 - (i + 0.5) * CELL, l[2] - Z0 - (j + 0.5) * CELL);
        if (d < reach) near[j * COLS + i].push([-(POWER[l[3]] * (l[4] ?? 1)) / (Math.max(0, d - CELL * 0.4) ** 2 + 12), l]); // the few that give the most light here
      }
    }
  }
  cells.fill(0);
  near.forEach((list, c) => {
    list.sort((a, b) => a[0] - b[0]).slice(0, SLOTS).forEach(([, l], k) => {
      cells.set([l[0], l[1], l[2], l[3] + Math.min(0.95, (l[4] ?? 1) * 0.5)], (Math.floor(c / COLS) * COLS * SLOTS + (c % COLS) * SLOTS + k) * 4);
    });
  });
  grid.needsUpdate = true;
}

/** vehicles: [x, y, z, yaw, strength] at the front bumper, nearest first. */
export function setBeams(vehicles) {
  beamAt.fill(0);
  vehicles.slice(0, BEAMS).forEach(([x, y, z, yaw, k], i) => {
    beamAt.set([x, y, z, k], i * 4);
    beamTo.set([Math.cos(yaw), -0.05, -Math.sin(yaw), 0], i * 4);
  });
}

const PARS = `
#define UMN_LAMPS
uniform highp sampler2D umnLamps;
uniform vec4 umnFrame[31];
#define umnNow umnFrame[0] // night, wet, golden hour, snow
#define umnBeamAt(i) umnFrame[3 + (i)]
#define umnBeamTo(i) umnFrame[11 + (i)]
/** Light of one lamp at a point: colour and, in dir, where it comes from. */
vec3 umnLamp(vec4 l, vec3 p, out vec3 dir) {
  vec3 v = l.xyz - p;
  float d2 = dot(v, v), d = sqrt(d2), kind = floor(l.w), gain = fract(l.w) * 2.0, R, shape;
  dir = v / max(d, 0.001);
  vec3 c;
  if (kind < 1.5) { // frosted globe under a dark cap
    R = ${RANGE[1]}.0; c = vec3(1.0, 0.68, 0.38) * 15.0; shape = mix(1.0, 0.16, smoothstep(0.05, 0.75, -dir.y));
  } else if (kind < 2.5) { // LED street light, which shines down only
    R = ${RANGE[2]}.0; c = vec3(1.0, 0.76, 0.50) * 40.0; shape = smoothstep(0.03, 0.45, dir.y);
  } else if (kind < 3.5) { // amber floodlight aimed up a wall
    R = ${RANGE[3]}.0; c = vec3(1.0, 0.58, 0.20) * 9.0; shape = smoothstep(0.0, 0.25, -dir.y); d2 += 22.0;
  } else if (kind < 4.5) {
    R = ${RANGE[4]}.0; c = vec3(1.0, 0.84, 0.62) * 9.0; shape = 1.0;
  } else { // window or doorway spilling on to the pavement
    R = ${RANGE[5]}.0; c = vec3(1.0, 0.76, 0.48) * 2.6; shape = 1.0; d2 += 3.5;
  }
  float w = max(1.0 - d2 * d2 / (R * R * R * R), 0.0);
  return c * (gain * shape * w * w / (d2 + 2.5));
}
vec3 umnBeam(int i, vec3 p, out vec3 dir) {
  vec3 v = umnBeamAt(i).xyz - p;
  float d2 = dot(v, v), d = sqrt(d2);
  dir = v / max(d, 0.001);
  vec3 q = -dir; // out from the lamps
  float across = dot(q, normalize(vec3(-umnBeamTo(i).z, 0.0, umnBeamTo(i).x))), ahead = dot(q, umnBeamTo(i).xyz);
  float shape = smoothstep(0.0, 0.5, ahead) * exp(-across * across * 7.0) * (1.0 - 0.9 * smoothstep(0.0, 0.10, q.y));
  float w = max(1.0 - d2 / 2500.0, 0.0);
  return vec3(1.0, 0.93, 0.82) * (umnBeamAt(i).w * 16.0 * shape * w * w / (d2 + 9.0));
}
`;

// A dull surface needs only the sum of the lamps and the way most of it comes from; each lamp has a glint of
// its own on wet or polished ones alone.
const SHINE = `
#ifdef STANDARD
  if (umnGlossy)
#endif
  { // leaves are not of the standard kind, and have their own way with light
    directLight.color = light;
    directLight.direction = normalize((viewMatrix * vec4(umnDir, 0.0)).xyz);
    RE_Direct(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  }
#ifdef STANDARD
  else { light *= max(dot(umnFace, umnDir), 0.0); umnSum += light; umnFrom += umnDir * light.g; }
#endif`;
const LOOP = `
#if defined( RE_Direct )
if (umnNow.x > 0.01) {
  vec3 umnP = umnAt, umnDir, umnFace = (vec4(geometryNormal, 0.0) * viewMatrix).xyz, umnSum = vec3(0.0), umnFrom = vec3(0.0);
  #ifdef STANDARD
  bool umnGlossy = material.roughness < 0.5;
  #ifdef USE_CLEARCOAT
  umnGlossy = umnGlossy || material.clearcoat > 0.0;
  #endif
  #endif
  directLight.visible = true;
  ivec2 umnCell = ivec2(floor((umnP.xz - vec2(${X0}.0, ${Z0}.0)) / ${CELL}.0));
  int umnK = umnCell.x >= 0 && umnCell.y >= 0 && umnCell.x < ${COLS} && umnCell.y < ${ROWS} ? 0 : ${SLOTS};
  // Lamps first, then headlights, in one loop: the shading appears once in the program, which compiles that much sooner.
  for (int n = 0; n < ${SLOTS + BEAMS}; n++, umnK++) {
    vec3 light;
    if (umnK < ${SLOTS}) {
      vec4 l = texelFetch(umnLamps, ivec2(umnCell.x * ${SLOTS} + umnK, umnCell.y), 0);
      if (l.w < 0.5 || float(umnK) >= umnFrame[30].x) { umnK = ${SLOTS - 1}; continue; }
      light = umnLamp(l, umnP, umnDir) * umnNow.x;
    } else {
      if (umnK >= ${SLOTS + BEAMS} || umnBeamAt(umnK - ${SLOTS}).w <= 0.0) break;
      light = umnBeam(umnK - ${SLOTS}, umnP, umnDir) * umnNow.x;
    }
    if (light.r < 0.0004) continue;
    ${SHINE}
  }
  #ifdef STANDARD
  if (umnSum.g > 0.0) {
    reflectedLight.directDiffuse += umnSum * BRDF_Lambert(material.diffuseColor);
    reflectedLight.directSpecular += umnSum * BRDF_GGX(normalize((viewMatrix * vec4(umnFrom, 0.0)).xyz), geometryViewDir, geometryNormal, material);
  }
  #endif
}
#endif
`;

/** Call once, before anything compiles. Returns the shader code to run after the sun. */
export function installLamps(more = '') {
  THREE.ShaderChunk.lights_pars_begin += PARS + more;
  for (const name of ['physical', 'standard', 'lambert', 'phong', 'toon']) {
    const u = THREE.ShaderLib[name]?.uniforms;
    if (u) Object.assign(u, { umnLamps: { value: grid }, umnFrame: { value: frameData } });
  }
  return LOOP;
}

/** Light through shop windows, from the fronts buildings.js made: { position, normal: [x, z], width, kind }. */
export function lightShops(fronts) {
  return fronts.map(({ position: p, normal: [nx, nz], width, kind }) => {
    const [x, y, z] = p.isVector3 ? p.toArray() : p, quiet = /lobby|office|study/.test(kind);
    return [x + nx * 1.1, y + 0.6, z + nz * 1.1, LAMP.shop, Math.min(1.9, (0.6 + width * 0.18) * (quiet ? 0.7 : 1))];
  });
}

/** Lit rooms along the streets and paths: a faint glow on the ground before every long wall. */
export function lightWindows(data, groundAt, shops) {
  const out = [];
  for (const b of data.buildings) {
    if (b.minHeight > 2 || b.height < 5) continue;
    const ring = b.footprint, n = ring.length;
    let area = 0;
    ring.forEach((p, i) => { const q = ring[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; });
    ring.forEach((p, i) => {
      const q = ring[(i + 1) % n], L = Math.hypot(q[0] - p[0], q[1] - p[1]), s = area > 0 ? 1 : -1, m = Math.floor(L / 13);
      if (L < 9) return;
      const ox = ((q[1] - p[1]) / L) * s, oz = (-(q[0] - p[0]) / L) * s;
      for (let k = 0; k < Math.max(1, m); k++) {
        const f = (k + 0.5) / Math.max(1, m), x = p[0] + (q[0] - p[0]) * f + ox * 1.4, z = p[1] + (q[1] - p[1]) * f + oz * 1.4;
        if (Math.abs(Math.sin(x * 12.99 + z * 78.23) * 43758.5) % 1 < 0.4 || shops.some((l) => Math.hypot(l[0] - x, l[2] - z) < 7)) continue; // some rooms are dark
        out.push([x, groundAt(x, z) + 3, z, LAMP.shop, 0.9]);
      }
    });
  }
  return out;
}

/** Light over doorways, except where a shop window already does the job. */
export function lightDoors(data, groundAt, shops) {
  const out = [];
  for (const b of data.buildings) {
    if (b.minHeight > 2) continue;
    const ring = b.footprint, n = ring.length;
    let area = 0;
    ring.forEach((p, i) => { const q = ring[(i + 1) % n]; area += p[0] * q[1] - q[0] * p[1]; });
    const edges = ring.map((p, i) => {
      const q = ring[(i + 1) % n], L = Math.hypot(q[0] - p[0], q[1] - p[1]) || 1, s = area > 0 ? 1 : -1;
      return { p, q, L, ox: ((q[1] - p[1]) / L) * s, oz: (-(q[0] - p[0]) / L) * s };
    });
    const put = (x, z, e, k, off = 1) => out.push([x + e.ox * off, groundAt(x + e.ox * off, z + e.oz * off) + 2.7, z + e.oz * off, LAMP.shop, k]);
    for (const [x, z] of b.entrances ?? []) {
      let best = null, bd = 3;
      for (const e of edges) {
        const t = Math.max(0, Math.min(1, ((x - e.p[0]) * (e.q[0] - e.p[0]) + (z - e.p[1]) * (e.q[1] - e.p[1])) / (e.L * e.L)));
        const d = Math.hypot(e.p[0] + (e.q[0] - e.p[0]) * t - x, e.p[1] + (e.q[1] - e.p[1]) * t - z);
        if (d < bd) { bd = d; best = e; }
      }
      if (best && !shops.some((l) => Math.hypot(l[0] - x, l[2] - z) < 5)) put(x, z, best, 1.2, 1.3);
    }
  }
  return out;
}

/** Globes along the Washington Avenue Bridge (bridges.js), the light inside its walkway, and Northrop's floodlights. */
export function lightLandmarks(bridges, topFloorAt, groundAt) {
  const { a: [ax, az], b: [bx, bz], len } = bridges.wash, ux = (bx - ax) / len, uz = (bz - az) / len, out = [];
  const put = (s, t, up, kind, k) => { const x = ax + ux * s - uz * t, z = az + uz * s + ux * t; out.push([x, topFloorAt(x, z) + up, z, kind, k]); };
  for (let s = 1; s < len - 2; s += 14.7) for (const side of [-1, 1]) put(s, side < 0 ? -10.7 - Math.max(0, s - 315) * 0.045 : 10.75, 4.05, LAMP.globe, 1);
  for (let s = 16; s < len - 4; s += 9.8) put(s, 0, 2.85, LAMP.shop, 1.4);
  for (let i = 0; i < 7; i++) { const x = -246 + i * 6.7, z = -141; out.push([x, groundAt(x, z) + 0.4, z, LAMP.flood, 1]); }
  for (const x of [-255, -196]) out.push([x, groundAt(x, -146) + 0.4, -146, LAMP.flood, 0.7]);
  return out;
}

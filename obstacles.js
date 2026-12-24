import * as THREE from './vendor/three.module.js';
import { sampleRoute } from './actors.js';

// What a walker cannot walk through or be set down in, besides buildings, trees and fences: street
// furniture, statues and parked cars, and, when arriving, the people and traffic there at that moment.

// Radius of each kind of furniture in props.json (where it is not simply round, of its middle)
const ROUND = { lamps: 0.12, signals: 0.14, tables: 0.75, kiosks: 0.6, monuments: 1.1, bollards: 0.12, bins: 0.33, cabinets: 0.4, hydrants: 0.16, mail: 0.32, boxes: 0.3, phones: 0.2, flags: 0.1 };
const CELL = 8, key = (x, z) => Math.floor(x / CELL) * 10007 + Math.floor(z / CELL);

export function createObstacles({ parkedCars, actors, built, data }) {
  const cells = new Map();
  /** A box of half length l along (c, s) and half width w; a disc has l = w = 0 and radius r. */
  const add = (o) => {
    const reach = o.l + o.w + o.r + 0.6;
    for (let i = Math.floor((o.x - reach) / CELL); i <= Math.floor((o.x + reach) / CELL); i++) {
      for (let j = Math.floor((o.z - reach) / CELL); j <= Math.floor((o.z + reach) / CELL); j++) {
        const k = i * 10007 + j;
        if (!cells.has(k)) cells.set(k, []);
        cells.get(k).push(o);
      }
    }
  };
  fetch('./props.json').then((r) => r.json()).then((props) => {
    for (const [kind, r] of Object.entries(ROUND)) for (const [x, z] of props[kind] ?? []) add({ x, z, l: 0, w: 0, r, c: 1, s: 0 });
    for (const [x, z, yaw] of props.benches ?? []) add({ x, z, l: 0.85, w: 0.25, r: 0.05, c: Math.cos(yaw), s: -Math.sin(yaw) });
  }).catch(() => {});

  for (const b of data.buildings) for (const s of b.open?.spaces ?? []) for (const [x, z, r] of s.columns) add({ x, z, l: 0, w: 0, r, c: 1, s: 0 });

  let parked = false;
  /** cars.js draws every parked car near a point; asked once for the whole campus, it tells where they stand. */
  function learnCars() {
    if (parked) return;
    for (const eye of [{ x: -600, z: 0 }, { x: 500, z: 0 }]) {
      parkedCars.update({ mode: 'map', eye, pxPerMetre: 1.21 });
      for (const mesh of parkedCars.group.children) {
        if (!mesh.isInstancedMesh || mesh.renderOrder || !mesh.count) continue;
        mesh.geometry.boundingBox ?? mesh.geometry.computeBoundingBox();
        const { min, max } = mesh.geometry.boundingBox, a = mesh.instanceMatrix.array;
        for (let i = 0; i < mesh.count * 16; i += 16) {
          const x = a[i + 12], z = a[i + 14], n = Math.hypot(a[i], a[i + 2]) || 1;
          if (eye.x > 0 && x < -50) continue; // already met from the other side
          if (eye.x < 0 && x >= -50) continue;
          add({ x, z, l: (max.x - min.x) / 2, w: (max.z - min.z) / 2, r: 0, c: a[i] / n, s: a[i + 2] / n });
          parked = true;
        }
      }
    }
  }

  const look = new THREE.Vector2(), ray = new THREE.Raycaster(), eye = new THREE.Vector3(), to = new THREE.Vector3(), ball = new THREE.Sphere(), then = [0, 0, 0];
  ray.far = 3;
  return {
    solidAt(x, z, r) {
      learnCars();
      return (cells.get(key(x, z)) ?? []).some((o) => {
        const dx = x - o.x, dz = z - o.z, u = Math.max(0, Math.abs(dx * o.c + dz * o.s) - o.l), v = Math.max(0, Math.abs(dz * o.c - dx * o.s) - o.w);
        return Math.hypot(u, v) < o.r + r;
      });
    },
    /** Boxed in by, or up against, something built: porches, columns and signs stand outside the mapped outlines. */
    shutAt(x, y, z, heading) {
      eye.set(x, y + 1.5, z);
      const meshes = [];
      for (const g of built) g.traverseVisible((m) => {
        if (!m.isMesh || m.isInstancedMesh || m.material.transparent) return;
        m.geometry.boundingSphere ?? m.geometry.computeBoundingSphere();
        if (ball.copy(m.geometry.boundingSphere).applyMatrix4(m.matrixWorld).distanceToPoint(eye) < 3) meshes.push(m);
      });
      const gap = (a) => { ray.set(eye, to.set(-Math.sin(a), 0, -Math.cos(a))); return ray.intersectObjects(meshes, false)[0]?.distance ?? 3; };
      if (heading !== undefined && [0, -0.18, 0.18, -0.4, 0.4].some((a) => gap(heading + a) < 2.4)) return true;
      return Array.from({ length: 8 }, (_, i) => gap((i * Math.PI) / 4)).filter((d) => d < 1.5).length > 3;
    },
    busyAt(x, z, heading) {
      if (heading !== undefined) look.set(-Math.sin(heading), -Math.cos(heading));
      const near = (px, pz) => { const dx = px - x, dz = pz - z, d = Math.hypot(dx, dz); return d < 1.4 || (d < 4 && heading !== undefined && dx * look.x + dz * look.y > d * 0.55); };
      for (const p of actors.people) {
        const d = Math.hypot(p.pos[0] - x, p.pos[2] - z);
        if (d > 12) continue;
        if (near(p.pos[0], p.pos[2])) return true;
        if (p.still || !p.sh) continue;
        const ox = p.pos[0] - sampleRoute(p.sh, p.dist, then)[0], oz = p.pos[2] - then[2]; // and where the next steps take them
        for (let s = 1; s < 5; s++) { sampleRoute(p.sh, p.dist + p.dir * p.speed * s, then); if (near(then[0] + ox, then[2] + oz)) return true; }
      }
      return actors.fleet.some((v) => v.pose?.some(({ p }) => Math.hypot(p[0] - x, p[2] - z) < (v.K.pieces?.length > 1 ? 7.5 : 4.5)));
    }
  };
}

import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { groundOffsetAt } from './streets.js';
import { PAINTS, clearMaterial, loadVehicles, solidMaterial } from './vehicles.js';

// Parked cars, standing in some of the mapped stalls and along streets with kerbside parking.

const CHUNK = 60;
const REACH = [10, 34]; // metres (walking) within which the first and second level of detail are used

export function createParkedCars(streets) {
  const group = new THREE.Group(), unseen = new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false }), solid = solidMaterial(false), clear = clearMaterial(false);
  const rand = (x, z, k) => Math.abs(Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453) % 1;
  const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
  const chunks = new Map(), styles = [];

  const place = (cars) => {
    const names = Object.keys(cars), m4 = new THREE.Matrix4();
    const park = (x, z, a, share) => {
      if (rand(x, z, 1) > share) return;
      let pick = rand(x, z, 2), style = 0;
      while (style < names.length - 1 && (pick -= cars[names[style]].share) > 0) style++;
      const nudge = rand(x, z, 3) < 0.25 && share < 0.5 ? Math.PI : 0;
      a += nudge + (rand(x, z, 4) - 0.5) * 0.05;
      const s = cars[names[style]], c = Math.cos(a), k = Math.sin(a), l = s.axles[0], w = s.W * 0.42;
      const h = (u, v) => { const px = x + c * u - k * v, pz = z + k * u + c * v; return groundAt(px, pz) + groundOffsetAt(px, pz); };
      const f = [h(l, -w), h(l, w), h(-l, w), h(-l, -w)];
      X.set(c * 2 * l, (f[0] + f[1] - f[2] - f[3]) / 2, k * 2 * l).normalize();
      Z.set(-k * 2 * w, (f[1] + f[2] - f[0] - f[3]) / 2, c * 2 * w).normalize();
      Y.crossVectors(Z, X).normalize();
      Z.crossVectors(X, Y);
      const key = `${Math.floor(x / CHUNK)}_${Math.floor(z / CHUNK)}`;
      if (!chunks.has(key)) chunks.set(key, { x: (Math.floor(x / CHUNK) + 0.5) * CHUNK, z: (Math.floor(z / CHUNK) + 0.5) * CHUNK, cars: [] });
      const paint = s.blind ? PAINTS[0] : PAINTS[Math.floor(rand(x, z, 5) * PAINTS.length)];
      chunks.get(key).cars.push({ x, z, style, paint, m: m4.makeBasis(X, Y, Z).setPosition(x, (f[0] + f[1] + f[2] + f[3]) / 4, z).toArray() });
      styles[style] = (styles[style] ?? 0) + 1;
    };
    streets.parked.forEach(([x, z, a]) => park(x, z, a, 0.36));
    (streets.curbside ?? []).forEach(([x, z, a]) => park(x, z, a, 0.8));

    names.forEach((name, i) => {
      styles[i] = cars[name].lods.map((lod, level) => ['solid', 'clear'].filter((k) => lod[k]).map((k) => {
        const room = Math.min(styles[i] ?? 1, [24, 220, 4000][level]);
        const mesh = new THREE.InstancedMesh(lod[k], k === 'solid' ? solid : clear, room);
        mesh.setColorAt(0, PAINTS[0]);
        mesh.room = room;
        mesh.count = 0;
        mesh.frustumCulled = false;
        mesh.castShadow = k === 'solid' && level > 0;
        mesh.receiveShadow = true;
        mesh.renderOrder = k === 'clear' ? 3 : 0;
        group.add(mesh);
        return mesh;
      }));
      // The nearest cars throw the shadow of the second level of detail, a fraction of the triangles.
      const shade = new THREE.InstancedMesh(cars[name].lods[1].solid, unseen, 24);
      Object.assign(shade, { room: 24, count: 0, frustumCulled: false, castShadow: true });
      shade.instanceColor = styles[i][0][0].instanceColor;
      group.add(shade);
      styles[i][0].push(shade);
    });
  };
  let ready = false;
  loadVehicles().then((cars) => { place(cars); ready = true; });

  const last = new THREE.Vector3(1e9, 0, 0);
  let lastMode = '', lastScale = 0;
  function update({ mode, eye, pxPerMetre }) {
    const walking = mode === 'walk';
    group.visible = walking || pxPerMetre > 1.2;
    if (!ready || !group.visible) return false;
    if (mode === lastMode && Math.hypot(eye.x - last.x, eye.z - last.z) < (walking ? 1.5 : 20) && Math.abs(pxPerMetre / lastScale - 1) < 0.15) return false;
    last.copy(eye); lastMode = mode; lastScale = pxPerMetre;
    const reach = walking ? REACH : [0, pxPerMetre > 7 ? 1400 / pxPerMetre : 0], far = walking ? 600 : 1500 / pxPerMetre + 100;
    for (const levels of styles) for (const pair of levels) for (const mesh of pair) mesh.count = 0;
    for (const chunk of chunks.values()) {
      if (Math.hypot(chunk.x - eye.x, chunk.z - eye.z) > far + CHUNK) continue;
      for (const car of chunk.cars) {
        const d = Math.hypot(car.x - eye.x, car.z - eye.z);
        if (walking && d < 2.4) continue; // nobody stands inside a car
        let level = d < reach[0] ? 0 : d < reach[1] ? 1 : 2;
        while (level < 2 && styles[car.style][level][0].count >= styles[car.style][level][0].room) level++;
        for (const mesh of styles[car.style][level]) {
          const n = mesh.count;
          if (n >= mesh.room) continue;
          mesh.instanceMatrix.array.set(car.m, n * 16);
          car.paint.toArray(mesh.instanceColor.array, n * 3);
          mesh.count = n + 1;
        }
      }
    }
    for (const levels of styles) for (const pair of levels) for (const mesh of pair) { mesh.visible = mesh.count > 0; mesh.instanceMatrix.needsUpdate = mesh.instanceColor.needsUpdate = true; }
    return true;
  }
  return { group, update };
}

import * as THREE from './vendor/three.module.js';
import { groundAt } from './terrain.js';
import { groundOffsetAt } from './streets.js';
import { quality } from './quality.js';
import { PAINTS, clearMaterial, loadVehicles, solidMaterial } from './vehicles.js';

// Parked cars, standing in some of the mapped stalls and along streets with kerbside parking.

const CHUNK = 60;
const anywhere = new THREE.Sphere(new THREE.Vector3(), 1e5);
/** An instanced mesh that throws shadows and is not seen itself. shown(camera): how many of it a shadow map gets. */
export function castOnly(mesh, shown) {
  let count = 0;
  const hold = (n) => { count = mesh.count; mesh.count = n; }, free = () => { mesh.count = count; };
  mesh.onBeforeRender = () => hold(0);
  mesh.onBeforeShadow = (r, o, c, sun) => hold(shown(sun));
  mesh.onAfterRender = mesh.onAfterShadow = free;
}
/** One whose last instances only throw shadows: count says how many there are, userData.seen how many are shown. */
export function castMore(mesh) {
  let count = 0;
  mesh.onBeforeRender = () => { count = mesh.count; mesh.count = mesh.userData.seen; };
  mesh.onAfterRender = () => { mesh.count = count; };
}
/** Metres (walking) up to which each level of detail is used; the last goes on to FAR. quality.detail draws them in. */
export const CAR_LEVELS = [6, 26, 70, 160];
const ROOM = [10, 60, 220, 700, 4000], FAR = 600;
/** On the map: the same, by how large a metre is on screen. */
export const mapLevel = (pxPerMetre) => (pxPerMetre > 7 ? 1 : pxPerMetre > 4 ? 2 : pxPerMetre > 1.8 ? 3 : 4);

export function createParkedCars(streets) {
  const group = new THREE.Group(), solid = solidMaterial(false), clear = clearMaterial(false);
  const rand = (x, z, k) => Math.abs(Math.sin(x * 12.9898 + z * 78.233 + k * 37.719) * 43758.5453) % 1;
  const X = new THREE.Vector3(), Y = new THREE.Vector3(), Z = new THREE.Vector3();
  const chunks = new Map(), styles = [], drawn = [], casting = []; // styles: how many cars of each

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
      const { lods } = cars[name], count = styles[i] ?? 1;
      const make = (g, mat, room, more) => {
        const mesh = new THREE.InstancedMesh(g, mat, room);
        Object.assign(mesh, { room, count: 0, visible: false, frustumCulled: false, boundingSphere: anywhere, ...more });
        group.add(mesh);
        return mesh;
      };
      drawn[i] = lods.map((lod, level) => {
        const room = Math.min(count, ROOM[level]), pair = [make(lod.solid, solid, room, { receiveShadow: true })];
        if (lod.clear) pair.push(make(lod.clear, clear, room, { receiveShadow: true, renderOrder: 3 }));
        for (const mesh of pair) { mesh.setColorAt(0, PAINTS[0]); mesh.instanceMatrix = pair[0].instanceMatrix; mesh.instanceColor = pair[0].instanceColor; }
        return pair;
      });
      // Shadows: the few cars around the walker are listed anew as he moves; all others stand still in the wide shadow
      // maps, whatever the camera sees, so those need not be drawn again for them.
      const near = make(lods[2].solid, solid, Math.min(count, 60), { castShadow: true, renderOrder: 1 });
      castOnly(near, (sun) => (sun.right < 40 ? near.count : 0));
      const all = [3, 4].map((level) => {
        const mesh = make(lods[level].solid, solid, count, { castShadow: true, renderOrder: 1 });
        let n = 0;
        for (const chunk of chunks.values()) for (const car of chunk.cars) if (car.style === i) mesh.instanceMatrix.array.set(car.m, n++ * 16);
        mesh.count = n;
        castOnly(mesh, (sun) => (sun.right < 40 ? 0 : n));
        return mesh;
      });
      for (const mesh of [near, ...all]) mesh.instanceColor = drawn[i][0][0].instanceColor; // the same material as what is seen, or it would need a program of its own
      casting[i] = { near, all };
    });
  };
  let ready = false, fresh = false;
  const loaded = loadVehicles().then((cars) => { place(cars); ready = fresh = true; });

  const last = new THREE.Vector3(1e9, 0, 0), ahead = new THREE.Vector3(), look = new THREE.Vector3(), frustum = new THREE.Frustum(), view = new THREE.Matrix4(), ball = new THREE.Sphere();
  let lastMode = '', lastScale = 0, lastDetail = 0;
  /** True when shadows that stand still have changed. */
  function update({ mode, eye, pxPerMetre, camera }) {
    const walking = mode === 'walk';
    group.visible = walking || pxPerMetre > 1.2;
    if (!ready || !group.visible) return false;
    camera?.getWorldDirection(look);
    const still = mode === lastMode && Math.hypot(eye.x - last.x, eye.z - last.z) < (walking ? 1.5 : 20) && Math.abs(pxPerMetre / lastScale - 1) < 0.1 && lastDetail === quality.detail;
    if (still && camera && look.dot(ahead) > 0.9968) return false;
    last.copy(eye); lastMode = mode; lastScale = pxPerMetre; lastDetail = quality.detail; ahead.copy(look);
    if (!camera) lastMode = '';
    const reach = CAR_LEVELS.map((d) => d * (d < 10 ? 1 : quality.detail)), far = walking ? FAR * quality.reach : 1500 / pxPerMetre + 100, single = mapLevel(pxPerMetre), slack = walking ? 3 : 24 + 120 / pxPerMetre;
    if (camera) { camera.updateMatrixWorld(); frustum.setFromProjectionMatrix(view.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)); }
    const seen = (x, y, z, r) => { if (!camera) return true; ball.center.set(x, y, z); ball.radius = r; return frustum.intersectsSphere(ball); };
    for (const levels of drawn) for (const pair of levels) pair[0].count = 0;
    for (const { near } of casting) near.count = 0;
    for (const chunk of chunks.values()) {
      const away = Math.hypot(chunk.x - eye.x, chunk.z - eye.z), close = walking && away < CHUNK + 50;
      if (away > far + CHUNK || (!close && !seen(chunk.x, chunk.cars[0].m[13], chunk.z, CHUNK + slack + away * 0.1))) continue;
      for (const car of chunk.cars) {
        const d = Math.hypot(car.x - eye.x, car.z - eye.z);
        if (walking && d < 2.4) continue; // nobody stands inside a car
        if (close && d < 50) {
          const { near } = casting[car.style], n = near.count;
          if (n < near.room) { near.instanceMatrix.array.set(car.m, n * 16); near.count = n + 1; }
        }
        if (walking && !seen(car.x, car.m[13] + 0.8, car.z, 4 + d * 0.1)) continue;
        const levels = drawn[car.style];
        let level = walking ? 0 : single;
        if (walking) while (level < 4 && d >= reach[level]) level++;
        while (level < 4 && levels[level][0].count >= levels[level][0].room) level++;
        const mesh = levels[level][0], n = mesh.count;
        if (n >= mesh.room) continue;
        mesh.instanceMatrix.array.set(car.m, n * 16);
        car.paint.toArray(mesh.instanceColor.array, n * 3);
        mesh.count = n + 1;
      }
    }
    const sent = (a, n) => { a.clearUpdateRanges(); a.addUpdateRange(0, n * a.itemSize); a.needsUpdate = true; };
    for (const levels of drawn) for (const pair of levels) {
      const n = pair[0].count;
      for (const mesh of pair) { mesh.count = n; mesh.visible = n > 0; }
      if (n) { sent(pair[0].instanceMatrix, n); sent(pair[0].instanceColor, n); }
    }
    for (const { near, all } of casting) {
      near.visible = near.count > 0;
      if (near.visible) sent(near.instanceMatrix, near.count);
      all[0].visible = !walking && single < 4; all[1].visible = walking || single === 4;
    }
    const first = fresh;
    fresh = false;
    return first;
  }
  return { group, update, ready: loaded };
}

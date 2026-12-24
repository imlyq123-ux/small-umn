import * as THREE from './vendor/three.module.js';
import { addDeck, buildingBase, decksAt, floorAt, groundAt, terrainGrid, topFloorAt } from './terrain.js';
import { groundOffsetAt } from './streets.js';

// Street view: a person dropped on the map, looking around at eye level.

const EYE = 1.68;
const STEP_UP = 0.95; // the most a walker climbs, or drops, within one stride
const STEP_DOWN = 1.2;
const HEADROOM = 1.95;

/** What a foot lands on at or below height y; carriageways lie a kerb lower than the land. */
const footing = (x, z, y) => {
  const h = floorAt(x, z, y);
  return h - groundAt(x, z) < 0.01 ? h + groundOffsetAt(x, z) : h;
};

/** Where a downward ray first meets the earth or the top of a deck, or null. */
export function rayToGround(origin, dir, reach = 400) {
  if (dir.y > -0.001) return null;
  const at = (t) => [origin.x + dir.x * t, origin.y + dir.y * t, origin.z + dir.z * t];
  let t = origin.y > 75 ? (75 - origin.y) / dir.y : 0; // nothing walkable is higher
  let above = Infinity;
  for (const end = t + reach; t < end;) {
    const [x, y, z] = at(t), floor = groundAt(x, z);
    const deck = decksAt(x, z).reduce((a, d) => (y <= d.y && above > d.y ? Math.max(a, d.y) : a), -Infinity);
    const level = Math.max(deck, y <= floor ? floor : -Infinity);
    if (level > -Infinity) {
      t += (level - y) / dir.y; // slide back along the ray to the surface
      const p = at(t);
      return { x: p[0], y: deck > floor ? deck : groundAt(p[0], p[2]), z: p[2], t };
    }
    above = y;
    t += Math.min(4, Math.max(0.25, (y - floor) * 0.5));
  }
  return null;
}

// --------------------------------------------------------------------------- railings, fences and walls

/**
 * Makes outdoor stairs walkable. Call once the decks exist and before anything is routed or fenced.
 * bridges: the contents of bridges.json.
 */
export function addStairs(bridges) {
  for (const st of bridges.stairs) {
    const at = [0];
    for (let i = 1; i < st.p.length; i++) at.push(at[i - 1] + Math.hypot(st.p[i][0] - st.p[i - 1][0], st.p[i][1] - st.p[i - 1][1]));
    for (let i = 1; i < st.p.length; i++) {
      const [ax, az] = st.p[i - 1], [bx, bz] = st.p[i], L = at[i] - at[i - 1];
      if (L < 0.05) continue;
      const ux = (bx - ax) / L, uz = (bz - az) / L, w = st.w / 2, e = 0.35; // reach a little past both ends
      const corner = (s, t) => [ax + ux * s - uz * t, az + uz * s + ux * t];
      addDeck({
        name: 'stairs', use: 'stairs', rings: [[corner(-e, -w), corner(L + e, -w), corner(L + e, w), corner(-e, w)]],
        heightAt: (x, z) => {
          const s = at[i - 1] + (x - ax) * ux + (z - az) * uz, f = Math.max(0, Math.min(1, s / at.at(-1)));
          return Math.max(groundAt(x, z), st.y[0] + (st.y[1] - st.y[0]) * f);
        }
      });
    }
  }
}

/** Thin lines a walker cannot cross, each only at its own height: { a, b, low, top } with [at a, at b]. */
function barriers(bridges) {
  const out = [];
  const add = (a, b, low, top) => { if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 0.01) out.push({ a, b, low, top }); };
  for (const w of bridges.walls) {
    for (let i = 1; i < w.p.length; i++) {
      const ends = [w.p[i - 1], w.p[i]];
      add(ends[0], ends[1], ends.map((p) => Math.min(p[2], p[3]) - 0.5), ends.map((p) => Math.max(p[2], p[3], w.look === 'retaining' ? -Infinity : groundAt(p[0], p[1])) + Math.max(w.h, 0.8)));
    }
  }
  // Deck edges over a drop, by the same rule that puts railings there in bridges.js.
  for (const d of bridges.decks) {
    const drop = d.use === 'road' ? 1.2 : 0.75, h = (x, z) => decksAt(x, z).find((q) => q.deck.name === d.name && q.deck.kind === d.kind)?.y;
    for (const ring of d.rings) {
      let area = 0;
      ring.forEach((p, i) => { const q = ring[(i + 1) % ring.length]; area += p[0] * q[1] - q[0] * p[1]; });
      const sign = area > 0 ? 1 : -1;
      ring.forEach((p, i) => {
        const q = ring[(i + 1) % ring.length], L = Math.hypot(q[0] - p[0], q[1] - p[1]), n = Math.max(1, Math.round(L / 0.6));
        const ox = ((q[1] - p[1]) / L) * sign, oz = (-(q[0] - p[0]) / L) * sign;
        for (let k = 0; k < n; k++) {
          const at = (f, o) => [p[0] + (q[0] - p[0]) * f + ox * o, p[1] + (q[1] - p[1]) * f + oz * o];
          const y = h(...at((k + 0.5) / n, -0.3)), [mx, mz] = at((k + 0.5) / n, 1.1);
          // Steep stairs have dropped too far to be recognised a metre out, so look close to the edge as well.
          const onward = [1.1, 0.4].some((o) => decksAt(...at((k + 0.5) / n, o)).some((e) => Math.abs(e.y - y) < 0.75));
          if (y === undefined || Math.abs(groundAt(mx, mz) - y) < drop || onward) continue;
          add(at(k / n, -0.15), at((k + 1) / n, -0.15), [y - 0.4, y - 0.4], [y + 1.1, y + 1.1]);
        }
      });
    }
  }
  // The covered walkway on the Washington Avenue Bridge: walls with a doorway every fourteenth bay, posts along the middle.
  const { a: [ax, az], b: [bx, bz], len } = bridges.wash, ux = (bx - ax) / len, uz = (bz - az) / len, [from, to, bays] = bridges.wash.roof, bay = (to - from) / bays;
  const P = (s, t) => [ax + ux * s - uz * t, az + uz * s + ux * t], y = (p) => topFloorAt(...p);
  for (let i = 0; i < bays; i++) {
    const s = from + i * bay, e = s + bay;
    const line = (p, q) => add(p, q, [y(p) - 0.4, y(q) - 0.4], [y(p) + 3.2, y(q) + 3.2]);
    if (i % 14 !== 6) for (const t of [-4.9, 4.9]) line(P(s, t), P(e, t));
    if (i && i % 2 === 0) line(P(s, -0.15), P(s, 0.15));
  }
  for (const st of bridges.stairs) { // handrails
    if (!st.rail || Math.abs(st.y[1] - st.y[0]) < 0.45) continue;
    const L = st.p.slice(1).map((p, i) => Math.hypot(p[0] - st.p[i][0], p[1] - st.p[i][1])), all = L.reduce((p, q) => p + q, 0);
    let from = 0;
    L.forEach((l, i) => {
      const [p, q] = [st.p[i], st.p[i + 1]], nx = -(q[1] - p[1]) / l, nz = (q[0] - p[0]) / l;
      const rise = [from, from + l].map((s) => st.y[0] + ((st.y[1] - st.y[0]) * s) / all);
      for (const t of st.w > 5.5 ? [-1, 0, 1] : [-1, 1]) {
        const o = t * (st.w / 2 + 0.05);
        add([p[0] + nx * o, p[1] + nz * o], [q[0] + nx * o, q[1] + nz * o], rise.map((v) => v - 0.3), rise.map((v) => v + 1));
      }
      from += l;
    });
  }
  return out;
}

const SHOULDER = 0.28; // how close a walker gets to a railing
function createFences(bridges) {
  const CELL = 6, cells = new Map(), key = (i, j) => i * 100003 + j;
  for (const o of barriers(bridges)) {
    const [x0, x1] = [Math.min(o.a[0], o.b[0]), Math.max(o.a[0], o.b[0])], [z0, z1] = [Math.min(o.a[1], o.b[1]), Math.max(o.a[1], o.b[1])];
    for (let i = Math.floor((x0 - 1) / CELL); i <= Math.floor((x1 + 1) / CELL); i++) {
      for (let j = Math.floor((z0 - 1) / CELL); j <= Math.floor((z1 + 1) / CELL); j++) {
        if (!cells.has(key(i, j))) cells.set(key(i, j), []);
        cells.get(key(i, j)).push(o);
      }
    }
  }
  /** Is a railing or wall within r of someone standing at (x, z, y)? */
  const beside = (x, z, y, r) => (cells.get(key(Math.floor(x / CELL), Math.floor(z / CELL))) ?? []).some(({ a, b, low, top }) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], f = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz)));
    return Math.hypot(a[0] + dx * f - x, a[1] + dz * f - z) < r && y + 0.35 <= top[0] + (top[1] - top[0]) * f && y + 1.7 >= low[0] + (low[1] - low[0]) * f;
  });
  /** Would going from (x, z) to (nx, nz) with the feet at y cross, or press further into, a barrier? */
  const crosses = (x, z, nx, nz, y) => (cells.get(key(Math.floor(nx / CELL), Math.floor(nz / CELL))) ?? []).some(({ a, b, low, top }) => {
    const dx = b[0] - a[0], dz = b[1] - a[1], L2 = dx * dx + dz * dz;
    const near = (px, pz) => { const f = Math.max(0, Math.min(1, ((px - a[0]) * dx + (pz - a[1]) * dz) / L2)); return [f, Math.hypot(a[0] + dx * f - px, a[1] + dz * f - pz)]; };
    const [f, d] = near(nx, nz);
    if (y + 0.35 > top[0] + (top[1] - top[0]) * f || y + 1.7 < low[0] + (low[1] - low[0]) * f) return false;
    const side = (px, pz) => dx * (pz - a[1]) - dz * (px - a[0]), s0 = side(x, z), s1 = side(nx, nz);
    if (s0 * s1 < 0) { // crosses the line; within its ends?
      const t = s0 / (s0 - s1), g = ((x + (nx - x) * t - a[0]) * dx + (z + (nz - z) * t - a[1]) * dz) / L2;
      if (g > -0.02 && g < 1.02) return true;
    }
    return d < SHOULDER && d < near(x, z)[1] - 1e-4;
  });
  return { beside, crosses };
}

/** host: canvas, data, bridges, pickMeshes, trunkAt(x, z, r), solidAt(x, z, r) → furniture or a car, busyAt(x, z, heading) → people or traffic there now, shutAt(x, y, z, heading) → boxed in, onBuilding(b), onStart(), onStop(position). */
export function createWalk(host) {
  const { data, canvas: el } = host;
  const camera = new THREE.PerspectiveCamera(68, window.innerWidth / window.innerHeight, 0.12, 6000);
  const pos = new THREE.Vector3(); // the feet
  let yaw = 0, pitch = 0, active = false, glide = null, bob = 0, eyeY = 0;
  const keys = new Set();

  // --- What is in the way --------------------------------------------------------------------
  const boxed = (rings) => {
    let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
    for (const [x, z] of rings[0]) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); z0 = Math.min(z0, z); z1 = Math.max(z1, z); }
    return { rings, x0, x1, z0, z1 };
  };
  const water = data.water.map((w) => boxed([w.polygon]));
  const solids = data.buildings.map((b) => {
    const base = buildingBase(b.id);
    // Walls run down to wherever the ground is, unless the building hangs in the air.
    return { ...boxed([b.footprint, ...(b.holes ?? [])]), building: b, base: b.minHeight ? base + b.minHeight : -Infinity, top: base + b.height, open: b.open?.spaces.filter((s) => !s.raised).map((s) => ({ ring: s.ring, top: base + s.height })) };
  });
  const inRing = (x, z, ring) => {
    let hit = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, zi] = ring[i], [xj, zj] = ring[j];
      if ((zi > z) !== (zj > z) && x < ((xj - xi) * (z - zi)) / (zj - zi) + xi) hit = !hit;
    }
    return hit;
  };
  const inside = (o, x, z) => x >= o.x0 && x <= o.x1 && z >= o.z0 && z <= o.z1 && inRing(x, z, o.rings[0]) &&
    !o.rings.slice(1).some((r) => inRing(x, z, r));
  /** The building a person standing at height y would be inside, if any. */
  const BLOCK = 32, blocks = new Map(), blockOf = (x, z) => Math.floor(x / BLOCK) * 10007 + Math.floor(z / BLOCK);
  for (const o of solids) for (let i = Math.floor(o.x0 / BLOCK); i <= Math.floor(o.x1 / BLOCK); i++) for (let j = Math.floor(o.z0 / BLOCK); j <= Math.floor(o.z1 / BLOCK); j++) {
    const k = i * 10007 + j;
    if (blocks.has(k)) blocks.get(k).push(o); else blocks.set(k, [o]);
  }
  const buildingAt = (x, z, y) => blocks.get(blockOf(x, z))?.find((o) => o.base < y + HEADROOM && o.top > y + 0.5 && inside(o, x, z) && !o.open?.some((s) => y + 1.7 < s.top && inRing(x, z, s.ring)));

  const { beside, crosses: fenced } = createFences(host.bridges);
  const land = terrainGrid(), EDGE = 6;
  const east = land.x0 + (land.cols - 1) * land.step - EDGE, south = land.z0 + (land.rows - 1) * land.step - EDGE;
  const blocked = (x, z, y) => {
    if (x < land.x0 + EDGE || x > east || z < land.z0 + EDGE || z > south) return true;
    for (const [dx, dz] of [[0, 0], [0.4, 0], [-0.4, 0], [0, 0.4], [0, -0.4]]) if (buildingAt(x + dx, z + dz, y)) return true;
    return y - groundAt(x, z) < 0.3 && water.some((o) => inside(o, x, z));
  };
  /** Height after stepping from (x, z, y) by (dx, dz), or null when something is in the way. */
  const stride = (x, z, y, dx, dz) => {
    const L = Math.hypot(dx, dz), nx = x + dx, nz = z + dz, next = footing(nx, nz, y);
    if (blocked(nx, nz, next) || (next - groundAt(nx, nz) < 0.3 && host.trunkAt(nx, nz, 0.25) && !host.trunkAt(x, z, 0.25))) return null;
    if (fenced(x, z, nx, nz, y)) return null;
    if (next - groundAt(nx, nz) < 0.3 && host.solidAt(nx, nz, 0.25) && !host.solidAt(x, z, 0.25)) return null;
    // Look most of a metre ahead, so a retaining wall counts even where the survey grid smears it.
    const ahead = floorAt(x + (dx / L) * 0.9, z + (dz / L) * 0.9, y + 0.4); // reach up steep stairs
    if (ahead - y > STEP_UP || y - ahead > STEP_DOWN) return null;
    return roofed(decksAt(nx, nz), next) ? null : next;
  };
  /** Every height at (x, z) with room to stand: not squeezed under a deck or buried inside a raised terrace. */
  const levels = (x, z) => {
    const decks = decksAt(x, z);
    return [footing(x, z, -Infinity), ...decks.map((d) => d.y)].filter((h) => !blocked(x, z, h) && !roofed(decks, h)).sort((p, q) => p - q);
  };
  const roofed = (decks, h) => decks.some((d) => d.y > h + 0.6 && (d.y < h + HEADROOM || d.deck.kind === 'terrace'));
  const RING = Array.from({ length: 8 }, (_, i) => [Math.cos((i * Math.PI) / 4) * 1.6, Math.sin((i * Math.PI) / 4) * 1.6]);
  /** Nearest place to stand, on the level closest to y, or on the lowest dry one; clear of cars, furniture and people, and not face to face with a wall if it can be helped. */
  const nearestFree = (x, z, y, heading) => {
    let tries = 70; // the last test is slow
    const wall = (px, pz, h) => RING.some(([dx, dz]) => buildingAt(px + dx, pz + dz, h));
    const faced = (px, pz, h) => heading !== undefined && buildingAt(px - Math.sin(heading) * 3.2, pz - Math.cos(heading) * 3.2, h + 1);
    const clear = (px, pz, h) => (y === undefined || Math.abs(h - y) < 2.5) && !beside(px, pz, h, 0.5) && (h - groundAt(px, pz) > 0.3 || (!host.solidAt(px, pz, 0.45) && !host.trunkAt(px, pz, 0.3)));
    return findFree(x, z, y, 20, (px, pz, h) => clear(px, pz, h) && !wall(px, pz, h) && !faced(px, pz, h) && !host.busyAt(px, pz, heading) && tries-- > 0 && !host.shutAt(px, h, pz, heading)) ??
      findFree(x, z, y, 14, (px, pz, h) => clear(px, pz, h) && !wall(px, pz, h)) ?? findFree(x, z, y, 60, clear) ?? findFree(x, z, y, 90, () => true);
  };
  const findFree = (x, z, y, reach, open) => {
    for (let r = 0; r < reach; r += 1.5) {
      const steps = Math.max(1, Math.round(r * 2));
      for (let i = 0; i < steps; i++) {
        const a = (i / steps) * Math.PI * 2, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r;
        const free = levels(px, pz).filter((h) => open(px, pz, h));
        if (free.length) return [px, y === undefined ? free[0] : free.reduce((p, h) => (Math.abs(h - y) < Math.abs(p - y) ? h : p)), pz];
      }
    }
    return null;
  };

  // --- Heads-up display ------------------------------------------------------------------------
  const hud = document.getElementById('walk-hud');
  const place = document.getElementById('walk-place');
  let labelAt = 0;
  function describe(now) {
    if (now - labelAt < 400) return;
    labelAt = now;
    let best = null, street = null, bd = 90, sd = 16;
    for (const o of solids) {
      if (!o.building.name) continue;
      const d = Math.hypot(Math.max(o.x0 - pos.x, 0, pos.x - o.x1), Math.max(o.z0 - pos.z, 0, pos.z - o.z1));
      if (d < bd) { bd = d; best = o.building.name; }
    }
    for (const r of data.roads) {
      if (!r.name) continue;
      for (let i = 0; i < r.points.length - 1; i++) {
        const [ax, az] = r.points[i], [bx, bz] = r.points[i + 1], dx = bx - ax, dz = bz - az;
        const t = Math.max(0, Math.min(1, ((pos.x - ax) * dx + (pos.z - az) * dz) / (dx * dx + dz * dz || 1)));
        const d = Math.hypot(ax + dx * t - pos.x, az + dz * t - pos.z);
        if (d < sd) { sd = d; street = r.name; }
      }
    }
    place.textContent = [street, best && `near ${best}`].filter(Boolean).join(', ') || 'University of Minnesota';
  }

  // --- Input -------------------------------------------------------------------------------------
  const ray = new THREE.Raycaster();
  let drag = null;
  const listen = (target, type, fn, opts) => target.addEventListener(type, (e) => { if (active) fn(e); }, { capture: true, ...opts });
  const own = (e) => { e.stopImmediatePropagation(); };
  listen(el, 'pointerdown', (e) => {
    own(e);
    drag = { x: e.clientX, y: e.clientY, moved: 0 };
    el.setPointerCapture?.(e.pointerId);
  });
  listen(el, 'pointermove', (e) => {
    own(e);
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = e.clientY - drag.y, k = (camera.fov / 68) * 0.0042;
    drag.x = e.clientX; drag.y = e.clientY; drag.moved += Math.abs(dx) + Math.abs(dy);
    yaw -= dx * k;
    pitch = Math.max(-1.35, Math.min(1.35, pitch + dy * k));
  });
  listen(el, 'pointerup', (e) => {
    own(e);
    const click = drag && drag.moved < 6;
    drag = null;
    if (click) stepTo(e);
  });
  listen(el, 'pointercancel', () => { drag = null; });
  listen(el, 'wheel', (e) => {
    own(e); e.preventDefault();
    camera.fov = Math.max(24, Math.min(80, camera.fov + e.deltaY * 0.03));
    camera.updateProjectionMatrix();
  }, { passive: false });

  /** Click the ground to walk there, or a building to read about it. */
  function stepTo(e) {
    ray.setFromCamera({ x: (e.clientX / window.innerWidth) * 2 - 1, y: 1 - (e.clientY / window.innerHeight) * 2 }, camera);
    const [hit] = ray.intersectObjects(host.pickMeshes, false);
    const spot = rayToGround(ray.ray.origin, ray.ray.direction, 160);
    if (hit && hit.distance < (spot?.t ?? Infinity)) host.onBuilding(hit.object.userData.building);
    else if (spot) glide = { x: spot.x, z: spot.z };
  }

  const MOVE = { w: 'f', arrowup: 'f', s: 'b', arrowdown: 'b', a: 'l', d: 'r', arrowleft: 'tl', arrowright: 'tr', q: 'tl', e: 'tr', shift: 'run' };
  window.addEventListener('keydown', (e) => {
    if (!active || /^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '') && document.activeElement.type !== 'range') return;
    const k = e.key.toLowerCase();
    if (k === 'escape') { e.stopImmediatePropagation(); stop(); } else if (MOVE[k]) {
      e.stopImmediatePropagation();
      if (k.startsWith('arrow')) e.preventDefault();
      keys.add(MOVE[k]);
    }
  }, true);
  window.addEventListener('keyup', (e) => { const m = MOVE[e.key.toLowerCase()]; if (m) keys.delete(m); });
  window.addEventListener('blur', () => keys.clear());
  hud.querySelectorAll('[data-move]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => { keys.add(b.dataset.move); b.setPointerCapture?.(e.pointerId); });
    for (const t of ['pointerup', 'pointercancel']) b.addEventListener(t, () => keys.delete(b.dataset.move));
  });
  document.getElementById('walk-exit').addEventListener('click', () => stop());

  // --- Lifecycle ------------------------------------------------------------------------------------
  /** Look along the most open direction, usually down the street. */
  function bestView() {
    let best = 0, score = -1;
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2;
      let d = 2;
      for (; d < 110; d += 4) {
        const x = pos.x - Math.sin(a) * d, z = pos.z - Math.cos(a) * d;
        if (buildingAt(x, z, pos.y) || groundAt(x, z) > pos.y + EYE) break;
      }
      const s = d >= 110 ? 60 : d; // prefer something to look at over an empty horizon
      if (s > score) { score = s; best = a; }
    }
    return best;
  }

  /** level: the height to stand at where there are several, such as a bridge and the street below it. */
  function start(x, z, heading, level) {
    const p = nearestFree(x, z, level, heading);
    if (!p) return false;
    pos.set(...p);
    eyeY = pos.y + EYE;
    yaw = heading ?? bestView();
    pitch = 0.03;
    glide = null;
    keys.clear();
    if (!active) {
      active = true;
      hud.hidden = false;
      document.body.classList.add('walking');
      el.style.cursor = 'grab';
      host.onStart();
    }
    camera.fov = 68;
    resize();
    return true;
  }

  function stop() {
    if (!active) return;
    active = false;
    hud.hidden = true;
    document.body.classList.remove('walking');
    keys.clear();
    host.onStop(pos);
  }

  function resize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
  }

  function update(dt, now) {
    if (keys.has('tl')) yaw += dt * 1.6;
    if (keys.has('tr')) yaw -= dt * 1.6;
    const f = (keys.has('f') ? 1 : 0) - (keys.has('b') ? 1 : 0), r = (keys.has('r') ? 1 : 0) - (keys.has('l') ? 1 : 0);
    let dx = 0, dz = 0, speed = keys.has('run') ? 13 : 4.6;
    if (f || r) {
      glide = null;
      const L = Math.hypot(f, r);
      dx = (-Math.sin(yaw) * f + Math.cos(yaw) * r) / L;
      dz = (-Math.cos(yaw) * f - Math.sin(yaw) * r) / L;
    } else if (glide) {
      const gx = glide.x - pos.x, gz = glide.z - pos.z, d = Math.hypot(gx, gz);
      if (d < 0.4) glide = null;
      else { dx = gx / d; dz = gz / d; speed = Math.min(26, 5 + d * 1.3); }
    }
    const moving = dx || dz;
    if (moving) {
      const ox = pos.x, oz = pos.z;
      const n = Math.max(1, Math.ceil((speed * dt) / 0.3)), sx = (dx * speed * dt) / n, sz = (dz * speed * dt) / n;
      for (let i = 0; i < n; i++) { // each axis on its own, to slide along walls
        let y = sx ? stride(pos.x, pos.z, pos.y, sx, 0) : null;
        if (y !== null) { pos.x += sx; pos.y = y; }
        y = sz ? stride(pos.x, pos.z, pos.y, 0, sz) : null;
        if (y !== null) { pos.z += sz; pos.y = y; }
      }
      if (glide && Math.hypot(pos.x - ox, pos.z - oz) < speed * dt * 0.2) glide = null;
      bob += dt * (speed > 8 ? 11 : 8);
    }
    eyeY += (pos.y + EYE - eyeY) * Math.min(1, dt * 10);
    camera.position.set(pos.x, eyeY + (moving ? Math.sin(bob) * 0.02 : 0), pos.z);
    camera.rotation.set(pitch, yaw, 0, 'YXZ');
    describe(now);
  }

  return {
    camera, start, stop, update, resize, position: pos,
    probe: { stride, levels, why(x, z, y, dx, dz) { // for route checks in the debug build
      const nx = x + dx, nz = z + dz, next = footing(nx, nz, y), low = next - groundAt(nx, nz) < 0.3;
      return blocked(nx, nz, next) ? (buildingAt(nx, nz, next)?.building.name ?? 'building') : low && host.trunkAt(nx, nz, 0.25) ? 'tree' : fenced(x, z, nx, nz, y) ? 'railing' : low && host.solidAt(nx, nz, 0.25) ? 'thing' : 'height';
    } },
    get active() { return active; },
    get yaw() { return yaw; },
    set pitch(v) { pitch = v; },
    set yaw(v) { yaw = v; },
    zoom(k) { camera.fov = Math.max(24, Math.min(80, camera.fov * k)); camera.updateProjectionMatrix(); }
  };
}

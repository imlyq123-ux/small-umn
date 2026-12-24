import * as THREE from './vendor/three.module.js';

// A graphics card builds a shader when it is first drawn with, and the picture stands still meanwhile: a
// hundred of them made the first view stall for many seconds. Here every shader is compiled while other work
// goes on, and then drawn with once, one at a time: those the first view needs behind the loading curtain,
// the others between frames while nobody is dragging the map.

const ranks = new WeakMap(), homes = new WeakMap();
/**
 * Order of drawing for solid things: nearest and cheapest to shade first, the land after all that stands on it,
 * so that most of it is already covered. Three would go by the age of the material.
 */
export const byRank = (a, b) => a.groupOrder - b.groupOrder || a.renderOrder - b.renderOrder || (ranks.get(a.material) ?? 5) - (ranks.get(b.material) ?? 5) || a.material.id - b.material.id || a.z - b.z || a.id - b.id;

/** target(): what the scene is drawn into; blank(): lights and nothing else to stand in for the scene's children. */
export function createWarmup(scene, renderer, target, blank) {
  const eyes = new THREE.PerspectiveCamera(), seen = new Set(), drawn = new Set();
  let queue = []; // [mesh, program]

  /** One mesh for every shader needed below o, hidden ones included. rank: see byRank. */
  function prepare(o, rank) {
    if (rank) homes.set(o, rank);
    else { let p = o; while (p && !homes.has(p)) p = p.parent; rank = homes.get(p) ?? 5; } // joined later: like the module it belongs to
    const fresh = [];
    o.traverse((m) => {
      if (!m.material) return;
      const list = Array.isArray(m.material) ? m.material : [m.material];
      for (const x of list) if (!ranks.has(x)) {
        ranks.set(x, x.depthWrite ? rank : 20);
        if (rank === 1) x.defines = { ...x.defines, UMN_MOVES: '' }; // see gather in atmosphere.js
      }
      for (const x of list) if (x.transparent && x.side === THREE.DoubleSide) x.forceSinglePass = true; // three would draw these twice, preparing the material anew each time
      const key = `${list.map((x) => x.id)} ${m.isInstancedMesh ? (m.instanceColor ? 2 : 1) : 0} ${Object.keys(m.geometry.attributes)}`;
      if (!seen.has(key)) { seen.add(key); fresh.push(m); }
    });
    const before = renderer.getRenderTarget();
    renderer.setRenderTarget(target());
    for (const m of fresh) {
      renderer.compile({ traverse: (f) => f(m), traverseVisible() {} }, eyes, scene);
      for (const x of [].concat(m.material)) queue.push([m, renderer.properties.get(x).currentProgram]);
    }
    renderer.setRenderTarget(before);
  }

  /** Draws one mesh and nothing else, wherever it is. */
  function touch([mesh, program]) {
    if (!program || drawn.has(program) || !mesh.parent) return false;
    drawn.add(program);
    const { visible, frustumCulled, count, onBeforeRender } = mesh, mask = mesh.layers.mask, { children } = scene, kids = mesh.children, range = mesh.geometry.drawRange.count;
    Object.assign(mesh, { visible: true, frustumCulled: false, children: [], onBeforeRender() {} });
    mesh.layers.mask = 1;
    mesh.geometry.drawRange.count = Math.min(range, 3);
    if (mesh.isInstancedMesh) mesh.count = 1;
    scene.children = [...blank(), mesh];
    renderer.setRenderTarget(target());
    renderer.render(scene, eyes);
    renderer.setRenderTarget(null);
    scene.children = children;
    Object.assign(mesh, { visible, frustumCulled, children: kids, onBeforeRender });
    if (mesh.isInstancedMesh) mesh.count = count;
    mesh.layers.mask = mask;
    mesh.geometry.drawRange.count = range;
    return true;
  }
  const shown = (m) => { for (let o = m; o; o = o.parent) if (!o.visible) return false; return !m.isInstancedMesh || m.count > 0; };
  const pause = (ms = 0) => new Promise((ok) => { setTimeout(ok, ms); });

  let busy = 0, moved = 0;
  for (const type of ['pointermove', 'pointerdown', 'wheel', 'keydown']) window.addEventListener(type, () => { moved = performance.now(); }, { capture: true, passive: true });
  return {
    prepare,
    /** Called between building steps: the card's driver works through what is ready while the next part is built. */
    pump() {
      const ready = queue.filter(([m, p]) => p && p.isReady() && shown(m));
      queue = queue.filter((q) => !ready.includes(q));
      for (const [, p] of ready) p.getUniforms(); // these wait for the card, so all of them come before the first draw
      for (const q of ready) touch(q);
    },
    /** Everything on show right now; told(0..1) hears how far along it is. */
    async visible(told) {
      const first = queue.filter(([m]) => shown(m)), gl = renderer.getContext(), pixel = new Uint8Array(4);
      queue = queue.filter((q) => !first.includes(q));
      let at = 0, last = performance.now();
      for (const q of first) {
        for (let tries = 0; q[1] && !q[1].isReady() && tries < 500; tries++) { told((at / first.length)); await pause(20); }
        at++;
        if (!touch(q)) continue;
        gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel); // wait for the card, so that the bar tells the truth
        told(at / first.length);
        if (performance.now() - last > 40) { await pause(); last = performance.now(); }
      }
    },
    /** Once a frame: one more of the others, when nobody would notice. */
    rest(now) {
      if (!queue.length || now - moved < 600 || now < busy) return;
      const i = queue.findIndex(([, p]) => !p || p.isReady());
      if (i < 0) return;
      const [q] = queue.splice(i, 1), t0 = performance.now();
      if (touch(q)) busy = now + 120 + (performance.now() - t0) * 3;
    },
    /** Something that joins the running scene stays out of sight until its shaders are ready, instead of stopping the picture. */
    introduce(o, then) {
      const from = queue.length;
      prepare(o);
      const waiting = queue.slice(from).map((q) => q[1]).filter((p) => p && !p.isReady());
      if (!waiting.length) return;
      const hidden = [];
      o.traverse((m) => { if (m.material) { hidden.push([m, m.layers.mask]); m.layers.mask = 0; } });
      const look = () => {
        if (!waiting.every((p) => p.isReady())) { setTimeout(look, 30); return; }
        for (const [m, mask] of hidden) m.layers.mask = mask;
        then();
      };
      setTimeout(look, 30);
    },
    get left() { return queue.length; }
  };
}

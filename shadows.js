import * as THREE from './vendor/three.module.js';
import { frameData } from './lamplight.js';
import { quality, onQualityChange } from './quality.js';

// Shade from the sun in three nested maps: around the walker, the block, and the campus. Only what moves
// is drawn again each frame. The near map keeps a copy with the fixed scenery alone, renewed a few times a
// second for the wind in the leaves, and people and traffic are drawn over it. The wide maps are drawn a
// slice at a time into a second map, which takes over when it is complete.

export const NEAR_HALF = 23, BLOCK_HALF = 95, FAR_HALF = 950, SHADOW_DEPTH = 1700;

/** Map sizes; frames between redraws of the near scenery and of moving things, near and in the block map. */
const LEVELS = {
  high: { size: [2048, 2048, 4096], still: 3, moving: 1, block: 4, slice: 260e3, slip: 1.5 },
  medium: { size: [1536, 1024, 2048], still: 6, moving: 2, block: 6, slice: 120e3, slip: 2.5 },
  low: { size: [1024, 1024, 1024], still: 0, moving: 3, block: 0, slice: 80e3, slip: 3.5 }
};
const level = () => LEVELS[quality.level] ?? LEVELS.high;

/** For each map three rows that turn a place into map coordinates, then how far to step off a surface. */
const sunAt = frameData.subarray(19 * 4, 30 * 4);
// What materials hold on to; the finished map of the moment is put behind each.
const stand = (compare) => { const t = compare ? new THREE.DepthTexture(1, 1) : new THREE.Texture(); t.clone = () => t; return t; };
const shown = [stand(true), stand(true), stand(true)], raw = stand(false);
export const shadowUniforms = { umnSunMap0: { value: shown[0] }, umnSunMap1: { value: shown[1] }, umnSunMap2: { value: shown[2] }, umnSunDepth: { value: raw } };

const f1 = (v) => v.toFixed(1);
export const SHADOW_PARS = `
uniform highp sampler2DShadow umnSunMap0, umnSunMap1, umnSunMap2;
uniform highp sampler2D umnSunDepth; // the near map again, to measure how far off a caster is
#define umnSunAt(i) umnFrame[19 + (i)]
#define SUN_BOX(map, c, size) { /* 3x3 texels with soft edges: four of the card's own comparisons, each over 2x2 */ \\
  float n = size; vec2 f = fract(c.xy * n + 0.5), uv = (floor(c.xy * n + 0.5) - 0.5) / n; \\
  vec2 a = 2.0 - f, b = 1.0 + f, p = (-1.0 + 1.0 / a) / n, q = (1.0 + f / b) / n; \\
  s = (a.x * a.y * texture(map, vec3(uv + p, c.z)) + b.x * a.y * texture(map, vec3(uv + vec2(q.x, p.y), c.z)) \\
     + a.x * b.y * texture(map, vec3(uv + vec2(p.x, q.y), c.z)) + b.x * b.y * texture(map, vec3(uv + q, c.z))) / 9.0; }
vec3 umnSunCoord(int i, vec3 p, vec3 n) {
  vec4 at = vec4(p + n * umnSunAt(9)[i], 1.0);
  return vec3(dot(umnSunAt(i * 3), at), dot(umnSunAt(i * 3 + 1), at), dot(umnSunAt(i * 3 + 2), at));
}
float umnSunEdge(vec3 c) { vec2 e = abs(c.xy - 0.5); return c.z > 1.0 ? 0.0 : 1.0 - smoothstep(0.42, 0.49, max(e.x, e.y)); }
float umnSunSoft(vec3 c) { // penumbra widens with distance from what casts it
  float size = umnSunAt(10).x, s = 1.0, gap = 0.0, hits = 0.0, blend = 0.0, blurred = 0.0;
  if (umnSunAt(10).w > 0.0) {
    float turn = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
    float texel = ${f1(NEAR_HALF * 2)} / size;
    for (int i = 0; i < 8; i++) {
      float a = float(i) * 2.39996 + turn, r = sqrt((float(i) + 0.5) / 8.0) * 0.22 / ${f1(NEAR_HALF * 2)};
      float d = unpackRGBAToDepth(texture2D(umnSunDepth, c.xy + vec2(cos(a), sin(a)) * r));
      if (d < c.z) { gap += c.z - d; hits += 1.0; }
    }
    // Close to its caster a shadow is as sharp as the map: filtered evenly, so that thin rails do not break into dots.
    float radius = hits < 0.5 ? 0.0 : clamp(gap / hits * ${f1(SHADOW_DEPTH)} * 0.011, 0.0, 0.4), wide = smoothstep(2.2, 4.5, radius / texel);
    if (wide > 0.0) {
      float soft = 0.0;
      for (int i = 0; i < 12; i++) {
        float a = float(i) * 2.39996 + turn, r = sqrt((float(i) + 0.5) / 12.0) * radius / ${f1(NEAR_HALF * 2)};
        soft += texture(umnSunMap0, vec3(c.xy + vec2(cos(a), sin(a)) * r, c.z));
      }
      soft /= 12.0;
      if (wide >= 1.0) return soft;
      blend = wide; blurred = soft;
    }
  }
  SUN_BOX(umnSunMap0, c, size)
  return mix(s, blurred, blend);
}
/** p, n: place and surface direction in the world. */
float umnSunShadow(vec3 p, vec3 n) {
  vec3 c0 = umnSunCoord(0, p, n);
  float w0 = umnSunEdge(c0), lit = 1.0, s = 1.0;
  if (w0 < 1.0) {
    vec3 c1 = umnSunCoord(1, p, n);
    float w1 = umnSunEdge(c1);
    if (w1 < 1.0) {
      vec3 c2 = umnSunCoord(2, p, n);
      float w2 = umnSunEdge(c2);
      if (w2 > 0.0) { SUN_BOX(umnSunMap2, c2, umnSunAt(10).z) lit = mix(1.0, s, w2); }
    }
    if (w1 > 0.0) { SUN_BOX(umnSunMap1, c1, umnSunAt(10).y) lit = mix(lit, s, w1); }
  }
  if (w0 > 0.0) lit = mix(lit, umnSunSoft(c0), w0);
  return lit;
}`;

/** One sheet of shadow: its depth, compared by the card itself, and the same in colour where a shader wants the number. */
function sheet(size, near) {
  const t = new THREE.WebGLRenderTarget(size, size, { format: near ? THREE.RGBAFormat : THREE.RedFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
  t.depthTexture = new THREE.DepthTexture(size, size, THREE.UnsignedIntType, undefined, undefined, undefined, THREE.LinearFilter, THREE.LinearFilter);
  t.depthTexture.compareFunction = THREE.LessEqualCompare;
  return t;
}

/** roots(): { still: [objects], moving: [objects] }. */
export function createShadows(scene, renderer, roots) {
  const pen = new THREE.DirectionalLight(); // never shines: carries the camera that draws a map
  pen.castShadow = true; pen.shadow.autoUpdate = false;
  const lightDir = new THREE.Vector3(0, 1, 0), right = new THREE.Vector3(1, 0, 0), upward = new THREE.Vector3(0, 0, 1);
  const draw = renderer.shadowMap.render, wipe = renderer.clear, root = Object.assign(new THREE.Object3D(), { matrixAutoUpdate: false });
  const ball = new THREE.Sphere(), box = { x: 0, y: 0, half: 0 }, v = new THREE.Vector3();
  let maps = [], base = null, jobs = [], mode = '', fresh = true, count = 0, drew = 0;

  function allocate() {
    for (const m of maps) for (const t of [m.front, m.back, m.live]) { t?.depthTexture.dispose(); t?.dispose(); }
    base?.depthTexture.dispose(); base?.dispose();
    const { size } = level();
    maps = size.map((n, i) => ({ i, size: n, front: sheet(n, i === 0), back: null, live: null, at: new THREE.Vector3(Infinity, 0, 0), half: 0 }));
    base = sheet(size[0], true);
    const before = renderer.getRenderTarget();
    for (const m of maps) { renderer.setRenderTarget(m.front); renderer.clear(); hang(m.i, m.front); } // empty sheets, so that every material has something to read
    renderer.setRenderTarget(before);
    jobs = []; fresh = true;
    sunAt.set([...size, quality.effects >= 1 ? 1 : 0], 40);
  }
  onQualityChange(allocate);

  /** Aims the pen at a square around a point, in whole texels so edges do not crawl. */
  function aim(m, centre, half) {
    const texel = (half * 2) / m.size, c = pen.shadow.camera, a = Math.round(centre.dot(right) / texel) * texel, b = Math.round(centre.dot(upward) / texel) * texel;
    const at = new THREE.Vector3().addScaledVector(right, a).addScaledVector(upward, b).addScaledVector(lightDir, centre.dot(lightDir));
    return { m, half, texel, centre: centre.clone(), at, from: at.clone().addScaledVector(lightDir, SHADOW_DEPTH * 0.65), a, b, dir: lightDir.clone(), right: right.clone(), upward: upward.clone(), camera: c };
  }
  function point(job) {
    pen.target.position.copy(job.at); pen.position.copy(job.from);
    pen.target.updateMatrixWorld(); pen.updateMatrixWorld();
    const c = job.camera;
    c.left = c.bottom = -job.half; c.right = c.top = job.half; c.near = 0; c.far = SHADOW_DEPTH;
    c.updateProjectionMatrix();
  }
  function hang(i, target) {
    const { properties } = renderer;
    properties.get(shown[i]).__webglTexture = properties.get(target.depthTexture).__webglTexture;
    if (!i) properties.get(raw).__webglTexture = properties.get(target.texture).__webglTexture;
  }
  /** From now on the materials see this map as the job drew it. */
  function show(job, target) {
    const { m, half, texel, from } = job, k = 1 / (2 * half), o = m.i * 12;
    const bias = -(0.02 + texel * 0.6) / SHADOW_DEPTH;
    const put = (row, d, scale, shift) => sunAt.set([d.x * scale, d.y * scale, d.z * scale, -from.dot(d) * scale + shift], o + row * 4);
    put(0, job.right, k, 0.5); put(1, job.upward, k, 0.5); put(2, job.dir, -1 / SHADOW_DEPTH, bias);
    sunAt[36 + m.i] = 0.012 + texel * 1.1;
    hang(m.i, target);
  }

  /** Everything under these roots that throws a shadow into the job's square and is not lost between its texels. */
  function casters(list, job, least) {
    const out = [], cx = job.a, cy = job.b, { half } = job;
    const look = (o) => {
      if (!o.visible) return;
      if (o.isMesh && o.castShadow) {
        if (o.isInstancedMesh && !o.count) return;
        const g = o.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        let ok = g.boundingSphere.radius > least;
        if (ok && o.frustumCulled) {
          if (o.boundingSphere !== undefined) { if (!o.boundingSphere) o.computeBoundingSphere(); ball.copy(o.boundingSphere); } else ball.copy(g.boundingSphere);
          ball.applyMatrix4(o.matrixWorld);
          ok = Math.abs(ball.center.dot(job.right) - cx) < half + ball.radius && Math.abs(ball.center.dot(job.upward) - cy) < half + ball.radius;
        }
        if (ok) out.push(o);
        return;
      }
      for (const c of o.children) look(c);
    };
    for (const o of list) look(o);
    return out;
  }
  const weight = (o) => { const g = o.geometry, n = g.drawRange.count < Infinity ? g.drawRange.count : (g.index ?? g.attributes.position).count; return (n / 3) * (o.isInstancedMesh ? o.count : Math.min(g.instanceCount ?? 1, 1e6)) + 1500; };

  /** Draws these meshes into a map; over: what is there already stays, or is first copied from another map. */
  function stamp(camera, job, target, list, over) {
    point(job);
    root.children = list;
    pen.shadow.map = target; pen.shadow.mapSize.set(target.width, target.height); pen.shadow.needsUpdate = true;
    renderer.clear = over === true ? () => {} : over ? () => copy(over, target) : wipe;
    draw.call(renderer.shadowMap, [pen], root, camera);
    renderer.clear = wipe;
    drew += list.length;
  }
  function copy(from, to) {
    const gl = renderer.getContext(), at = (t) => renderer.properties.get(t).__webglFramebuffer, n = from.width;
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, at(from));
    gl.blitFramebuffer(0, 0, n, n, 0, 0, n, n, gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT, gl.NEAREST);
    renderer.state.bindFramebuffer(gl.READ_FRAMEBUFFER, null);
  }

  /** Starts redrawing a wide map; whole: at once, because the old one is of no use here. */
  function begin(i, centre, half, whole) {
    const m = maps[i], same = jobs.find((j) => j.m === m);
    if (same && !whole) { m.again = true; return; } // finish that one first, or a moving sun would never get a shadow
    jobs = jobs.filter((j) => j !== same);
    const job = aim(m, centre, half), { still, moving } = roots();
    job.list = casters(mode === 'walk' ? still : [...still, ...moving], job, i === 2 ? job.texel * 1.3 : job.texel);
    job.next = 0; job.whole = whole;
    m.at.copy(centre); m.half = half; m.again = false;
    m.back ??= sheet(m.size, false);
    jobs.push(job);
  }
  function work(camera) {
    let left = level().slice;
    while (jobs.length && (left > 0 || jobs[0].whole)) {
      const job = jobs[0], from = job.next;
      while (job.next < job.list.length && (left > 0 || job.whole)) left -= weight(job.list[job.next++]);
      stamp(camera, job, job.m.back, job.list.slice(from, job.next), from > 0);
      if (job.next < job.list.length) break;
      [job.m.front, job.m.back] = [job.m.back, job.m.front];
      job.m.shown = job;
      show(job, job.m.front);
      jobs.shift();
    }
  }

  let plan = null, near = null, stillAt = 0;
  renderer.shadowMap.render = function (lights, s, camera) {
    if (s !== scene || !plan) return;
    drew = 0; count++;
    const now = level(), { walk, eye, ahead } = plan;
    if (walk) {
      const [m0, m1, m2] = maps, spot = v.copy(eye).addScaledVector(ahead, NEAR_HALF * 0.55), lost = fresh || m1.at.distanceTo(eye) > BLOCK_HALF * 0.5;
      const { still, moving } = roots();
      // Near: the scenery now and then, what moves on top of it.
      const shift = fresh || !near || m0.at.distanceTo(spot) > now.slip;
      const redraw = shift || (now.still && count - stillAt >= now.still);
      if (redraw) {
        if (shift) near = aim(m0, spot, NEAR_HALF);
        stillAt = count;
        stamp(camera, near, base, casters(still, near, near.texel), false);
        m0.at.copy(near.centre);
      }
      if (redraw || count % now.moving === 0) {
        stamp(camera, near, m0.front, casters(moving, near, near.texel), base);
        show(near, m0.front);
      }
      if (now.block && m1.shown && count % now.block === 1) { // people and traffic further off, now and then
        const list = casters(moving, m1.shown, m1.shown.texel);
        m1.live ??= sheet(m1.size, false);
        stamp(camera, m1.shown, m1.live, list, m1.front);
        show(m1.shown, m1.live);
      }
      if (fresh || plan.stale || m1.at.distanceTo(eye) > 16 || m1.again) begin(1, eye, BLOCK_HALF, lost);
      if (fresh || plan.stale || m2.at.distanceTo(eye) > 160 || m2.again || m2.half !== FAR_HALF) begin(2, eye, FAR_HALF, lost && (fresh || m2.at.distanceTo(eye) > FAR_HALF * 0.5 || m2.half !== FAR_HALF));
    } else if (fresh || plan.stale || plan.half !== maps[2].half || maps[2].again || (plan.half < 1500 && maps[2].at.distanceTo(eye) > plan.half * 0.22)) {
      // The sheet fits what is on screen, with a margin so that panning does not redraw it each frame.
      const lost = fresh || plan.half !== maps[2].half || maps[2].at.distanceTo(eye) > plan.half * 0.5;
      begin(2, plan.half < 1500 ? eye : v.set(0, 0, 0), plan.half, lost);
    }
    work(camera);
    fresh = plan.stale = false;
  };

  allocate();
  return {
    /** The sun, or the moon, stands elsewhere. */
    set(dir) {
      lightDir.copy(dir);
      right.set(0, 1, 0).cross(dir).normalize(); upward.crossVectors(dir, right);
      near = null;
      if (plan) plan.stale = true;
    },
    changed() { if (plan) plan.stale = true; },
    update(view) {
      const walk = view.mode === 'walk';
      if (mode !== view.mode) {
        mode = view.mode; fresh = true;
        if (!walk) for (const i of [0, 1]) sunAt.fill(0, i * 12, i * 12 + 12), sunAt[i * 12 + 11] = 2; // beyond the end of every map: unused
      }
      plan ??= { stale: true, eye: new THREE.Vector3(), ahead: new THREE.Vector3() };
      plan.walk = walk; plan.eye.copy(view.eye);
      if (walk) view.camera.getWorldDirection(plan.ahead).setY(0).normalize();
      else {
        const seen = (Math.max(window.innerWidth, window.innerHeight * 1.8) / view.pxPerMetre) * 0.62;
        plan.half = Math.min(1500, 60 * Math.pow(1.5, Math.ceil(Math.log(seen / 60) / Math.log(1.5))) * 1.35);
      }
    },
    get drew() { return drew; }
  };
}

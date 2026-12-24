import * as THREE from './vendor/three.module.js';
import { conditions } from './lamplight.js';
import { quality } from './quality.js';
import { decksAt, floorAt } from './terrain.js';

// Rain and snow that fall through the scene: a box of drops that travels with the walker, hidden by
// whatever stands in front of them and lit by the same evening as everything else.

const SHARED = `
uniform float uTime, uClear, uPixels; uniform vec3 uEye, uBox, uLight; uniform vec4 umnNow;
/** Where this drop is now, wrapped into the box around the eye. */
vec3 place(vec3 seed, vec3 fall) { vec3 p = seed * uBox + fall * uTime; return uEye + mod(p - uEye + uBox * 0.5, uBox) - uBox * 0.5; }`;

// Drawn over the finished picture, drops have to look up for themselves what stands before them, and take on
// the picture's tone; in the scene (uOver 0) the card and the last pass see to that.
const HIDE = `
uniform highp sampler2D uDepth; uniform vec2 uOver;
bool hidden() { return uOver.x > 0.0 && gl_FragCoord.z > texture2D(uDepth, gl_FragCoord.xy / uOver).r; }
`;
const TONED = `
#include <tonemapping_fragment>
#include <colorspace_fragment>
`;

function rain(uniforms) {
  const N = 7000, g = new THREE.InstancedBufferGeometry(), seed = new Float32Array(N * 4);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  g.setAttribute('position', new THREE.Float32BufferAttribute([-1, 0, 0, 1, 0, 0, 1, 1, 0, -1, 1, 0], 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.setAttribute('seed', new THREE.InstancedBufferAttribute(seed, 4));
  g.instanceCount = N;
  return new THREE.Mesh(g, new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uBox: { value: new THREE.Vector3(34, 16, 34) } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
    vertexShader: `attribute vec4 seed; varying float vA; varying vec2 vQ; ${SHARED}
      void main() {
        vec3 fall = vec3(0.9, -8.5 - 1.8 * seed.w, 0.5);
        vec3 p = place(seed.xyz, vec3(0.9, -9.4, 0.5));
        vec3 along = normalize(fall), to = p - cameraPosition;
        float d = length(to), size = max(0.0014, d * 0.95 / uPixels); // never thinner than about a pixel
        vec3 side = normalize(cross(along, to));
        p += side * position.x * size * 0.55 - along * position.y * (0.16 + 0.16 * seed.w);
        vA = (0.0014 / size) * 0.75 + 0.09; vA *= smoothstep(0.35, 1.4, d) * smoothstep(17.0, 9.0, d) * step(uClear, d) * (0.5 + 0.8 * seed.w);
        vQ = position.xy; gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
      }`,
    fragmentShader: `varying float vA; varying vec2 vQ; uniform vec3 uLight; ${HIDE}
      void main() { if (hidden()) discard; gl_FragColor = vec4(uLight * 1.25, vA * max(1.0 - vQ.x * vQ.x, 0.0) * smoothstep(0.0, 0.3, vQ.y) * smoothstep(1.0, 0.6, vQ.y)); ${TONED} }`
  }));
}

function snow(uniforms) {
  const N = 15000, g = new THREE.BufferGeometry(), seed = new Float32Array(N * 3), kind = new Float32Array(N * 2);
  for (let i = 0; i < seed.length; i++) seed[i] = Math.random();
  for (let i = 0; i < N; i++) { kind[i * 2] = Math.random() ** 2.2; kind[i * 2 + 1] = Math.random(); }
  g.setAttribute('position', new THREE.BufferAttribute(seed, 3));
  g.setAttribute('kind', new THREE.BufferAttribute(kind, 2));
  return new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms: { ...uniforms, uBox: { value: new THREE.Vector3(38, 18, 38) } }, transparent: true, depthWrite: false,
    vertexShader: `attribute vec2 kind; varying float vA, vSoft, vTurn; ${SHARED}
      void main() {
        vec3 p = place(position, vec3(0.55, -1.15, 0.3));
        float w = uTime * (0.7 + kind.y) + kind.y * 40.0;
        p += vec3(sin(w), 0.35 * sin(w * 1.7), cos(w * 0.8)) * (0.12 + 0.2 * kind.y);
        vec4 q = viewMatrix * vec4(p, 1.0);
        float d = length(q.xyz), flake = 0.008 + 0.015 * kind.x; // radius of a clump, in metres
        // The eye is set for the distance: close flakes go out of focus and smear.
        float blur = 0.011 * clamp(2.2 / d - 0.35, 0.0, 1.1), r = flake + blur * d * 0.4;
        float px = r * 2.0 * uPixels / d, shown = max(px, 2.0);
        vSoft = clamp(blur * d * 0.4 / flake, 0.12, 1.0); vTurn = kind.y * 6.28;
        vA = min(1.0, (flake * flake) / (r * r) * 1.8) * min(1.0, (px * px) / (shown * shown)) * smoothstep(0.9, 2.0, d) * smoothstep(19.0, 11.0, d) * step(uClear, d);
        gl_PointSize = shown; gl_Position = projectionMatrix * q;
      }`,
    fragmentShader: `varying float vA, vSoft, vTurn; uniform vec3 uLight; ${HIDE}
      void main() {
        if (hidden()) discard;
        vec2 e = gl_PointCoord * 2.0 - 1.0; float a = atan(e.y, e.x) + vTurn, r = length(e) * (1.0 + 0.16 * sin(a * 3.0) * (1.0 - vSoft) + 0.08 * sin(a * 7.0 + 1.0) * (1.0 - vSoft));
        gl_FragColor = vec4(uLight * 2.1, 0.95 * vA * smoothstep(1.0, 0.65 - 0.65 * vSoft, r));
        ${TONED}
      }`
  }));
}

/** Little crowns where drops land. */
function splashes(uniforms) {
  const N = 420, g = new THREE.BufferGeometry(), at = new THREE.BufferAttribute(new Float32Array(N * 3), 3), born = new THREE.BufferAttribute(new Float32Array(N), 1);
  g.setAttribute('position', at); g.setAttribute('born', born);
  const mesh = new THREE.Points(g, new THREE.ShaderMaterial({
    uniforms, transparent: true, depthWrite: false,
    vertexShader: `attribute float born; varying float vT; uniform float uTime, uPixels;
      void main() { vT = (uTime - born) / 0.22; vec4 q = viewMatrix * vec4(position + vec3(0.0, 0.03, 0.0), 1.0); gl_PointSize = vT > 1.0 ? 0.0 : clamp(0.06 * uPixels / -q.z, 1.0, 60.0) * (0.45 + 0.55 * vT); gl_Position = projectionMatrix * q; }`,
    fragmentShader: `varying float vT; uniform vec3 uLight; ${HIDE}
      void main() { if (hidden()) discard; vec2 e = gl_PointCoord * 2.0 - 1.0; float up = -e.y; float arc = exp(-pow((length(vec2(e.x, up + 0.5)) - 0.75) * 7.0, 2.0)) * step(-0.5, up);
        float base = exp(-dot(e * vec2(1.4, 5.0) + vec2(0.0, -2.4), e * vec2(1.4, 5.0) + vec2(0.0, -2.4)));
        gl_FragColor = vec4(uLight * 1.25, (arc * 0.13 + base * 0.3) * (1.0 - vT)); ${TONED} }`
  }));
  let next = 0, owed = 0;
  mesh.fall = (view, time) => {
    owed = Math.min(60, owed + view.dt * 1500);
    const e = view.eye;
    for (; owed >= 1; owed--) {
      const a = view.heading + (Math.random() - 0.5) * 1.7, r = 1.2 + 15 * Math.random() ** 1.3, x = e.x + Math.sin(a) * r, z = e.z + Math.cos(a) * r;
      at.setXYZ(next, x, floorAt(x, z, e.y), z); born.setX(next, time);
      next = (next + 1) % N;
    }
    at.needsUpdate = born.needsUpdate = true;
  };
  return mesh;
}

export function createWeather() {
  const uniforms = { uTime: { value: 0 }, uClear: { value: 0 }, uPixels: { value: 700 }, uEye: { value: new THREE.Vector3() }, uLight: { value: new THREE.Color(0.5, 0.5, 0.5) }, umnNow: { value: conditions }, uDepth: { value: null }, uOver: { value: new THREE.Vector2() } };
  const group = new THREE.Group(), parts = { rain: [rain(uniforms), splashes(uniforms)], snow: [snow(uniforms)] };
  for (const m of [...parts.rain, ...parts.snow]) { m.frustumCulled = false; m.visible = false; m.renderOrder = 40; group.add(m); }
  let kind = 'clear';
  const ahead = new THREE.Vector3();
  return {
    group, light: uniforms.uLight.value,
    set(name) { kind = name; },
    /** Draws what falls on to the finished picture. */
    over(renderer, depth, camera) {
      if (!group.children.some((m) => m.visible)) return;
      uniforms.uDepth.value = depth; renderer.getDrawingBufferSize(uniforms.uOver.value);
      renderer.setRenderTarget(null); renderer.autoClear = false;
      renderer.render(group, camera);
      renderer.autoClear = true;
      uniforms.uDepth.value = null; uniforms.uOver.value.set(0, 0);
    },
    update(view) {
      const walk = view.mode === 'walk';
      for (const [name, list] of Object.entries(parts)) for (const m of list) m.visible = walk && kind === name;
      if (!walk || !parts[kind]) return;
      const e = view.camera.position;
      uniforms.uTime.value = (view.now / 1000) % 3600;
      uniforms.uEye.value.copy(e);
      uniforms.uPixels.value = view.pxPerMetre * view.fallRatio;
      // Under a bridge the weather stays outside.
      const roofed = decksAt(e.x, e.z).some((d) => d.y > e.y + 0.4);
      uniforms.uClear.value = roofed ? 7 : 0;
      view.camera.getWorldDirection(ahead);
      view.heading = Math.atan2(ahead.x, ahead.z);
      if (kind === 'rain' && !roofed) parts.rain[1].fall(view, uniforms.uTime.value);
    }
  };
}

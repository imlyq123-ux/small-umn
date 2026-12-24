import * as THREE from './vendor/three.module.js';

// Car models made by build_vehicles.py, shared by parked and moving cars.

const inflate = async (url) => new Response((await fetch(url)).body.pipeThrough(new DecompressionStream('gzip'))).arrayBuffer();
export const vehicleUniforms = { uNight: { value: 0 }, uPalette: { value: [] } };

// The sky's reflection knows nothing of what stands around a car: below the horizon it should show dark
// asphalt, and just above it trees and buildings instead of bright haze.
export const SURROUNDINGS = `#include <lights_fragment_maps>
  #if defined( RE_IndirectSpecular ) && defined( USE_ENVMAP )
  {
    vec3 bounce = inverseTransformDirection(reflect(-geometryViewDir, geometryNormal), viewMatrix);
    float around = atan(bounce.z, bounce.x), roofs = 0.13 + 0.07 * sin(around * 5.0) + 0.05 * sin(around * 13.0 + 1.0);
    float seen = mix(0.16, mix(0.42, 1.0, smoothstep(roofs - 0.03, roofs + 0.05, bounce.y)), smoothstep(-0.10, 0.03, bounce.y));
    radiance *= seen;
    #ifdef USE_CLEARCOAT
    clearcoatRadiance *= seen;
    #endif
  }
  #endif`;
const PAL = 32; // room for this many surfaces in the shader
let pending;
/** { name: { L, W, H, R, share, lods: [{ solid, clear }] } } */
export function loadVehicles() {
  return (pending ??= Promise.all([fetch(new URL('vehicles.json', import.meta.url)).then((r) => r.json()), inflate(new URL('vehicles.bin.gz', import.meta.url))]).then(([head, bin]) => {
    // Two vec4 per surface: colour + share of the paint colour; roughness, metalness, lamp
    vehicleUniforms.uPalette.value = head.palette.flatMap(([r, g, b, rough, metal, paint, lamp]) => [new THREE.Vector4(r, g, b, paint), new THREE.Vector4(rough, metal, lamp, 0)]);
    while (vehicleUniforms.uPalette.value.length < PAL * 2) vehicleUniforms.uPalette.value.push(new THREE.Vector4());
    const read = (Type, at, n, size, Out, k = 1) => { // undo the per-column differences
      const raw = new Type(bin, at, n * size), wide = Out === Float32Array ? size : (size + 3) & ~3, out = new Out(n * (size > 1 ? wide : 1)); // bytes come in fours
      for (let c = 0; c < size; c++) for (let i = 0, v = new Type(1); i < n; i++) { v[0] += raw[c * n + i]; out[i * (size > 1 ? wide : 1) + c] = v[0] * k; }
      return out;
    };
    const geometry = (p) => {
      if (!p) return null;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(read(Int16Array, p.pos, p.v, 3, Float32Array, head.scale), 3));
      g.setAttribute('normal', new THREE.BufferAttribute(read(Int8Array, p.nrm, p.v, 3, Int8Array), 4, true));
      g.setAttribute('surface', new THREE.BufferAttribute(read(Uint8Array, p.mat, p.v, 2, Uint8Array), 4, true)); // palette entry, axle
      g.setIndex(new THREE.BufferAttribute(read(Uint16Array, p.idx, p.t * 3, 1, Uint16Array), 1));
      g.computeBoundingSphere();
      return g;
    };
    return Object.fromEntries(Object.entries(head.cars).map(([k, c]) => [k, { ...c, lods: c.lods.map(([solid, clear]) => ({ solid: geometry(solid), clear: geometry(clear) })) }]));
  }));
}

/** Wheels turn with the instance attribute roll (metres travelled, brake lights) about the axle set for each vertex.
 *  Parked cars have neither, which reads as nought: so all cars share one program. */
function vertexPart(s, rolling) {
  Object.assign(s.uniforms, vehicleUniforms, { uDriven: { value: rolling ? 1 : 0 } });
  s.vertexShader = `attribute vec2 surface; uniform vec4 uPalette[${PAL * 2}]; varying vec4 vTint; varying vec3 vFinish;
    attribute vec2 roll, axle; varying float vBrake;
    vec2 turned(vec2 p, vec2 at, float a) { float c = cos(a), s = sin(a); p -= at; return at + vec2(c * p.x + s * p.y, c * p.y - s * p.x); }
    ${s.vertexShader}`
    .replace('#include <beginnormal_vertex>', `vec3 objectNormal = normal.xyz;
      if (axle.y > 0.0) objectNormal.xy = turned(objectNormal.xy, vec2(0.0), roll.x / axle.y);`)
    .replace('#include <begin_vertex>', `vec3 transformed = position; int e = int(surface.x * 255.0 + 0.5) * 2;
      if (axle.y > 0.0) transformed.xy = turned(transformed.xy, axle, roll.x / axle.y);
      vTint = uPalette[e]; vFinish = uPalette[e + 1].xyz; vBrake = roll.y;
      #ifdef USE_INSTANCING_COLOR
      vTint.rgb = mix(vTint.rgb, instanceColor, vTint.a);
      #endif`)
    .replace('#include <color_vertex>', '');
}

export function solidMaterial(rolling) {
  const mat = new THREE.MeshPhysicalMaterial({ roughness: 1, metalness: 1, clearcoat: 1, clearcoatRoughness: 0.035 });
  mat.onBeforeCompile = (s) => {
    vertexPart(s, rolling);
    s.fragmentShader = `uniform float uNight; varying vec4 vTint; varying vec3 vFinish; varying float vBrake; uniform float uDriven;\n${s.fragmentShader}`
      .replace('#include <color_fragment>', 'diffuseColor.rgb = vTint.rgb;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
      .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = vFinish.y;')
      .replace('#include <lights_fragment_maps>', SURROUNDINGS)
      .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\nmaterial.clearcoat = vTint.a * clearcoat;')
      .replace('#include <emissivemap_fragment>', `if (vFinish.z > 0.5) totalEmissiveRadiance += diffuseColor.rgb * (vFinish.z > 2.5 || uDriven < 0.5 ? 0.03 : vFinish.z < 1.5 ? 0.12 + 3.2 * uNight : 0.12 + 2.6 * uNight + 1.8 * vBrake);`);
  };
  mat.customProgramCacheKey = () => 'car';
  return mat;
}

// The atmosphere adds its haze to this chunk; only the first statement is replaced.
const HAZE = THREE.ShaderChunk.opaque_fragment.split('vec4( outgoingLight, diffuseColor.a );')[1] ?? '';

/** Glass: what is behind shows through the tint and the reflection is added on top. */
export function clearMaterial(rolling) {
  const mat = new THREE.MeshPhysicalMaterial({ roughness: 1, metalness: 0, transparent: true, depthWrite: false, premultipliedAlpha: true, specularIntensity: 1, ior: 1.55 });
  mat.onBeforeCompile = (s) => {
    vertexPart(s, rolling);
    s.fragmentShader = `varying vec4 vTint; varying vec3 vFinish;\n${s.fragmentShader}`
      .replace('#include <color_fragment>', 'bool shade = vFinish.x > 0.5; diffuseColor.rgb = vTint.rgb;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = vFinish.x;')
      .replace('#include <lights_fragment_maps>', SURROUNDINGS)
      .replace('#include <opaque_fragment>', `
        float clear = vTint.r < 0.008 ? 0.80 : vTint.r < 0.015 ? 0.55 : 0.10; // privacy glass, window, lamp cover
        float skew = 1.0 - abs(dot(normalize(vNormal), normalize(vViewPosition)));
        gl_FragColor = shade ? vec4(0.0, 0.0, 0.0, 0.72 * smoothstep(0.0, 1.0, vFade)) : vec4(outgoingLight, clear + (1.0 - clear) * 0.6 * pow(skew, 4.0));\n${HAZE}`)
      .replace('#include <premultiplied_alpha_fragment>', '')
      .replace('varying vec4 vTint;', 'varying vec4 vTint; varying float vFade;');
    s.vertexShader = s.vertexShader.replace('varying vec4 vTint;', 'varying vec4 vTint; varying float vFade;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvFade = normal.x;');
    s.vertexShader = s.vertexShader.replace('vec3 transformed = position;', 'vFade = normal.x; vec3 transformed = position;');
  };
  mat.customProgramCacheKey = () => 'car glass';
  return mat;
}

// Colours of cars on US roads, roughly by how common they are.
export const PAINTS = [0xdfe0de, 0xdfe0de, 0xe6e4dc, 0x0b0c0e, 0x0b0c0e, 0x14161a, 0x4a4e53, 0x4a4e53, 0x6b7075, 0x9a9ea2, 0x9a9ea2, 0x1b2c49, 0x24508a, 0x6c0e11, 0x520d12, 0x5b5a4e, 0x2d3b33, 0x9c8f7c].map((c) => new THREE.Color(c));

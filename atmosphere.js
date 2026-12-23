import * as THREE from './vendor/three.module.js';
import { conditions, installLamps } from './lamplight.js';
import { SKYLIGHT_PARS, createSkylight, skylightUniforms } from './skylight.js';
import { createWeather } from './weather.js';

// Daylight for the whole scene: a scattering sky, the sun where it really stands over Minneapolis at
// mid September, light from that sky, cascaded shadows, haze, and the final photographic image.

const LATITUDE = THREE.MathUtils.degToRad(44.975);
const DECLINATION = THREE.MathUtils.degToRad(2.6); // 16 September: at half past five the sun stands 19 degrees up in the west-south-west and rakes the Mall; at 6:48 it is still below the horizon
const SOLAR_NOON = 13.13; // daylight saving time
const SUN = 14; // sunlight above the atmosphere, in the scene's light units

/** Direction to the sun (x east, y up, z south). */
export function sunDirection(hours, out = new THREE.Vector3()) {
  const H = ((hours - SOLAR_NOON) * Math.PI) / 12;
  const [sf, cf, sd, cd] = [Math.sin(LATITUDE), Math.cos(LATITUDE), Math.sin(DECLINATION), Math.cos(DECLINATION)];
  return out.set(-cd * Math.sin(H), sf * sd + cf * cd * Math.cos(H), -(cf * sd - sf * cd * Math.cos(H)));
}

/** night, blue, golden or day, from the height of the sun. */
export function dayPhase(hours) {
  const deg = THREE.MathUtils.radToDeg(Math.asin(sunDirection(hours).y));
  return deg < -5.5 ? 'night' : deg < 0.6 ? 'blue' : deg < 15 ? 'golden' : 'day';
}

/** How far lamps and windows have come up: a glimmer while the sun is low, full soon after it has set. */
export function lampLevel(hours) {
  const up = sunDirection(hours).y;
  return 0.3 * THREE.MathUtils.smoothstep(0.42 - up, 0, 0.12) + 0.7 * THREE.MathUtils.smoothstep(0.06 - up, 0, 0.11);
}

// --------------------------------------------------------------------------- shared shader code

const TONE = `
// AgX (Troy Sobotka; fit by Benjamin Wrensch) with a little more contrast and colour than its base look.
vec3 CustomToneMapping(vec3 color) {
  const mat3 inset = mat3(0.856627153315983, 0.137318972929847, 0.11189821299995, 0.0951212405381588, 0.761241990602591, 0.0767994186031903, 0.0482516061458583, 0.101439036467562, 0.811302368396859);
  const mat3 outset = mat3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826, -0.11060664309660323, 1.157823702216272, -0.11060664309660294, -0.016493938717834573, -0.016493938717834257, 1.2519364065950405);
  color = inset * max(color * toneMappingExposure, 0.0);
  color = clamp((log2(max(color, 1e-10)) + 12.47393) / 16.5, 0.0, 1.0);
  vec3 x2 = color * color, x4 = x2 * x2;
  color = 15.5 * x4 * x2 - 40.14 * x4 * color + 31.96 * x4 - 6.868 * x2 * color + 0.4298 * x2 + 0.1191 * color - 0.00232;
  color = pow(max(color, 0.0), vec3(1.13));
  color = mix(vec3(dot(color, vec3(0.2126, 0.7152, 0.0722))), color, 1.22);
  color = outset * color;
  return clamp(pow(max(color, 0.0), vec3(2.2)), 0.0, 1.0);
}`;

const SHADOW = `
#ifdef USE_SHADOWMAP
#if NUM_DIR_LIGHT_SHADOWS > 2
// One sun, three nested shadow maps: around the walker, the block, and the campus.
float sunCompare(sampler2D map, vec2 uv, float z) { return step(z, unpackRGBAToDepth(texture2D(map, uv))); }
float sunBox(sampler2D map, vec2 size, vec3 c) { // 3x3 with bilinear weights
  vec2 t = 1.0 / size, f = fract(c.xy * size + 0.5), uv = c.xy - f * t;
  float s = 0.0;
  for (int i = -1; i <= 2; i++) for (int j = -1; j <= 2; j++) {
    vec2 w = vec2(i == -1 ? 1.0 - f.x : i == 2 ? f.x : 1.0, j == -1 ? 1.0 - f.y : j == 2 ? f.y : 1.0);
    s += w.x * w.y * sunCompare(map, uv + vec2(i, j) * t, c.z);
  }
  return s / 9.0;
}
float sunSoft(sampler2D map, vec2 size, vec3 c) { // penumbra widens with distance from what casts it
  float turn = 6.2832 * fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float texel = SUN_NEAR_SPAN / size.x, gap = 0.0, hits = 0.0;
  for (int i = 0; i < 8; i++) {
    float a = float(i) * 2.39996 + turn, r = sqrt((float(i) + 0.5) / 8.0) * 0.22 / SUN_NEAR_SPAN;
    float d = unpackRGBAToDepth(texture2D(map, c.xy + vec2(cos(a), sin(a)) * r));
    if (d < c.z) { gap += c.z - d; hits += 1.0; }
  }
  // Close to its caster a shadow is as sharp as the map: filtered evenly, so that thin rails do not break into dots.
  float radius = hits < 0.5 ? 0.0 : clamp(gap / hits * SUN_DEPTH * 0.011, 0.0, 0.4), wide = smoothstep(2.2, 4.5, radius / texel);
  float s = wide < 1.0 ? sunBox(map, size, c) : 0.0;
  if (wide > 0.0) {
    float soft = 0.0;
    for (int i = 0; i < 14; i++) {
      float a = float(i) * 2.39996 + turn, r = sqrt((float(i) + 0.5) / 14.0) * radius / SUN_NEAR_SPAN;
      soft += sunCompare(map, c.xy + vec2(cos(a), sin(a)) * r, c.z);
    }
    s = mix(s, soft / 14.0, wide);
  }
  return s;
}
float sunEdge(vec3 c) { vec2 e = abs(c.xy - 0.5); return c.z > 1.0 ? 0.0 : 1.0 - smoothstep(0.42, 0.49, max(e.x, e.y)); }
float sunShadow() {
  vec3 c0 = vDirectionalShadowCoord[0].xyz, c1 = vDirectionalShadowCoord[1].xyz, c2 = vDirectionalShadowCoord[2].xyz;
  c0.z += directionalLightShadows[0].shadowBias; c1.z += directionalLightShadows[1].shadowBias; c2.z += directionalLightShadows[2].shadowBias;
  float w0 = sunEdge(c0), w1 = sunEdge(c1), w2 = sunEdge(c2), s = 1.0;
  if (w0 < 1.0) {
    if (w1 < 1.0 && w2 > 0.0) s = mix(1.0, sunBox(directionalShadowMap[2], directionalLightShadows[2].shadowMapSize, c2), w2);
    if (w1 > 0.0) s = mix(s, sunBox(directionalShadowMap[1], directionalLightShadows[1].shadowMapSize, c1), w1);
  }
  if (w0 > 0.0) s = mix(s, sunSoft(directionalShadowMap[0], directionalLightShadows[0].shadowMapSize, c0), w0);
  return s;
}
#endif
#endif`;

const NEAR_HALF = 23, BLOCK_HALF = 95, SHADOW_DEPTH = 1700;

/** Built-in materials pick these up when they compile, so every module gets the same light. */
function patchShaders() {
  const C = THREE.ShaderChunk, lampLoop = installLamps(SKYLIGHT_PARS);
  for (const name of ['physical', 'standard', 'lambert', 'phong', 'toon']) if (THREE.ShaderLib[name]) Object.assign(THREE.ShaderLib[name].uniforms, skylightUniforms);
  C.tonemapping_pars_fragment = C.tonemapping_pars_fragment.replace(/vec3 CustomToneMapping\(\s*vec3 color\s*\)\s*\{\s*return color;\s*\}/, TONE);
  C.shadowmap_pars_fragment += SHADOW.replaceAll('SUN_NEAR_SPAN', (NEAR_HALF * 2).toFixed(1)).replace('SUN_DEPTH', SHADOW_DEPTH.toFixed(1));
  const loop = C.lights_fragment_begin.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  const end = C.lights_fragment_begin.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  C.lights_fragment_begin = `${C.lights_fragment_begin.slice(0, loop)}
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )
  DirectionalLight directionalLight = directionalLights[0];
  getDirectionalLightInfo(directionalLight, directLight);
  #if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 2
  if (receiveShadow) directLight.color *= sunShadow();
  #endif
  RE_Direct(directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight);
  if (umnNow.z > 0.0) { // edges glow against a low sun
    float edge = pow(1.0 - saturate(dot(geometryNormal, geometryViewDir)), 3.0) * smoothstep(0.1, -0.8, dot(geometryViewDir, directLight.direction));
    reflectedLight.directDiffuse += directLight.color * edge * umnNow.z * 0.16 * saturate(dot(geometryNormal, directLight.direction) + 0.35);
  }
#endif
${lampLoop}
${C.lights_fragment_begin.slice(end)}`;
  C.lights_fragment_begin = C.lights_fragment_begin.replace('vec3 geometryNormal = normal;', `vec3 geometryNormal = normal;
float umnSeen = 1.0; // open sky above this spot
vec3 umnAt = (vec4(geometryPosition, 0.0) * viewMatrix).xyz + cameraPosition;`)
    .replace('irradiance += getLightProbeIrradiance( lightProbe, geometryNormal );', 'irradiance += umnSkylight(getLightProbeIrradiance(lightProbe, geometryNormal), umnAt, (vec4(geometryNormal, 0.0) * viewMatrix).xyz, umnRoofed(umnAt), umnSeen);');
  // Ambient light comes from the light probe, which every lit material supports; the environment map
  // only supplies reflections.
  C.lights_fragment_maps = C.lights_fragment_maps.replace('iblIrradiance += getIBLIrradiance( geometryNormal );', '') + `
#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular ) && defined( STANDARD )
radiance *= mix(1.0, umnSeen, smoothstep(0.25, 0.6, material.roughness)); // dull surfaces reflect the walls about them, not the sky
#endif`;
  // Haze belongs in linear light, before tone mapping, and glows towards the sun.
  C.opaque_fragment += `
if (any(isnan(gl_FragColor.rgb)) || any(isinf(gl_FragColor.rgb))) gl_FragColor.rgb = vec3(0.12); // one bad pixel would spread through the bloom
#ifdef USE_FOG
{
  #ifdef FOG_EXP2
    float haze = 1.0 - exp(-fogDensity * vFogDepth);
  #else
    float haze = smoothstep(fogNear, fogFar, vFogDepth);
  #endif
  vec3 hazeColor = fogColor;
  #if defined( RE_Direct ) && NUM_DIR_LIGHTS > 0
    float sunward = saturate(dot(normalize(-vViewPosition), directionalLights[0].direction));
    hazeColor *= 1.0 + 0.8 * pow(sunward, 6.0);
    hazeColor += directionalLights[0].color * umnNow.z * 0.022 * pow(sunward, 3.0);
  #endif
  gl_FragColor.rgb = mix(gl_FragColor.rgb, hazeColor, haze);
}
#endif
#if defined( STANDARD ) && defined( OPAQUE ) && defined( UMN_LAMPS )
if (umnNow.y > 0.0) { // how much of a mirror this is, for the reflections added at the end; negative, because leaves use alpha for their edges
  float level = smoothstep(0.7, 0.95, (vec4(normal, 0.0) * viewMatrix).y);
  float shine = umnNow.y * level * (1.0 - smoothstep(0.2, 0.5, roughnessFactor));
  if (shine > 0.0) gl_FragColor.a = -shine;
}
#endif`;
  // Rain darkens and polishes whatever lies open to it; snow settles on it. Leaves and open water look after themselves.
  C.lights_physical_fragment += `
// Very rough ground shades itself at grazing angles: without this, lawns and paving turn white towards the sun.
material.specularF90 *= 1.0 - 0.92 * smoothstep(0.5, 0.9, roughnessFactor);
#ifdef UMN_LAMPS
if (umnNow.y + umnNow.w > 0.0) {
  vec3 at = (vec4(-vViewPosition, 0.0) * viewMatrix).xyz + cameraPosition;
  float level = (vec4(normal, 0.0) * viewMatrix).y, bare = umnRoofed(at);
  float open = umnNow.y * smoothstep(0.3, 0.9, level) * (1.0 - bare);
  material.diffuseColor *= 1.0 - 0.28 * open;
  material.roughness = max(material.roughness * (1.0 - 0.12 * open), 0.05);
  #if defined( OPAQUE ) && !defined( UMN_NO_SNOW )
  if (umnNow.w > 0.0 && level > 0.4) {
    float drift = 0.5 + 0.25 * sin(at.x * 1.7 + sin(at.z * 1.1) * 1.6) + 0.25 * sin(at.z * 2.3 + sin(at.x * 0.7) * 2.0);
    float snow = umnNow.w * (1.0 - bare) * smoothstep(0.62, 0.85, level + 0.12 * drift) * (0.80 + 0.14 * drift) * smoothstep(0.06, 0.16, roughnessFactor);
    material.diffuseColor = mix(material.diffuseColor, vec3(0.76, 0.79, 0.84), snow);
    material.specularColor = mix(material.specularColor, vec3(0.03), snow);
    material.roughness = mix(material.roughness, 0.95, snow);
  }
  #endif
}
#endif`;
  C.fog_fragment = '';
}
patchShaders();

const TRIANGLE = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
const FULL = 'varying vec2 vUv; void main() { vUv = position.xy * 0.5 + 0.5; gl_Position = vec4(position.xy, 0.0, 1.0); }';
function screenPass(uniforms, fragmentShader, extra = {}) {
  const material = new THREE.ShaderMaterial({ uniforms, vertexShader: FULL, fragmentShader, depthTest: false, depthWrite: false, ...extra });
  const mesh = new THREE.Mesh(TRIANGLE, material);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene(), camera = new THREE.Camera();
  scene.add(mesh);
  return { uniforms, material, render(renderer, target) { renderer.setRenderTarget(target); renderer.render(scene, camera); } };
}

// --------------------------------------------------------------------------- sky

const SKY_W = 256, SKY_H = 128;

const SCATTER = `
uniform vec3 sunDir; uniform float overcast, grey; varying vec2 vUv;
const float RE = 6360e3, RA = 6420e3;
const vec3 BR = vec3(5.8e-6, 13.5e-6, 33.1e-6), BO = vec3(0.65e-6, 1.88e-6, 0.085e-6);
const float BM = 6.5e-6;
float hit(vec3 o, vec3 d, float r) { float b = dot(o, d), c = dot(o, o) - r * r, h = b * b - c; return h < 0.0 ? -1.0 : -b + sqrt(h); }
vec3 through(vec3 o, vec3 d, int steps) { // transmittance to space
  float L = hit(o, d, RA) / float(steps); vec3 depth = vec3(0.0);
  for (int i = 0; i < steps; i++) {
    float h = length(o + d * (float(i) + 0.5) * L) - RE;
    if (h < -200.0) return vec3(0.0);
    h = max(h, 0.0);
    depth += L * (BR * exp(-h / 8000.0) + BM * 1.1 * exp(-h / 1200.0) + BO * max(0.0, 1.0 - abs(h - 25000.0) / 15000.0) );
  }
  return exp(-depth);
}
void main() {
  float phi = (vUv.x - 0.5) * 6.28318530718, el = (vUv.y - 0.5) * 3.14159265359;
  el = max(el, 0.004);
  vec3 d = vec3(cos(el) * cos(phi), sin(el), cos(el) * sin(phi)), o = vec3(0.0, RE + 260.0, 0.0);
  const int N = 24;
  float L = hit(o, d, RA), mu = dot(d, sunDir), t0 = 0.0;
  vec3 depth = vec3(0.0), single = vec3(0.0), many = vec3(0.0);
  float mie = 0.0, g = 0.78;
  float pr = 0.0596831 * (1.0 + mu * mu), pm = 0.119366 * (1.0 - g * g) * (1.0 + mu * mu) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  for (int i = 0; i < N; i++) { // steps grow with distance
    float t1 = L * pow(float(i + 1) / float(N), 2.0), dt = t1 - t0;
    vec3 p = o + d * (t0 + dt * 0.5); t0 = t1;
    float h = max(length(p) - RE, 0.0), er = exp(-h / 8000.0), em = exp(-h / 1200.0);
    vec3 ext = BR * er + BM * 1.1 * em + BO * max(0.0, 1.0 - abs(h - 25000.0) / 15000.0);
    vec3 T = exp(-(depth + ext * dt * 0.5)); depth += ext * dt;
    vec3 lit = through(p, sunDir, 8);
    single += T * lit * (BR * er * pr + BM * em * pm) * dt;
    many += T * mix(lit, vec3(1.0), 0.12) * (BR * er + BM * em) * dt * 0.0796 * smoothstep(-0.12, 0.2, sunDir.y);
  }
  vec3 c = (single + many * 0.75) * ${SUN.toFixed(1)};
  // Ozone keeps the zenith blue once the sun is down; two scatterings alone turn it violet.
  c *= mix(vec3(1.0), vec3(0.62, 0.95, 1.08), smoothstep(0.09, -0.05, sunDir.y) * smoothstep(0.0, 0.5, el));
  c += vec3(0.0017, 0.0022, 0.0042) + vec3(0.0125, 0.0080, 0.0052) * exp(-el * 4.0) * (1.0 + 0.6 * dot(d.xz, vec2(-1.0, 0.0))); // night sky; the glow is strongest over downtown
  float day = smoothstep(-0.1, 0.35, sunDir.y);
  vec3 cloud = vec3(0.93, 0.97, 1.0) * grey * (0.35 + 0.65 * sin(el)) * (0.03 + 0.97 * day);
  c = mix(c, cloud + vec3(0.0019, 0.0016, 0.0015) * (1.0 - 0.6 * sin(el)), overcast);
  gl_FragColor = vec4(c, 1.0);
}`;

function createSky(renderer) {
  const target = new THREE.WebGLRenderTarget(SKY_W, SKY_H, { type: THREE.FloatType, depthBuffer: false, wrapS: THREE.RepeatWrapping, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  target.texture.mapping = THREE.EquirectangularReflectionMapping;
  const bake = screenPass({ sunDir: { value: new THREE.Vector3() }, overcast: { value: 0 }, grey: { value: 1 } }, SCATTER);
  const pixels = new Float32Array(SKY_W * SKY_H * 4);
  const uniforms = {
    sky: { value: target.texture }, sunDir: bake.uniforms.sunDir, sunLight: { value: new THREE.Color() }, skyLight: { value: new THREE.Color() },
    cloud: { value: 0.5 }, night: { value: 0 }, time: { value: 0 }, haze: { value: new THREE.Color() }, hazeAmount: { value: 0 }
  };
  const material = new THREE.ShaderMaterial({
    uniforms, side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false,
    vertexShader: 'varying vec3 vDir; void main() { vDir = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
    fragmentShader: `
      uniform sampler2D sky; uniform vec3 sunDir, sunLight, skyLight, haze; uniform float cloud, night, time, hazeAmount; varying vec3 vDir;
      float h(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
      float n(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
        return mix(mix(h(i), h(i + vec2(1, 0)), f.x), mix(h(i + vec2(0, 1)), h(i + vec2(1, 1)), f.x), f.y); }
      const mat2 R = mat2(0.8, 0.6, -0.6, 0.8);
      float fbm(vec2 p, int k) { float s = 0.0, a = 0.5; for (int i = 0; i < k; i++) { s += a * n(p); p = R * p * 2.03 + 3.1; a *= 0.5; } return s; }
      float cover(vec2 p, int k) {
        float big = fbm(p * 0.55 + 7.0, 3), puffs = fbm(p * 1.7 + big * 0.8, k);
        return smoothstep(0.0, 0.32, puffs + big * 0.75 - (1.12 - cloud * 0.62));
      }
      void main() {
        vec3 d = normalize(vDir);
        float el = asin(clamp(d.y, 0.0, 1.0));
        vec3 c = texture2D(sky, vec2(atan(d.z, d.x) / 6.28318530718 + 0.5, el / 3.14159265359 + 0.5)).rgb;
        float mu = dot(d, sunDir), a = 0.0;
        if (d.y > 0.01 && cloud > 0.0) {
          vec2 p = d.xz / (d.y + 0.06) * 1.15 + vec2(time * 0.0025, time * 0.001);
          a = cover(p, 6);
          if (a > 0.0) {
            vec2 to = normalize(sunDir.xz + 1e-4) * 0.16;
            float shade = cover(p + to, 4) * 0.6 + cover(p + to * 2.2, 3) * 0.4; // cloud between here and the sun
            float glow = pow(max(mu, 0.0), 8.0);
            vec3 lit = sunLight * (0.13 + 0.25 * glow * (1.0 - a)) * mix(1.0, 0.3, shade * a);
            vec3 body = lit * 1.3 + vec3(dot(skyLight, vec3(0.33))) * vec3(0.95, 1.0, 1.08) * 0.62;
            float fade = smoothstep(0.01, 0.2, d.y);
            c = mix(c, mix(c, body, fade), a * (0.35 + 0.6 * fade));
          }
        }
        c += sunLight * (smoothstep(0.99996, 0.99999, mu) * 60.0 + pow(max(mu, 0.0), 900.0) * 1.2 + pow(max(mu, 0.0), 60.0) * 0.05) * (1.0 - a) * (1.0 - night);
        if (night > 0.0) {
          vec2 q = d.xz / (d.y + 0.5) * 46.0, i = floor(q);
          float pick = h(i), size = h(i + 17.3);
          vec2 e = q - i - 0.2 - 0.6 * vec2(h(i + 3.1), h(i + 9.7));
          c += night * (1.0 - a) * step(0.93, pick) * exp(-dot(e, e) * 260.0) * (0.006 + 0.045 * size * size * size * size) * mix(vec3(1.0, 0.86, 0.7), vec3(0.8, 0.9, 1.0), h(i + 5.5)) * smoothstep(0.12, 0.6, d.y);
        }
        c = mix(c, haze, hazeAmount * (1.0 - 0.85 * smoothstep(0.0, 0.6, d.y)));
        gl_FragColor = vec4(c, 1.0);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 32, 20), material);
  mesh.renderOrder = -100;
  mesh.frustumCulled = false;

  /** Re-renders the sky and returns its light (skylight.js adds what the ground sends back): probe coefficients, mean colour and horizon colour. */
  function refresh(clouds) {
    const before = renderer.getRenderTarget();
    bake.render(renderer, target);
    renderer.readRenderTargetPixels(target, 0, 0, SKY_W, SKY_H, pixels);
    renderer.setRenderTarget(before);
    const sh = new THREE.SphericalHarmonics3(), basis = new Array(9).fill(0), dir = new THREE.Vector3();
    const down = new THREE.Vector3(), horizon = new THREE.Vector3();
    let rim = 0;
    const push = (r, g, b, w) => {
      THREE.SphericalHarmonics3.getBasisAt(dir, basis);
      for (let k = 0; k < 9; k++) { sh.coefficients[k].x += r * basis[k] * w; sh.coefficients[k].y += g * basis[k] * w; sh.coefficients[k].z += b * basis[k] * w; }
    };
    const N = 4, dA = ((2 * Math.PI) / (SKY_W / N)) * (Math.PI / (SKY_H / N));
    for (let j = SKY_H / 2 + N / 2; j < SKY_H; j += N) {
      const el = ((j + 0.5) / SKY_H - 0.5) * Math.PI;
      for (let i = 0; i < SKY_W; i += N) {
        const phi = ((i + 0.5) / SKY_W - 0.5) * 2 * Math.PI, o = (j * SKY_W + i) * 4, w = Math.cos(el) * dA;
        dir.set(Math.cos(el) * Math.cos(phi), Math.sin(el), Math.cos(el) * Math.sin(phi));
        // Broken cloud whitens and strengthens the light of a blue sky.
        const white = (0.3 * pixels[o] + 0.59 * pixels[o + 1] + 0.11 * pixels[o + 2]) * 2.1 * clouds;
        push(...[0, 1, 2].map((k) => pixels[o + k] * (1 - 0.6 * clouds) + white), w);
        down.x += pixels[o] * w * dir.y; down.y += pixels[o + 1] * w * dir.y; down.z += pixels[o + 2] * w * dir.y;
        if (j < SKY_H / 2 + 6) { horizon.x += pixels[o]; horizon.y += pixels[o + 1]; horizon.z += pixels[o + 2]; rim++; }
      }
    }
    return { sh, down, horizon: horizon.multiplyScalar(1 / rim) };
  }
  return { mesh, uniforms, bake, target, refresh };
}

// --------------------------------------------------------------------------- final image

/** For measuring: name one pass here (contact, bloom, reflections, meter) and it is left out. */
const profile = { skip: '', names: ['contact', 'bloom', 'reflections', 'meter'], conditions };

/** Contact shading from depth, a touch of bloom, then exposure and tone. */
function createFinish(renderer) {
  const size = new THREE.Vector2();
  const half = { type: THREE.HalfFloatType, depthBuffer: false };
  const main = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, samples: 4 });
  main.depthTexture = new THREE.DepthTexture(4, 4, THREE.UnsignedIntType);
  const ao = new THREE.WebGLRenderTarget(4, 4, { depthBuffer: false });
  const bloomA = new THREE.WebGLRenderTarget(4, 4, half), bloomB = new THREE.WebGLRenderTarget(4, 4, half);
  const shared = {
    depth: { value: main.depthTexture }, inverseProjection: { value: new THREE.Matrix4() }, projection: { value: new THREE.Matrix4() },
    texel: { value: new THREE.Vector2() }, reach: { value: 1.5 }
  };
  const VIEW = `uniform sampler2D depth; uniform mat4 inverseProjection, projection; uniform vec2 texel; uniform float reach; varying vec2 vUv;
    vec3 viewAt(vec2 uv) { vec4 p = inverseProjection * vec4(vec3(uv, texture2D(depth, uv).r) * 2.0 - 1.0, 1.0); return p.xyz / p.w; }`;
  const occlude = screenPass(shared, `${VIEW}
    void main() {
      float z = texture2D(depth, vUv).r;
      if (z >= 1.0) { gl_FragColor = vec4(1.0); return; }
      vec3 p = viewAt(vUv);
      vec3 l = p - viewAt(vUv - vec2(texel.x, 0.0)), r = viewAt(vUv + vec2(texel.x, 0.0)) - p;
      vec3 b = p - viewAt(vUv - vec2(0.0, texel.y)), t = viewAt(vUv + vec2(0.0, texel.y)) - p;
      vec3 n = normalize(cross(dot(l, l) < dot(r, r) ? l : r, dot(b, b) < dot(t, t) ? b : t));
      vec4 edge = projection * vec4(p + vec3(reach, 0.0, 0.0), 1.0), mid = projection * vec4(p, 1.0);
      float span = min(abs(edge.x / edge.w - mid.x / mid.w) * 0.5, 0.18);
      if (span < texel.x * 1.5) { gl_FragColor = vec4(1.0); return; }
      float turn = 6.2832 * fract(52.9829189 * fract(dot(floor(gl_FragCoord.xy), vec2(0.06711056, 0.00583715)))), sum = 0.0;
      const int N = 15;
      float fine = 0.0;
      for (int i = 0; i < N; i++) { // two in five look close by, for feet, wheels, table legs and the foot of a wall
        bool close = i % 5 > 2;
        float size = close ? 0.24 : 1.0, k = (float(i) + 0.5) / float(N), a = float(i) * 2.39996 + turn, far = reach * size;
        if (span * size < texel.x * 1.5) continue;
        vec3 q = viewAt(vUv + vec2(cos(a), sin(a) * texel.y / texel.x) * span * size * k) - p;
        float d2 = dot(q, q), got = max(dot(q, n) - (0.0006 * abs(p.z) + 0.015) * (close ? 0.45 : 1.0), 0.0) / (d2 + 0.02 * size * size) * sqrt(d2) * max(1.0 - d2 / (far * far), 0.0);
        if (close) fine += got; else sum += got;
      }
      float shut = clamp(2.5 * sum / 9.0, 0.0, 0.85), tight = clamp(1.7 * fine / 6.0, 0.0, 0.7);
      gl_FragColor = vec4(vec3((1.0 - shut) * (1.0 - tight)), 1.0);
    }`);
  const bright = screenPass({ image: { value: main.texture }, limit: { value: 6 } }, `uniform sampler2D image; uniform float limit; varying vec2 vUv;
    void main() { vec3 c = min(texture2D(image, vUv).rgb, 40.0); float l = max(c.r, max(c.g, c.b)); gl_FragColor = vec4(c * smoothstep(limit, limit * 2.0, l), 1.0); }`);
  const blur = screenPass({ image: { value: null }, step: { value: new THREE.Vector2() } }, `uniform sampler2D image; uniform vec2 step; varying vec2 vUv;
    void main() { vec3 c = vec3(0.0); float s = 0.0; for (int i = -7; i <= 7; i++) { float w = exp(-float(i * i) / 12.0); c += w * texture2D(image, vUv + step * float(i)).rgb; s += w; } gl_FragColor = vec4(c / s, 1.0); }`);
  const reflections = new THREE.WebGLRenderTarget(4, 4, half);
  const reflect = screenPass({ image: { value: main.texture }, toWorld: { value: new THREE.Matrix4() }, ...shared }, `uniform sampler2D image; uniform mat4 toWorld; ${VIEW}
    float hash(vec2 p) { vec3 q = fract(vec3(p.xyx) * 0.1031); q += dot(q, q.yzx + 33.33); return fract((q.x + q.y) * q.z); }
    float ripple(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(hash(i), hash(i + vec2(1, 0)), f.x), mix(hash(i + vec2(0, 1)), hash(i + vec2(1, 1)), f.x), f.y) - 0.5; }
    /** What a wet surface mirrors: walks the reflected ray through the depth image. */
    vec4 mirror(vec3 p, float smoothness) {
      vec3 up = normalize(vec3(toWorld[0].y, toWorld[1].y, toWorld[2].y)), east = vec3(toWorld[0].x, toWorld[1].x, toWorld[2].x), south = vec3(toWorld[0].z, toWorld[1].z, toWorld[2].z);
      vec3 w = (toWorld * vec4(p, 1.0)).xyz;
      float still = smoothstep(0.55, 0.95, smoothness), fade = 1.0 / (1.0 + 0.02 * dot(p, p));
      float grain = mix(0.016, 0.003, still);
      vec2 jig = vec2(hash(gl_FragCoord.xy), hash(gl_FragCoord.yx + 71.0)) - 0.5;
      vec3 n = normalize(up + east * (ripple(w.xz * 9.0) * 0.035 * fade + jig.x * grain) + south * (ripple(w.zx * 9.0 + 40.0) * 0.035 * fade + jig.y * grain));
      vec3 v = normalize(p), r = reflect(v, n);
      if (r.z > 0.25) return vec4(0.0); // back towards the viewer: nothing on screen to show
      float t = 0.25 + 0.3 * hash(gl_FragCoord.xy + 13.0), grow = 1.24, last = 0.0;
      for (int i = 0; i < 26; i++) {
        vec3 q = p + r * t;
        vec4 s = projection * vec4(q, 1.0);
        vec2 uv = s.xy / s.w * 0.5 + 0.5;
        if (s.w <= 0.0 || uv.x < 0.0 || uv.x > 1.0 || uv.y > 1.0 || uv.y < 0.0) return vec4(0.0);
        float there = -viewAt(uv).z, here = -q.z;
        if (here > there && here - there < 0.6 + (t - last) * 1.6) {
          float a = last, b = t;
          for (int k = 0; k < 5; k++) { float m = 0.5 * (a + b); vec3 g = p + r * m; vec4 e = projection * vec4(g, 1.0); uv = e.xy / e.w * 0.5 + 0.5; if (-g.z > -viewAt(uv).z) b = m; else a = m; }
          vec2 edge = smoothstep(vec2(0.0), vec2(0.08), uv) * smoothstep(vec2(1.0), vec2(0.92), uv);
          return vec4(min(texture2D(image, uv).rgb, 12.0), edge.x * edge.y);
        }
        last = t; t = t * grow + 0.12;
      }
      return vec4(0.0);
    }
    void main() {
      float shine = -texture2D(image, vUv).a;
      if (shine < 0.05) { gl_FragColor = vec4(0.0); return; }
      vec4 hit = mirror(viewAt(vUv), min(shine, 1.0));
      gl_FragColor = vec4(hit.rgb * hit.a, hit.a);
    }`);
  // The eye settles on what it looks at: one pixel remembers how bright the view is, and follows it.
  const pixel = { type: THREE.FloatType, depthBuffer: false, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter };
  const memory = [new THREE.WebGLRenderTarget(1, 1, pixel), new THREE.WebGLRenderTarget(1, 1, pixel)];
  const meter = screenPass({ image: { value: main.texture }, before: { value: null }, pace: { value: 1 } }, `uniform sampler2D image, before; uniform float pace; varying vec2 vUv;
    void main() {
      float sum = 0.0, w = 0.0;
      for (int i = 0; i < 10; i++) for (int j = 0; j < 8; j++) { // mostly the middle and the ground, little of the sky
        vec2 p = (vec2(i, j) + 0.5) / vec2(10.0, 8.0), q = p - vec2(0.5, 0.4); float k = exp(-dot(q, q) * 5.0);
        sum += k * log2(clamp(dot(texture2D(image, p).rgb, vec3(0.2126, 0.7152, 0.0722)), 1e-4, 12.0)); w += k;
      }
      gl_FragColor = vec4(mix(texture2D(before, vec2(0.5)).r, sum / w, pace), 0.0, 0.0, 1.0);
    }`);
  const finish = screenPass({
    image: { value: main.texture }, occlusion: { value: ao.texture }, bloom: { value: bloomB.texture }, mirrored: { value: reflections.texture }, level: { value: null }, adapt: { value: 0 }, glow: { value: 0.08 }, strength: { value: 1 },
    night: { value: 0 }, wet: { value: 0 }, sheen: { value: new THREE.Color() }, toWorld: { value: new THREE.Matrix4() }, ...shared
  }, `uniform sampler2D image, occlusion, bloom, mirrored, level; uniform float adapt, glow, strength, night, wet; uniform vec3 sheen; uniform mat4 toWorld; ${VIEW}
    void main() {
      vec4 c = texture2D(image, vUv);
      float here = -viewAt(vUv).z, sum = 0.0, w = 0.0; vec4 hit = vec4(0.0);
      for (int i = -1; i <= 2; i++) for (int j = -1; j <= 2; j++) { // undo the half-size pattern without crossing edges
        vec2 uv = vUv + (vec2(i, j) - 0.5) * texel * 2.0;
        float k = 1.0 / (0.02 + abs(-viewAt(uv).z - here) / max(here * 0.02, 0.05));
        sum += k * texture2D(occlusion, uv).r; w += k;
        if (wet > 0.0) hit += k * texture2D(mirrored, uv);
      }
      float light = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
      c.rgb *= mix(1.0, sum / w, strength * (1.0 - 0.45 * smoothstep(0.3, 2.5, light))); // sunlit faces are filled less by shade
      if (wet > 0.0 && c.a < -0.02) {
        float smoothness = min(-c.a, 1.0);
        vec3 p = viewAt(vUv), up = normalize(vec3(toWorld[0].y, toWorld[1].y, toWorld[2].y));
        hit /= w;
        float fresnel = 0.03 + 0.97 * pow(1.0 - clamp(dot(up, -normalize(p)), 0.0, 1.0), 5.0);
        c.rgb = max(c.rgb + (hit.rgb - sheen * hit.a) * fresnel * mix(0.35, 1.0, smoothness), c.rgb * 0.25);
      }
      c.rgb += texture2D(bloom, vUv).rgb * glow;
      if (adapt > 0.0) c.rgb *= clamp(exp2((-2.75 - texture2D(level, vec2(0.5)).r - log2(toneMappingExposure)) * 0.3 * adapt), 0.82, 1.3);
      if (night > 0.0) { // in the dark the eye loses colour, and what it keeps leans blue
        float seen = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722)) * toneMappingExposure;
        c.rgb = mix(c.rgb, dot(c.rgb, vec3(0.2, 0.6, 0.2)) * vec3(0.86, 0.95, 1.14), night * 0.6 * (1.0 - smoothstep(0.004, 0.07, seen)));
      }
      gl_FragColor = c;
      #include <tonemapping_fragment>
      #include <colorspace_fragment>
      gl_FragColor.rgb += (fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) - 0.5) / 255.0;
      gl_FragColor.a = 1.0;
    }`);

  let turn = 0, was = 0, scale = 0;
  function render(scene, view, night) {
    renderer.getDrawingBufferSize(size);
    if (main.width !== size.x || main.height !== size.y) {
      main.setSize(size.x, size.y);
      reflections.setSize(Math.ceil(size.x / 2), Math.ceil(size.y / 2));
      ao.setSize(Math.ceil(size.x / 2), Math.ceil(size.y / 2));
      for (const t of [bloomA, bloomB]) t.setSize(Math.ceil(size.x / 4), Math.ceil(size.y / 4));
      shared.texel.value.set(1 / size.x, 1 / size.y);
    }
    renderer.setRenderTarget(main);
    renderer.render(scene, view.camera);
    shared.projection.value.copy(view.camera.projectionMatrix);
    shared.inverseProjection.value.copy(view.camera.projectionMatrixInverse);
    finish.uniforms.toWorld.value.copy(view.camera.matrixWorld);
    shared.reach.value = view.mode === 'walk' ? 1.7 : THREE.MathUtils.clamp(14 / view.pxPerMetre, 2, 9);
    const { skip } = profile;
    if (skip !== 'contact') occlude.render(renderer, ao);
    bright.uniforms.limit.value = night ? 0.22 : 7;
    if (skip !== 'bloom') {
      bright.render(renderer, bloomA);
      blur.uniforms.image.value = bloomA.texture; blur.uniforms.step.value.set(4 / size.x, 0); blur.render(renderer, bloomB);
      blur.uniforms.image.value = bloomB.texture; blur.uniforms.step.value.set(0, 4 / size.y); blur.render(renderer, bloomA);
    }
    finish.uniforms.bloom.value = bloomA.texture;
    finish.uniforms.glow.value = night ? 0.1 : 0.06;
    if (finish.uniforms.wet.value > 0 && skip !== 'reflections') { reflect.uniforms.toWorld.value.copy(view.camera.matrixWorld); reflect.render(renderer, reflections); }
    const walk = view.mode === 'walk', fresh = view.now - was > 400 || scale !== renderer.toneMappingExposure; // just arrived, or the light has changed
    finish.uniforms.adapt.value = walk ? (night ? 0.4 : 1 - 0.6 * finish.golden) : 0; // dusk should look like dusk
    if (walk && skip !== 'meter') {
      was = view.now; scale = renderer.toneMappingExposure;
      meter.uniforms.before.value = memory[turn].texture; meter.uniforms.pace.value = fresh ? 1 : 1 - Math.exp(-view.dt * 1.6);
      turn = 1 - turn; meter.render(renderer, memory[turn]);
    }
    finish.uniforms.level.value = memory[turn].texture;
    finish.render(renderer, null);
  }
  const set = (dark, wet, sheen, golden) => { finish.golden = golden; finish.uniforms.night.value = dark; finish.uniforms.wet.value = wet; finish.uniforms.sheen.value.copy(sheen); };
  return { render, set, target: main };
}

// --------------------------------------------------------------------------- downtown

// Minneapolis towers about 2.5 km west of campus: latitude, longitude, width, depth, height, colour,
// share of glass, and what the top does. Heights are published figures; positions and widths are approximate.
const TOWERS = [
  [44.9761, -93.2722, 62, 42, 241, 0x6f8ba3, 0.85, 'steps'], [44.9763, -93.268, 46, 46, 236, 0xb9b2a4, 0.5, 'crown'], [44.977, -93.27, 48, 44, 236, 0xc9b28e, 0.4, 'taper'],
  [44.9783, -93.2715, 52, 40, 204, 0x8a6f62, 0.45, 'flat'], [44.9741, -93.2703, 50, 40, 177, 0x9a7d6c, 0.5, 'steps'], [44.9774, -93.2669, 48, 38, 171, 0x5e6c78, 0.8, 'flat'],
  [44.9779, -93.2708, 44, 44, 164, 0xa9a7a2, 0.5, 'flat'], [44.9787, -93.2703, 50, 34, 123, 0x7f98a8, 0.8, 'flat'], [44.9752, -93.269, 46, 40, 152, 0x9fb1ba, 0.75, 'steps'],
  [44.9743, -93.2722, 40, 40, 141, 0x8397a5, 0.8, 'taper'], [44.975, -93.2733, 48, 40, 143, 0xa7a49c, 0.55, 'crown'], [44.9744, -93.2752, 50, 42, 150, 0x8d8a84, 0.55, 'flat'],
  [44.9744, -93.2717, 25, 25, 136, 0xbdb4a0, 0.3, 'taper'], [44.976, -93.266, 60, 30, 123, 0x9c6a55, 0.4, 'flat'], [44.9822, -93.2632, 34, 34, 143, 0xb8a78e, 0.4, 'steps'],
  [44.9779, -93.2545, 40, 28, 167, 0xb7a992, 0.5, 'steps'], [44.9735, -93.274, 44, 32, 110, 0xa59d90, 0.5, 'flat'], [44.9796, -93.2675, 46, 36, 96, 0xb0a695, 0.4, 'flat'],
  [44.9727, -93.2695, 38, 30, 100, 0xa0948a, 0.4, 'flat'], [44.9808, -93.27, 40, 36, 88, 0x9b8a7c, 0.4, 'flat'], [44.9756, -93.2645, 50, 36, 80, 0xa9a296, 0.45, 'flat'],
  [44.9712, -93.2712, 34, 30, 95, 0x8f9aa2, 0.7, 'flat'], [44.9768, -93.2627, 60, 40, 58, 0x9d8f80, 0.4, 'flat'], [44.9789, -93.2622, 70, 40, 48, 0xa57a62, 0.35, 'flat']
];
function createSkyline() {
  const position = [], normal = [], uv = [], color = [], glass = [];
  const put = (g, hex, share, across) => {
    g = g.toNonIndexed();
    const c = new THREE.Color(hex), p = g.attributes.position, n = g.attributes.normal;
    for (let i = 0; i < p.count; i++) {
      position.push(p.getX(i), p.getY(i), p.getZ(i)); normal.push(n.getX(i), n.getY(i), n.getZ(i));
      uv.push(g.attributes.uv.getX(i) * across, p.getY(i)); color.push(c.r, c.g, c.b); glass.push(Math.abs(n.getY(i)) > 0.7 ? 0 : share);
    }
  };
  const turn = 0.72; // downtown's grid follows the river, not the compass
  for (const [lat, lon, w, d, h, hex, share, top] of TOWERS) {
    const x = (lon + 93.2325) * 78751, z = -(lat - 44.9748) * 111132;
    const block = (bw, bd, y0, y1, taper = 1) => {
      const g = new THREE.CylinderGeometry(Math.SQRT1_2 * taper, Math.SQRT1_2, 1, 4, 1).rotateY(Math.PI / 4).scale(bw, y1 - y0, bd).translate(0, (y0 + y1) / 2 - 4, 0).rotateY(turn).translate(x, 0, z);
      g.deleteAttribute('normal'); const flat = g.toNonIndexed(); flat.computeVertexNormals(); flat.toNonIndexed = () => flat;
      put(flat, hex, share, bw * 4);
    };
    if (top === 'steps') { block(w, d, 0, h * 0.86); block(w * 0.8, d * 0.8, h * 0.86, h * 0.94); block(w * 0.55, d * 0.6, h * 0.94, h); }
    else if (top === 'crown') { block(w, d, 0, h * 0.9); block(w * 0.82, d * 0.82, h * 0.9, h); }
    else if (top === 'taper') { block(w, d, 0, h * 0.72, 0.9); block(w * 0.8, d * 0.8, h * 0.72, h, 0.6); }
    else { block(w, d, 0, h); block(w * 0.5, d * 0.5, h, h + 6); }
  }
  // The stadium's dark, ship-like prow
  const sx = (-93.2575 + 93.2325) * 78751, sz = -(44.9737 - 44.9748) * 111132;
  const hall = new THREE.BufferGeometry(), v = [[-140, 0, -75], [130, 0, -75], [130, 0, 75], [-140, 0, 75], [-165, 82, 0], [120, 40, -40], [120, 40, 60]];
  hall.setAttribute('position', new THREE.Float32BufferAttribute([[0, 1, 5], [0, 5, 4], [3, 4, 6], [3, 6, 2], [0, 4, 3], [4, 5, 6], [1, 2, 6], [1, 6, 5]].flat().flatMap((i) => v[i]), 3));
  hall.computeVertexNormals();
  hall.setAttribute('uv', new THREE.Float32BufferAttribute(new Array(48).fill(0), 2));
  hall.rotateY(-0.35).translate(sx, -4, sz);
  hall.toNonIndexed = () => hall;
  put(hall, 0x24282c, 0, 1);

  const g = new THREE.BufferGeometry();
  for (const [name, a, k] of [['position', position, 3], ['normal', normal, 3], ['uv', uv, 2], ['color', color, 3], ['glass', glass, 1]]) g.setAttribute(name, new THREE.Float32BufferAttribute(a, k));
  const night = { value: 0 }, mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.7, side: THREE.DoubleSide });
  mat.onBeforeCompile = (s) => {
    s.uniforms.uNight = night;
    s.vertexShader = `attribute float glass; varying float vGlass; varying vec2 vWall;\n${s.vertexShader}`.replace('#include <begin_vertex>', '#include <begin_vertex>\nvGlass = glass; vWall = uv;');
    s.fragmentShader = `uniform float uNight; varying float vGlass; varying vec2 vWall;\n${s.fragmentShader}`
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec2 cell = vWall / vec2(3.2, 3.9), f = fract(cell), w = fwidth(cell);
        float pane = vGlass * smoothstep(0.0, 0.1 + w.y, f.y - 0.22) * smoothstep(0.0, 0.1 + w.x, abs(f.x - 0.5) < 0.38 ? 0.3 : 0.0);
        pane = mix(pane, vGlass * 0.6, smoothstep(0.3, 1.0, max(w.x, w.y)));
        diffuseColor.rgb = mix(diffuseColor.rgb * 0.8, diffuseColor.rgb * vec3(0.32, 0.38, 0.44), pane);`)
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.12, pane);')
      .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance += uNight * pane * step(0.55, fract(sin(dot(floor(cell), vec2(12.99, 78.23))) * 43758.5)) * vec3(0.3, 0.22, 0.13);');
  };
  const mesh = new THREE.Mesh(g, mat);
  mesh.receiveShadow = false;
  return { mesh, night };
}

// --------------------------------------------------------------------------- the lot

const WEATHER = { // share of the sky covered, brightness of the grey, haze per metre
  clear: { overcast: 0, grey: 1, haze: 0.00009 },
  snow: { overcast: 0.96, grey: 1.55, haze: 0.0022 },
  rain: { overcast: 0.95, grey: 0.7, haze: 0.0016 },
  fog: { overcast: 0.9, grey: 1.25, haze: 0.016 }
};

const NIGHT_EXPOSURE = 14;

export function createAtmosphere(scene, renderer) {
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.CustomToneMapping;
  const plain = new URLSearchParams(location.search).get('post') === 'off' || !renderer.extensions.has('EXT_color_buffer_float');
  const finish = plain ? null : createFinish(renderer);

  const probe = new THREE.LightProbe();
  // Only the first light shines. The other two carry the wider shadow maps (see SHADOW above).
  const suns = [2048, 2048, 4096].map((size) => {
    const l = new THREE.DirectionalLight(0xffffff, 0);
    l.castShadow = true;
    l.shadow.mapSize.set(size, size);
    l.shadow.autoUpdate = false;
    scene.add(l, l.target);
    return l;
  });
  const sky = createSky(renderer), skyline = createSkyline();
  scene.add(skyline.mesh);
  const pmrem = new THREE.PMREMGenerator(renderer);
  let env = null;
  scene.add(probe, sky.mesh);
  const parchment = new THREE.Color('#dfd8c8');
  scene.background = parchment;
  const sunDir = new THREE.Vector3(0, 1, 0), lightDir = new THREE.Vector3(0, 1, 0);
  const anchors = suns.map(() => ({ at: new THREE.Vector3(Infinity, 0, 0), half: 0 }));
  const weatherNow = createWeather();
  scene.add(weatherNow.group);
  let mode = null, skylight = null, night = 0, lamps = 0, stale = true, haze = null;

  function set(hours, weather) {
    sunDirection(hours, sunDir);
    const w = WEATHER[weather] ?? WEATHER.clear;
    const up = sunDir.y;
    night = THREE.MathUtils.smoothstep(-up, 0.06, 0.17); // twilight first: at 3 degrees below the horizon the sky is bright and starless
    lamps = lampLevel(hours);
    const golden = THREE.MathUtils.smoothstep(0.5 - up, 0.04, 0.19) * THREE.MathUtils.smoothstep(up, -0.03, 0.02) * (1 - w.overcast);
    const dusk = THREE.MathUtils.smoothstep(0.1 - up, 0, 0.16);
    conditions.set([lamps, weather === 'rain' ? 1 : 0, golden, weather === 'snow' ? 1 : 0]);
    // Sunlight at the ground: air mass reddens it, clouds take most of it away.
    const mass = 1 / (Math.max(up, 0) + 0.50572 * Math.pow(Math.max(THREE.MathUtils.radToDeg(Math.asin(up)), -1) + 6.08, -1.6364));
    const sun = new THREE.Color(...[0.052, 0.112, 0.255].map((t) => SUN * Math.exp(-(t + 0.045) * Math.min(mass, 38))));
    sun.multiplyScalar(THREE.MathUtils.smoothstep(up, -0.015, 0.03) * (1 - w.overcast * 0.97));
    sun.multiply(new THREE.Color().setRGB(1 + 0.05 * golden, 1 - 0.17 * golden, 1 - 0.46 * golden)); // autumn dust and smoke
    const moon = new THREE.Color(0.0055, 0.0075, 0.012).multiplyScalar(night * (1 - w.overcast * 0.7));
    const light = up > -0.02 ? sun : moon;
    lightDir.copy(up > -0.02 ? sunDir : new THREE.Vector3(0.45, 0.62, 0.55).normalize());
    if (lightDir.y < 0.06) { lightDir.y = 0.06; lightDir.normalize(); }

    const u = sky.uniforms;
    sky.bake.uniforms.sunDir.value.copy(sunDir);
    sky.bake.uniforms.overcast.value = w.overcast;
    sky.bake.uniforms.grey.value = w.grey;
    const got = sky.refresh(weather === 'clear' ? 0.5 : 0);
    probe.sh.copy(got.sh);
    // Light that reached a shaded lawn by way of several walls and trees, which one bounce leaves out. It has lost
    // most of its blue on the way, as the camera's white balance would see it; after sunset the blue stays.
    const many = 1 + (0.75 - 0.35 * golden) * THREE.MathUtils.smoothstep(up, 0, 0.3) * (1 - w.overcast), pale = 0.62 * THREE.MathUtils.smoothstep(up, -0.06, 0.12);
    probe.sh.coefficients.forEach((c) => {
      const mean = c.x * 0.27 + c.y * 0.6 + c.z * 0.13;
      c.set(c.x + (mean * 1.03 - c.x) * pale, c.y + (mean - c.y) * pale, c.z + (mean * 0.95 - c.z) * pale).multiplyScalar(many);
      c.x *= 1 + 0.08 * golden; c.z *= 1 - 0.1 * golden;
    });
    skylight?.(renderer, sunDir, sun.toArray(), got.down.toArray(), weather === 'snow');
    if (night > 0) { // lamplight scattered about the town
      probe.sh.coefficients[0].addScaledVector(new THREE.Vector3(0.094, 0.079, 0.064), night);
    }
    env?.dispose();
    env = pmrem.fromEquirectangular(sky.target.texture);
    scene.environment = env.texture;
    const peak = Math.max(light.r, light.g, light.b, 1e-4);
    suns[0].color.copy(light).multiplyScalar(1 / peak);
    suns[0].intensity = peak;

    u.sunLight.value.copy(sun);
    u.skyLight.value.setRGB(got.down.x / Math.PI, got.down.y / Math.PI, got.down.z / Math.PI);
    u.cloud.value = weather === 'clear' ? 0.5 : 0;
    u.night.value = night;
    skyline.night.value = lamps;
    const hz = got.horizon;
    haze = new THREE.FogExp2(new THREE.Color(hz.x * (1 + 0.5 * golden), hz.y * (1 + 0.18 * golden), hz.z * (1 - 0.12 * golden)), w.haze);
    haze.reach = w.haze + 0.0003 * golden + 0.0002 * night;
    weatherNow.set(weather);
    weatherNow.light.setRGB(got.down.x / Math.PI + 0.012 * lamps, got.down.y / Math.PI + 0.0095 * lamps, got.down.z / Math.PI + 0.007 * lamps);
    u.haze.value.copy(haze.color);
    u.hazeAmount.value = weather === 'clear' ? 0.55 * golden : 1;
    // The eye adapts, though not fully: evenings stay darker than noon.
    const scene_ = 0.18 / Math.PI * (0.35 * (light.g * Math.max(lightDir.y, 0.25)) + got.down.y);
    const adapted = (0.44 + 0.2 * w.overcast) * Math.pow(0.34 / scene_, 0.72);
    renderer.toneMappingExposure = Math.min(adapted * (1 - 0.3 * golden) * (1 - 0.2 * dusk) * (weather === 'snow' ? 1.14 : 1), NIGHT_EXPOSURE); // a low sun is dimmer than noon and should look it
    finish?.set(night, conditions[1], haze.color, golden);
    stale = true;
  }

  /** Points one of the shadow maps at a square around a point, in whole texels so edges do not crawl. */
  function frame(i, centre, half) {
    const light = suns[i], c = light.shadow.camera, texel = (half * 2) / light.shadow.mapSize.x;
    const right = new THREE.Vector3(0, 1, 0).cross(lightDir).normalize(), upward = new THREE.Vector3().crossVectors(lightDir, right);
    const at = new THREE.Vector3(), a = Math.round(centre.dot(right) / texel) * texel, b = Math.round(centre.dot(upward) / texel) * texel;
    at.addScaledVector(right, a).addScaledVector(upward, b).addScaledVector(lightDir, centre.dot(lightDir));
    light.target.position.copy(at);
    light.position.copy(at).addScaledVector(lightDir, SHADOW_DEPTH * 0.65);
    light.target.updateMatrixWorld();
    light.updateMatrixWorld();
    c.left = c.bottom = -half; c.right = c.top = half; c.near = 0; c.far = SHADOW_DEPTH;
    c.updateProjectionMatrix();
    light.shadow.bias = -(0.02 + texel * 0.6) / SHADOW_DEPTH;
    light.shadow.normalBias = 0.012 + texel * 1.1;
    light.shadow.needsUpdate = true;
    anchors[i].at.copy(centre); anchors[i].half = half;
  }

  function update(view) {
    weatherNow.update(view);
    const walk = view.mode === 'walk';
    if (view.mode !== mode) { mode = view.mode; stale = true; }
    // The map keeps the fog switched on but empty: adding or removing it would recompile every shader.
    scene.fog = haze;
    haze.density = walk ? haze.reach : 0;
    scene.background = walk ? null : parchment;
    sky.mesh.visible = skyline.mesh.visible = walk;
    if (walk) {
      sky.mesh.position.copy(view.camera.position);
      sky.uniforms.time.value = view.now / 1000;
      const ahead = view.camera.getWorldDirection(new THREE.Vector3()).setY(0).normalize();
      const near = view.eye.clone().addScaledVector(ahead, NEAR_HALF * 0.55); // spend the sharp map on what is in view
      frame(0, near, NEAR_HALF);
      if (stale || anchors[1].at.distanceTo(view.eye) > 16) frame(1, view.eye, BLOCK_HALF);
      if (stale || anchors[2].at.distanceTo(view.eye) > 160) frame(2, view.eye, 950);
    } else {
      // Fit a map to what is on screen, with a margin so that panning does not redraw it each frame.
      const seen = (Math.max(window.innerWidth, window.innerHeight * 1.8) / view.pxPerMetre) * 0.62;
      const half = Math.min(1500, 60 * Math.pow(1.5, Math.ceil(Math.log(seen / 60) / Math.log(1.5))) * 1.35);
      const a = anchors[2];
      if (stale || half !== a.half || (half < 1500 && a.at.distanceTo(view.eye) > half * 0.22)) {
        frame(2, half < 1500 ? view.eye : new THREE.Vector3(), half);
        for (const i of [0, 1]) frame(i, new THREE.Vector3(0, -5000, 0), 1); // unused
      }
    }
    stale = false;
  }

  function render(view) {
    if (finish) finish.render(scene, view, night > 0.5);
    else { renderer.setRenderTarget(null); renderer.render(scene, view.camera); }
  }
  return {
    set, update, render, sunDir, lightDir, debug: profile,
    /** Once the terrain, buildings and decks exist: learn what shades what. */
    survey(data, bridges) { skylight = createSkylight(data, bridges); },
    get night() { return night; },
    get lamps() { return lamps; },
    /** Compile every material, hidden ones too, without blocking the page. */
    async warm(camera) {
      scene.fog = haze;
      renderer.setRenderTarget(finish?.target ?? null);
      const done = renderer.compileAsync(scene, camera);
      renderer.setRenderTarget(null);
      await Promise.race([done, new Promise((ok) => { setTimeout(ok, 15000); })]);
    },
    /** Fixed scenery changed: redraw the wide shadow maps. */
    shadowsChanged() { stale = true; }
  };
}

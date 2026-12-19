// Lighting & rendering kit for the apartment (src/scene/apartment.js uses the pieces; a lighting test page can
// re-export this file and add N8AO). Everything here is renderer-level: it
// never edits asset files, it only adds passes, lights and env maps, and (optionally) patches materials at runtime.
//
//   import { applyLighting } from './scene/lighting.js';
//   const lighting = await applyLighting({ renderer, scene, camera, outside: { scene: city.scene, camera: outCam,
//     brightness: 1 }, quality: 'normal', probeAt: new THREE.Vector3(-0.4, 1.3, 1.9), roomBox, flatFill: [hemi, amb],
//     contact: { center: new THREE.Vector3(0.24, 0, 1.0), width: 4, depth: 3, height: 0.6 } });
//   // loop: lighting.render();   resize: lighting.setSize(w, h)
//
// Or use the pieces: configureToneMapping, createPipeline, createAOPass, createEnvironment, captureRoomProbe,
// applyBoxProjection, createContactShadows, createBounceFill, freezeShadows.
import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { SMAAPass } from 'three/addons/postprocessing/SMAAPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { GTAOPass } from 'three/addons/postprocessing/GTAOPass.js';
import { SAOPass } from 'three/addons/postprocessing/SAOPass.js';
import { FullScreenQuad } from 'three/addons/postprocessing/Pass.js';
import { HorizontalBlurShader } from 'three/addons/shaders/HorizontalBlurShader.js';
import { VerticalBlurShader } from 'three/addons/shaders/VerticalBlurShader.js';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { LightProbeGenerator } from 'three/addons/lights/LightProbeGenerator.js';

// ---------------------------------------------------------------------------------------------------------------
// Quality presets. 'reduced' = phones / integrated GPUs / prefers-reduced-motion users who also want battery.
export const QUALITY = {
  normal: { msaa: 2, ao: 'gtao', aoDepthFromBeauty: true, aoScale: 1, aoSamples: 16, probeSize: 256, contactShadows: true, bloom: true },
  reduced: { msaa: 0, ao: 'gtao', aoScale: 0.5, aoSamples: 8, probeSize: 128, contactShadows: true, bloom: false },
  off: { msaa: 0, ao: 'none', aoScale: 1, aoSamples: 8, probeSize: 64, contactShadows: false, bloom: false },
};

// ---------------------------------------------------------------------------------------------------------------
// Tone mapping. Exposures matched to the same mean frame brightness as the original desk scene (ACES 0.85 +
// RoomEnvironment fill): with the RoomEnvironment fill AgX needs 1.0 and Neutral 1.05; with the recommended captured
// probe (darker, physically derived fill + AO) Neutral needs 1.3. OutputPass reads renderer.toneMapping /
// toneMappingExposure, so with a composer this is all there is to it; the canvas stays sRGB.
export const TONE = {
  aces: { toneMapping: THREE.ACESFilmicToneMapping, exposure: 0.85 },
  agx: { toneMapping: THREE.AgXToneMapping, exposure: 1.0 },
  neutral: { toneMapping: THREE.NeutralToneMapping, exposure: 1.3 },
};
// Looks for applyLighting({...LOOK.day}) / ({...LOOK.night}). By night the hand-tuned lights (warm unshadowed fill
// behind the camera, tuned by eye) already contain the "bounce": adding the SH probe doubles the
// frame brightness (measured: mean 43 → 80/255), so the night look keeps ACES 0.8 and only uses the probe for reflections.
export const LOOK = {
  day: { tone: 'neutral', exposure: 1.3, giProbe: true, giIntensity: 0.8, envIntensity: 0.6 },
  night: { tone: 'aces', exposure: 0.8, giProbe: false, envIntensity: 0.3 },
};
export function configureToneMapping(renderer, name = 'neutral', exposure) {
  const t = TONE[name] || TONE.neutral;
  renderer.toneMapping = t.toneMapping;
  renderer.toneMappingExposure = exposure ?? t.exposure;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  return renderer.toneMappingExposure;
}

// ---------------------------------------------------------------------------------------------------------------
// Camera grade: see createPipeline (Q.grade). Replaces OutputPass: tone mapping from renderer.toneMapping/Exposure.
const GRADE = { barrel: 0.02, ca: 0.008, vignette: 0.8, grain: 0.009 };
export function createGradePass(renderer, opts = {}) {
  const g = { ...GRADE, ...opts };
  const pass = new ShaderPass({
    name: 'GradePass',
    uniforms: {
      tDiffuse: { value: null }, uTime: { value: 0 }, uRes: { value: new THREE.Vector2(1, 1) },
      uBarrel: { value: g.barrel }, uCA: { value: g.ca }, uVignette: { value: g.vignette }, uGrain: { value: g.grain },
      toneMappingExposure: { value: 1 },
    },
    vertexShader: 'varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.); }',
    fragmentShader: /* glsl */ `
      #include <tonemapping_pars_fragment>
      uniform sampler2D tDiffuse; uniform float uTime, uBarrel, uCA, uVignette, uGrain; uniform vec2 uRes; varying vec2 vUv;
      float h(vec2 p){ return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
      void main(){
        vec2 e = vUv - .5; float r2 = dot(e, e);
        vec2 uv = .5 + e * (1. - uBarrel * r2);
        vec2 ca = e * uCA * r2;
        vec3 c = vec3(texture2D(tDiffuse, uv + ca).r, texture2D(tDiffuse, uv).g, texture2D(tDiffuse, uv - ca).b);
        c *= 1. - r2 * uVignette;
        float n = h(vUv * uRes + fract(uTime) * 97.) - .5;
        c += n * uGrain * (1. - dot(clamp(c, 0., 1.), vec3(.33)));
        c = max(c, 0.);
        #ifdef TONE_MAPPING
        c = toneMapping(c);
        #endif
        gl_FragColor = sRGBTransferOETF(vec4(c, 1.));
      }`,
  });
  pass.material.toneMapped = false; // the shader includes the tone-mapping functions itself (three's prefix would too)
  pass.isGradePass = true;
  const base = pass.render.bind(pass);
  let tone = -1;
  pass.render = (r, writeBuffer, readBuffer, delta, maskActive) => {
    const u = pass.material.uniforms;
    u.uTime.value += delta || 0.016;
    u.uRes.value.set(readBuffer.width, readBuffer.height);
    u.toneMappingExposure.value = r.toneMappingExposure;
    if (tone !== r.toneMapping) { // recompile with the renderer's tone mapping (three's OutputPass does the same)
      tone = r.toneMapping;
      const names = { [THREE.LinearToneMapping]: 'Linear', [THREE.ReinhardToneMapping]: 'Reinhard', [THREE.CineonToneMapping]: 'Cineon', [THREE.ACESFilmicToneMapping]: 'ACESFilmic', [THREE.AgXToneMapping]: 'AgX', [THREE.NeutralToneMapping]: 'Neutral' };
      pass.material.defines = names[tone] ? { TONE_MAPPING: '', toneMapping: names[tone] + 'ToneMapping' } : {};
      pass.material.needsUpdate = true;
    }
    base(r, writeBuffer, readBuffer, delta, maskActive);
  };
  return pass;
}

// Ambient occlusion.
// GTAO from three's addons. Default (createPipeline, aoDepthFromBeauty) it reads the beauty pass's depth, so it costs
// no extra scene render. If it renders its own G-buffer instead (aoDepthFromBeauty:false), RoomGTAOPass leaves the
// see-through meshes (window glass, decals, additive glows) out of it - otherwise the glass in front of the blinds
// gets occluded and darkens the city - and drops scene.background for that render: a texture background drawn into
// the normal buffer feeds HDR colours to the denoiser as "normals" and produces NaN (black blocks, spread by bloom).
export function isSeeThrough(m) {
  if (!m) return false;
  if (Array.isArray(m)) return m.every(isSeeThrough);
  return (m.transparent && (m.opacity < 0.5 || m.depthWrite === false || m.blending === THREE.AdditiveBlending)) || m.isPointsMaterial || m.isLineBasicMaterial;
}
export class RoomGTAOPass extends GTAOPass {
  constructor(scene, camera, width, height, { scale = 1, ...ao } = {}) {
    super(scene, camera, width, height, {}, { radius: 0.35, distanceExponent: 1.5, thickness: 1.5, scale: 1, samples: 16, distanceFallOff: 1, screenSpaceRadius: false, ...ao }, { radius: 6, rings: 2, samples: 16 });
    this.resScale = scale;
    this.blendIntensity = 1;
  }
  // overrideVisibility/restoreVisibility bracket the G-buffer render: hide see-through meshes and the background
  overrideVisibility() {
    super.overrideVisibility(); // caches visibility first, restoreVisibility() puts it back
    this.scene.traverse((o) => { if (o.isMesh && isSeeThrough(o.material)) o.visible = false; });
    this._bg = this.scene.background;
    this.scene.background = null;
  }
  restoreVisibility() {
    super.restoreVisibility();
    this.scene.background = this._bg;
  }
  setSize(w, h) { super.setSize(Math.max(1, Math.round(w * this.resScale)), Math.max(1, Math.round(h * this.resScale))); }
}

// kind: 'gtao' | 'sao' | 'n8ao' | 'none'. N8AO replaces the RenderPass (it renders the beauty itself), so
// createPipeline() puts it first. N8AO is not bundled with the engine: a page that wants it registers a factory
// (registerAOFactory('n8ao', ...)) with its own copy of N8AO.
const AO_FACTORIES = {};
export function registerAOFactory(kind, factory) { AO_FACTORIES[kind] = factory; }
export async function createAOPass(kind, { scene, camera, width = 1, height = 1, scale = 1, samples = 16, ...opts } = {}) {
  if (kind === 'gtao') return new RoomGTAOPass(scene, camera, width, height, { scale, samples, ...opts });
  if (kind === 'sao') {
    const p = new SAOPass(scene, camera, new THREE.Vector2(width, height));
    Object.assign(p.params, { saoBias: 0.5, saoIntensity: 0.04, saoScale: 6, saoKernelRadius: 40, saoMinResolution: 0, saoBlur: true, saoBlurRadius: 6, saoBlurStdDev: 3, saoBlurDepthCutoff: 0.01, ...opts });
    return p;
  }
  if (AO_FACTORIES[kind]) return AO_FACTORIES[kind]({ scene, camera, width, height, scale, samples, ...opts });
  if (kind !== 'none') console.warn(`[lighting] AO '${kind}' no disponible`);
  return null;
}

// Bloom's blur chain turns a single NaN/Inf pixel (from any shader, room or city) into a black block of coarse mip
// texels - up to ~3/4 of the frame. Its high-pass input drops non-finite texels (a bit test: isnan() can be optimised
// away), so a stray pixel stays one invisible pixel. Costs nothing measurable (the pass already reads every texel).
function guardBloomInput(bloomPass) {
  const m = bloomPass.materialHighPassFilter;
  const read = 'vec4 texel = texture2D( tDiffuse, vUv );';
  if (!m.fragmentShader.includes(read)) { console.warn('[lighting] bloom NaN guard not applied (three changed)'); return; }
  m.fragmentShader = m.fragmentShader.replace(read, `${read}
			uvec4 bits = floatBitsToUint( texel ) & 0x7fffffffu;
			for ( int i = 0; i < 4; i ++ ) if ( bits[ i ] >= 0x7f800000u ) texel[ i ] = 0.0;`);
  m.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------------------------
// Pipeline. The city outside is drawn first into its own target and becomes the ROOM SCENE'S BACKGROUND (a planar
// texture background is drawn as a screen-aligned quad behind everything), instead of the old 3-pass layering
// (city RenderPass + dim ShaderPass + room RenderPass with clear=false/clearDepth=true). With a single room render,
// every AO pass (GTAO/SAO/N8AO need the room's depth in one place) and the transmission pass of glass materials
// see the city; scene.backgroundIntensity replaces the dim ShaderPass. Composer targets get MSAA (renderer
// antialias:true does NOT apply to EffectComposer render targets).
export async function createPipeline({ renderer, scene, camera, outside = null, quality = 'normal', overrides = {}, ao, aoOptions = {}, bloom = {} } = {}) {
  const Q = { ...(QUALITY[quality] || QUALITY.normal), ...overrides };
  if (ao) Q.ao = ao;
  const size = renderer.getDrawingBufferSize(new THREE.Vector2());
  const rt = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: Q.msaa });
  // GTAO can read the beauty pass's depth instead of re-rendering the whole scene into its own G-buffer (normals are
  // then reconstructed from depth): one shared DepthTexture on both composer targets (they swap every frame).
  const shareDepth = Q.ao === 'gtao' && Q.aoDepthFromBeauty !== false;
  let depthTex = null;
  if (shareDepth) {
    depthTex = new THREE.DepthTexture(size.x, size.y, THREE.UnsignedIntType);
    rt.depthTexture = depthTex;
  }
  const composer = new EffectComposer(renderer, rt);
  if (shareDepth) composer.renderTarget2.depthTexture = depthTex;
  let outsideRT = null;
  if (outside) {
    // overrides.outsideMsaa: the city behind the window rarely needs MSAA (its edges are mostly the blinds', drawn in the
    // room pass) - 0 saves a multisampled HDR target
    outsideRT = new THREE.WebGLRenderTarget(size.x, size.y, { type: THREE.HalfFloatType, samples: Q.outsideMsaa ?? Q.msaa });
    outsideRT.texture.colorSpace = THREE.LinearSRGBColorSpace;
    scene.background = outsideRT.texture;
    scene.backgroundIntensity = outside.brightness ?? 1;
  }
  const aoPass = Q.ao === 'none' ? null
    : await createAOPass(Q.ao, { scene, camera, width: size.x, height: size.y, scale: Q.aoScale, samples: Q.aoSamples, ...aoOptions });
  // (setGBuffer after construction: in r169 passing depthTexture to the GTAOPass constructor throws, line 208)
  if (shareDepth && aoPass) aoPass.setGBuffer(depthTex);
  const renderPass = new RenderPass(scene, camera);
  if (Q.ao === 'n8ao') composer.addPass(aoPass);
  else { composer.addPass(renderPass); if (aoPass) composer.addPass(aoPass); }
  let bloomPass = null;
  if (Q.bloom && (bloom.strength ?? 0.08) > 0) {
    // at half the drawing buffer (also on every resize): the glow is blurred anyway, its mip chain then costs a quarter
    bloomPass = new UnrealBloomPass(new THREE.Vector2(size.x / 2, size.y / 2), bloom.strength ?? 0.08, bloom.radius ?? 0.35, bloom.threshold ?? 0.92);
    const bloomSetSize = bloomPass.setSize.bind(bloomPass);
    bloomPass.setSize = (w, h) => bloomSetSize(Math.max(1, Math.round(w / 2)), Math.max(1, Math.round(h / 2)));
    guardBloomInput(bloomPass);
    composer.addPass(bloomPass);
  }
  // Q.grade (default on): a camera's imperfections on the final image, as felixrieseberg.com/about-me does in its
  // "grade, bloom and output" pass - a little barrel distortion, lateral chromatic aberration towards the corners, a
  // strong vignette and fine animated grain (stronger in the shadows) - then the renderer's tone mapping and sRGB.
  // Cheap (one full-screen pass replacing OutputPass); it hides CG crispness and makes edges read as photographed.
  const outputPass = Q.grade === false ? new OutputPass() : createGradePass(renderer, Q.grade || {});
  composer.addPass(outputPass);
  // without MSAA, SMAA on the final (tone-mapped, sRGB) image: no stair-steps on tilted edges for ~1 ms
  let smaaPass = null;
  if (!Q.msaa && Q.smaa !== false) {
    smaaPass = new SMAAPass(size.x, size.y);
    composer.addPass(smaaPass);
  }

  const tmpV = new THREE.Vector2();
  const outsideStats = { rendered: 0, skipped: 0 };
  function setSize(w, h) {
    composer.setSize(w, h);
    renderer.getDrawingBufferSize(tmpV);
    outsideRT?.setSize(tmpV.x, tmpV.y);
  }
  function renderOutside() {
    if (!outside) return;
    // outside.visible(): false when no window is on screen (src/scene/window-visibility.js); the target keeps its last
    // image. stats: rendered / skipped frames
    if (outside.visible && !outside.visible()) { outsideStats.skipped++; return; }
    outsideStats.rendered++;
    const oc = outside.camera;
    oc.position.copy(camera.position);
    oc.quaternion.copy(camera.quaternion);
    if (oc.fov !== camera.fov || oc.aspect !== camera.aspect) { oc.fov = camera.fov; oc.aspect = camera.aspect; oc.updateProjectionMatrix(); }
    const prev = renderer.getRenderTarget();
    // the city keeps live shadows (its lamps' shadows follow the swaying trees) even when the room's are frozen
    const au = renderer.shadowMap.autoUpdate, nu = renderer.shadowMap.needsUpdate;
    renderer.shadowMap.autoUpdate = true;
    renderer.setRenderTarget(outsideRT);
    renderer.clear();
    renderer.render(outside.scene, oc);
    renderer.setRenderTarget(prev);
    renderer.shadowMap.autoUpdate = au; renderer.shadowMap.needsUpdate = nu;
  }
  function render(dt) {
    renderOutside();
    composer.render(dt); // the first scene render in here consumes a pending shadowMap.needsUpdate (freezeShadows)
  }
  function setOutsideBrightness(k) { scene.backgroundIntensity = k; }
  function dispose() {
    composer.passes.forEach((p) => p.dispose?.());
    rt.dispose(); outsideRT?.dispose();
    if (scene.background === outsideRT?.texture) scene.background = null;
  }
  return { composer, render, renderOutside, setSize, setOutsideBrightness, dispose, quality: Q, passes: { renderPass, aoPass, bloomPass, outputPass, smaaPass }, outsideRT, outsideStats };
}

// ---------------------------------------------------------------------------------------------------------------
// Environment (reflections). kind: 'room' (RoomEnvironment, procedural), 'hdri' (equirect .hdr, e.g. Poly Haven),
// 'probe' (a capture of the apartment itself; see captureRoomProbe).
export async function createEnvironment(renderer, scene, { kind = 'room', url, intensity = 0.45, rotationY = 0, probe } = {}) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  let rt;
  if (kind === 'hdri') {
    const { RGBELoader } = await import('three/addons/loaders/RGBELoader.js'); // only loaded on demand: not in the main bundle
    const tex = await new RGBELoader().loadAsync(url);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    rt = pmrem.fromEquirectangular(tex);
    tex.dispose();
  } else if (kind === 'probe') {
    const cap = await captureRoomProbe(renderer, scene, probe);
    rt = cap.envRT;
  } else {
    rt = pmrem.fromScene(new RoomEnvironment(), 0.04);
  }
  pmrem.dispose();
  scene.environment = rt.texture;
  scene.environmentIntensity = intensity;
  scene.environmentRotation.set(0, rotationY, 0);
  return { texture: rt.texture, dispose: () => rt.dispose() };
}

// Renders the apartment into a cube map from `position` (with the current lights and shadows), converts it to a
// PMREM env map (box-projectable reflections of the real room) and to an SH9 LightProbe (diffuse bounce + skylight
// through the window). The city is captured too (a second cube from the outside scene used as background), so
// windows show the street in reflections and the probe gets the sky's light. One-off: ~tens of ms at load.
// outsideCube: reuse a city cube from an earlier capture at the same position (keepOutside: true returns it as
// .outsideCube instead of disposing it; the caller disposes it) - the city is the expensive part of a capture.
// The CubeCameras are reused per renderer: three keeps a transmission render target per camera id for as long as the
// renderer lives, so six fresh cameras per capture leaked one target per re-capture (day/night switches).
const _cubeCams = new WeakMap();
function cubeCamera(renderer, key, near, far, rt) {
  let m = _cubeCams.get(renderer);
  if (!m) _cubeCams.set(renderer, (m = new Map()));
  const k = `${key}|${near}|${far}`;
  let cam = m.get(k);
  if (!cam) m.set(k, (cam = new THREE.CubeCamera(near, far, rt)));
  cam.renderTarget = rt;
  return cam;
}
export async function captureRoomProbe(renderer, scene, { position, size = 256, near = 0.05, far = 30, outside = null, hide = [], outsideCube = null, keepOutside = false } = {}) {
  const cubeRT = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
  const cubeCam = cubeCamera(renderer, 'room', near, far, cubeRT);
  cubeCam.position.copy(position);
  const prevBg = scene.background, prevBgI = scene.backgroundIntensity;
  let outRT = null;
  if (outsideCube) {
    scene.background = outsideCube;
    scene.backgroundIntensity = outside?.brightness ?? 1;
  } else if (outside) {
    outRT = new THREE.WebGLCubeRenderTarget(size, { type: THREE.HalfFloatType, generateMipmaps: false });
    const oc = cubeCamera(renderer, 'outside', 0.5, 150000, outRT);
    oc.position.copy(position);
    outside.scene.add(oc);
    oc.update(renderer, outside.scene);
    outside.scene.remove(oc);
    scene.background = outRT.texture;
    scene.backgroundIntensity = outside.brightness ?? 1;
  } else if (prevBg?.isTexture && !prevBg.isCubeTexture) {
    scene.background = new THREE.Color('#9fb3c8'); // a planar background makes no sense in a cube
  }
  // transmissive meshes (glass) stay out of the capture: three would allocate a screen-sized transmission target for
  // each of the six cube faces and keep it for the renderer's lifetime (~14 MB each at 1440×900)
  const transmissive = [];
  scene.traverse((o) => { if (o.isMesh && o.visible && [o.material].flat().some((m) => m?.transmission > 0)) transmissive.push(o); });
  const hidden = [...hide, ...transmissive].filter((o) => o.visible);
  hidden.forEach((o) => { o.visible = false; });
  scene.add(cubeCam);
  cubeCam.update(renderer, scene);
  scene.remove(cubeCam);
  hidden.forEach((o) => { o.visible = true; });
  scene.background = prevBg; scene.backgroundIntensity = prevBgI;
  const pmrem = new THREE.PMREMGenerator(renderer);
  const envRT = pmrem.fromCubemap(cubeRT.texture);
  pmrem.dispose();
  const lightProbe = await LightProbeGenerator.fromCubeRenderTarget(renderer, cubeRT);
  if (keepOutside) return { cubeRT, envRT, lightProbe, position: position.clone(), outsideCube: outRT?.texture ?? outsideCube, outsideRT: outRT };
  outRT?.dispose();
  return { cubeRT, envRT, lightProbe, position: position.clone() };
}

// ---------------------------------------------------------------------------------------------------------------
// Box-projected (parallax-corrected) env map: three has none built in. Patches MeshStandard/Physical materials so
// the reflection ray is intersected with the room's box and re-aimed from the probe position. Makes the captured room
// line up in the floor, chrome and glass reflections instead of floating at infinity. Cost: a few ALU ops per pixel.
const BP_HEAD = /* glsl */`
uniform vec3 bpMin;
uniform vec3 bpMax;
uniform vec3 bpPos;
varying vec3 vBpWorld;
vec3 bpParallax( vec3 dir ) {
  vec3 d = normalize( dir );
  vec3 t1 = ( bpMax - vBpWorld ) / d;
  vec3 t2 = ( bpMin - vBpWorld ) / d;
  vec3 tf = max( t1, t2 );
  float t = min( min( tf.x, tf.y ), tf.z );
  return normalize( vBpWorld + d * max( t, 0.0 ) - bpPos );
}
`;
export function applyBoxProjection(root, { min, max, position }) {
  const uniforms = { bpMin: { value: min.clone() }, bpMax: { value: max.clone() }, bpPos: { value: position.clone() } };
  const chunk = THREE.ShaderChunk.envmap_physical_pars_fragment.replace(
    'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );',
    'reflectVec = inverseTransformDirection( reflectVec, viewMatrix );\n\t\t\treflectVec = bpParallax( reflectVec );',
  );
  let n = 0;
  const seen = new Set();
  root.traverse((o) => {
    if (!o.isMesh) return;
    for (const m of [].concat(o.material)) {
      if (!m?.isMeshStandardMaterial || seen.has(m) || m.userData.boxProjected) continue;
      seen.add(m);
      const prev = m.onBeforeCompile, prevKey = m.customProgramCacheKey;
      m.onBeforeCompile = (shader, r) => {
        prev?.call(m, shader, r);
        Object.assign(shader.uniforms, uniforms);
        shader.vertexShader = 'varying vec3 vBpWorld;\n' + shader.vertexShader.replace('#include <worldpos_vertex>', `#include <worldpos_vertex>
  vec4 bpW = vec4( transformed, 1.0 );
  #ifdef USE_BATCHING
  bpW = batchingMatrix * bpW;
  #endif
  #ifdef USE_INSTANCING
  bpW = instanceMatrix * bpW;
  #endif
  vBpWorld = ( modelMatrix * bpW ).xyz;`);
        shader.fragmentShader = BP_HEAD + shader.fragmentShader.replace('#include <envmap_physical_pars_fragment>', chunk);
      };
      m.customProgramCacheKey = () => (prevKey ? prevKey.call(m) : '') + '|boxproj';
      m.userData.boxProjected = true;
      m.needsUpdate = true;
      n++;
    }
  });
  return { uniforms, count: n };
}

// ---------------------------------------------------------------------------------------------------------------
// Contact shadows (vanilla port of the drei technique): an orthographic camera looks UP from the floor, renders
// the scene's depth-from-floor as alpha into a small target, blurs it twice, and a floor-hugging plane shows it.
// The furniture is static, so it is baked once (call .update() after moving things): per-frame cost ≈ one textured
// transparent quad.
export function createContactShadows(renderer, scene, { center = new THREE.Vector3(), width = 3, depth = 3, height = 0.5, resolution = 512, blur = 2, opacity = 0.75, darkness = 1.5, y = 0.003 } = {}) {
  const group = new THREE.Group();
  group.name = 'contact-shadows';
  group.position.set(center.x, center.y + y, center.z);
  const rt = new THREE.WebGLRenderTarget(resolution, resolution);
  const rtBlur = new THREE.WebGLRenderTarget(resolution, resolution);
  rt.texture.generateMipmaps = rtBlur.texture.generateMipmaps = false;
  const plane = new THREE.Mesh(
    new THREE.PlaneGeometry(width, depth).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({ map: rt.texture, transparent: true, opacity, depthWrite: false, color: '#000000', polygonOffset: true, polygonOffsetFactor: -2 }),
  );
  // the target holds black with alpha = shadow; show alpha only (the texture's rgb is 0)
  plane.material.onBeforeCompile = (s) => { s.fragmentShader = s.fragmentShader.replace('#include <map_fragment>', 'diffuseColor.a *= texture2D( map, vMapUv ).a;'); };
  plane.renderOrder = -1;
  plane.scale.z = -1; // the up-looking camera mirrors z
  plane.castShadow = plane.receiveShadow = false;
  group.add(plane);
  const cam = new THREE.OrthographicCamera(-width / 2, width / 2, depth / 2, -depth / 2, 0, height);
  cam.rotation.x = Math.PI / 2;
  group.add(cam);
  const depthMat = new THREE.MeshDepthMaterial({ depthTest: false, depthWrite: false, side: THREE.DoubleSide });
  depthMat.onBeforeCompile = (s) => {
    s.uniforms.darkness = { value: darkness };
    s.fragmentShader = 'uniform float darkness;\n' + s.fragmentShader.replace('gl_FragColor = vec4( vec3( 1.0 - fragCoordZ ), opacity );', 'gl_FragColor = vec4( vec3( 0.0 ), ( 1.0 - fragCoordZ ) * darkness );');
  };
  const hBlur = new THREE.ShaderMaterial(HorizontalBlurShader); hBlur.depthTest = false;
  const vBlur = new THREE.ShaderMaterial(VerticalBlurShader); vBlur.depthTest = false;
  const quad = new FullScreenQuad();
  function blurOnce(amount) {
    quad.material = hBlur; hBlur.uniforms.tDiffuse.value = rt.texture; hBlur.uniforms.h.value = amount / 256;
    renderer.setRenderTarget(rtBlur); quad.render(renderer);
    quad.material = vBlur; vBlur.uniforms.tDiffuse.value = rtBlur.texture; vBlur.uniforms.v.value = amount / 256;
    renderer.setRenderTarget(rt); quad.render(renderer);
  }
  function update(exclude = []) {
    const prev = { bg: scene.background, ov: scene.overrideMaterial, rt: renderer.getRenderTarget(), cc: renderer.getClearColor(new THREE.Color()), ca: renderer.getClearAlpha(), tm: renderer.toneMapping };
    const hidden = [group, ...exclude].filter((o) => o.visible);
    hidden.forEach((o) => { o.visible = false; });
    scene.background = null; scene.overrideMaterial = depthMat;
    renderer.setClearColor(0x000000, 0);
    renderer.setRenderTarget(rt); renderer.clear();
    group.updateMatrixWorld(true);
    renderer.render(scene, cam);
    scene.overrideMaterial = prev.ov; scene.background = prev.bg;
    blurOnce(blur); blurOnce(blur * 0.4);
    renderer.setRenderTarget(prev.rt); renderer.setClearColor(prev.cc, prev.ca);
    hidden.forEach((o) => { o.visible = true; });
  }
  scene.add(group);
  update();
  return { group, update, dispose: () => { rt.dispose(); rtBlur.dispose(); plane.geometry.dispose(); plane.material.dispose(); depthMat.dispose(); hBlur.dispose(); vBlur.dispose(); quad.dispose(); scene.remove(group); } };
}

// ---------------------------------------------------------------------------------------------------------------
// GI approximation without baking. (1) bounce fill: the sun patch on the floor re-emits warm light upwards (an
// unshadowed wide spot standing on the patch, aimed at the ceiling); (2) an SH light probe from the room capture
// (captureRoomProbe().lightProbe) replaces the flat hemisphere/ambient fill.
export function createBounceFill(scene, { at, color = '#ffd8a8', intensity = 1.2, distance = 6 } = {}) {
  const s = new THREE.SpotLight(color, intensity, distance, Math.PI * 0.48, 1, 2);
  s.position.copy(at).add(new THREE.Vector3(0, 0.05, 0));
  s.target.position.copy(at).add(new THREE.Vector3(0, 3, 0));
  s.castShadow = false;
  s.name = 'bounce-fill';
  scene.add(s, s.target);
  return s;
}

// ---------------------------------------------------------------------------------------------------------------
// Static shadows: the furniture does not move, so the sun (4096²) and window-spot (2048²) shadow maps need not be
// re-rendered every frame (that is ~2× the scene's triangles per frame). Call refresh() after moving/rebuilding
// anything (layout edits, blinds tilt, desk height) or when the sun moves.
// (With createPipeline, the city render in between does not consume the pending update: see renderOutside.)
export function freezeShadows(renderer) {
  renderer.shadowMap.autoUpdate = false;
  renderer.shadowMap.needsUpdate = true;
  return { refresh: () => { renderer.shadowMap.needsUpdate = true; }, unfreeze: () => { renderer.shadowMap.autoUpdate = true; } };
}

// ---------------------------------------------------------------------------------------------------------------
// All-in-one. Recommended defaults (from lighting tests): AgX, GTAO, captured room probe with box projection + SH
// light probe, baked contact shadows under the desk area, MSAA x4 composer, bloom kept subtle.
export async function applyLighting({
  renderer, scene, camera, outside = null, quality = 'normal', tone = 'neutral', exposure,
  env = 'probe', envIntensity = 0.6, hdriUrl, probeAt, roomBox, giProbe = true, giIntensity = 0.8, flatFill = [],
  contact = null, bloom = {}, ao, aoOptions, staticShadows = true,
} = {}) {
  const Q = QUALITY[quality] || QUALITY.normal;
  configureToneMapping(renderer, tone, exposure);
  const out = { quality: Q };
  if (env === 'probe' && probeAt) {
    // two bounces: capture lit by the current fill (+ a faint RoomEnvironment if there is no env yet),
    // then light the room with that probe, dim the flat hemisphere/ambient fill and capture again
    let tmpEnv = null;
    if (!scene.environment) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      tmpEnv = pmrem.fromScene(new RoomEnvironment(), 0.04);
      pmrem.dispose();
      scene.environment = tmpEnv.texture;
      scene.environmentIntensity = 0.45;
    }
    let cap = await captureRoomProbe(renderer, scene, { position: probeAt, size: Q.probeSize, outside });
    if (giProbe) {
      scene.add(cap.lightProbe);
      flatFill.forEach((l) => { l.userData.preProbeIntensity = l.intensity; l.intensity *= 0.25; });
      const cap2 = await captureRoomProbe(renderer, scene, { position: probeAt, size: Q.probeSize, outside });
      scene.remove(cap.lightProbe);
      cap.cubeRT.dispose(); cap.envRT.dispose();
      cap = cap2;
      cap.lightProbe.intensity = giIntensity;
      scene.add(cap.lightProbe);
      out.lightProbe = cap.lightProbe;
    }
    tmpEnv?.dispose();
    scene.environment = cap.envRT.texture;
    scene.environmentIntensity = envIntensity;
    cap.cubeRT.dispose(); // the PMREM copy and the SH probe are all that is kept
    out.capture = cap;
    if (roomBox) out.boxProjection = applyBoxProjection(scene, { min: roomBox.min, max: roomBox.max, position: probeAt });
  } else {
    out.environment = await createEnvironment(renderer, scene, { kind: env === 'probe' ? 'room' : env, url: hdriUrl, intensity: envIntensity });
  }
  if (contact && Q.contactShadows) out.contactShadows = createContactShadows(renderer, scene, contact);
  out.pipeline = await createPipeline({ renderer, scene, camera, outside, quality, ao, aoOptions, bloom });
  if (staticShadows) out.shadows = freezeShadows(renderer);
  out.render = out.pipeline.render;
  out.setSize = out.pipeline.setSize;
  return out;
}

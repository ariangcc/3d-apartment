import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';

// The stylized shading kit used by every prop:
//  1. a ramp texture (gradientMap) that turns N·L into two crisp tones plus a narrow mid band,
//  2. a coloured "terminator": the shade side is tinted (lavender by day, deep blue at night) instead of greyed,
//  3. a banded fresnel rim light,
//  4. an optional hard "anime" specular blob for glossy things (ceramic, beak, eyes),
//  5. inverted-hull outlines in a darker, more saturated version of the base colour.

// Uniforms shared by all toon materials, so day/night only touches one object.
export const toonUniforms = {
  uShadeColor: { value: new THREE.Color(0.42, 0.36, 0.72) },
  uRimColor: { value: new THREE.Color(1.0, 0.93, 0.8) },
  uRimStrength: { value: 0.45 },
};

function makeRamp() {
  const n = 128, data = new Uint8Array(n * 4);
  const ss = (a, b, x) => { const t = Math.min(Math.max((x - a) / (b - a), 0), 1); return t * t * (3 - 2 * t); };
  for (let i = 0; i < n; i++) {
    const x = i / (n - 1); // = N·L * .5 + .5, so .5 is the terminator
    const v = 0.5 * ss(0.44, 0.48, x) + 0.5 * ss(0.6, 0.63, x);
    data.set([v * 255, v * 255, v * 255, 255], i * 4);
  }
  const tex = new THREE.DataTexture(data, n, 1, THREE.RGBAFormat);
  tex.minFilter = tex.magFilter = THREE.LinearFilter; // tiny soft edge = anti-aliased band, not pixel stairs
  tex.generateMipmaps = false;
  tex.needsUpdate = true;
  return tex;
}
export const RAMP = makeRamp();

const TOON_PARS = /* glsl */ `
varying vec3 vViewPosition;
uniform vec3 uShadeColor;
struct ToonMaterial { vec3 diffuseColor; };
void RE_Direct_Toon( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight ) {
  float ramp = getGradientIrradiance( geometryNormal, directLight.direction ).r;
  vec3 irradiance = mix( uShadeColor * .35, vec3( 1. ), ramp ) * directLight.color;
  reflectedLight.directDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
void RE_IndirectDiffuse_Toon( const in vec3 irradiance, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in ToonMaterial material, inout ReflectedLight reflectedLight ) {
  reflectedLight.indirectDiffuse += irradiance * BRDF_Lambert( material.diffuseColor );
}
#define RE_Direct RE_Direct_Toon
#define RE_IndirectDiffuse RE_IndirectDiffuse_Toon
`;

const OUTGOING = 'vec3 outgoingLight = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse + totalEmissiveRadiance;';
const RIM_SPEC = /* glsl */ `
  ${OUTGOING}
  {
    vec3 vdir = normalize( vViewPosition );
    float fres = 1. - saturate( dot( normal, vdir ) );
    float rim = smoothstep( .58, .66, fres ) * smoothstep( -.5, .3, normal.y + normal.x * .3 );
    outgoingLight += rim * uRimStrength * uRimFactor * ( uRimColor * .55 + diffuseColor.rgb * .6 );
    #if NUM_DIR_LIGHTS > 0
      if ( uSpec > 0. ) {
        vec3 h = normalize( directionalLights[ 0 ].direction + vdir );
        float s = smoothstep( .965, .975, dot( normal, h ) );
        outgoingLight += s * uSpec * ( directionalLights[ 0 ].color * .35 + .25 );
      }
    #endif
  }
`;

// opts: { spec, rim, emissive, emissiveIntensity, fog, transparent, opacity, side }
export function toon(color, opts = {}) {
  const m = new THREE.MeshToonMaterial({
    color,
    gradientMap: RAMP,
    emissive: opts.emissive ?? 0x000000,
    emissiveIntensity: opts.emissiveIntensity ?? 1,
    fog: opts.fog ?? true,
    side: opts.side ?? THREE.FrontSide,
  });
  const local = { uSpec: { value: opts.spec ?? 0 }, uRimFactor: { value: opts.rim ?? 1 } };
  m.userData.local = local;
  m.onBeforeCompile = (s) => {
    Object.assign(s.uniforms, toonUniforms, local);
    s.fragmentShader = 'uniform vec3 uRimColor; uniform float uRimStrength, uRimFactor, uSpec;\n' + s.fragmentShader
      .replace('#include <lights_toon_pars_fragment>', TOON_PARS)
      .replace(OUTGOING, RIM_SPEC);
    if (opts.patch) opts.patch(s);
  };
  if (opts.patch) m.customProgramCacheKey = () => opts.patchKey || 'toon-patched';
  return m;
}

// ---- outlines (inverted hull) ----
// A copy of the mesh, pushed out along smoothed normals in view space by an amount proportional to depth
// (so the line keeps a constant pixel width), drawn back faces only.
const hullGeoCache = new WeakMap();
function hullGeometry(geo) {
  if (hullGeoCache.has(geo)) return hullGeoCache.get(geo);
  let g = geo.clone();
  for (const k of Object.keys(g.attributes)) if (k !== 'position') g.deleteAttribute(k);
  g = mergeVertices(g, 1e-4); // weld seams so hard edges (cylinder caps, box sides) don't split the hull
  g.computeVertexNormals();
  hullGeoCache.set(geo, g);
  return g;
}

export const outlineUniforms = { uOutlineScale: { value: 1 } };

export function outlineColor(base) {
  const c = new THREE.Color(base), hsl = {};
  c.getHSL(hsl);
  return new THREE.Color().setHSL((hsl.h + 0.98) % 1, Math.min(1, hsl.s * 1.1 + 0.15), Math.min(hsl.l * 0.32, 0.22));
}

export function addOutline(mesh, width = 0.0035, color) {
  const col = color !== undefined ? new THREE.Color(color) : outlineColor(mesh.material.color);
  const mat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: { uWidth: { value: width }, uColor: { value: col }, ...outlineUniforms },
    vertexShader: /* glsl */ `
      uniform float uWidth, uOutlineScale;
      void main(){
        vec4 mv = modelViewMatrix * vec4( position, 1. );
        vec3 n = normalize( normalMatrix * normal );
        mv.xyz += n * uWidth * uOutlineScale * clamp( -mv.z, .3, 8. );
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      void main(){ gl_FragColor = vec4( uColor, 1. ); }`,
  });
  const hull = new THREE.Mesh(hullGeometry(mesh.geometry), mat);
  hull.raycast = () => {};
  hull.userData.isOutline = true;
  mesh.add(hull);
  return hull;
}

// Convenience: a toon mesh with shadows and an outline.
export function part(geo, mat, { outline = 0.0035, cast = true, receive = true, outlineCol } = {}) {
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = cast;
  m.receiveShadow = receive;
  if (outline) addOutline(m, outline, outlineCol);
  return m;
}

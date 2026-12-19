import * as THREE from 'three';
import { RNM_BASIS } from './bake.js';

// Two shaders, after Source's two big ones. Written from the ideas, not copied:
//
// LightmappedGeneric (world brushes) - sdk2013 src/materialsystem/stdshaders/lightmappedgeneric_ps2_3_x.h
//   - three lightmaps blended by the squared, normalised dot of the bumped normal with each basis vector (:449-462)
//   - cubemap specular: texCUBE(reflect) * $envmaptint * fresnel, fresnel = pow(1 - N.V, 5) rescaled
//     between $fresnelreflection and 1 (:522-545)
// VertexLitGeneric (models) - common_vertexlitgeneric_dx9.h
//   - ambient cube: six colours weighted by the squared normal (:41-79)
//   - local lights with Half-Lambert, (0.5 N.L + 0.5)^2 (:86-120)
//   - Phong: pow(R.L, exponent) masked by N.L (:168-198), plus cubemap reflection and $selfillum.
//
// Everything outputs linear HDR. Exposure and the display transform happen once, in post.js.

const BASIS_GLSL = RNM_BASIS.map((b) => `vec3(${b.map((v) => v.toFixed(8)).join(',')})`);

// Uniforms shared by every material (same objects, so updating one updates all).
export const shared = {
  tEnv: { value: null },
  uEnvOn: { value: 0 },
  uTime: { value: 0 },
  uLightmapOnly: { value: 0 },
};

export function lightmappedGeneric({ face, tex, tileSize = 1, envTint = 0.1, fresnel = 0.1, envLod = 2, bump = 1, tint = [1, 1, 1] }) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      tAlbedo: { value: tex.albedo },
      tNormal: { value: tex.normal },
      tLM0: { value: face.lightmaps[0] },
      tLM1: { value: face.lightmaps[1] },
      tLM2: { value: face.lightmaps[2] },
      uTile: { value: new THREE.Vector2(face.lenU / tileSize, face.lenV / tileSize) },
      uT: { value: new THREE.Vector3(...face.t) },
      uB: { value: new THREE.Vector3(...face.b) },
      uN: { value: new THREE.Vector3(...face.N) },
      uEnvTint: { value: envTint },
      uFresnel: { value: fresnel },
      uEnvLod: { value: envLod },
      uBump: { value: bump },
      uTint: { value: new THREE.Vector3(...tint) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vWorld;
      void main(){
        vUv = uv;
        vec4 w = modelMatrix * vec4(position, 1.);
        vWorld = w.xyz;
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      uniform sampler2D tAlbedo, tNormal, tLM0, tLM1, tLM2;
      uniform samplerCube tEnv;
      uniform vec2 uTile; uniform vec3 uT, uB, uN, uTint;
      uniform float uEnvTint, uFresnel, uEnvLod, uBump, uEnvOn, uLightmapOnly;
      varying vec2 vUv; varying vec3 vWorld;
      const vec3 B0 = ${BASIS_GLSL[0]}, B1 = ${BASIS_GLSL[1]}, B2 = ${BASIS_GLSL[2]};
      void main(){
        vec2 tuv = vUv * uTile;
        vec3 albedo = texture2D(tAlbedo, tuv).rgb * uTint;
        vec3 nts = texture2D(tNormal, tuv).xyz * 2. - 1.;
        nts = normalize(vec3(nts.xy * uBump, nts.z));

        // Radiosity normal mapping: weight each basis lightmap by how much the bumped normal faces it.
        vec3 dp = clamp(vec3(dot(nts, B0), dot(nts, B1), dot(nts, B2)), 0., 1.);
        dp *= dp;
        vec3 diffuse = (dp.x * texture2D(tLM0, vUv).rgb + dp.y * texture2D(tLM1, vUv).rgb + dp.z * texture2D(tLM2, vUv).rgb)
                     / max(dp.x + dp.y + dp.z, 1e-4);
        if (uLightmapOnly > .5) albedo = vec3(.6);

        // Specular from the nearest baked cubemap, with Schlick-style fresnel between uFresnel and 1.
        vec3 N = normalize(uT * nts.x + uB * nts.y + uN * nts.z);
        vec3 V = normalize(cameraPosition - vWorld);
        vec3 R = reflect(-V, N);
        float fres = pow(1. - clamp(dot(N, V), 0., 1.), 5.) * (1. - uFresnel) + uFresnel;
        vec3 spec = textureLod(tEnv, R, uEnvLod).rgb * uEnvTint * fres * uEnvOn * (1. - uLightmapOnly);

        gl_FragColor = vec4(albedo * diffuse + spec, 1.);
      }`,
  });
}

// Line lights: the ceiling strips, evaluated per pixel for models. Irradiance of a Lambertian strip of radiance Le and
// width w, integrated analytically along its length (perpendicular case), then shaped with Half-Lambert.
export function vertexLitGeneric({ albedoMap = null, color = [0.6, 0.6, 0.6], envTint = 0.2, fresnelRanges = [0.1, 0.5, 1], phongExp = 20, phongBoost = 1, envLod = 1, selfIllum = [0, 0, 0], lines }) {
  return new THREE.ShaderMaterial({
    uniforms: {
      ...shared,
      tAlbedo: { value: albedoMap },
      uHasMap: { value: albedoMap ? 1 : 0 },
      uColor: { value: new THREE.Vector3(...color) },
      uAmb: { value: Array.from({ length: 6 }, () => new THREE.Vector3()) },
      uLA: { value: lines.map((l) => new THREE.Vector3(...l.a)) },
      uLB: { value: lines.map((l) => new THREE.Vector3(...l.b)) },
      uLN: { value: lines.map((l) => new THREE.Vector3(...l.n)) },
      uLE: { value: lines.map((l) => new THREE.Vector3(...l.Lew)) },
      uEnvTint: { value: envTint },
      uFresnelRanges: { value: new THREE.Vector3(...fresnelRanges) },
      uPhongExp: { value: phongExp },
      uPhongBoost: { value: phongBoost },
      uEnvLod: { value: envLod },
      uSelfIllum: { value: new THREE.Vector3(...selfIllum) },
    },
    vertexShader: /* glsl */ `
      varying vec2 vUv; varying vec3 vWorld, vN;
      void main(){
        vUv = uv;
        vec4 w = modelMatrix * vec4(position, 1.);
        vWorld = w.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * w;
      }`,
    fragmentShader: /* glsl */ `
      #define PI 3.14159265
      uniform sampler2D tAlbedo; uniform samplerCube tEnv;
      uniform float uHasMap, uEnvTint, uPhongExp, uPhongBoost, uEnvLod, uEnvOn, uLightmapOnly;
      uniform vec3 uColor, uFresnelRanges, uSelfIllum;
      uniform vec3 uAmb[6], uLA[2], uLB[2], uLN[2], uLE[2];
      varying vec2 vUv; varying vec3 vWorld, vN;

      vec3 ambientCube(vec3 n){
        vec3 n2 = n * n;
        return n2.x * (n.x > 0. ? uAmb[0] : uAmb[1])
             + n2.y * (n.y > 0. ? uAmb[2] : uAmb[3])
             + n2.z * (n.z > 0. ? uAmb[4] : uAmb[5]);
      }
      float F(float l, float d){ return l / (2. * (d * d + l * l)) + atan(l / d) / (2. * d); }

      // Three-point fresnel: blends low->mid over the first half, mid->high over the second
      // (the idea behind $phongfresnelranges; common_vertexlitgeneric_dx9.h:216-230).
      float fresnelRanges(float ndv){
        float f = 1. - clamp(ndv, 0., 1.); f *= f;
        return f < .5 ? mix(uFresnelRanges.x, uFresnelRanges.y, f * 2.) : mix(uFresnelRanges.y, uFresnelRanges.z, f * 2. - 1.);
      }

      void main(){
        vec4 tex = uHasMap > .5 ? texture2D(tAlbedo, vUv) : vec4(1.);
        vec3 albedo = tex.rgb * uColor;
        if (uLightmapOnly > .5) albedo = vec3(.6);
        vec3 N = normalize(vN), V = normalize(cameraPosition - vWorld), R = reflect(-V, N);
        float ndv = dot(N, V);

        vec3 diffuse = ambientCube(N), spec = vec3(0.);
        for (int i = 0; i < 2; i++){
          vec3 ab = uLB[i] - uLA[i]; float len = length(ab); vec3 dir = ab / len;
          float s = dot(vWorld - uLA[i], dir);
          vec3 foot = uLA[i] + dir * s;
          float d = max(length(vWorld - foot), .05);
          float E = (F(len - s, d) - F(-s, d)) / PI;          // irradiance / pi for a facing receiver
          vec3 toFoot = (foot - vWorld) / d;
          float emit = max(dot(uLN[i], -toFoot), 0.);
          vec3 Lc = normalize(uLA[i] + dir * clamp(s, 0., len) - vWorld);
          float hl = .5 * dot(N, Lc) + .5; hl *= hl;           // Half-Lambert
          diffuse += uLE[i] * E * emit * hl;
          float rl = max(dot(R, Lc), 0.);
          spec += uLE[i] * E * emit * pow(rl, uPhongExp) * max(dot(N, Lc), 0.) * uPhongBoost;
        }
        float fres = fresnelRanges(ndv);
        vec3 env = textureLod(tEnv, R, uEnvLod).rgb * uEnvTint * fres * uEnvOn;

        vec3 col = albedo * diffuse + (spec * fres + env) * (1. - uLightmapOnly);
        // $selfillum: the albedo alpha masks in a glowing, unlit version of the albedo (lightmappedgeneric_ps2_3_x.h:515-519)
        float mask = uHasMap * tex.a * step(1e-4, dot(uSelfIllum, vec3(1.)));
        col = mix(col, uSelfIllum * albedo, mask);
        gl_FragColor = vec4(col, 1.);
      }`,
  });
}

import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';

export const DESERT_SUN_DIR = new THREE.Vector3(0.55, 0.34, -0.76).normalize();

/**
 * Subsurface Scattering (SSS) approximation via onBeforeCompile:
 * Adds backlit sun translucency & wrap-diffuse glow to foliage (palm fronds, cacti) and rally fabric.
 */
export function applySubsurfaceScattering(
  material: THREE.MeshStandardMaterial,
  sssColorHex: string,
  intensity = 0.65,
  power = 3.2
): THREE.MeshStandardMaterial {
  const sssColor = new THREE.Color(sssColorHex);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uSunDir = { value: DESERT_SUN_DIR };
    shader.uniforms.uSssColor = { value: sssColor };
    shader.uniforms.uSssIntensity = { value: intensity };
    shader.uniforms.uSssPower = { value: power };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSssWorldPos;
        varying vec3 vSssWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vSssWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vSssWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSunDir;
        uniform vec3 uSssColor;
        uniform float uSssIntensity;
        uniform float uSssPower;
        varying vec3 vSssWorldPos;
        varying vec3 vSssWorldNormal;`
      )
      .replace(
        '#include <dithering_fragment>',
        `
        vec3 sssViewDir = normalize(cameraPosition - vSssWorldPos);
        vec3 sssHalf = normalize(uSunDir + vSssWorldNormal * 0.45);
        float sssBack = pow(clamp(dot(sssViewDir, -sssHalf), 0.0, 1.0), uSssPower);
        float sssWrap = clamp(dot(vSssWorldNormal, uSunDir) * 0.5 + 0.5, 0.0, 1.0);
        gl_FragColor.rgb += uSssColor * (sssBack * 0.85 + sssWrap * 0.22) * uSssIntensity;
        #include <dithering_fragment>`
      );
  };

  material.needsUpdate = true;
  return material;
}

/**
 * Schlick Fresnel Effect via onBeforeCompile:
 * Enhances grazing-angle reflections & warm desert sunset rim highlights on car bodywork & glass.
 */
export function applyFresnelEffect(
  material: THREE.MeshPhysicalMaterial | THREE.MeshStandardMaterial,
  rimColorHex = '#ffd699',
  power = 3.8,
  intensity = 0.55
) {
  const rimColor = new THREE.Color(rimColorHex);

  material.onBeforeCompile = (shader) => {
    shader.uniforms.uFresnelColor = { value: rimColor };
    shader.uniforms.uFresnelPower = { value: power };
    shader.uniforms.uFresnelIntensity = { value: intensity };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vFrWorldPos;
        varying vec3 vFrWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vFrWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vFrWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uFresnelColor;
        uniform float uFresnelPower;
        uniform float uFresnelIntensity;
        varying vec3 vFrWorldPos;
        varying vec3 vFrWorldNormal;`
      )
      .replace(
        '#include <dithering_fragment>',
        `
        vec3 frV = normalize(cameraPosition - vFrWorldPos);
        vec3 frN = normalize(vFrWorldNormal);
        float fresnel = pow(1.0 - max(dot(frN, frV), 0.0), uFresnelPower);
        gl_FragColor.rgb += uFresnelColor * fresnel * uFresnelIntensity;
        #include <dithering_fragment>`
      );
  };

  material.needsUpdate = true;
  return material;
}

/**
 * Animated Water Caustics + Fresnel Surface Shader for the Desert Oasis:
 * Dual-layer refractive caustic interference web + grazing-angle Fresnel sky shimmer.
 */
export function createWaterCausticsMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uDeepColor: { value: new THREE.Color('#0a6a80') },
      uShallowColor: { value: new THREE.Color('#22d3ee') },
      uCausticColor: { value: new THREE.Color('#fef08a') },
      uSkyFresnelColor: { value: new THREE.Color('#fcd39d') },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uDeepColor;
      uniform vec3 uShallowColor;
      uniform vec3 uCausticColor;
      uniform vec3 uSkyFresnelColor;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      float causticPattern(vec2 p, float t) {
        vec2 i = p;
        float c = 0.0;
        float inten = 0.055;
        for (int n = 0; n < 4; n++) {
          float time = t * (1.0 - (3.0 / float(n + 2)));
          i = p + vec2(
            cos(time - i.x) + sin(time + i.y),
            sin(time - i.y) + cos(time + i.x)
          );
          c += 1.0 / max(0.05, length(vec2(
            p.x / (sin(i.x + time) / inten),
            p.y / (cos(i.y + time) / inten)
          )));
        }
        c /= 4.0;
        c = 1.17 - pow(c, 1.35);
        return clamp(pow(abs(c), 7.5), 0.0, 1.0);
      }

      void main() {
        vec2 centered = vUv - 0.5;
        float radial = length(centered) * 2.0;
        float edgeFade = 1.0 - smoothstep(0.72, 1.0, radial);

        vec2 p = vWorldPos.xz * 0.28;
        float c1 = causticPattern(p, uTime * 0.75);
        float c2 = causticPattern(p * 1.45 + vec2(2.3, -1.7), -uTime * 0.55);
        float caustics = clamp((c1 + c2) * 0.75, 0.0, 1.0);

        // View-angle Fresnel for grazing reflection sheen
        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 N = normalize(vec3(
          sin(vWorldPos.x * 1.4 + uTime * 2.1) * 0.04,
          1.0,
          cos(vWorldPos.z * 1.4 + uTime * 1.8) * 0.04
        ));
        float fresnel = pow(1.0 - max(dot(N, V), 0.0), 3.2);

        vec3 baseCol = mix(uDeepColor, uShallowColor, smoothstep(0.3, 0.95, radial));
        vec3 col = baseCol + uCausticColor * caustics * 0.95;
        col = mix(col, uSkyFresnelColor, fresnel * 0.65);

        // Lower alpha in center so Planar Reflector underneath shines crisply through!
        float alpha = (0.34 + caustics * 0.34 + fresnel * 0.25) * edgeFade;
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Real-time Planar Reflections using Three.js Reflector
 */
export function createPlanarReflector(radius: number): Reflector {
  const geo = new THREE.CircleGeometry(radius, 32);
  const reflector = new Reflector(geo, {
    clipBias: 0.005,
    textureWidth: 512,
    textureHeight: 512,
    color: 0x8fb8c9,
  });
  reflector.rotation.x = -Math.PI / 2;
  return reflector;
}

/**
 * Volumetric Fog Light Shafts (God Rays):
 * Additive atmospheric sunbeams streaming through canyon arches & across dunes.
 */
export function createVolumetricShaftMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color('#ffcf87') },
      uIntensity: { value: 0.16 },
    },
    vertexShader: `
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldPos = wp.xyz;
        vNormalW = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform vec3 uColor;
      uniform float uIntensity;
      varying vec2 vUv;
      varying vec3 vNormalW;
      varying vec3 vWorldPos;
      void main() {
        // Soft vertical fade at top & bottom of beam
        float vFade = smoothstep(0.0, 0.28, vUv.y) * (1.0 - smoothstep(0.65, 1.0, vUv.y));
        // Soft cylindrical silhouette fade using Fresnel-like normal dot view
        vec3 V = normalize(cameraPosition - vWorldPos);
        float edgeSoft = pow(abs(dot(normalize(vNormalW), V)), 1.6);
        // Subtle drifting desert dust shimmer inside the sunbeam
        float shimmer = 0.78 + 0.22 * sin(vUv.x * 18.0 + uTime * 0.65 + vWorldPos.x * 0.05);
        float alpha = vFade * edgeSoft * shimmer * uIntensity;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
}

/** Ensures geometry has a uv1 channel so Three.js aoMap renders properly */
export function ensureAOChannel(geo: THREE.BufferGeometry) {
  if (!geo.attributes.uv1 && geo.attributes.uv) {
    geo.setAttribute('uv1', geo.attributes.uv);
  }
}

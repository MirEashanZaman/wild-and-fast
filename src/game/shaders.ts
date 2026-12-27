import * as THREE from 'three';
import { Reflector } from 'three/examples/jsm/objects/Reflector.js';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';

// Warm low golden-hour sun direction (~19° elevation)
export const DESERT_SUN_DIR = new THREE.Vector3(0.62, 0.32, -0.71).normalize();

export interface LoadedHDRI {
  background: THREE.Texture;
  envMap: THREE.Texture;
  sunDirection: THREE.Vector3;
  dispose: () => void;
}

/**
 * Loads a genuine Poly Haven CC0 equirectangular .hdr sky, generates a PMREM IBL envMap,
 * and estimates the real sun direction from the brightest upper-hemisphere HDR pixel.
 */
export async function loadPolyHavenHDRI(
  renderer: THREE.WebGLRenderer,
  url: string
): Promise<LoadedHDRI> {
  const loader = new RGBELoader();
  loader.setDataType(THREE.HalfFloatType);
  const hdrTex = await loader.loadAsync(url);
  hdrTex.mapping = THREE.EquirectangularReflectionMapping;
  hdrTex.colorSpace = THREE.LinearSRGBColorSpace;
  hdrTex.needsUpdate = true;

  // Estimate brightest upper-hemisphere pixel to align warm low directional sun with HDRI sun
  const sunDirection = DESERT_SUN_DIR.clone();
  const img = hdrTex.image as { width?: number; height?: number; data?: Uint16Array | Float32Array };
  if (img && img.width && img.height && img.data) {
    const w = img.width;
    const h = img.height;
    const data = img.data;
    const isHalf = data instanceof Uint16Array;
    const readVal = (idx: number) =>
      isHalf ? THREE.DataUtils.fromHalfFloat((data as Uint16Array)[idx]) : (data as Float32Array)[idx];

    let bestLum = -1;
    let bestX = 0;
    let bestY = 0;
    const maxRow = Math.floor(h * 0.48);
    for (let y = 2; y < maxRow; y += 2) {
      for (let x = 0; x < w; x += 2) {
        const idx = (y * w + x) * 4;
        const lum = readVal(idx) * 0.2126 + readVal(idx + 1) * 0.7152 + readVal(idx + 2) * 0.0722;
        if (Number.isFinite(lum) && lum > bestLum) {
          bestLum = lum;
          bestX = x;
          bestY = y;
        }
      }
    }
    if (bestLum > 0) {
      const u = bestX / w;
      const v = bestY / h;
      const phi = (0.5 - u) * Math.PI * 2;
      const theta = v * Math.PI;
      const sinTheta = Math.sin(theta);
      const rawDir = new THREE.Vector3(
        Math.cos(phi) * sinTheta,
        Math.max(0.24, Math.cos(theta)),
        Math.sin(phi) * sinTheta
      ).normalize();
      sunDirection.copy(rawDir);
    }
  }

  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const pmremRT = pmrem.fromEquirectangular(hdrTex);
  pmrem.dispose();

  return {
    background: hdrTex,
    envMap: pmremRT.texture,
    sunDirection,
    dispose: () => {
      hdrTex.dispose();
      pmremRT.dispose();
    },
  };
}

/**
 * Generates a real HDRI Equirectangular Desert Sky + PMREM Environment Map
 * so all PBR metals, car clearcoats, glass, and sand receive authentic IBL reflections.
 */
export function createDesertHDRIEnvironment(renderer: THREE.WebGLRenderer): {
  envMap: THREE.Texture;
  dispose: () => void;
} {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const skyGeo = new THREE.SphereGeometry(50, 32, 16);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uSunDir: { value: DESERT_SUN_DIR },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uSunDir;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize(vDir);
        float y = d.y;
        // Upper sky: deep cobalt zenith -> apricot mid -> golden horizon
        vec3 zenith = vec3(0.10, 0.28, 0.56);
        vec3 midSky = vec3(0.92, 0.52, 0.26);
        vec3 horizon = vec3(1.15, 0.84, 0.52);
        // Lower hemisphere: warm bounced Mojave sand ground albedo
        vec3 ground = vec3(0.48, 0.31, 0.17);

        vec3 col = y >= 0.0
          ? mix(horizon, mix(midSky, zenith, smoothstep(0.18, 0.82, y)), smoothstep(0.0, 0.35, y))
          : mix(horizon * 0.72, ground, smoothstep(0.0, 0.4, -y));

        // High-dynamic-range sun disc & Mie scattering corona for crisp specular IBL highlights
        float sunDot = max(dot(d, uSunDir), 0.0);
        col += vec3(1.4, 0.88, 0.42) * pow(sunDot, 16.0) * 1.1;
        col += vec3(8.5, 6.8, 4.4) * smoothstep(0.994, 0.999, sunDot);

        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  const rt = pmrem.fromScene(envScene, 0.03);
  skyGeo.dispose();
  skyMat.dispose();
  pmrem.dispose();

  return {
    envMap: rt.texture,
    dispose: () => rt.dispose(),
  };
}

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
        // Subsurface shadow attenuation: warm translucent glow bleeds into shadowed backfaces
        float shadowSide = 1.0 - smoothstep(-0.2, 0.45, dot(vSssWorldNormal, uSunDir));
        gl_FragColor.rgb += uSssColor * (sssBack * (0.65 + shadowSide * 0.65) + sssWrap * 0.22) * uSssIntensity;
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

/**
 * Realistic 3-Texture Anti-Tiling PBR Desert Terrain Material:
 * Blends 3 Poly Haven CC0 PBR texture sets (Aerial Sand, Coast Sand 01, Cracked Red Ground)
 * — color, OpenGL normal, and roughness — using world-space macro noise, dual-scale rotated UVs,
 * and terrain slope/height weights so repetition disappears across the entire desert.
 */
export function createBlendedDesertTerrainMaterial(): THREE.MeshStandardMaterial {
  const loader = new THREE.TextureLoader();

  const loadTex = (path: string, isColor: boolean) => {
    const t = loader.load(path);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 8;
    t.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return t;
  };

  // Texture Set A: Wind-rippled desert sand (dune crests & open flats)
  const sandADiff = loadTex('/assets/textures/aerial_sand_diff_1k.jpg', true);
  const sandANor = loadTex('/assets/textures/aerial_sand_nor_1k.jpg', false);
  const sandARough = loadTex('/assets/textures/aerial_sand_rough_1k.jpg', false);

  // Texture Set B: Fine granular coastal/desert sand (macro anti-tiling patch blend)
  const sandBDiff = loadTex('/assets/textures/coast_sand_01_diff_1k.jpg', true);
  const sandBNor = loadTex('/assets/textures/coast_sand_01_nor_1k.jpg', false);
  const sandBRough = loadTex('/assets/textures/coast_sand_01_rough_1k.jpg', false);

  // Texture Set C: Cracked red desert earth (slopes, canyon floor & dry troughs)
  const redDiff = loadTex('/assets/textures/cracked_red_ground_diff_1k.jpg', true);
  const redNor = loadTex('/assets/textures/cracked_red_ground_nor_1k.jpg', false);
  const redRough = loadTex('/assets/textures/cracked_red_ground_rough_1k.jpg', false);

  const mat = new THREE.MeshStandardMaterial({
    map: sandADiff,
    normalMap: sandANor,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughnessMap: sandARough,
    roughness: 1.0,
    metalness: 0.0,
  });

  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSandADiff = { value: sandADiff };
    shader.uniforms.uSandANor = { value: sandANor };
    shader.uniforms.uSandARough = { value: sandARough };
    shader.uniforms.uSandBDiff = { value: sandBDiff };
    shader.uniforms.uSandBNor = { value: sandBNor };
    shader.uniforms.uSandBRough = { value: sandBRough };
    shader.uniforms.uRedDiff = { value: redDiff };
    shader.uniforms.uRedNor = { value: redNor };
    shader.uniforms.uRedRough = { value: redRough };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        vTerrainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
        vTerrainWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform sampler2D uSandADiff;
        uniform sampler2D uSandANor;
        uniform sampler2D uSandARough;
        uniform sampler2D uSandBDiff;
        uniform sampler2D uSandBNor;
        uniform sampler2D uSandBRough;
        uniform sampler2D uRedDiff;
        uniform sampler2D uRedNor;
        uniform sampler2D uRedRough;
        varying vec3 vTerrainWorldPos;
        varying vec3 vTerrainWorldNormal;

        float terrainHash(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
        }
        float terrainNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(terrainHash(i + vec2(0.0, 0.0)), terrainHash(i + vec2(1.0, 0.0)), u.x),
            mix(terrainHash(i + vec2(0.0, 1.0)), terrainHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float terrainFbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 3; i++) {
            v += a * terrainNoise(p);
            p *= 2.03;
            a *= 0.5;
          }
          return v;
        }
        vec2 rotateUV(vec2 uv, float ang) {
          float c = cos(ang);
          float s = sin(ang);
          return mat2(c, -s, s, c) * uv;
        }`
      )
      .replace(
        '#include <map_fragment>',
        `
        // Dual-scale rotated world UVs hide tiling repetition completely
        vec2 wp = vTerrainWorldPos.xz;
        vec2 uvFineA = wp * 0.065;
        vec2 uvCoarseA = rotateUV(wp * 0.019, 0.64);
        vec2 uvB = rotateUV(wp * 0.052, -0.42);
        vec2 uvC = wp * 0.048;

        float macroPatch = terrainFbm(wp * 0.011);
        float microPatch = terrainFbm(wp * 0.035 + 13.7);
        float slope = clamp(1.0 - vTerrainWorldNormal.y, 0.0, 1.0);

        // Weights: 3-texture blend (wind-rippled sand + fine sand + cracked red earth on slopes/troughs)
        float wRed = smoothstep(0.05, 0.24, slope + (1.0 - smoothstep(0.0, 5.5, vTerrainWorldPos.y)) * 0.08 + (macroPatch - 0.5) * 0.14);
        float wSandB = smoothstep(0.32, 0.72, macroPatch) * (1.0 - wRed);
        float wSandA = max(0.0, 1.0 - wRed - wSandB);

        vec3 colA = mix(texture2D(uSandADiff, uvFineA).rgb, texture2D(uSandADiff, uvCoarseA).rgb, 0.42);
        vec3 colB = texture2D(uSandBDiff, uvB).rgb * vec3(1.05, 0.96, 0.85);
        vec3 colC = texture2D(uRedDiff, uvC).rgb * vec3(1.08, 0.94, 0.84);

        vec3 blendedAlbedo = colA * wSandA + colB * wSandB + colC * wRed;
        // Subtle macro desert dune tint variation so vast dunes look natural from afar
        blendedAlbedo *= (0.88 + 0.22 * microPatch);
        diffuseColor.rgb *= blendedAlbedo;
        `
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `
        float roughnessFactor = roughness;
        float rA = mix(texture2D(uSandARough, uvFineA).g, texture2D(uSandARough, uvCoarseA).g, 0.42);
        float rB = texture2D(uSandBRough, uvB).g;
        float rC = texture2D(uRedRough, uvC).g;
        roughnessFactor *= clamp(rA * wSandA + rB * wSandB + rC * wRed, 0.55, 0.98);
        `
      )
      .replace(
        '#include <normal_fragment_maps>',
        `
        #ifdef USE_NORMALMAP_TANGENTSPACE
          vec3 nA = mix(texture2D(uSandANor, uvFineA).xyz, texture2D(uSandANor, uvCoarseA).xyz, 0.42);
          vec3 nB = texture2D(uSandBNor, uvB).xyz;
          vec3 nC = texture2D(uRedNor, uvC).xyz;
          vec3 mapN = (nA * wSandA + nB * wSandB + nC * wRed) * 2.0 - 1.0;
          mapN.xy *= normalScale;
          normal = normalize( tbn * mapN );
        #endif
        `
      );
  };

  mat.needsUpdate = true;
  return mat;
}

/**
 * Velocity-Driven Radial Motion Blur ShaderPass:
 * Streaks peripheral scenery smoothly at high speed / nitro while keeping the center car razor-sharp.
 */
export function createMotionBlurPass(): ShaderPass {
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uStrength: { value: 0.0 },
      uCenter: { value: new THREE.Vector2(0.5, 0.46) },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform float uStrength;
      uniform vec2 uCenter;
      varying vec2 vUv;

      void main() {
        if (uStrength <= 0.0005) {
          gl_FragColor = texture2D(tDiffuse, vUv);
          return;
        }
        vec2 dir = vUv - uCenter;
        float dist = length(dir);
        // Protect center focal area (the player car) while streaking outer edges
        float mask = smoothstep(0.16, 0.72, dist);
        vec2 stepVec = dir * uStrength * mask * 0.045;

        vec4 acc = vec4(0.0);
        const int SAMPLES = 8;
        for (int i = 0; i < SAMPLES; i++) {
          float t = float(i) / float(SAMPLES - 1);
          acc += texture2D(tDiffuse, vUv - stepVec * t);
        }
        gl_FragColor = acc / float(SAMPLES);
      }
    `,
  });
}

/**
 * Combined Desert Heat Shimmer + Cinematic Color Grading ShaderPass:
 * - Rising horizon convection heat-haze shimmer (saves a full-screen pass for 60 FPS!)
 * - Golden-amber highlight / cool shadow split-toning, S-curve contrast,
 *   saturation lift, and subtle cinematic lens vignette.
 */
export function createColorGradePass(): ShaderPass {
  return new ShaderPass({
    uniforms: {
      tDiffuse: { value: null },
      uTime: { value: 0.0 },
      uHeatStrength: { value: 0.75 },
      uExposure: { value: 1.02 },
      uContrast: { value: 1.07 },
      uSaturation: { value: 1.13 },
      uVignette: { value: 0.26 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform sampler2D tDiffuse;
      uniform float uTime;
      uniform float uHeatStrength;
      uniform float uExposure;
      uniform float uContrast;
      uniform float uSaturation;
      uniform float uVignette;
      varying vec2 vUv;

      void main() {
        vec2 sampleUv = vUv;

        // Subtle rising desert heat shimmer along the distant horizon band
        if (uHeatStrength > 0.001) {
          float horizonBand = smoothstep(0.32, 0.50, vUv.y) * (1.0 - smoothstep(0.54, 0.72, vUv.y));
          // Keep the center foreground car crisp
          float centerProtect = smoothstep(0.08, 0.28, length(vUv - vec2(0.5, 0.42)));
          float wave1 = sin(vUv.y * 95.0 - uTime * 8.5 + vUv.x * 24.0);
          float wave2 = cos(vUv.y * 145.0 - uTime * 11.2 - vUv.x * 38.0);
          float shimmer = (wave1 * 0.6 + wave2 * 0.4) * horizonBand * centerProtect * uHeatStrength;
          sampleUv.x += shimmer * 0.0014;
          sampleUv.y += shimmer * 0.0008;
        }

        vec4 tex = texture2D(tDiffuse, clamp(sampleUv, 0.001, 0.999));
        vec3 col = tex.rgb * uExposure;

        // Split-tone desert grade: cool slate-indigo shadows, warm golden-amber highlights
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        vec3 shadowTint = vec3(0.94, 0.97, 1.05);
        vec3 highlightTint = vec3(1.06, 1.01, 0.93);
        col *= mix(shadowTint, highlightTint, smoothstep(0.15, 0.85, luma));

        // Saturation lift
        vec3 gray = vec3(dot(col, vec3(0.2126, 0.7152, 0.0722)));
        col = mix(gray, col, uSaturation);

        // Gentle filmic S-curve contrast
        col = (col - 0.5) * uContrast + 0.5;

        // Cinematic lens vignette
        float d = length(vUv - 0.5);
        float vig = 1.0 - smoothstep(0.44, 0.94, d) * uVignette;
        col *= vig;

        gl_FragColor = vec4(max(col, 0.0), tex.a);
      }
    `,
  });
}

import * as THREE from 'three';
import { RGBELoader } from 'three/examples/jsm/loaders/RGBELoader.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { loadKTX2Texture } from './ktx2';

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
 * Photorealistic Atmospheric Volumetric Light Shafts:
 * Soft FBM mist-broken rays with steep Fresnel edge feathering and close-camera fade
 * so shafts read as delicate aerial haze rather than hard geometric cones.
 */
export function createVolumetricShaftMaterial(
  colorHex = '#ffcf87',
  intensity = 0.16
): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(colorHex) },
      uIntensity: { value: intensity },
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

      float vHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float vNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(vHash(i), vHash(i + vec2(1.0, 0.0)), u.x),
          mix(vHash(i + vec2(0.0, 1.0)), vHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec3 toCam = cameraPosition - vWorldPos;
        float camDist = length(toCam);
        vec3 V = toCam / max(camDist, 0.001);

        // Fade out gently when camera approaches so you never see a hard cylinder up close
        float distFade = smoothstep(14.0, 52.0, camDist);
        // Ultra-soft top & bottom atmospheric taper
        float vFade = smoothstep(0.0, 0.42, vUv.y) * (1.0 - smoothstep(0.48, 1.0, vUv.y));
        // Steep silhouette dissolve (eliminates visible cylinder edges)
        float edgeSoft = pow(abs(dot(normalize(vNormalW), V)), 3.2);

        // Organic drifting aerial mist instead of repeating vertical stripes
        vec2 mistUv = vec2(vWorldPos.x * 0.025 + vWorldPos.z * 0.02, vUv.y * 2.2 - uTime * 0.04);
        float mist = 0.55 * vNoise(mistUv * 2.5) + 0.45 * vNoise(mistUv * 5.5 + vec2(uTime * 0.03, -uTime * 0.02));
        float hazeBreakup = smoothstep(0.22, 0.88, mist);

        float alpha = vFade * edgeSoft * distFade * hazeBreakup * (uIntensity * 0.36);
        if (alpha <= 0.002) discard;
        gl_FragColor = vec4(uColor, alpha);
      }
    `,
  });
}

/**
 * Photorealistic Natural Water Surface Overlay (Ripples + Fresnel Specular + Subtle Caustics):
 * Replaces cartoonish bright neon sine-grids with physically-based micro-wave ripples,
 * view-dependent Fresnel sky sheen, delicate sun specular sparkles, and soft organic shorelines.
 */
export function createWaterCausticsMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.NormalBlending,
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color('#6db8c4') },
      uSunDir: { value: DESERT_SUN_DIR },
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
      uniform vec3 uColor;
      uniform vec3 uSunDir;
      varying vec2 vUv;
      varying vec3 vWorldPos;

      float wHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float wNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(wHash(i), wHash(i + vec2(1.0, 0.0)), u.x),
          mix(wHash(i + vec2(0.0, 1.0)), wHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }
      float waterHeight(vec2 p, float t) {
        float h = 0.0;
        h += wNoise(p * 0.42 + vec2(t * 0.35, -t * 0.24)) * 0.55;
        h += wNoise(p * 0.95 + vec2(-t * 0.48, t * 0.32)) * 0.30;
        h += wNoise(p * 2.10 + vec2(t * 0.62, t * 0.54)) * 0.15;
        return h;
      }

      void main() {
        vec2 centered = vUv - 0.5;
        // Organic perturbed shoreline so water blends naturally instead of a hard circle
        float shoreNoise = (wNoise(vWorldPos.xz * 0.16) - 0.5) * 0.14;
        float r = length(centered) * 2.0 + shoreNoise;
        float edgeFade = 1.0 - smoothstep(0.58, 0.96, r);
        if (edgeFade <= 0.004) discard;

        // Finite-difference perturbed ripple normal in world space
        float eps = 0.22;
        float hC = waterHeight(vWorldPos.xz, uTime);
        float hX = waterHeight(vWorldPos.xz + vec2(eps, 0.0), uTime);
        float hZ = waterHeight(vWorldPos.xz + vec2(0.0, eps), uTime);
        vec3 N = normalize(vec3((hC - hX) * 1.45, 1.0, (hC - hZ) * 1.45));

        vec3 V = normalize(cameraPosition - vWorldPos);
        vec3 L = normalize(uSunDir);
        vec3 H = normalize(L + V);

        // Physically grounded Schlick Fresnel (water F0 = 0.02)
        float ndv = clamp(dot(N, V), 0.0, 1.0);
        float fresnel = 0.02 + 0.98 * pow(1.0 - ndv, 4.5);

        // Crisp sparkling sun/moon specular glints on capillary ripples
        float spec = pow(max(dot(N, H), 0.0), 140.0) * 1.35 + pow(max(dot(N, H), 0.0), 28.0) * 0.14;

        // Subtle underwater refracted caustic shimmer (visible mostly looking down, not glowing neon)
        float cA = wNoise(vWorldPos.xz * 0.55 + vec2(uTime * 0.4, -uTime * 0.3));
        float cB = wNoise(vWorldPos.xz * 0.85 - vec2(uTime * 0.32, uTime * 0.28));
        float caustic = pow(clamp(1.0 - abs(cA - cB) * 3.2, 0.0, 1.0), 4.0);
        float subCaustic = caustic * (1.0 - fresnel) * 0.22;

        // Deep natural water body tint + delicate shoreline foam whisper
        vec3 deepTint = mix(uColor * 0.32, uColor * 0.58, fresnel);
        float foamBand = smoothstep(0.66, 0.84, r) * (1.0 - smoothstep(0.84, 0.96, r));
        float foamNoise = smoothstep(0.42, 0.78, wNoise(vWorldPos.xz * 0.8 + uTime * 0.15));
        float foam = foamBand * foamNoise * 0.24;

        vec3 col = deepTint + uColor * subCaustic + vec3(1.0, 0.97, 0.90) * spec + vec3(0.88, 0.92, 0.95) * foam;
        float alpha = clamp((0.18 + fresnel * 0.32 + subCaustic * 0.35 + spec * 0.45 + foam) * edgeFade, 0.0, 0.78);
        gl_FragColor = vec4(col, alpha);
      }
    `,
  });
}

/**
 * Subsurface Scattering + Subsurface Shadow terminator injection for organic foliage & fabric:
 * - View-dependent sunlit backlit translucency (light passing through leaves, cacti, pine needles, flags)
 * - Warm wrap-lighting subsurface shadow along the light-to-shadow terminator (zero extra draw calls!)
 */
export function applySubsurfaceScattering<T extends THREE.MeshStandardMaterial>(
  mat: T,
  sssColorHex: string,
  strength = 0.55,
  wrapStrength = 0.32
): T {
  const sssColor = new THREE.Color(sssColorHex);
  const prevCompile = mat.onBeforeCompile;
  mat.onBeforeCompile = (shader, renderer) => {
    prevCompile?.(shader, renderer);
    shader.uniforms.uSssColor = { value: sssColor };
    shader.uniforms.uSssSunDir = { value: DESERT_SUN_DIR };
    shader.uniforms.uSssStrength = { value: strength };
    shader.uniforms.uSssWrap = { value: wrapStrength };

    shader.vertexShader = shader.vertexShader
      .replace(
        '#include <common>',
        `#include <common>
        varying vec3 vSssWorldNormal;
        varying vec3 vSssWorldPos;`
      )
      .replace(
        '#include <worldpos_vertex>',
        `#include <worldpos_vertex>
        #ifdef USE_INSTANCING
          vSssWorldPos = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
          vSssWorldNormal = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
        #else
          vSssWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;
          vSssWorldNormal = normalize(mat3(modelMatrix) * objectNormal);
        #endif`
      );

    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
        uniform vec3 uSssColor;
        uniform vec3 uSssSunDir;
        uniform float uSssStrength;
        uniform float uSssWrap;
        varying vec3 vSssWorldNormal;
        varying vec3 vSssWorldPos;`
      )
      .replace(
        '#include <dithering_fragment>',
        `
        vec3 sssN = normalize(vSssWorldNormal);
        vec3 sssV = normalize(cameraPosition - vSssWorldPos);
        vec3 sssL = normalize(uSssSunDir);
        // Backlit translucent transmission through leaves / fabric
        vec3 scatterDir = normalize(sssL + sssN * 0.45);
        float backScatter = pow(clamp(dot(sssV, -scatterDir), 0.0, 1.0), 3.0);
        // Soft warm subsurface shadow wrap along the light/shadow boundary
        float ndl = dot(sssN, sssL);
        float wrapBand = clamp((ndl + 0.48) / 1.48, 0.0, 1.0) * (1.0 - max(ndl, 0.0));
        gl_FragColor.rgb += uSssColor * (backScatter * uSssStrength + wrapBand * uSssWrap);
        #include <dithering_fragment>
        `
      );
  };
  mat.customProgramCacheKey = () => `sss-${sssColorHex}-${strength}-${wrapStrength}`;
  mat.needsUpdate = true;
  return mat;
}

/**
 * Photorealistic HDR Sun / Moon Celestial Disc + Atmospheric Mie Corona:
 * - Sun mode (Desert/Snow/Rural): blazing HDR photosphere + Mie glow + subtle optical flare
 * - Moon mode (City): procedural lunar maria/limb-darkened full moon + cool nocturnal halo
 * Always positioned at sky infinity along sunDirection (1 draw call, zero FPS overhead).
 */
export function createCelestialBody(isMoon: boolean, colorHex: string): THREE.Mesh {
  const size = isMoon ? 78 : 290;
  const geo = new THREE.PlaneGeometry(size, size);
  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    depthTest: true,
    fog: false,
    blending: isMoon ? THREE.NormalBlending : THREE.AdditiveBlending,
    uniforms: {
      uColor: { value: new THREE.Color(colorHex) },
      uIsMoon: { value: isMoon ? 1.0 : 0.0 },
    },
    vertexShader: `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uColor;
      uniform float uIsMoon;
      varying vec2 vUv;

      float cHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float cNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(cHash(i), cHash(i + vec2(1.0, 0.0)), u.x),
          mix(cHash(i + vec2(0.0, 1.0)), cHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        vec2 p = (vUv - 0.5) * 2.0;
        float r = length(p);
        if (r > 1.0) discard;

        if (uIsMoon > 0.5) {
          // Soft, small dimmed moon with subtle lunar maria and tight nocturnal halo (no blown-out sky glow)
          float disc = 1.0 - smoothstep(0.16, 0.20, r);
          float maria = cNoise(p * 11.0 + 3.2) * 0.6 + cNoise(p * 24.0 - 1.7) * 0.4;
          float limb = clamp(sqrt(max(0.0, 1.0 - (r / 0.20) * (r / 0.20))), 0.0, 1.0);
          vec3 moonSurf = mix(vec3(0.56, 0.62, 0.70), vec3(0.84, 0.88, 0.94), smoothstep(0.28, 0.72, maria));
          moonSurf *= mix(0.65, 1.0, limb);

          float halo = exp(-r * 6.2) * 0.22 + exp(-r * 2.8) * 0.05;
          vec3 col = moonSurf * disc * 0.82 + uColor * halo;
          float alpha = clamp(disc + halo * 0.75, 0.0, 1.0) * smoothstep(1.0, 0.76, r);
          gl_FragColor = vec4(col, alpha);
        } else {
          // Photorealistic HDR Solar Photosphere + Mie scattering corona + delicate optical glint
          float disc = 1.0 - smoothstep(0.085, 0.115, r);
          float innerGlow = exp(-r * 7.5) * 1.45;
          float outerCorona = exp(-r * 2.6) * 0.34;
          // Subtle horizontal anamorphic atmospheric streak
          float streak = exp(-abs(p.y) * 24.0) * exp(-abs(p.x) * 3.2) * 0.28;
          float edgeMask = smoothstep(1.0, 0.72, r);

          vec3 coreCol = vec3(1.0, 0.98, 0.92) * disc * 4.2;
          vec3 haloCol = uColor * (innerGlow + outerCorona + streak);
          vec3 col = (coreCol + haloCol) * edgeMask;
          float alpha = clamp((disc + innerGlow * 0.7 + outerCorona + streak) * edgeMask, 0.0, 1.0);
          gl_FragColor = vec4(col, alpha);
        }
      }
    `,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1;
  return mesh;
}

/**
 * Ensures geometry has a uv1 channel so Three.js aoMap renders properly
 */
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
  let activeShader: THREE.WebGLProgramParametersWithUniforms | null = null;
  const uniformTex: Record<string, THREE.Texture> = {};
  const handles: { dispose: () => void }[] = [];

  const mat = new THREE.MeshStandardMaterial({
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 1.0,
    metalness: 0.0,
  });

  const bindKTX2 = (
    key: string,
    baseName: string,
    isColor: boolean,
    isNormal: boolean,
    onMatSlot?: (t: THREE.Texture) => void
  ): THREE.Texture => {
    const h = loadKTX2Texture(
      `/assets/textures/${baseName}.ktx2`,
      `/assets/textures/${baseName}.jpg`,
      { isColor, isNormal, anisotropy: 4 },
      (tex) => {
        uniformTex[key] = tex;
        if (activeShader && activeShader.uniforms[key]) {
          activeShader.uniforms[key].value = tex;
        }
        onMatSlot?.(tex);
      }
    );
    handles.push(h);
    uniformTex[key] = h.placeholder;
    return h.placeholder;
  };

  mat.userData.disposeKTX2 = () => {
    for (const h of handles) h.dispose();
    handles.length = 0;
  };

  mat.map = bindKTX2('uSandADiff', 'aerial_sand_diff_1k', true, false, (t) => { mat.map = t; });
  mat.normalMap = bindKTX2('uSandANor', 'aerial_sand_nor_1k', false, true, (t) => { mat.normalMap = t; });
  mat.roughnessMap = bindKTX2('uSandARough', 'aerial_sand_rough_1k', false, false, (t) => { mat.roughnessMap = t; });

  bindKTX2('uSandBDiff', 'coast_sand_01_diff_1k', true, false);
  bindKTX2('uSandBNor', 'coast_sand_01_nor_1k', false, true);
  bindKTX2('uSandBRough', 'coast_sand_01_rough_1k', false, false);

  bindKTX2('uRedDiff', 'cracked_red_ground_diff_1k', true, false);
  bindKTX2('uRedNor', 'cracked_red_ground_nor_1k', false, true);
  bindKTX2('uRedRough', 'cracked_red_ground_rough_1k', false, false);

  mat.onBeforeCompile = (shader) => {
    activeShader = shader;
    for (const [k, tex] of Object.entries(uniformTex)) {
      shader.uniforms[k] = { value: tex };
    }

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
          for (int i = 0; i < 2; i++) {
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
        // Domain-warped, dual-scale rotated world UVs completely eliminate repeating stripes
        vec2 wp = vTerrainWorldPos.xz;
        float warpX = terrainFbm(wp * 0.016) - 0.5;
        float warpZ = terrainFbm(wp * 0.016 + vec2(37.2, 19.8)) - 0.5;
        vec2 warpedWp = wp + vec2(warpX, warpZ) * 9.5;

        vec2 uvFineA = warpedWp * 0.062;
        vec2 uvCoarseA = rotateUV(warpedWp * 0.017, 0.72);
        vec2 uvB = rotateUV(warpedWp * 0.049, -0.48);
        vec2 uvC = rotateUV(warpedWp * 0.044, 0.25);

        float macroPatch = terrainFbm(wp * 0.0095);
        float microPatch = terrainFbm(wp * 0.032 + 13.7);
        float slope = clamp(1.0 - vTerrainWorldNormal.y, 0.0, 1.0);

        // Weights: 3-texture blend (wind-rippled sand + fine sand + cracked red earth on slopes/troughs)
        float wRed = smoothstep(0.05, 0.24, slope + (1.0 - smoothstep(0.0, 5.5, vTerrainWorldPos.y)) * 0.08 + (macroPatch - 0.5) * 0.14);
        float wSandB = smoothstep(0.30, 0.72, macroPatch) * (1.0 - wRed);
        float wSandA = max(0.0, 1.0 - wRed - wSandB);

        vec3 colA = mix(texture2D(uSandADiff, uvFineA).rgb, texture2D(uSandADiff, uvCoarseA).rgb, 0.46) * vec3(1.24, 1.00, 0.70);
        vec3 colB = texture2D(uSandBDiff, uvB).rgb * vec3(1.20, 0.98, 0.70);
        vec3 colC = texture2D(uRedDiff, uvC).rgb * vec3(1.14, 0.86, 0.62);

        vec3 blendedAlbedo = colA * wSandA + colB * wSandB + colC * wRed;
        // Subtle macro desert dune tint variation so vast dunes look warm golden-tan
        blendedAlbedo *= (0.92 + 0.18 * microPatch);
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
 * Procedural Flickering Exhaust Nitro Flame ShaderMaterial:
 * - Small intense blue-white core at the exhaust exit transitioning to vivid orange tips
 * - High-frequency scrolling combustion turbulence + additive blending (no hard cone edges)
 * - Driven by uIntensity (supports short ignition burst >1.0 and smooth fade-out to 0)
 */
export function createNitroFlameMaterial(isCore: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uIntensity: { value: 0 },
      uIsCore: { value: isCore ? 1.0 : 0.0 },
    },
    vertexShader: `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uIsCore;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      void main() {
        vUv = uv;
        // uv.y = 0 at exhaust pipe nozzle, 1 at flame tip
        float along = uv.y;
        vec3 pos = position;

        // Subtle high-frequency combustion whip/flutter increasing toward tip
        float flutterAmp = (0.025 + 0.035 * (1.0 - uIsCore)) * along * along * min(1.3, uIntensity);
        pos.x += sin(uTime * 54.0 - along * 11.0) * flutterAmp;
        pos.y += cos(uTime * 47.0 - along * 9.5 + 1.3) * flutterAmp;

        // Slight radial pinch & flicker pulse
        float pulse = 1.0 + sin(uTime * 68.0 - along * 14.0) * 0.09 * along;
        pos.xy *= pulse;

        vec4 mvPos = modelViewMatrix * vec4(pos, 1.0);
        vNormal = normalize(normalMatrix * normal);
        vViewDir = normalize(-mvPos.xyz);
        gl_Position = projectionMatrix * mvPos;
      }
    `,
    fragmentShader: `
      uniform float uTime;
      uniform float uIntensity;
      uniform float uIsCore;
      varying vec2 vUv;
      varying vec3 vNormal;
      varying vec3 vViewDir;

      float flameHash(vec2 p) {
        return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
      }
      float flameNoise(vec2 p) {
        vec2 i = floor(p);
        vec2 f = fract(p);
        vec2 u = f * f * (3.0 - 2.0 * f);
        return mix(
          mix(flameHash(i), flameHash(i + vec2(1.0, 0.0)), u.x),
          mix(flameHash(i + vec2(0.0, 1.0)), flameHash(i + vec2(1.0, 1.0)), u.x),
          u.y
        );
      }

      void main() {
        if (uIntensity <= 0.004) discard;
        float along = vUv.y;

        // Fast turbulent combustion flow moving from pipe exit toward tip
        float n1 = flameNoise(vec2(vUv.x * 5.0, along * 5.5 - uTime * 28.0));
        float n2 = flameNoise(vec2(vUv.x * 11.0 + 3.1, along * 10.0 - uTime * 46.0));
        float turb = n1 * 0.65 + n2 * 0.35;

        // Soft cylindrical edge falloff so flame looks volumetric, never like a hard mesh
        float facing = abs(dot(normalize(vNormal), normalize(vViewDir)));
        float edgeSoft = pow(clamp(facing, 0.0, 1.0), 0.72);

        // Soft entry at pipe exit and flickering jagged dissipation at flame tip
        float entryMask = smoothstep(0.0, 0.08, along);
        float tipCutoff = 1.0 - smoothstep(0.45, 1.0, along + (turb - 0.5) * 0.38);

        // Color ramp: small blue-white hot core -> warm amber -> vivid orange tips
        vec3 coreWhiteBlue = vec3(0.82, 0.94, 1.0) * 2.6;
        vec3 midCyanBlue   = vec3(0.32, 0.74, 1.0) * 2.1;
        vec3 warmAmber     = vec3(1.0, 0.62, 0.16) * 2.0;
        vec3 orangeTip     = vec3(1.0, 0.28, 0.04) * 1.7;

        vec3 col;
        if (uIsCore > 0.5) {
          // Small intense blue-white inner core with Mach-diamond flicker
          float mach = 0.85 + 0.25 * sin(along * 22.0 - uTime * 38.0);
          col = mix(coreWhiteBlue, midCyanBlue, smoothstep(0.15, 0.75, along)) * mach;
          col = mix(col, warmAmber, smoothstep(0.68, 1.0, along));
        } else {
          // Outer plume: brief blue-white collar -> amber -> flickering orange tips
          col = mix(midCyanBlue, warmAmber, smoothstep(0.06, 0.38, along));
          col = mix(col, orangeTip, smoothstep(0.34, 0.85, along));
        }

        float flicker = 0.82 + 0.32 * turb;
        float alpha = entryMask * tipCutoff * edgeSoft * flicker * clamp(uIntensity, 0.0, 1.35);
        alpha *= (uIsCore > 0.5 ? 0.92 : 0.78);
        if (alpha <= 0.004) discard;

        gl_FragColor = vec4(col * (0.75 + 0.45 * uIntensity), alpha);
      }
    `,
  });
}

/**
 * Edge-Only Velocity-Driven Radial Motion Blur ShaderPass:
 * Keeps the player car and central road razor-sharp while streaking only the outer screen edges.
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
        // Edge-only radial mask: center 60% stays crisp, outer periphery streaks cleanly
        float mask = smoothstep(0.30, 0.76, dist);
        if (mask <= 0.001) {
          gl_FragColor = texture2D(tDiffuse, vUv);
          return;
        }
        vec2 stepVec = dir * uStrength * mask * 0.052;

        vec4 acc = vec4(0.0);
        const int SAMPLES = 8;
        for (int i = 0; i < SAMPLES; i++) {
          float t = float(i) / float(SAMPLES - 1);
          acc += texture2D(tDiffuse, clamp(vUv - stepVec * t, 0.001, 0.999));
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
      uNitroHeat: { value: 0.0 },
      uNitroUv: { value: new THREE.Vector2(0.5, 0.36) },
      uFogColor: { value: new THREE.Color('#d89e6a') },
      uSunGlowColor: { value: new THREE.Color('#ffd39a') },
      uSunScreenUv: { value: new THREE.Vector2(0.65, 0.72) },
      uVolumetricFogStrength: { value: 0.24 },
      uExposure: { value: 1.02 },
      uContrast: { value: 1.02 },
      uSaturation: { value: 1.1 },
      uVignette: { value: 0.18 },
      uShadowTint: { value: new THREE.Vector3(0.95, 0.96, 1.03) },
      uHighlightTint: { value: new THREE.Vector3(1.05, 1.00, 0.92) },
      uLensRainStrength: { value: 0.0 },
      uLensCenterClear: { value: 0.30 },
      uLensRefraction: { value: 0.011 },
      uLensHighlight: { value: 0.24 },
      uSpeedNorm: { value: 0.0 },
      uSpeedLinesStrength: { value: 0.0 },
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
      uniform float uNitroHeat;
      uniform vec2 uNitroUv;
      uniform vec3 uFogColor;
      uniform vec3 uSunGlowColor;
      uniform vec2 uSunScreenUv;
      uniform float uVolumetricFogStrength;
      uniform float uExposure;
      uniform float uContrast;
      uniform float uSaturation;
      uniform float uVignette;
      uniform vec3 uShadowTint;
      uniform vec3 uHighlightTint;
      uniform float uLensRainStrength;
      uniform float uLensCenterClear;
      uniform float uLensRefraction;
      uniform float uLensHighlight;
      uniform float uSpeedNorm;
      uniform float uSpeedLinesStrength;
      varying vec2 vUv;

      float cgHash21(vec2 p) {
        p = fract(p * vec2(123.34, 456.21));
        p += dot(p, p + 45.32);
        return fract(p.x * p.y);
      }

      // Transparent sliding water droplet with spherical lens refraction, thin 1-edge crescent
      // highlight, subtle opposite-edge meniscus shadow, and short fading wet trail.
      // Returns vec4(refrOffset.xy, thinEdgeHighlight, subtleDarkMeniscus)
      vec4 evalSlidingLensDrops(vec2 uv, vec2 gridScale, float t, float speedNorm, float seed, bool withTrail) {
        vec2 aspect = vec2(1.77, 1.0);
        vec2 centered = (uv - 0.5) * aspect;
        float r = length(centered);
        vec2 radDir = centered / max(r, 0.001);

        // Mostly downward gravity slide; at high speed, subtly pushed outward near screen edges
        vec2 flowDir = normalize(mix(vec2(0.0, -1.0), radDir, smoothstep(0.32, 0.92, speedNorm) * 0.55));
        vec2 flowPerp = vec2(-flowDir.y, flowDir.x);

        vec2 p = vec2(dot(centered, flowPerp) * gridScale.x, dot(centered, flowDir) * gridScale.y);
        // Slow organic downward slide (slightly faster at high speed)
        float slideSpeed = withTrail ? mix(0.22, 0.95, speedNorm) : mix(0.06, 0.48, speedNorm);
        p.y -= t * slideSpeed + seed * 5.7;

        vec2 cell = floor(p);
        vec2 f = fract(p) - 0.5;
        float h = cgHash21(cell + seed * 19.7);
        float h2 = cgHash21(cell * 1.7 + seed * 31.3 + 7.1);
        float h3 = cgHash21(cell * 2.3 + seed * 11.9 + 3.4);

        // Sparse drop count: only a few drops at low speed, moderately more at high speed
        float spawnChance = withTrail ? mix(0.11, 0.34, speedNorm) : mix(0.07, 0.24, speedNorm);
        if (h > spawnChance) return vec4(0.0);

        float lifePhase = fract(t * (0.14 + h2 * 0.22) + h3 * 6.28);
        float fade = smoothstep(0.0, 0.16, lifePhase) * (1.0 - smoothstep(0.68, 1.0, lifePhase));

        // Gentle vertical drop travel & slight horizontal wiggle inside the cell
        float dropY = withTrail ? (0.22 - lifePhase * 0.54) : ((h2 - 0.5) * 0.38);
        float wiggle = withTrail ? sin(dropY * 9.0 + h3 * 6.28) * 0.045 : 0.0;
        vec2 dropCenter = vec2((h3 - 0.5) * 0.42 + wiggle, dropY);
        vec2 d = f - dropCenter;

        // Mixed sizes: small to medium-large water beads
        float baseR = withTrail ? mix(0.09, 0.21, h2) : mix(0.06, 0.15, h2);
        // Slightly teardrop-shaped vertically (elongates a bit more at speed)
        vec2 scaledD = vec2(d.x * 1.15, d.y * mix(0.88, 0.68, speedNorm));
        float dist = length(scaledD);
        float normR = dist / baseR;

        vec2 refr = vec2(0.0);
        float spec = 0.0;
        float meniscus = 0.0;

        if (normR < 1.0) {
          // Transparent convex-lens refraction (bends background smoothly, zero opaque white fill)
          float dome = smoothstep(1.0, 0.05, normR);
          vec2 dir = scaledD / max(dist, 0.0001);
          refr = -dir * dome * (0.55 + 0.45 * normR) * fade;

          // Thin crescent specular highlight strictly on one edge (upper-left rim)
          float lightSide = smoothstep(0.28, 0.92, dot(dir, normalize(vec2(-0.62, 0.78))));
          float thinRim = smoothstep(0.66, 0.86, normR) * (1.0 - smoothstep(0.90, 1.0, normR));
          spec = thinRim * lightSide * fade;

          // Very subtle dark meniscus on opposite rim so clear drop reads cleanly over lit scenes
          float darkSide = smoothstep(0.18, 0.90, dot(dir, normalize(vec2(0.62, -0.78))));
          meniscus = thinRim * darkSide * fade * 0.55;
        }

        // Short tapering transparent wet trail left behind sliding drops (d.y > 0 is behind downward slide)
        if (withTrail && d.y > 0.0 && d.y < 0.36) {
          float trailT = d.y / 0.36;
          float trailW = baseR * 0.48 * (1.0 - trailT * 0.78);
          float along = abs(d.x);
          if (along < trailW) {
            float tMask = smoothstep(trailW, trailW * 0.15, along) * (1.0 - trailT) * smoothstep(0.0, 0.06, d.y) * fade;
            // Subtle refractive bend + faint edge sheen on trail (completely transparent)
            refr += vec2(-d.x / max(trailW, 0.001), 0.0) * tMask * 0.32;
            spec += smoothstep(0.55, 0.95, along / max(trailW, 0.001)) * step(d.x, 0.0) * tMask * 0.24;
          }
        }

        return vec4(refr, spec, meniscus);
      }

      void main() {
        vec2 sampleUv = vUv;
        float lensDropSpec = 0.0;
        float lensDropMeniscus = 0.0;

        // Effect A: Transparent Water Drops on Camera Lens (mostly near screen edges, center & HUD clear)
        if (uLensRainStrength > 0.005) {
          vec2 cDelta = (vUv - 0.5) * vec2(1.38, 1.0);
          float cRad = length(cDelta);
          float centerMask = smoothstep(uLensCenterClear, uLensCenterClear + 0.34, cRad);
          // Keep top & bottom HUD bands clean
          float hudClear = smoothstep(0.03, 0.14, vUv.y) * smoothstep(0.97, 0.86, vUv.y);
          float edgeMask = centerMask * hudClear;

          if (edgeMask > 0.005) {
            vec4 d1 = evalSlidingLensDrops(vUv, vec2(6.5, 4.2), uTime, uSpeedNorm, 1.0, true);
            vec4 d2 = evalSlidingLensDrops(vUv + vec2(0.31, 0.17), vec2(11.5, 11.5), uTime * 1.08, uSpeedNorm, 2.0, false);
            vec2 refr = (d1.xy + d2.xy * 0.65) * edgeMask * uLensRainStrength;
            sampleUv += refr * uLensRefraction;
            lensDropSpec = clamp((d1.z + d2.z * 0.7) * edgeMask * uLensRainStrength, 0.0, 1.0);
            lensDropMeniscus = clamp((d1.w + d2.w * 0.7) * edgeMask * uLensRainStrength, 0.0, 1.0);
          }
        }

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

        // Localized exhaust heat-refraction distortion during nitro boost
        if (uNitroHeat > 0.005) {
          vec2 delta = (vUv - uNitroUv) * vec2(1.0, 1.35);
          float pocket = exp(-dot(delta, delta) * 65.0);
          float hw1 = sin(vUv.y * 180.0 - uTime * 42.0 + vUv.x * 55.0);
          float hw2 = cos(vUv.x * 140.0 + uTime * 36.0 - vUv.y * 75.0);
          float distort = (hw1 * 0.6 + hw2 * 0.4) * pocket * uNitroHeat;
          sampleUv.x += distort * 0.0042;
          sampleUv.y += distort * 0.0028;
        }

        vec4 tex = texture2D(tDiffuse, clamp(sampleUv, 0.001, 0.999));
        // Linear-space safe color grading (OutputPass handles single ACES tone mapping + sRGB)
        vec3 col = max(tex.rgb * uExposure, 0.0);

        // Atmospheric Volumetric Fog & directional Mie sun-scattering haze along horizon band
        if (uVolumetricFogStrength > 0.002) {
          float horizonFog = smoothstep(0.24, 0.52, vUv.y) * (1.0 - smoothstep(0.56, 0.88, vUv.y));
          float driftWave = 0.85 + 0.15 * sin(vUv.x * 7.5 + uTime * 0.35 + sin(vUv.y * 12.0));
          float fogMask = horizonFog * driftWave * uVolumetricFogStrength;
          // Protect foreground car silhouette so vehicle stays crisp
          float carProtect = smoothstep(0.14, 0.36, length((vUv - vec2(0.5, 0.34)) * vec2(1.0, 1.35)));
          fogMask *= carProtect;

          float sunDist = length((vUv - uSunScreenUv) * vec2(1.4, 1.0));
          float mieGlow = exp(-sunDist * 3.4) * smoothstep(0.28, 0.65, vUv.y) * uVolumetricFogStrength * 0.55;

          col = mix(col, uFogColor, clamp(fogMask * 0.45, 0.0, 0.28));
          col += uSunGlowColor * mieGlow * 0.32;
        }

        // Linear-safe contrast curve (deepens shadows without lifting black level)
        col = pow(col, vec3(uContrast));

        // Per-map split-toning in shadows & highlights
        float luma = dot(col, vec3(0.2126, 0.7152, 0.0722));
        col *= mix(uShadowTint, uHighlightTint, smoothstep(0.08, 0.65, luma));

        // Saturation lift
        vec3 gray = vec3(dot(col, vec3(0.2126, 0.7152, 0.0722)));
        col = mix(gray, col, uSaturation);

        // Thin one-sided specular crescent + subtle opposite-edge meniscus on transparent water drops
        if (lensDropMeniscus > 0.004) {
          col *= (1.0 - lensDropMeniscus * 0.26);
        }
        if (lensDropSpec > 0.004) {
          col += vec3(0.84, 0.90, 0.98) * lensDropSpec * uLensHighlight;
        }

        // Effect B: Faint outer-edge radial speed lines at very high speed or NOS
        if (uSpeedLinesStrength > 0.004) {
          vec2 p = vUv - 0.5;
          float r = length(p * vec2(1.25, 1.0));
          float edgeBand = smoothstep(0.46, 0.78, r);
          if (edgeBand > 0.002) {
            float ang = atan(p.y, p.x);
            float sector = floor(ang * 38.0);
            float sHash = cgHash21(vec2(sector, floor(uTime * 14.0)));
            float streak = step(0.74, sHash) * smoothstep(0.42, 0.0, abs(fract(ang * 38.0) - 0.5));
            float radialPulse = 0.55 + 0.45 * sin(r * 28.0 - uTime * 42.0 + sHash * 6.28);
            col += vec3(0.86, 0.93, 1.0) * streak * radialPulse * edgeBand * uSpeedLinesStrength;
          }
        }

        // Subtle cinematic lens vignette
        float d = length(vUv - 0.5);
        float vig = 1.0 - smoothstep(0.46, 0.96, d) * uVignette;
        col *= vig;

        gl_FragColor = vec4(max(col, 0.0), tex.a);
      }
    `,
  });
}

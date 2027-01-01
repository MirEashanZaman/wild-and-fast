import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { createGLTFLoader } from '../ktx2';
import { applySubsurfaceScattering } from '../shaders';

export interface GLBInstanceOptions {
  targetHeight: number;
  castShadow?: boolean;
  receiveShadow?: boolean;
  foliageSssColor?: string;
  snowCapRoof?: boolean;
  emissiveBoost?: number;
  maxSubMeshes?: number;
  filterMesh?: (mesh: THREE.Mesh) => boolean;
  onMounted?: (meshes: THREE.InstancedMesh[]) => void;
}

/**
 * Loads a GLB model lazily, normalizes its bounds (centered X/Z, grounded at y=0, scaled to targetHeight),
 * merges sub-meshes by material into minimal InstancedMeshes (2-6 draw calls total for 100+ instances!),
 * and registers every GPU resource for clean disposal when leaving the map.
 */
export function mountInstancedGLBProp(
  url: string,
  parent: THREE.Group,
  matrices: THREE.Matrix4[],
  options: GLBInstanceOptions,
  isDisposed: () => boolean,
  own: <T extends { dispose: () => void }>(r: T) => T
): void {
  if (matrices.length === 0) return;

  const loader = createGLTFLoader();
  loader
    .loadAsync(url)
    .then((gltf) => {
      if (isDisposed()) {
        disposeGLTFScene(gltf.scene);
        return;
      }

      gltf.scene.updateMatrixWorld(true);

      // Measure combined bounding box of kept meshes
      const meshes: THREE.Mesh[] = [];
      gltf.scene.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          if (options.filterMesh && !options.filterMesh(m)) return;
          meshes.push(m);
        }
      });
      if (meshes.length === 0) {
        disposeGLTFScene(gltf.scene);
        return;
      }

      const fullBox = new THREE.Box3();
      for (const m of meshes) {
        const b = new THREE.Box3().setFromObject(m);
        fullBox.union(b);
      }
      const size = fullBox.getSize(new THREE.Vector3());
      const center = fullBox.getCenter(new THREE.Vector3());
      const rawH = Math.max(0.05, size.y);
      const normScale = options.targetHeight / rawH;

      // Transform that centers X/Z, puts min.y at 0, and scales to targetHeight
      const normMatrix = new THREE.Matrix4()
        .makeScale(normScale, normScale, normScale)
        .multiply(new THREE.Matrix4().makeTranslation(-center.x, -fullBox.min.y, -center.z));

      // Group baked non-indexed geometries by material so even a 2,000-node tree merges into ~2 draw calls!
      const byMaterial = new Map<
        THREE.Material,
        { geos: THREE.BufferGeometry[]; mat: THREE.Material }
      >();

      const limit = options.maxSubMeshes ?? 4000;
      let count = 0;
      const tmpV = new THREE.Vector3();

      const toFloat32Attr = (
        attr: THREE.BufferAttribute | THREE.InterleavedBufferAttribute,
        itemSize: 2 | 3
      ): THREE.BufferAttribute => {
        const out = new Float32Array(attr.count * itemSize);
        if (itemSize === 3) {
          for (let i = 0; i < attr.count; i++) {
            tmpV.fromBufferAttribute(attr, i);
            out[i * 3] = tmpV.x;
            out[i * 3 + 1] = tmpV.y;
            out[i * 3 + 2] = tmpV.z;
          }
        } else {
          for (let i = 0; i < attr.count; i++) {
            out[i * 2] = attr.getX(i);
            out[i * 2 + 1] = attr.getY(i);
          }
        }
        return new THREE.BufferAttribute(out, itemSize);
      };

      for (const m of meshes) {
        if (count++ >= limit) break;
        const mat = Array.isArray(m.material) ? m.material[0] : m.material;
        if (!mat || !m.geometry) continue;

        // Bake SkinnedMesh branch bones (e.g. pine_tree.glb) BEFORE toNonIndexed() so vertex indices match sm.geometry!
        let workingGeo: THREE.BufferGeometry;
        if ((m as THREE.SkinnedMesh).isSkinnedMesh && m.geometry.attributes.skinIndex && m.geometry.attributes.skinWeight) {
          const sm = m as THREE.SkinnedMesh;
          sm.skeleton.update();
          const cloned = m.geometry.clone();
          const origPos = cloned.attributes.position;
          const outPos = new Float32Array(origPos.count * 3);
          for (let i = 0; i < origPos.count; i++) {
            tmpV.fromBufferAttribute(origPos, i);
            sm.applyBoneTransform(i, tmpV);
            outPos[i * 3] = tmpV.x;
            outPos[i * 3 + 1] = tmpV.y;
            outPos[i * 3 + 2] = tmpV.z;
          }
          cloned.setAttribute('position', new THREE.BufferAttribute(outPos, 3));
          cloned.deleteAttribute('skinIndex');
          cloned.deleteAttribute('skinWeight');
          workingGeo = cloned.index ? cloned.toNonIndexed() : cloned;
          if (workingGeo !== cloned) cloned.dispose();
        } else {
          workingGeo = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
        }

        const baked = workingGeo;

        // De-quantize KHR_mesh_quantization Int16 normalized buffers to Float32 BEFORE applyMatrix4!
        const posAttr = baked.attributes.position;
        if (posAttr && (posAttr.normalized || !(posAttr.array instanceof Float32Array))) {
          baked.setAttribute('position', toFloat32Attr(posAttr, 3));
        }
        const norAttr = baked.attributes.normal;
        if (norAttr && (norAttr.normalized || !(norAttr.array instanceof Float32Array))) {
          baked.setAttribute('normal', toFloat32Attr(norAttr, 3));
        }
        const uvAttr = baked.attributes.uv;
        if (uvAttr && (uvAttr.normalized || !(uvAttr.array instanceof Float32Array))) {
          baked.setAttribute('uv', toFloat32Attr(uvAttr, 2));
        }

        const combinedWorld = new THREE.Matrix4().multiplyMatrices(normMatrix, m.matrixWorld);
        baked.applyMatrix4(combinedWorld);

        // Keep consistent attributes (position, normal, uv) so mergeGeometries never fails
        if (!baked.attributes.normal) baked.computeVertexNormals();
        if (!baked.attributes.uv) {
          const vCount = baked.attributes.position.count;
          baked.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(vCount * 2), 2));
        }
        for (const attrName of Object.keys(baked.attributes)) {
          if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv') {
            baked.deleteAttribute(attrName);
          }
        }

        let bucket = byMaterial.get(mat);
        if (!bucket) {
          bucket = { geos: [], mat };
          byMaterial.set(mat, bucket);
        }
        bucket.geos.push(baked);
      }

      const mountedMeshes: THREE.InstancedMesh[] = [];
      for (const { geos, mat: rawMat } of byMaterial.values()) {
        const merged = mergeGeometries(geos, false);
        for (const g of geos) g.dispose();
        if (!merged) continue;
        own(merged);

        const stdMat = (rawMat as THREE.MeshStandardMaterial).clone();
        if (stdMat.map) {
          stdMat.map.colorSpace = THREE.SRGBColorSpace;
          stdMat.map.anisotropy = 4;
          own(stdMat.map);
        }
        if (stdMat.normalMap) own(stdMat.normalMap);
        if (stdMat.roughnessMap) own(stdMat.roughnessMap);
        if (stdMat.emissiveMap) {
          stdMat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
          own(stdMat.emissiveMap);
        }

        // Alpha-tested leaf/needle cards render crisply without transparent sorting artifacts
        if (stdMat.transparent || stdMat.alphaMap || (stdMat.name && /leaf|leaves|needle|foliage|branch/i.test(stdMat.name))) {
          stdMat.transparent = false;
          stdMat.alphaTest = 0.35;
          stdMat.side = THREE.DoubleSide;
          if (options.foliageSssColor) {
            applySubsurfaceScattering(stdMat, options.foliageSssColor, 0.48, 0.25);
          }
        }

        if (options.snowCapRoof) {
          stdMat.onBeforeCompile = (shader) => {
            shader.vertexShader = shader.vertexShader
              .replace('#include <common>', `#include <common>\nvarying vec3 vSnowRoofN;`)
              .replace(
                '#include <worldpos_vertex>',
                `#include <worldpos_vertex>
                #ifdef USE_INSTANCING
                  vSnowRoofN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * objectNormal);
                #else
                  vSnowRoofN = normalize(mat3(modelMatrix) * objectNormal);
                #endif`
              );
            shader.fragmentShader = shader.fragmentShader
              .replace('#include <common>', `#include <common>\nvarying vec3 vSnowRoofN;`)
              .replace(
                '#include <map_fragment>',
                `#include <map_fragment>
                float roofSnow = smoothstep(0.56, 0.84, normalize(vSnowRoofN).y);
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.88, 0.93, 0.98), roofSnow * 0.78);`
              );
          };
          stdMat.needsUpdate = true;
        }

        if (options.emissiveBoost && options.emissiveBoost > 0) {
          stdMat.emissiveIntensity = Math.max(stdMat.emissiveIntensity || 1.0, options.emissiveBoost);
        }
        own(stdMat);

        const inst = new THREE.InstancedMesh(merged, stdMat, matrices.length);
        inst.frustumCulled = false;
        inst.castShadow = options.castShadow ?? true;
        inst.receiveShadow = options.receiveShadow ?? true;
        matrices.forEach((mtx, idx) => inst.setMatrixAt(idx, mtx));
        inst.instanceMatrix.needsUpdate = true;
        parent.add(inst);
        mountedMeshes.push(inst);
      }
      if (mountedMeshes.length > 0) {
        options.onMounted?.(mountedMeshes);
      }
    })
    .catch(() => {
      // Gracefully skip if GLB unavailable
    });
}

function disposeGLTFScene(root: THREE.Object3D) {
  root.traverse((obj) => {
    if ((obj as THREE.Mesh).isMesh) {
      const m = obj as THREE.Mesh;
      m.geometry?.dispose();
      const mats = Array.isArray(m.material) ? m.material : [m.material];
      for (const mat of mats) {
        mat?.dispose();
      }
    }
  });
}

export interface WaterShorelineOptions {
  x: number;
  z: number;
  waterY: number;
  radius: number;
  boulderCount?: number;
  fernCount?: number;
  includePier?: boolean;
  includeBoat?: boolean;
  snowCap?: boolean;
  fernSssColor?: string;
  seed?: number;
  sampleGroundHeight: (x: number, z: number) => number;
  addCylinderCollider?: (
    x: number,
    y: number,
    z: number,
    halfHeight: number,
    radius: number,
    kind: 'rock' | 'barrier' | 'tree' | 'building' | 'mesa' | 'arch' | 'palm' | 'gate'
  ) => number;
}

/**
 * Frames a map's central pond/lake/oasis/harbor with realistic instanced shoreline boulders,
 * wetland ferns, a weathered wooden pier, and a moored rowboat.
 */
export function mountWaterShoreline(
  parent: THREE.Group,
  opts: WaterShorelineOptions,
  isDisposed: () => boolean,
  own: <T extends { dispose: () => void }>(r: T) => T
): void {
  const { x, z, waterY, radius, sampleGroundHeight, addCylinderCollider } = opts;
  let s = opts.seed ?? 1337;
  const rand = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), s | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  const dummy = new THREE.Object3D();

  // 1. Natural Shoreline Boulders ringing the bank
  const boulderCount = opts.boulderCount ?? 14;
  if (boulderCount > 0) {
    const boulderMats: THREE.Matrix4[] = [];
    for (let i = 0; i < boulderCount; i++) {
      const a = (i / boulderCount) * Math.PI * 2 + (rand() - 0.5) * 0.25;
      // Leave a clean gap near angle 0.85 rad if a wooden pier is placed there
      if (opts.includePier && Math.abs(Math.atan2(Math.sin(a - 0.85), Math.cos(a - 0.85))) < 0.36) {
        continue;
      }
      const dist = radius * (0.94 + rand() * 0.16);
      const bx = x + Math.cos(a) * dist;
      const bz = z + Math.sin(a) * dist;
      const by = Math.max(waterY - 0.35, sampleGroundHeight(bx, bz) - 0.28);
      const scale = 0.75 + rand() * 0.85;
      dummy.position.set(bx, by, bz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.set(scale * (0.9 + rand() * 0.35), scale, scale * (0.9 + rand() * 0.35));
      dummy.updateMatrix();
      boulderMats.push(dummy.matrix.clone());
      addCylinderCollider?.(bx, by + 0.85 * scale, bz, 0.85 * scale, 1.15 * scale, 'rock');
    }
    mountInstancedGLBProp(
      '/assets/props/shore_boulder.glb',
      parent,
      boulderMats,
      {
        targetHeight: 1.55,
        castShadow: true,
        receiveShadow: true,
        snowCapRoof: opts.snowCap,
      },
      isDisposed,
      own
    );
  }

  // 2. Wetland Shoreline Ferns / Reeds with backlit SSS
  const fernCount = opts.fernCount ?? 0;
  if (fernCount > 0) {
    const fernMats: THREE.Matrix4[] = [];
    for (let i = 0; i < fernCount; i++) {
      const a = (i / fernCount) * Math.PI * 2 + (rand() - 0.5) * 0.22;
      if (opts.includePier && Math.abs(Math.atan2(Math.sin(a - 0.85), Math.cos(a - 0.85))) < 0.32) {
        continue;
      }
      const dist = radius * (0.98 + rand() * 0.2);
      const fx = x + Math.cos(a) * dist;
      const fz = z + Math.sin(a) * dist;
      const fy = Math.max(waterY - 0.1, sampleGroundHeight(fx, fz) - 0.08);
      const scale = 0.8 + rand() * 0.75;
      dummy.position.set(fx, fy, fz);
      dummy.rotation.set(0, rand() * Math.PI * 2, 0);
      dummy.scale.setScalar(scale);
      dummy.updateMatrix();
      fernMats.push(dummy.matrix.clone());
    }
    mountInstancedGLBProp(
      '/assets/props/shore_fern.glb',
      parent,
      fernMats,
      {
        targetHeight: 1.15,
        castShadow: false,
        receiveShadow: true,
        foliageSssColor: opts.fernSssColor ?? '#84cc16',
      },
      isDisposed,
      own
    );
  }

  // 3. Weathered Wooden Pier extending from the bank over the water
  if (opts.includePier) {
    const pierAngle = 0.85;
    const px = x + Math.cos(pierAngle) * (radius * 0.88);
    const pz = z + Math.sin(pierAngle) * (radius * 0.88);
    const pierYaw = Math.atan2(x - px, z - pz);
    dummy.position.set(px, waterY - 0.45, pz);
    dummy.rotation.set(0, pierYaw, 0);
    dummy.scale.setScalar(1.0);
    dummy.updateMatrix();
    mountInstancedGLBProp(
      '/assets/props/wooden_pier.glb',
      parent,
      [dummy.matrix.clone()],
      {
        targetHeight: 4.4,
        castShadow: true,
        receiveShadow: true,
      },
      isDisposed,
      own
    );
    addCylinderCollider?.(px, waterY + 1.8, pz, 1.8, 3.2, 'building');
  }

  // 4. Moored Wooden Rowboat floating calmly near the pier / cove
  if (opts.includeBoat) {
    const boatAngle = opts.includePier ? 1.18 : 0.7;
    const bx = x + Math.cos(boatAngle) * (radius * 0.56);
    const bz = z + Math.sin(boatAngle) * (radius * 0.56);
    dummy.position.set(bx, waterY - 0.14, bz);
    dummy.rotation.set(0, boatAngle + 1.1, 0);
    dummy.scale.setScalar(1.0);
    dummy.updateMatrix();
    mountInstancedGLBProp(
      '/assets/props/wooden_boat.glb',
      parent,
      [dummy.matrix.clone()],
      {
        targetHeight: 0.95,
        castShadow: true,
        receiveShadow: true,
      },
      isDisposed,
      own
    );
  }
}

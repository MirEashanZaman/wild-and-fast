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
      for (const m of meshes) {
        if (count++ >= limit) break;
        const mat = Array.isArray(m.material) ? m.material[0] : m.material;
        if (!mat || !m.geometry) continue;

        const baked = m.geometry.index ? m.geometry.toNonIndexed() : m.geometry.clone();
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

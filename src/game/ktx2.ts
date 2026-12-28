import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

let sharedKTX2Loader: KTX2Loader | null = null;
const fallbackTextureLoader = new THREE.TextureLoader();

/** Creates a GLTFLoader pre-configured with MeshoptDecoder for compressed GLBs */
export function createGLTFLoader(): GLTFLoader {
  const loader = new GLTFLoader();
  loader.setMeshoptDecoder(MeshoptDecoder);
  if (sharedKTX2Loader) {
    loader.setKTX2Loader(sharedKTX2Loader);
  }
  return loader;
}

/**
 * Initializes the shared KTX2 Basis Universal transcoder once per WebGLRenderer.
 * Transcoder files are served locally from /assets/basis/ (copied from three/examples/jsm/libs/basis/).
 */
export function initKTX2Loader(renderer: THREE.WebGLRenderer): KTX2Loader {
  if (sharedKTX2Loader) {
    sharedKTX2Loader.dispose();
  }
  const loader = new KTX2Loader();
  loader.setTranscoderPath('/assets/basis/');
  loader.detectSupport(renderer);
  sharedKTX2Loader = loader;
  return loader;
}

export function disposeKTX2Loader() {
  sharedKTX2Loader?.dispose();
  sharedKTX2Loader = null;
}

export interface KTX2TextureOptions {
  isColor: boolean;
  isNormal?: boolean;
  repeatX?: number;
  repeatY?: number;
  anisotropy?: number;
}

/**
 * Creates a tiny synchronous 1x1 placeholder DataTexture while asynchronously loading
 * and GPU-transcoding the KTX2 Basis Universal texture (with automatic JPG fallback).
 * Returns a handle whose `dispose()` cleans up both the placeholder and the loaded GPU texture.
 */
export function loadKTX2Texture(
  ktx2Url: string,
  fallbackJpgUrl: string,
  options: KTX2TextureOptions,
  onReady: (tex: THREE.Texture) => void
): { placeholder: THREE.DataTexture; dispose: () => void } {
  const rgba = options.isNormal
    ? new Uint8Array([128, 128, 255, 255])
    : options.isColor
      ? new Uint8Array([215, 224, 234, 255])
      : new Uint8Array([210, 210, 210, 255]);

  const placeholder = new THREE.DataTexture(rgba, 1, 1, THREE.RGBAFormat);
  placeholder.wrapS = THREE.RepeatWrapping;
  placeholder.wrapT = THREE.RepeatWrapping;
  placeholder.repeat.set(options.repeatX ?? 1, options.repeatY ?? 1);
  if (options.isColor) {
    placeholder.colorSpace = THREE.SRGBColorSpace;
  }
  placeholder.needsUpdate = true;

  let disposed = false;
  let loadedTex: THREE.Texture | null = null;

  const configureAndDeliver = (tex: THREE.Texture) => {
    if (disposed) {
      tex.dispose();
      return;
    }
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(options.repeatX ?? 1, options.repeatY ?? 1);
    tex.anisotropy = options.anisotropy ?? 4;
    tex.colorSpace = options.isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    tex.needsUpdate = true;
    loadedTex = tex;
    onReady(tex);
  };

  if (sharedKTX2Loader) {
    sharedKTX2Loader.load(
      ktx2Url,
      (compressedTex) => configureAndDeliver(compressedTex),
      undefined,
      () => {
        if (disposed) return;
        fallbackTextureLoader.load(fallbackJpgUrl, (jpgTex) => configureAndDeliver(jpgTex));
      }
    );
  } else {
    fallbackTextureLoader.load(fallbackJpgUrl, (jpgTex) => configureAndDeliver(jpgTex));
  }

  return {
    placeholder,
    dispose: () => {
      disposed = true;
      placeholder.dispose();
      loadedTex?.dispose();
      loadedTex = null;
    },
  };
}

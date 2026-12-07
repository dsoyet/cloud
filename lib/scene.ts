import { Engine } from '@babylonjs/core/Engines/engine';
// Babylon's modular WebGL engine registers these separately from VideoTexture.
import '@babylonjs/core/Engines/Extensions/engine.dynamicTexture';
import '@babylonjs/core/Engines/Extensions/engine.videoTexture';
import { Scene } from '@babylonjs/core/scene';
import { FreeCamera } from '@babylonjs/core/Cameras/freeCamera';
import { Color4 } from '@babylonjs/core/Maths/math.color';
import { Vector3 } from '@babylonjs/core/Maths/math.vector';
import { VideoTexture } from '@babylonjs/core/Materials/Textures/videoTexture';
import { StandardMaterial } from '@babylonjs/core/Materials/standardMaterial';
import { Material } from '@babylonjs/core/Materials/material';
import { CreateSphere } from '@babylonjs/core/Meshes/Builders/sphereBuilder';
import { CreatePlane } from '@babylonjs/core/Meshes/Builders/planeBuilder';
import { WebXRDefaultExperience } from '@babylonjs/core/XR/webXRDefaultExperience';
import { legacyPlayback } from './playback';

export function mountScene(
  canvas: HTMLCanvasElement,
  video: HTMLVideoElement,
  signal: AbortSignal,
) {
  const engine = new Engine(canvas, true);
  try {
    const scene = new Scene(engine);
    scene.clearColor = new Color4(0, 0, 0, 1);
    const cam = new FreeCamera('cam', new Vector3(0, 0, 0), scene);
    cam.minZ = legacyPlayback.minZ;
    cam.fov = legacyPlayback.fov;
    cam.attachControl(canvas, true);
    cam.keysLeft = [];
    cam.keysRight = [];
    cam.keysUp = [];
    cam.keysDown = [];

    // Let the player own this shared video element. Babylon's non-autoplay
    // texture initialization otherwise plays and pauses it to capture a still.
    const textureSettings = { independentVideoSource: true };
    const vidTex = new VideoTexture(
      'vt',
      video,
      scene,
      false,
      false,
      undefined,
      textureSettings,
    );
    vidTex.vScale = -1;
    vidTex.vOffset = 1;
    vidTex.uScale = 0.5;
    const sphere = CreateSphere(
      's',
      { diameter: 10000, segments: 64, arc: 0.5 },
      scene,
    );
    sphere.rotation.y = Math.PI;
    const mat = new StandardMaterial('m', scene);
    mat.emissiveTexture = vidTex;
    mat.disableLighting = true;
    mat.backFaceCulling = false;
    mat.sideOrientation = Material.ClockWiseSideOrientation;
    sphere.material = mat;

    const vidTex2D = new VideoTexture(
      'vt2d',
      video,
      scene,
      false,
      false,
      undefined,
      textureSettings,
    );
    const mat2D = new StandardMaterial('m2d', scene);
    mat2D.emissiveTexture = vidTex2D;
    mat2D.disableLighting = true;
    mat2D.backFaceCulling = false;
    const plane2D = CreatePlane('p2d', { width: 16, height: 9 }, scene);
    plane2D.material = mat2D;
    plane2D.position.z = 5;
    plane2D.setEnabled(false);

    let xrExperience: WebXRDefaultExperience | undefined;
    if (navigator.xr) {
      void navigator.xr
        .isSessionSupported('immersive-vr')
        .then((supported) =>
          supported && !signal.aborted
            ? WebXRDefaultExperience.CreateAsync(scene)
            : undefined,
        )
        .then((xr) => {
          if (!xr) return;
          if (signal.aborted) {
            xr.dispose();
            return;
          }
          xrExperience = xr;
          scene.onBeforeCameraRenderObservable.add((camera) => {
            if (camera.isRightCamera !== undefined) {
              vidTex.uScale = 0.5;
              vidTex.uOffset = camera.isRightCamera ? 0.5 : 0;
            }
          });
        })
        .catch(() => {});
    }
    engine.runRenderLoop(() => scene.render());
    return {
      mode(sbs: boolean) {
        sphere.setEnabled(sbs);
        plane2D.setEnabled(!sbs);
        vidTex.uScale = sbs ? 0.5 : 1;
        vidTex.uOffset = 0;
      },
      resize: () => engine.resize(),
      dispose() {
        xrExperience?.dispose();
        engine.dispose();
      },
    };
  } catch (error) {
    engine.dispose();
    throw error;
  }
}

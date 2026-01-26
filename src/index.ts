// Show only two buttons at start, create world after user clicks

document.addEventListener("DOMContentLoaded", () => {
  const arBtn = document.getElementById("ar-btn");
  const introPage = document.getElementById("intro-page");
  const sceneContainer = document.getElementById("scene-container");

  let userMode: "ar" = "ar";

  function startImmersive() {
    userMode = "ar";
    console.log(`User selected: ${userMode.toUpperCase()}`);
    if (introPage) introPage.style.display = "none";
    if (sceneContainer) sceneContainer.style.display = "block";

    // AR config
    const xr = {
      sessionMode: SessionMode.ImmersiveAR,
      offer: "always" as const,
      features: {
        handTracking: true,
        anchors: true,
        hitTest: true,
        planeDetection: true,
        meshDetection: true,
        layers: true,
      },
    };
    const features = {
      locomotion: true,
      grabbing: true,
      physics: false,
      sceneUnderstanding: true,
    };

    World.create(document.getElementById("scene-container") as HTMLDivElement, {
      assets,
      xr,
      features,
    }).then((world) => {
      const { camera } = world;

      camera.position.set(-4, 1.5, -6);
      camera.rotateY(-Math.PI * 0.75);

     const floorMaterial = new MeshBasicMaterial({ color: 0x888888, transparent: true, opacity: 0.1 });
     const floor = new Mesh(
        new PlaneGeometry(50, 50),
        floorMaterial
      );
      floor.rotateX(-Math.PI / 2);
      floor.position.set(0, 0, 0);
      world
        .createTransformEntity(floor)
        .addComponent(LocomotionEnvironment, { type: EnvironmentType.STATIC });

      const { scene: pileMesh } = AssetManager.getGLTF('pile')!;
      pileMesh.position.set(0, 1, -2);
      pileMesh.scale.setScalar(0.1);
      world
        .createTransformEntity(pileMesh)
        .addComponent(Interactable)
        .addComponent(DistanceGrabbable, {
          movementMode: MovementMode.MoveFromTarget,
        });

      class PileSystem extends createSystem({}) {
        update() {
          const uniformScale = pileMesh.scale.x;
          pileMesh.scale.setScalar(uniformScale);
        }
      }

      world.registerSystem(PileSystem);
    });
  }
  if (arBtn) arBtn.onclick = () => startImmersive();
});

import * as THREE from "three";

import {
  AssetManifest,
  AssetType,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SessionMode,
  AssetManager,
  World,
  DistanceGrabbable,
  MovementMode,
  Interactable,
  EnvironmentType, 
  LocomotionEnvironment,
  createSystem,
} from "@iwsdk/core";

const assets: AssetManifest = {
  pile: {
    url: "./gltf/test.glb",
    type: AssetType.GLTF,
    priority: "critical",
  },
};


// Show only two buttons at start, create world after user clicks

document.addEventListener("DOMContentLoaded", () => {
  const vrBtn = document.getElementById("vr-btn");
  const arBtn = document.getElementById("ar-btn");
  const introPage = document.getElementById("intro-page");
  const sceneContainer = document.getElementById("scene-container");
  const userText = document.getElementById("user-text") as HTMLInputElement;
  const colorBtns = Array.from(document.getElementsByClassName("color-btn")) as HTMLButtonElement[];
  let selectedColor: string | null = null;

  colorBtns.forEach(btn => {
    btn.addEventListener("click", () => {
      selectedColor = btn.getAttribute("data-color");
      colorBtns.forEach(b => b.style.outline = "none");
      btn.style.outline = "3px solid #fff";
    });
  });

  let userMode: "vr" | "ar" | null = null;

  function startImmersive(isVR: boolean) {
    userMode = isVR ? "vr" : "ar";
    const nameValue = userText ? userText.value : "";
    const colorValue = selectedColor;
    console.log(`User selected: ${userMode.toUpperCase()}`);
    console.log("Text input:", nameValue);
    console.log("Selected color:", colorValue);
    if (introPage) introPage.style.display = "none";
    if (sceneContainer) sceneContainer.style.display = "block";

    // Choose config based on userMode
    let xr, features;
    if (userMode === "vr") {
      xr = {
        sessionMode: SessionMode.ImmersiveVR,
        offer: "always" as const,
        features: { handTracking: true, layers: true },
      };
      features = {
        locomotion: { useWorker: true },
        grabbing: true,
        physics: false,
        sceneUnderstanding: false,
      };
    } else {
      xr = {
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
      features = {
        locomotion: true,
        grabbing: true,
        physics: false,
        sceneUnderstanding: true,
      };
    }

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

      const { scene: tableMesh } = AssetManager.getGLTF("table")!;
      tableMesh.rotateY(Math.PI);
      tableMesh.scale.setScalar(1);
      tableMesh.position.set(1.5, 0, -3);
      world
        .createTransformEntity(tableMesh)
        .addComponent(LocomotionEnvironment, { type: EnvironmentType.STATIC });

      const panelEntity = world
        .createTransformEntity()
        .addComponent(PanelUI, {
          config: "./ui/welcome.json",
          maxHeight: 1.5,
          maxWidth: 3,
        })
        .addComponent(Interactable)
        .addComponent(ScreenSpace, {
          top: "20px",
          left: "20px",
          height: "40%",
        });
      panelEntity.object3D!.position.set(0, 2, -3);
      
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

      const { scene: legoMesh } = AssetManager.getGLTF('lego')!;
      legoMesh.position.set(0, 1, -2);
      legoMesh.scale.setScalar(1);
      legoMesh.rotateY(Math.PI);
      // Change color of first cloth mesh if available
      if (selectedColor) {
        legoMesh.traverse((child: any) => {
          if (child.isMesh && child.material && child.material instanceof MeshBasicMaterial) {
            child.material.color.set(selectedColor);
            return;
          }
        });
      }
      world
        .createTransformEntity(legoMesh);
      function logCameraPosition() {
        legoMesh.position.set(world.player.position.x, world.player.position.y, world.player.position.z-0.5);
        requestAnimationFrame(logCameraPosition);
      }
      // logCameraPosition();
      console.log("World created with mode:", legoMesh);

      const webxrLogoTexture = AssetManager.getTexture("webxr")!;
      webxrLogoTexture.colorSpace = SRGBColorSpace;
      const logoBanner = new Mesh(
        new PlaneGeometry(2, 0.7),
        new MeshBasicMaterial({
          map: webxrLogoTexture,
          transparent: true,
        }),
      );
      world.createTransformEntity(logoBanner);
      logoBanner.position.set(0, 3, -3);
      world.registerSystem(PanelSystem);
      world.registerSystem(PileSystem);
    });
  }
  if (vrBtn) vrBtn.onclick = () => startImmersive(true);
  if (arBtn) arBtn.onclick = () => startImmersive(false);
});

import * as THREE from "three";

import {
  AssetManifest,
  AssetType,
  Mesh,
  MeshBasicMaterial,
  PlaneGeometry,
  SessionMode,
  SRGBColorSpace,
  AssetManager,
  World,
  AudioSource,
  DistanceGrabbable,
  MovementMode,
  Interactable,
  PanelUI,
  PlaybackMode,
  ScreenSpace,
  IBLTexture,
  EnvironmentType, 
  LocomotionEnvironment,
  createSystem,
} from "@iwsdk/core";

import { PanelSystem } from "./panel.js";

const assets: AssetManifest = {
  webxr: {
    url: "./textures/webxr.png",
    type: AssetType.Texture,
    priority: "critical",
  },
  pile: {
    url: "./gltf/test.glb",
    type: AssetType.GLTF,
    priority: "critical",
  },
  table: {
    url: "./gltf/table.glb",
    type: AssetType.GLTF,
    priority: "critical",
  },
  lego: {
    url: "./gltf/lego.glb",
    type: AssetType.GLTF,
    priority: "critical",
  },
};


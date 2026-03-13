// Show only two buttons at start, create world after user clicks

document.addEventListener("DOMContentLoaded", () => {
  const arBtn = document.getElementById("ar-btn");
  const introPage = document.getElementById("intro-page");
  const sceneContainer = document.getElementById("scene-container");
  const userInput = document.getElementById("user-text") as HTMLInputElement | null;
  const presencePanel = document.getElementById("presence-panel");
  const presenceList = document.getElementById("presence-list");
  const presenceStatus = document.getElementById("presence-status");

  let userMode: "ar" = "ar";
  let currentUserName: string | null = null;
  let presenceSocket: WebSocket | null = null;
  let presenceReconnectTimer: number | null = null;
  type SharedTransform = {
    position: [number, number, number];
    rotation: [number, number, number, number];
    scale: number;
  };

  const DEFAULT_TRANSFORM: SharedTransform = {
    position: [0, 1, -2],
    rotation: [0, 0, 0, 1],
    scale: 0.1,
  };
  const TRANSFORM_EPSILON = 0.001;
  const TRANSFORM_BROADCAST_MS = 200;
  const SCALE_MIN = 0.02;
  const SCALE_MAX = 5;
  const POSITION_LIMIT = 50;

  let syncedTransform: SharedTransform = cloneTransform(DEFAULT_TRANSFORM);
  let lastBroadcastTransform: SharedTransform = cloneTransform(DEFAULT_TRANSFORM);
  let pileMesh: Object3D | null = null;
  let lastTransformSentAt = 0;
  let userRole: "host" | "guest" | null = null;
  let hitTestSource: any = null;
  let reticleMesh: Mesh | null = null;
  let pendingAnchorPose: any = null;    // pose snapshot captured when A button pressed
  let placingAnchor = false;            // true while async placement is in flight
  let anchorRestored = false;
  let lastAnchorPose: any = null;       // cleared when hit-test loses the surface
  let lastKnownGoodPose: any = null;    // last valid pose, never cleared mid-session
  let xrManager: any = null;
  let anchorButtonPressed = false;      // track if A button is currently held

  function cloneTransform(transform: SharedTransform): SharedTransform {
    return {
      position: [...transform.position] as [number, number, number],
      rotation: [...transform.rotation] as [number, number, number, number],
      scale: transform.scale,
    };
  }

  function floatsClose(a: number, b: number, epsilon = TRANSFORM_EPSILON) {
    return Math.abs(a - b) <= epsilon;
  }

  function transformsEqual(a: SharedTransform, b: SharedTransform) {
    return (
      floatsClose(a.position[0], b.position[0]) &&
      floatsClose(a.position[1], b.position[1]) &&
      floatsClose(a.position[2], b.position[2]) &&
      floatsClose(a.rotation[0], b.rotation[0]) &&
      floatsClose(a.rotation[1], b.rotation[1]) &&
      floatsClose(a.rotation[2], b.rotation[2]) &&
      floatsClose(a.rotation[3], b.rotation[3]) &&
      floatsClose(a.scale, b.scale)
    );
  }

  function meshToTransform(mesh: Object3D): SharedTransform {
    return {
      position: [mesh.position.x, mesh.position.y, mesh.position.z],
      rotation: [
        (mesh as any).quaternion.x,
        (mesh as any).quaternion.y,
        (mesh as any).quaternion.z,
        (mesh as any).quaternion.w,
      ],
      scale: mesh.scale.x,
    };
  }

  function normalizeVector(vector: unknown): [number, number, number] | null {
    if (!Array.isArray(vector) || vector.length !== 3) return null;
    const values = vector.map((value) => Number(value));
    if (values.some((value) => !Number.isFinite(value))) return null;
    if (values.some((value) => Math.abs(value) > POSITION_LIMIT)) return null;
    return values as [number, number, number];
  }

  function normalizeRotation(vector: unknown): [number, number, number, number] | null {
    if (!Array.isArray(vector) || vector.length !== 4) return null;
    const values = vector.map((value) => Number(value));
    if (values.some((value) => !Number.isFinite(value))) return null;
    return values as [number, number, number, number];
  }

  function normalizeScale(value: unknown): number | null {
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return null;
    if (numeric < SCALE_MIN || numeric > SCALE_MAX) return null;
    return numeric;
  }

  function normalizeIncomingTransform(payload: unknown): SharedTransform | null {
    if (!payload || typeof payload !== "object") return null;
    const maybeTransform = payload as Partial<SharedTransform>;
    const position = normalizeVector(maybeTransform.position);
    const rotation = normalizeRotation(maybeTransform.rotation as unknown);
    const scale = normalizeScale(maybeTransform.scale);
    if (!position || !rotation || scale === null) return null;
    return { position, rotation, scale };
  }

  function applyTransformToMesh(
    transform: SharedTransform,
    target: Object3D | null = pileMesh
  ) {
    if (!target) return;
    target.position.set(...transform.position);
    (target as any).quaternion.set(
      transform.rotation[0],
      transform.rotation[1],
      transform.rotation[2],
      transform.rotation[3]
    );
    target.scale.setScalar(transform.scale);
  }

  function syncTransformFromServer(next: SharedTransform) {
    syncedTransform = cloneTransform(next);
    lastBroadcastTransform = cloneTransform(next);
    applyTransformToMesh(syncedTransform);
  }

  function maybeBroadcastTransform(transform: SharedTransform) {
    if (!presenceSocket || presenceSocket.readyState !== WebSocket.OPEN) return;
    if (!currentUserName) return;
    const now = performance.now();
    if (now - lastTransformSentAt < TRANSFORM_BROADCAST_MS) return;
    if (transformsEqual(transform, lastBroadcastTransform)) return;
    presenceSocket.send(
      JSON.stringify({
        type: "transform:update",
        position: transform.position,
        rotation: transform.rotation,
        scale: transform.scale,
      })
    );
    lastBroadcastTransform = cloneTransform(transform);
    lastTransformSentAt = now;
  }

  function setInputBorder(color: string) {
    if (!userInput) return;
    userInput.style.border = color ? `2px solid ${color}` : "none";
  }

  function requireUserName(): string | null {
    const value = userInput?.value.trim() ?? "";
    if (!value) {
      setInputBorder("#ff5b5b");
      userInput?.focus();
      return null;
    }
    setInputBorder("");
    return value.slice(0, 32);
  }

  function updatePresenceStatus(message: string) {
    if (presenceStatus) {
      presenceStatus.textContent = message;
    }
  }

  function renderPresence(users: string[]) {
    if (!presenceList) return;
    presenceList.innerHTML = "";
    if (!users.length) {
      const emptyState = document.createElement("div");
      emptyState.textContent = "Nobody yet";
      emptyState.style.fontSize = "0.9rem";
      emptyState.style.color = "#9ba6c9";
      presenceList.appendChild(emptyState);
      return;
    }

    const fragment = document.createDocumentFragment();
    users.forEach((name) => {
      const chip = document.createElement("div");
      chip.textContent = name;
      chip.style.padding = "0.25rem 0.55rem";
      chip.style.borderRadius = "999px";
      // highlight only the current user with a blue background
      if (name === currentUserName) {
        chip.style.background = "rgba(90,120,255,0.18)";
        chip.style.color = "#f5f7ff";
      } else {
        chip.style.background = "transparent";
        chip.style.color = "#f5f7ff";
      }
      chip.style.fontSize = "0.92rem";
      fragment.appendChild(chip);
    });
    presenceList.appendChild(fragment);
  }

  function schedulePresenceReconnect() {
    if (presenceReconnectTimer !== null) return;
    presenceReconnectTimer = window.setTimeout(() => {
      presenceReconnectTimer = null;
      connectPresence();
    }, 2500);
  }

  function connectPresence() {
    if (!currentUserName) return;

    if (presenceSocket) {
      if (presenceSocket.readyState === WebSocket.OPEN) {
        presenceSocket.send(
          JSON.stringify({ type: "login", name: currentUserName })
        );
        return;
      }
      if (presenceSocket.readyState === WebSocket.CONNECTING) {
        return;
      }
    }

    const wsUrl =
      (import.meta.env.VITE_PRESENCE_WS as string | undefined) ??
      `${window.location.protocol === 'https:' ? 'wss:' : 'ws:'}//${window.location.hostname}:${window.location.port}/presence`;
    updatePresenceStatus("Connecting...");
    const socket = new WebSocket(wsUrl);
    presenceSocket = socket;

    const connectTimeout = setTimeout(() => {
      if (socket.readyState === WebSocket.CONNECTING) {
        socket.close();
        updatePresenceStatus("Connection timeout");
      }
    }, 5000);

    socket.addEventListener("open", () => {
      clearTimeout(connectTimeout);
      updatePresenceStatus("Live");
      if (!currentUserName) return;
      socket.send(
        JSON.stringify({ type: "login", name: currentUserName })
      );
      socket.send(JSON.stringify({ type: "transform:request" }));
    });

    socket.addEventListener("message", (event) => {
      try {
        const payload = JSON.parse(event.data as string);
        if (payload?.type === "participants" && Array.isArray(payload.users)) {
          renderPresence(payload.users);
        } else if (payload?.type === "transform") {
          const normalized = normalizeIncomingTransform(payload.transform);
          if (normalized) {
            syncTransformFromServer(normalized);
          }
        } else if (payload?.type === "error" && typeof payload.message === "string") {
          updatePresenceStatus(payload.message);
        } else if (payload?.type === "role") {
          userRole = payload.role === "host" ? "host" : "guest";
          console.log(`[presence] assigned role: ${userRole}`);
          if (userRole === "host") {
            console.log("[anchor] you are the host — point at the floor and squeeze the trigger to place the anchor");
          }
        } else if (payload?.type === "anchor") {
          if (!payload.anchor) {
            console.log("[anchor] anchor was reset by the server");
            anchorRestored = false;
          } else if (typeof payload.anchor.uuid === "string" && userRole === "guest" && !anchorRestored) {
            console.log(`[anchor] received anchor from host (${payload.anchor.hostName}) — UUID: ${payload.anchor.uuid}`);
            tryRestoreAnchor(payload.anchor.uuid);
          }
        }
      } catch (error) {
        console.error("Presence payload error", error);
      }
    });

    socket.addEventListener("close", () => {
      clearTimeout(connectTimeout);
      updatePresenceStatus("Disconnected, retrying...");
      presenceSocket = null;
      schedulePresenceReconnect();
    });

    socket.addEventListener("error", () => {
      clearTimeout(connectTimeout);
      updatePresenceStatus("Unable to reach presence server");
    });
  }

  function beginPresence(name: string) {
    currentUserName = name;
    if (presencePanel) {
      presencePanel.style.display = "flex";
    }
    connectPresence();
  }

  if (userInput) {
    userInput.addEventListener("input", () => setInputBorder(""));
  }

  function startImmersive() {
    const ensuredName = requireUserName();
    if (!ensuredName) return;
    beginPresence(ensuredName);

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

      const reticleGeom = new RingGeometry(0.08, 0.12, 32);
      reticleGeom.rotateX(-Math.PI / 2);
      const reticleMat = new MeshBasicMaterial({ color: 0x00ffcc, transparent: true, opacity: 0.85, side: 2 });
      reticleMesh = new Mesh(reticleGeom, reticleMat);
      reticleMesh.visible = false;
      world.createTransformEntity(reticleMesh);

      xrManager = (world as any).renderer.xr;

      xrManager.addEventListener("sessionstart", async () => {
        const session = xrManager.getSession();
        if (!session) return;

        if (session.requestHitTestSource) {
          const viewerSpace = await session.requestReferenceSpace("viewer");
          hitTestSource = await session.requestHitTestSource({ space: viewerSpace });
          console.log("[anchor] hit-test source ready");
        }
      });

      xrManager.addEventListener("sessionend", () => {
        hitTestSource?.cancel();
        hitTestSource = null;
        anchorRestored = false;
        placingAnchor = false;
        pendingAnchorPose = null;
        lastAnchorPose = null;
        lastKnownGoodPose = null;
        anchorButtonPressed = false;
      });

      const { scene: gltfPile } = AssetManager.getGLTF("pile")!;
      pileMesh = gltfPile;
      applyTransformToMesh(syncedTransform, gltfPile);
      world
        .createTransformEntity(gltfPile)
        .addComponent(Interactable)
        .addComponent(DistanceGrabbable, {
          movementMode: MovementMode.MoveFromTarget,
        });

      class PileSystem extends createSystem({}) {
        update() {
          if (!pileMesh) return;
          const uniformScale = pileMesh.scale.x;
          if (
            !floatsClose(pileMesh.scale.y, uniformScale) ||
            !floatsClose(pileMesh.scale.z, uniformScale)
          ) {
            pileMesh.scale.setScalar(uniformScale);
          }
          const currentTransform = meshToTransform(pileMesh);
          if (!transformsEqual(currentTransform, syncedTransform)) {
            syncedTransform = cloneTransform(currentTransform);
            maybeBroadcastTransform(currentTransform);
          }
        }
      }

      world.registerSystem(PileSystem);

      class AnchorSystem extends createSystem({}) {
        update() {
          if (!hitTestSource) return;
          const frame = xrManager.getFrame();
          if (!frame) return;
          const refSpace = xrManager.getReferenceSpace();
          if (!refSpace) return;

          const results = frame.getHitTestResults(hitTestSource);
          if (results.length > 0) {
            const pose = results[0].getPose(refSpace);
            if (pose) {
              lastAnchorPose = pose.transform;
              lastKnownGoodPose = pose.transform; // keep even when surface is briefly lost
              if (reticleMesh) {
                // Hide reticle once anchor is confirmed or placement is in flight
                reticleMesh.visible = userRole === "host" && !anchorRestored && !placingAnchor;
                reticleMesh.position.setFromMatrixPosition(new Matrix4().fromArray(pose.transform.matrix));
                const q = pose.transform.orientation;
                (reticleMesh as any).quaternion.set(q.x, q.y, q.z, q.w);
              }
            }
          } else {
            if (reticleMesh) reticleMesh.visible = false;
            lastAnchorPose = null;
          }

          // Check A button (button 4) on right controller for anchor placement
          if (userRole === "host" && !anchorRestored && !placingAnchor) {
            const inputSources = frame.session.inputSources;
            let foundRightController = false;
            for (const inputSource of inputSources) {
              if (inputSource.gamepad && inputSource.handedness === "right") {
                foundRightController = true;
                // Button 4 is the A button on the right controller
                const aButtonPressed = inputSource.gamepad.buttons[4]?.pressed ?? false;
                if (aButtonPressed && !anchorButtonPressed) {
                  // Button just pressed (transition from unpressed to pressed)
                  console.log("[anchor] A button pressed ✓ — will place anchor at current reticle position");
                  presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] A button pressed by ${currentUserName}` }));
                  if (lastKnownGoodPose) {
                    pendingAnchorPose = lastKnownGoodPose;
                    placingAnchor = true;
                    console.log("[anchor] ✓ placement triggered — creating anchor");
                    presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] placement triggered, pose available` }));
                  } else {
                    console.warn("[anchor] ✗ A button ignored — no floor surface detected yet, look at the floor first");
                    presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] A button pressed but NO FLOOR DETECTED (lastKnownGoodPose is null)` }));
                  }
                }
                anchorButtonPressed = aButtonPressed;
              }
            }
            if (!foundRightController && inputSources.length === 0) {
              console.warn("[anchor] ⚠ No controllers detected yet");
            }
          }

          // Use the pose snapshotted at button press time, not the current hit-test result
          if (pendingAnchorPose && userRole === "host" && !anchorRestored) {
            const poseToPlace = pendingAnchorPose;
            pendingAnchorPose = null;
            placeAnchor(frame, refSpace, poseToPlace);
          }
        }
      }
      world.registerSystem(AnchorSystem);

      async function placeAnchor(frame: any, refSpace: any, poseTransform: any) {
        console.log(`[anchor] ▶ creating anchor at pose: pos=(${poseTransform.position.x?.toFixed(2)}, ${poseTransform.position.y?.toFixed(2)}, ${poseTransform.position.z?.toFixed(2)})`);
        presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] placeAnchor called by ${currentUserName}` }));
        try {
          console.log("[anchor]   → creating XRRigidTransform...");
          presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] Creating XRRigidTransform...` }));
          const pose = new XRRigidTransform(poseTransform.position, poseTransform.orientation);
          console.log("[anchor]   → calling frame.createAnchor()...");
          presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] About to call frame.createAnchor(pose, refSpace)...` }));
          const anchor = await (frame as any).createAnchor(pose, refSpace);
          console.log("[anchor]   → anchor created, requesting persistent anchor...");
          presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] Anchor created, checking for persistent anchor support...` }));

          let uuid: string;
          if (typeof (anchor as any).requestPersistentAnchor === "function") {
            console.log("[anchor]   → calling requestPersistentAnchor()...");
            uuid = await (anchor as any).requestPersistentAnchor();
            console.log(`[anchor] ✓ Persistent anchor created with UUID: ${uuid}`);
          } else {
            console.log("[anchor] ⚠ Persistent anchors not supported on this device, using session-local anchor");
            // Generate a local UUID for this session (won't persist across sessions)
            uuid = `local-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
            console.log(`[anchor] ✓ Using session-local anchor UUID: ${uuid}`);
          }

          anchorRestored = true;
          placingAnchor = false;
          if (reticleMesh) reticleMesh.visible = false;
          console.log(`[anchor] ✓ ANCHOR PLACED — UUID: ${uuid}`);
          console.log(`[anchor]   → sending anchor:set to server...`);
          if (presenceSocket && presenceSocket.readyState === WebSocket.OPEN) {
            presenceSocket.send(JSON.stringify({ type: "anchor:set", uuid }));
            presenceSocket.send(JSON.stringify({ type: "debug", message: `[anchor] ANCHOR PLACED with UUID: ${uuid}` }));
            console.log(`[anchor]   ✓ anchor:set message sent to server`);
          } else {
            console.error(`[anchor]   ✗ cannot send anchor:set — socket not ready (state: ${presenceSocket?.readyState})`);
            presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] FAILED - socket not ready` }));
          }
        } catch (err) {
          placingAnchor = false;
          const errName = (err as any)?.name || "unknown";
          const errMsg = (err as any)?.message || String(err);
          console.error("[anchor] ✗ PLACEMENT FAILED:", err);
          console.log(`[anchor]   → error name: ${errName}`);
          console.log(`[anchor]   → error message: ${errMsg}`);
          presenceSocket?.send(JSON.stringify({ type: "debug", message: `[anchor] FAILED: ${errName} - ${errMsg}` }));
        }
      }

    });
  }

  async function tryRestoreAnchor(uuid: string) {
    if (anchorRestored) return;
    const session = xrManager?.getSession();
    if (!session) {
      console.warn("[anchor] restore skipped — no active XR session yet");
      return;
    }
    console.log(`[anchor] restoring persistent anchor: ${uuid}`);
    try {
      await (session as any).restorePersistentAnchor(uuid);
      anchorRestored = true;
      console.log("[anchor] anchor restored — coordinate systems are now aligned");
    } catch (err) {
      console.error("[anchor] restore failed:", err);
    }
  }

  if (arBtn) arBtn.onclick = () => startImmersive();
});

import type { Object3D } from "three";
import { RingGeometry, Matrix4 } from "three";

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


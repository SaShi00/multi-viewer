import jsQR from "jsqr";
import { Matrix4, Quaternion, Vector3 } from "three";
import type { Object3D } from "three";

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
  CameraSource,
  CameraUtils,
  CameraSystem,
  CameraFacing,
} from "@iwsdk/core";

// Show only two buttons at start, create world after user clicks

document.addEventListener("DOMContentLoaded", () => {
  const arBtn = document.getElementById("ar-btn");
  const introPage = document.getElementById("intro-page");
  const sceneContainer = document.getElementById("scene-container");
  const userInput = document.getElementById("user-text") as HTMLInputElement | null;
  const presencePanel = document.getElementById("presence-panel");
  const presenceList = document.getElementById("presence-list");
  const presenceStatus = document.getElementById("presence-status");
  const scanQrBtn = document.getElementById("scan-qr-btn");
  const qrStatusEl = document.getElementById("qr-status");

  let userMode: "ar" = "ar";
  let qrScanActive = false;
  let cameraEntity: any = null;
  let hitTestSource: XRHitTestSource | null = null;
  const QR_SCAN_INTERVAL_MS = 300;
  let lastQrScanTime = 0;
  let currentUserName: string | null = null;
  let presenceSocket: WebSocket | null = null;
  let presenceReconnectTimer: number | null = null;
  type SharedTransform = {
    position: [number, number, number];
    rotation: [number, number, number, number];
    scale: number;
  };
  type AnchorPose = {
    position: [number, number, number];
    rotation: [number, number, number, number];
  };
  type AnchorSample = {
    position: [number, number, number];
    rotation: [number, number, number, number];
  };
  const HIT_SAMPLE_TARGET = 5;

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
  let anchorPose: AnchorPose | null = null;
  let expectedQrCode: string | null = null;
  let pendingAnchorLock: { code: string; samples: AnchorSample[] } | null = null;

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

  function worldTransformFromAnchor(
    relative: SharedTransform,
    anchor: AnchorPose
  ): SharedTransform {
    const anchorPosition = new Vector3(...anchor.position);
    const anchorRotation = new Quaternion(...anchor.rotation);
    const localPosition = new Vector3(...relative.position)
      .applyQuaternion(anchorRotation)
      .add(anchorPosition);
    const relativeRotation = new Quaternion(...relative.rotation);
    const worldRotation = anchorRotation.clone().multiply(relativeRotation);
    return {
      position: [localPosition.x, localPosition.y, localPosition.z],
      rotation: [worldRotation.x, worldRotation.y, worldRotation.z, worldRotation.w],
      scale: relative.scale,
    };
  }

  function anchorRelativeFromWorld(
    world: SharedTransform,
    anchor: AnchorPose
  ): SharedTransform {
    const anchorPosition = new Vector3(...anchor.position);
    const anchorRotation = new Quaternion(...anchor.rotation);
    const invAnchorRotation = anchorRotation.clone().invert();
    const offsetPosition = new Vector3(...world.position)
      .sub(anchorPosition)
      .applyQuaternion(invAnchorRotation);
    const worldRotation = new Quaternion(...world.rotation);
    const relativeRotation = invAnchorRotation.clone().multiply(worldRotation);
    return {
      position: [offsetPosition.x, offsetPosition.y, offsetPosition.z],
      rotation: [relativeRotation.x, relativeRotation.y, relativeRotation.z, relativeRotation.w],
      scale: world.scale,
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

  function applyWorldTransformToMesh(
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

  function applySyncedTransformToMesh(target: Object3D | null = pileMesh) {
    if (!target || !anchorPose) return;
    const worldTransform = worldTransformFromAnchor(syncedTransform, anchorPose);
    applyWorldTransformToMesh(worldTransform, target);
  }

  function syncTransformFromServer(next: SharedTransform) {
    syncedTransform = cloneTransform(next);
    lastBroadcastTransform = cloneTransform(next);
    applySyncedTransformToMesh();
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

  function notifyQrScan(code: string) {
    if (!presenceSocket || presenceSocket.readyState !== WebSocket.OPEN) return;
    if (!currentUserName) return;
    const normalized = code.slice(0, 256);
    presenceSocket.send(
      JSON.stringify({ type: "qr:scanned", code: normalized })
    );
  }

  function requestLatestTransform() {
    if (!presenceSocket || presenceSocket.readyState !== WebSocket.OPEN) return;
    presenceSocket.send(JSON.stringify({ type: "transform:request" }));
  }

  function resetAnchorSampling() {
    pendingAnchorLock = null;
  }

  function averageAnchorSamples(samples: AnchorSample[]): AnchorPose {
    if (!samples.length) {
      return {
        position: [0, 0, 0],
        rotation: [0, 0, 0, 1],
      };
    }
    const averagedPosition = samples.reduce((acc, sample) => {
      acc.x += sample.position[0];
      acc.y += sample.position[1];
      acc.z += sample.position[2];
      return acc;
    }, new Vector3()).multiplyScalar(1 / samples.length);

    let averagedQuat = new Quaternion(...samples[0].rotation).normalize();
    for (let i = 1; i < samples.length; i++) {
      const next = new Quaternion(...samples[i].rotation).normalize();
      if (averagedQuat.dot(next) < 0) {
        next.x *= -1;
        next.y *= -1;
        next.z *= -1;
        next.w *= -1;
      }
      averagedQuat = averagedQuat.slerp(next, 1 / (i + 1));
    }
    averagedQuat.normalize();

    return {
      position: [averagedPosition.x, averagedPosition.y, averagedPosition.z],
      rotation: [averagedQuat.x, averagedQuat.y, averagedQuat.z, averagedQuat.w],
    };
  }

  function accumulateAnchorSample(
    qrContent: string,
    position: AnchorSample["position"],
    rotation: AnchorSample["rotation"]
  ) {
    const normalizedCode = (qrContent ?? "").trim();
    if (!pendingAnchorLock || pendingAnchorLock.code !== normalizedCode) {
      pendingAnchorLock = { code: normalizedCode, samples: [] };
    }
    pendingAnchorLock.samples.push({ position, rotation });

    if (!pendingAnchorLock) {
      return null;
    }
    const samplesCollected = pendingAnchorLock.samples.length;
    if (qrStatusEl) {
      const progress = Math.min(samplesCollected, HIT_SAMPLE_TARGET);
      if (progress < HIT_SAMPLE_TARGET) {
        qrStatusEl.textContent = `Locking QR... (${progress}/${HIT_SAMPLE_TARGET})`;
      }
    }

    if (samplesCollected < HIT_SAMPLE_TARGET) {
      return null;
    }

    const averagingTarget = pendingAnchorLock.samples.slice();
    const lockedCode = pendingAnchorLock.code;
    pendingAnchorLock = null;
    const averagedPose = averageAnchorSamples(averagingTarget);
    return { code: lockedCode, pose: averagedPose } as const;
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
          if (typeof payload.qrCode === "string" || payload.qrCode === null) {
            expectedQrCode = payload.qrCode;
          }
          const normalized = normalizeIncomingTransform(payload.transform);
          if (normalized) {
            syncTransformFromServer(normalized);
          }
        } else if (payload?.type === "error" && typeof payload.message === "string") {
          updatePresenceStatus(payload.message);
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
        cameraAccess: true,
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

      const mountPileMeshIfNeeded = () => {
        if (pileMesh || !anchorPose) return pileMesh;
        const { scene: gltfPile } = AssetManager.getGLTF("pile")!;
        pileMesh = gltfPile;
        world
          .createTransformEntity(gltfPile)
          .addComponent(Interactable)
          .addComponent(DistanceGrabbable, {
            movementMode: MovementMode.MoveFromTarget,
          });
        applySyncedTransformToMesh(gltfPile);
        return pileMesh;
      };

      class PileSystem extends createSystem({}) {
        update() {
          if (!pileMesh || !anchorPose) return;
          const uniformScale = pileMesh.scale.x;
          if (
            !floatsClose(pileMesh.scale.y, uniformScale) ||
            !floatsClose(pileMesh.scale.z, uniformScale)
          ) {
            pileMesh.scale.setScalar(uniformScale);
          }
          const currentWorldTransform = meshToTransform(pileMesh);
          const relativeTransform = anchorRelativeFromWorld(
            currentWorldTransform,
            anchorPose
          );
          if (!transformsEqual(relativeTransform, syncedTransform)) {
            syncedTransform = cloneTransform(relativeTransform);
            maybeBroadcastTransform(relativeTransform);
          }
        }
      }

      world.registerSystem(PileSystem);
      world.registerSystem(CameraSystem);

      // Set up WebXR hit-test source once XR session starts
      const xrManager = (world as any).renderer.xr;
      const setupHitTest = async () => {
        const session: XRSession = xrManager.getSession();
        if (!session) return;
        const refSpace = await session.requestReferenceSpace("viewer");
        hitTestSource = (await session.requestHitTestSource!({ space: refSpace })) ?? null;
      };

      if (xrManager.getSession()) {
        setupHitTest();
      }
      xrManager.addEventListener("sessionstart", () => {
        setupHitTest();
      });

      // QR scan system
      const scanCanvas = document.createElement("canvas");
      const scanCtx = scanCanvas.getContext("2d", { willReadFrequently: true })!;
      const SCAN_W = 320;
      const SCAN_H = 240;
      scanCanvas.width = SCAN_W;
      scanCanvas.height = SCAN_H;

      class QRScanSystem extends createSystem({}) {
        update() {
          if (!qrScanActive || !cameraEntity) return;

          const now = performance.now();
          if (now - lastQrScanTime < QR_SCAN_INTERVAL_MS) return;
          lastQrScanTime = now;

          // Capture frame from camera entity
          const frame = CameraUtils.captureFrame(cameraEntity);
          if (!frame) return;

          // Downscale to scan resolution
          scanCtx.drawImage(frame, 0, 0, SCAN_W, SCAN_H);
          const imageData = scanCtx.getImageData(0, 0, SCAN_W, SCAN_H);

          const qrCode = jsQR(imageData.data, SCAN_W, SCAN_H);
          if (!qrCode) {
            if (qrStatusEl) {
              qrStatusEl.textContent = "Scanning... look at QR code";
            }
            resetAnchorSampling();
            return;
          }

          // QR detected — try to get hit-test position
          const xrFrame = (this as any).xrFrame;
          const refSpace = (this as any).xrManager.getReferenceSpace();
          if (!xrFrame || !refSpace || !hitTestSource) return;

          const hitResults = xrFrame.getHitTestResults(hitTestSource);
          if (!hitResults.length) return;

          const pose = hitResults[0].getPose(refSpace);
          if (!pose) return;

          const p = pose.transform.position;

          // Derive the QR code's physical orientation from its printed corners.
          // jsQR labels corners using the QR finder patterns, so topLeftCorner
          // always maps to the SAME physical corner regardless of scan direction.
          // This gives every user the identical anchor frame so relative offsets
          // are physically consistent even when scanning from opposite sides.
          let anchorRotation: [number, number, number, number] = [0, 0, 0, 1];
          const viewerPose = xrFrame.getViewerPose(refSpace);
          if (viewerPose && viewerPose.views.length) {
            const camOrientation = viewerPose.views[0].transform.orientation;
            const camQuat = new Quaternion(
              camOrientation.x,
              camOrientation.y,
              camOrientation.z,
              camOrientation.w
            );
            const loc = qrCode.location;
            // Average horizontal edge vectors from jsQR corners (image pixels).
            // Image Y points DOWN; camera Y points UP — so we negate Y when converting.
            const rightImgX = (loc.topRightCorner.x - loc.topLeftCorner.x
              + loc.bottomRightCorner.x - loc.bottomLeftCorner.x) * 0.5;
            const rightImgY = (loc.topRightCorner.y - loc.topLeftCorner.y
              + loc.bottomRightCorner.y - loc.bottomLeftCorner.y) * 0.5;
            const rightImgLen = Math.sqrt(rightImgX ** 2 + rightImgY ** 2);
            if (rightImgLen > 1) {
              const qrRightCam = new Vector3(
                rightImgX / rightImgLen,
                -rightImgY / rightImgLen,
                0
              ).normalize();
              const qrRightWorld = qrRightCam.clone().applyQuaternion(camQuat);
              // Project onto horizontal plane (QR code lying flat on a table/floor).
              qrRightWorld.y = 0;
              if (qrRightWorld.lengthSq() > 0.01) {
                qrRightWorld.normalize();
                const worldUp = new Vector3(0, 1, 0);
                // Z = right × up  (right-handed frame where +Y = up, +X = QR right)
                const qrZ = new Vector3().crossVectors(qrRightWorld, worldUp).normalize();
                const rotMatrix = new Matrix4().makeBasis(qrRightWorld, worldUp, qrZ);
                const q = new Quaternion().setFromRotationMatrix(rotMatrix);
                anchorRotation = [q.x, q.y, q.z, q.w];
              }
            }
          }

          const accumulated = accumulateAnchorSample(
            qrCode.data ?? "",
            [p.x, p.y, p.z],
            anchorRotation
          );
          if (!accumulated) return;

          const lockedCode = accumulated.code?.trim() ?? "";
          // Use the QR-corner-derived rotation directly — no identity override.
          anchorPose = accumulated.pose;
          const normalizedCode = lockedCode.length ? lockedCode : null;
          const shouldReanchor =
            expectedQrCode === null ||
            (normalizedCode !== null && normalizedCode !== expectedQrCode);

          mountPileMeshIfNeeded();

          if (shouldReanchor && anchorPose) {
            // Spawn 0.1 m above the QR code in its local frame.
            // (0, 0.1, 0) in anchor-relative space = directly above the QR
            // anchor regardless of the anchor's orientation.
            const spawnTransform: SharedTransform = {
              position: [0, 0.1, 0],
              rotation: [0, 0, 0, 1],
              scale: syncedTransform.scale,
            };
            syncTransformFromServer(spawnTransform);
            lastTransformSentAt = 0;
            lastBroadcastTransform = cloneTransform(DEFAULT_TRANSFORM);
            maybeBroadcastTransform(spawnTransform);
          } else {
            // Re-joining user: apply the existing server transform relative to
            // this user's freshly measured anchor position.
            applySyncedTransformToMesh();
          }

          // Deactivate scanning
          qrScanActive = false;
          if (cameraEntity) {
            cameraEntity.destroy?.() ?? cameraEntity.removeFromParent?.();
            cameraEntity = null;
          }
          notifyQrScan(lockedCode);
          if (normalizedCode !== null) {
            expectedQrCode = normalizedCode;
          }
          requestLatestTransform();

          if (qrStatusEl) {
            qrStatusEl.textContent = `Placed at QR: "${qrCode.data}"`;
            setTimeout(() => { qrStatusEl.style.display = "none"; }, 3000);
          }
          if (scanQrBtn) scanQrBtn.style.display = "block";
          resetAnchorSampling();
        }
      }

      world.registerSystem(QRScanSystem);

      // Scan button handler
      if (scanQrBtn) {
        scanQrBtn.addEventListener("click", () => {
          if (qrScanActive) return;
          resetAnchorSampling();
          qrScanActive = true;
          scanQrBtn.style.display = "none";
          if (qrStatusEl) {
            qrStatusEl.style.display = "block";
            qrStatusEl.textContent = "Scanning... look at QR code";
          }

          // Create camera entity
          const camMesh = new Mesh(
            new PlaneGeometry(0.001, 0.001),
            new MeshBasicMaterial({ visible: false })
          );
          try {
            cameraEntity = world
              .createTransformEntity(camMesh)
              .addComponent(CameraSource, { facing: CameraFacing.Back });
          } catch (error) {
            console.error("Camera access failed", error);
            qrScanActive = false;
            cameraEntity = null;
            resetAnchorSampling();
            if (qrStatusEl) {
              qrStatusEl.textContent = "Camera busy on another tab/session";
              setTimeout(() => { qrStatusEl.style.display = "none"; }, 4000);
            }
            scanQrBtn.style.display = "block";
          }
        });
      }
    });
  }

  if (arBtn) arBtn.onclick = () => startImmersive();
});

const assets: AssetManifest = {
  pile: {
    url: "./gltf/test.glb",
    type: AssetType.GLTF,
    priority: "critical",
  },
};


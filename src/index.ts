/// <reference types="vite/client" />

interface ImportMetaEnv {
  readonly VITE_PRESENCE_RTC_CHANNEL: string | undefined;
  readonly VITE_PRESENCE_WS: string | undefined;
  readonly VITE_PRESENCE_ICE: string | undefined;
  // Add other VITE_ prefixed environment variables here as needed
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}

const DEFAULT_CLIENT_ICE_SERVERS: RTCIceServer[] = [
  { urls: "stun:stun.l.google.com:19302" },
  { urls: "stun:stun1.l.google.com:19302" },
];

// Show only two buttons at start, create world after user clicks

document.addEventListener("DOMContentLoaded", () => {
  const arBtn = document.getElementById("ar-btn");
  const introPage = document.getElementById("intro-page");
  const sceneContainer = document.getElementById("scene-container");
  const userInput = document.getElementById("user-text") as HTMLInputElement | null;
  const presencePanel = document.getElementById("presence-panel");
  const presenceList = document.getElementById("presence-list");
  const presenceStatus = document.getElementById("presence-status");
  const RTC_CHANNEL_LABEL = (import.meta.env.VITE_PRESENCE_RTC_CHANNEL as string | undefined) ?? "presence";
  const RTC_CONFIGURATION: RTCConfiguration = {
    iceServers: parseIceServers((import.meta.env.VITE_PRESENCE_ICE as string | undefined) ?? ""),
  };
  const dataDecoder = new TextDecoder();

  let userMode: "ar" = "ar";
  let currentUserName: string | null = null;
  let presenceSocket: WebSocket | null = null;
  let presenceReconnectTimer: number | null = null;
  let rtcPeer: RTCPeerConnection | null = null;
  let rtcChannel: RTCDataChannel | null = null;
  let rtcReconnectTimer: number | null = null;
  let rtcNegotiationInFlight = false;
  let pendingServerCandidates: RTCIceCandidateInit[] = [];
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
    if (!currentUserName) return;
    const now = performance.now();
    if (now - lastTransformSentAt < TRANSFORM_BROADCAST_MS) return;
    if (transformsEqual(transform, lastBroadcastTransform)) return;
    const delivered = sendRealtimeMessage({
      type: "transform:update",
      position: transform.position,
      rotation: transform.rotation,
      scale: transform.scale,
    });
    if (!delivered) {
      return;
    }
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

  function handlePresencePayload(payload: unknown) {
    if (!payload || typeof payload !== "object") return;
    const data = payload as Record<string, unknown>;
    if (data.type === "participants" && Array.isArray(data.users)) {
      renderPresence(data.users as string[]);
      return;
    }
    if (data.type === "transform") {
      const normalized = normalizeIncomingTransform((data as { transform?: unknown }).transform);
      if (normalized) {
        syncTransformFromServer(normalized);
      }
      return;
    }
    if (data.type === "error" && typeof data.message === "string") {
      updatePresenceStatus(data.message as string);
    }
  }

  function schedulePresenceReconnect() {
    if (presenceReconnectTimer !== null) return;
    presenceReconnectTimer = window.setTimeout(() => {
      presenceReconnectTimer = null;
      connectPresence();
    }, 2500);
  }

  function sendRealtimeMessage(message: Record<string, unknown>) {
    const serialized = JSON.stringify(message);
    if (rtcChannel && rtcChannel.readyState === "open") {
      rtcChannel.send(serialized);
      return true;
    }
    if (presenceSocket && presenceSocket.readyState === WebSocket.OPEN) {
      presenceSocket.send(serialized);
      return true;
    }
    return false;
  }

  function supportsWebRTC() {
    return typeof RTCPeerConnection !== "undefined" && window.isSecureContext;
  }

  function scheduleRtcReconnect(delay = 1500) {
    if (rtcReconnectTimer !== null) return;
    if (!presenceSocket || presenceSocket.readyState !== WebSocket.OPEN) return;
    rtcReconnectTimer = window.setTimeout(() => {
      rtcReconnectTimer = null;
      ensureRtcConnection();
    }, delay);
  }

  async function ensureRtcConnection() {
    if (!supportsWebRTC()) return;
    if (!presenceSocket || presenceSocket.readyState !== WebSocket.OPEN) return;
    if (rtcPeer || rtcNegotiationInFlight) return;

    if (rtcReconnectTimer !== null) {
      window.clearTimeout(rtcReconnectTimer);
      rtcReconnectTimer = null;
    }

    pendingServerCandidates = [];
    rtcNegotiationInFlight = true;

    rtcPeer = new RTCPeerConnection(RTC_CONFIGURATION);

    rtcPeer.addEventListener("icecandidate", (event) => {
      if (event.candidate && presenceSocket?.readyState === WebSocket.OPEN) {
        presenceSocket.send(
          JSON.stringify({ type: "rtc:candidate", candidate: event.candidate })
        );
      }
    });

    rtcPeer.addEventListener("connectionstatechange", () => {
      if (!rtcPeer) return;
      if (rtcPeer.connectionState === "connected") {
        rtcNegotiationInFlight = false;
      }
      if (
        rtcPeer.connectionState === "failed" ||
        rtcPeer.connectionState === "disconnected"
      ) {
        console.warn("RTC connection lost, retrying...");
        teardownRtc();
        scheduleRtcReconnect();
      }
    });

    rtcChannel = rtcPeer.createDataChannel(RTC_CHANNEL_LABEL, { ordered: true });
    rtcChannel.binaryType = "arraybuffer";
    setupRtcChannel(rtcChannel);

    try {
      const offer = await rtcPeer.createOffer();
      await rtcPeer.setLocalDescription(offer);
      presenceSocket.send(JSON.stringify({ type: "rtc:offer", sdp: offer }));
    } catch (error) {
      console.error("Failed to start RTC negotiation", error);
      teardownRtc();
    }
  }

  function setupRtcChannel(channel: RTCDataChannel) {
    channel.addEventListener("open", () => {
      updatePresenceStatus("Live (RTC)");
    });

    channel.addEventListener("close", () => {
      if (rtcChannel === channel) {
        rtcChannel = null;
      }
      if (presenceSocket?.readyState === WebSocket.OPEN) {
        updatePresenceStatus("Live");
        scheduleRtcReconnect();
      }
    });

    channel.addEventListener("error", (event) => {
      console.warn("RTC data channel error", event);
    });

    channel.addEventListener("message", (event) => {
      const decoded = decodeRealtimeData(event.data);
      if (!decoded) return;
      try {
        const parsed = JSON.parse(decoded);
        handlePresencePayload(parsed);
      } catch (error) {
        console.error("RTC payload error", error);
      }
    });
  }

  async function handleRtcAnswer(description: RTCSessionDescriptionInit | null) {
    if (!description || !rtcPeer) return;
    try {
      await rtcPeer.setRemoteDescription(description);
      rtcNegotiationInFlight = false;
      await flushPendingServerCandidates();
    } catch (error) {
      console.error("Failed to apply RTC answer", error);
      teardownRtc();
      scheduleRtcReconnect();
    }
  }

  async function flushPendingServerCandidates() {
    if (!rtcPeer?.remoteDescription) return;
    const candidates = [...pendingServerCandidates];
    pendingServerCandidates = [];
    for (const candidate of candidates) {
      try {
        await rtcPeer.addIceCandidate(candidate);
      } catch (error) {
        console.error("Failed to add pending ICE candidate", error);
      }
    }
  }

  async function handleRtcCandidateFromServer(candidate: RTCIceCandidateInit | null) {
    if (!candidate) return;
    if (!rtcPeer || !rtcPeer.remoteDescription) {
      pendingServerCandidates.push(candidate);
      return;
    }
    try {
      await rtcPeer.addIceCandidate(candidate);
    } catch (error) {
      console.error("Failed to add ICE candidate", error);
    }
  }

  function handleRtcSignal(payload: unknown) {
    if (!payload || typeof payload !== "object") return false;
    const data = payload as Record<string, unknown>;
    if (data.type === "rtc:answer" && data.sdp) {
      Promise.resolve(handleRtcAnswer(data.sdp as RTCSessionDescriptionInit)).catch((error) => {
        console.error("RTC answer handling failed", error);
      });
      return true;
    }
    if (data.type === "rtc:candidate") {
      Promise.resolve(
        handleRtcCandidateFromServer(data.candidate as RTCIceCandidateInit | null)
      ).catch((error) => {
        console.error("ICE candidate handling failed", error);
      });
      return true;
    }
    if (data.type === "rtc:error") {
      if (typeof data.message === "string") {
        updatePresenceStatus(data.message as string);
      }
      teardownRtc();
      scheduleRtcReconnect();
      return true;
    }
    return false;
  }

  function decodeRealtimeData(data: unknown) {
    if (typeof data === "string") {
      return data;
    }
    if (data instanceof ArrayBuffer) {
      return dataDecoder.decode(data);
    }
    if (ArrayBuffer.isView(data)) {
      const view = data as ArrayBufferView;
      return dataDecoder.decode(
        view.buffer.slice(view.byteOffset, view.byteOffset + view.byteLength)
      );
    }
    return null;
  }

  function teardownRtc() {
    if (rtcChannel) {
      try {
        rtcChannel.close();
      } catch (error) {
        console.warn("Error closing RTC channel", error);
      }
      rtcChannel = null;
    }
    if (rtcPeer) {
      try {
        rtcPeer.close();
      } catch (error) {
        console.warn("Error closing RTC peer", error);
      }
      rtcPeer = null;
    }
    pendingServerCandidates = [];
    rtcNegotiationInFlight = false;
    if (rtcReconnectTimer !== null) {
      window.clearTimeout(rtcReconnectTimer);
      rtcReconnectTimer = null;
    }
  }

  function connectPresence() {
    if (!currentUserName) return;

    if (presenceSocket) {
      if (presenceSocket.readyState === WebSocket.OPEN) {
        presenceSocket.send(
          JSON.stringify({ type: "login", name: currentUserName })
        );
        sendRealtimeMessage({ type: "transform:request" });
        ensureRtcConnection();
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
      sendRealtimeMessage({ type: "transform:request" });
      ensureRtcConnection();
    });

    socket.addEventListener("message", (event) => {
      try {
        const payload = JSON.parse(event.data as string);
        if (handleRtcSignal(payload)) {
          return;
        }
        handlePresencePayload(payload);
      } catch (error) {
        console.error("Presence payload error", error);
      }
    });

    socket.addEventListener("close", () => {
      clearTimeout(connectTimeout);
      updatePresenceStatus("Disconnected, retrying...");
      teardownRtc();
      presenceSocket = null;
      schedulePresenceReconnect();
    });

    socket.addEventListener("error", () => {
      clearTimeout(connectTimeout);
      updatePresenceStatus("Unable to reach presence server");
      teardownRtc();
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
    });
  }
  if (arBtn) arBtn.onclick = () => startImmersive();
});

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
} from "@iwsdk/core";

function parseIceServers(raw: string): RTCIceServer[] {
  if (!raw) {
    return [...DEFAULT_CLIENT_ICE_SERVERS];
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) {
      return parsed as RTCIceServer[];
    }
    console.warn("VITE_PRESENCE_ICE must be a JSON array; using defaults.");
  } catch (error) {
    console.warn("Unable to parse VITE_PRESENCE_ICE. Using defaults instead.", error);
  }
  return [...DEFAULT_CLIENT_ICE_SERVERS];
}

const assets: AssetManifest = {
  pile: {
    url: "./gltf/test.glb",
    type: AssetType.GLTF,
    priority: "critical",
  },
};


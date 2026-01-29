import { Buffer } from "node:buffer";
import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import selfsigned from "selfsigned";
import wrtc from "wrtc";

const { RTCPeerConnection, RTCSessionDescription, RTCIceCandidate } = wrtc;

const PORT = Number(process.env.PRESENCE_PORT ?? process.env.PORT ?? 9001);
const MAX_NAME_LENGTH = Number(process.env.MAX_NAME_LENGTH ?? 32);
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS ?? 30000);
const SCALE_MIN = Number(process.env.TRANSFORM_SCALE_MIN ?? 0.02);
const SCALE_MAX = Number(process.env.TRANSFORM_SCALE_MAX ?? 5);
const POSITION_LIMIT = Number(process.env.TRANSFORM_POSITION_LIMIT ?? 50);
const DEFAULT_ICE_SERVERS = [
  { urls: ["stun:stun.l.google.com:19302", "stun:stun1.l.google.com:19302"] },
];
const ICE_SERVERS = resolveIceServers(process.env.PRESENCE_ICE_SERVERS);
const RTC_CHANNEL_LABEL = process.env.PRESENCE_RTC_CHANNEL ?? "presence";

const defaultTransform = Object.freeze({
  position: [0, 1, -2],
  rotation: [0, 0, 0, 1],
  scale: 0.1,
});

let sharedTransform = cloneTransform(defaultTransform);

const HOST = process.env.PRESENCE_HOST ?? process.env.HOST ?? "0.0.0.0";

function resolveIceServers(raw) {
  if (!raw) {
    return DEFAULT_ICE_SERVERS;
  }
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed) && parsed.length) {
      return parsed;
    }
    console.warn("PRESENCE_ICE_SERVERS must be a JSON array of ICE server configs. Falling back to defaults.");
  } catch (error) {
    console.warn("Unable to parse PRESENCE_ICE_SERVERS. Falling back to defaults.", error);
  }
  return DEFAULT_ICE_SERVERS;
}

function loadPemFromEnvOrFile(value) {
  if (!value) return null;
  if (value.includes("-----BEGIN")) return value;
  try {
    if (fs.existsSync(value)) return fs.readFileSync(value, "utf8");
  } catch (e) {
    // ignore and fallback
  }
  return null;
}

function createOrLoadCert(host) {
  const keyEnv = process.env.PRESENCE_SSL_KEY ?? null;
  const certEnv = process.env.PRESENCE_SSL_CERT ?? null;

  let key = loadPemFromEnvOrFile(keyEnv);
  let cert = loadPemFromEnvOrFile(certEnv);

  if (!key || !cert) {
    const commonName = host === "0.0.0.0" ? "localhost" : host;
    console.log("No valid TLS key/cert found. Generating self-signed certificate for development...");
    const pems = selfsigned.generate(
      [{ name: "commonName", value: commonName }],
      { days: 365, keySize: 2048 }
    );
    key = pems.private;
    cert = pems.cert;
  }

  return { key, cert };
}

const { key, cert } = createOrLoadCert(HOST);

const httpsServer = https.createServer({ key, cert }, (req, res) => {
  res.writeHead(200, { "content-type": "application/json" });
  res.end(
    JSON.stringify({
      status: "ok",
      message: "Presence server running",
      clients: clientsSnapshot().length,
      transform: sharedTransform,
    })
  );
});

const wss = new WebSocketServer({ server: httpsServer });

const clients = new Map();
let currentGrabber = null;

function sanitizeName(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_NAME_LENGTH);
}

function clientsSnapshot() {
  return Array.from(clients.values())
    .map((client) => client?.name)
    .filter((name) => typeof name === "string");
}

function cloneTransform(transform) {
  return {
    position: [...transform.position],
    rotation: [...transform.rotation],
    scale: transform.scale,
  };
}

function broadcastParticipants() {
  const payload = JSON.stringify({ type: "participants", users: clientsSnapshot(), grabber: currentGrabber });
  for (const client of clients.values()) {
    if (client?.socket?.readyState === WebSocket.OPEN) {
      client.socket.send(payload);
    }
  }
}

function broadcastTransform() {
  const payload = JSON.stringify({ type: "transform", transform: sharedTransform });
  for (const client of clients.values()) {
    sendRealtimePayload(client, payload);
  }
}

function sendTransformToClient(client) {
  sendRealtimePayload(client, { type: "transform", transform: sharedTransform });
}

function sendRealtimePayload(client, payload) {
  if (!client) return;
  const serialized = typeof payload === "string" ? payload : JSON.stringify(payload);
  let delivered = false;

  if (
    client.rtc?.channel &&
    client.rtc.channel.readyState === "open"
  ) {
    try {
      client.rtc.channel.send(serialized);
      delivered = true;
    } catch (error) {
      console.warn(`RTC send failed for client ${client.id}`, error);
    }
  }

  if (!delivered && client.socket?.readyState === WebSocket.OPEN) {
    try {
      client.socket.send(serialized);
    } catch (error) {
      console.warn(`WebSocket send failed for client ${client.id}`, error);
    }
  }
}

function sendError(client, message) {
  sendRealtimePayload(client, { type: "error", message });
}

function sendRtcError(client, message) {
  if (client?.socket?.readyState === WebSocket.OPEN) {
    client.socket.send(JSON.stringify({ type: "rtc:error", message }));
  }
}

function sanitizeVector(array) {
  if (!Array.isArray(array) || array.length !== 3) {
    return null;
  }
  const values = array.map((value) => Number(value));
  if (values.some((value) => !Number.isFinite(value))) {
    return null;
  }
  if (values.some((value) => Math.abs(value) > POSITION_LIMIT)) {
    return null;
  }
  return values;
}

function sanitizeQuaternion(array) {
  if (!Array.isArray(array) || array.length !== 4) {
    return null;
  }
  const values = array.map((value) => Number(value));
  if (values.some((value) => !Number.isFinite(value))) {
    return null;
  }
  const magnitude = Math.hypot(values[0], values[1], values[2], values[3]);
  if (magnitude === 0) {
    return null;
  }
  return values.map((value) => value / magnitude);
}

function sanitizeScale(value) {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) {
    return null;
  }
  if (numeric < SCALE_MIN || numeric > SCALE_MAX) {
    return null;
  }
  return numeric;
}

function sanitizeTransformPayload(payload) {
  const position = sanitizeVector(payload.position);
  const rotation = sanitizeQuaternion(payload.rotation);
  const scale = sanitizeScale(payload.scale);
  if (!position || !rotation || scale === null) {
    return null;
  }
  return {
    position,
    rotation,
    scale,
  };
}

function scheduleHeartbeat(socket) {
  const heartbeat = setInterval(() => {
    if (socket.readyState !== WebSocket.OPEN) {
      clearInterval(heartbeat);
      return;
    }
    socket.ping();
  }, HEARTBEAT_MS);

  socket.on("close", () => clearInterval(heartbeat));
}

function teardownRtc(client) {
  if (!client?.rtc) return;
  try {
    client.rtc.channel?.close();
  } catch (error) {
    console.warn(`Error closing RTC channel for client ${client.id}`, error);
  }
  try {
    client.rtc.pc?.close();
  } catch (error) {
    console.warn(`Error closing RTC peer for client ${client.id}`, error);
  }
  client.rtc = null;
}

function wireRtcChannel(client, channel) {
  if (!client.rtc) return;
  if (channel.label && channel.label !== RTC_CHANNEL_LABEL) {
    console.warn(`Unexpected RTC data channel label from client ${client.id}: ${channel.label}`);
    channel.close();
    return;
  }
  client.rtc.channel = channel;

  channel.onopen = () => {
    sendTransformToClient(client);
  };

  channel.onclose = () => {
    if (client.rtc) {
      client.rtc.channel = null;
    }
  };

  channel.onerror = (error) => {
    console.warn(`RTC data channel error for client ${client.id}`, error);
  };

  channel.onmessage = (event) => {
    const text = decodeRtcMessage(event.data);
    if (!text) {
      return;
    }
    try {
      const parsed = JSON.parse(text);
      Promise.resolve(handleIncomingPayload(client, parsed, "rtc")).catch((error) => {
        console.error(`Failed to process RTC payload for client ${client.id}`, error);
      });
    } catch (error) {
      sendError(client, "Invalid payload received.");
    }
  };
}

async function handleRtcOffer(client, description) {
  if (!description) {
    sendRtcError(client, "Missing RTC session description.");
    return;
  }
  if (!client.name) {
    sendRtcError(client, "Login is required before negotiating RTC.");
    return;
  }

  teardownRtc(client);

  const pc = new RTCPeerConnection({ iceServers: ICE_SERVERS });
  client.rtc = { pc, channel: null };

  pc.ondatachannel = (event) => wireRtcChannel(client, event.channel);
  pc.onconnectionstatechange = () => {
    if (!client.rtc) return;
    if (pc.connectionState === "failed" || pc.connectionState === "disconnected") {
      sendRtcError(client, "RTC connection issue detected, falling back to WebSocket.");
    }
    if (pc.connectionState === "failed" || pc.connectionState === "closed") {
      teardownRtc(client);
    }
  };
  pc.onicecandidate = (event) => {
    if (event.candidate && client.socket?.readyState === WebSocket.OPEN) {
      client.socket.send(
        JSON.stringify({ type: "rtc:candidate", candidate: event.candidate })
      );
    }
  };

  try {
    await pc.setRemoteDescription(new RTCSessionDescription(description));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    if (client.socket?.readyState === WebSocket.OPEN) {
      client.socket.send(
        JSON.stringify({ type: "rtc:answer", sdp: pc.localDescription })
      );
    }
  } catch (error) {
    console.error(`Failed to negotiate RTC for client ${client.id}`, error);
    sendRtcError(client, "Unable to complete RTC negotiation.");
    teardownRtc(client);
  }
}

async function handleRtcCandidate(client, candidateInit) {
  if (!client.rtc?.pc || !candidateInit) {
    return;
  }
  try {
    await client.rtc.pc.addIceCandidate(new RTCIceCandidate(candidateInit));
  } catch (error) {
    console.error(`Failed to apply ICE candidate for client ${client.id}`, error);
    sendRtcError(client, "Unable to process ICE candidate.");
  }
}

function decodeRtcMessage(data) {
  if (typeof data === "string") {
    return data;
  }
  if (Buffer.isBuffer(data)) {
    return data.toString("utf8");
  }
  if (data instanceof ArrayBuffer) {
    return Buffer.from(data).toString("utf8");
  }
  if (ArrayBuffer.isView(data)) {
    return Buffer.from(data.buffer, data.byteOffset, data.byteLength).toString("utf8");
  }
  return null;
}

async function handleIncomingPayload(client, parsed, transport) {
  if (!parsed || typeof parsed !== "object") {
    sendError(client, "Invalid payload received.");
    return;
  }

  switch (parsed.type) {
    case "login": {
      if (transport !== "ws") {
        sendError(client, "Login must use WebSocket transport.");
        return;
      }
      const cleanName = sanitizeName(parsed.name);
      if (!cleanName) {
        sendError(client, "A valid name is required.");
        return;
      }
      client.name = cleanName;
      broadcastParticipants();
      sendTransformToClient(client);
      console.log(`User logged in: ${cleanName}`);
      return;
    }
    case "transform:update": {
      if (!client.name) {
        sendError(client, "Login is required before updating transform.");
        return;
      }
      const nextTransform = sanitizeTransformPayload(parsed);
      if (!nextTransform) {
        sendError(client, "Invalid transform payload.");
        return;
      }
      sharedTransform = cloneTransform(nextTransform);
      broadcastTransform();
      return;
    }
    case "transform:request": {
      sendTransformToClient(client);
      return;
    }
    case "grab:start": {
      if (!client.name) {
        sendError(client, "Login is required before grabbing.");
        return;
      }
      if (currentGrabber && currentGrabber !== client.name) {
        sendError(client, "Another user is already grabbing the model.");
        console.log(`Grab attempt denied for ${client.name}, already grabbing: ${currentGrabber}`);
        return;
      }
      currentGrabber = client.name;
      broadcastParticipants();
      console.log(`User started grabbing: ${client.name}`);
      return;
    }
    case "grab:stop": {
      if (currentGrabber === client.name) {
        currentGrabber = null;
        broadcastParticipants();
        console.log(`User stopped grabbing: ${client.name}`);
      }
      return;
    }
    case "rtc:offer": {
      if (transport !== "ws") {
        return;
      }
      await handleRtcOffer(client, parsed.sdp);
      return;
    }
    case "rtc:candidate": {
      await handleRtcCandidate(client, parsed.candidate);
      return;
    }
    default: {
      sendError(client, "Unsupported message type.");
    }
  }
}

wss.on("connection", (socket) => {
  const clientId = randomUUID();
  const clientState = {
    id: clientId,
    socket,
    name: null,
    rtc: null,
  };

  clients.set(clientId, clientState);
  scheduleHeartbeat(socket);

  socket.on("message", (raw) => {
    let parsed;
    try {
      parsed = JSON.parse(raw.toString());
    } catch (error) {
      sendError(clientState, "Invalid payload received.");
      return;
    }
    Promise.resolve(handleIncomingPayload(clientState, parsed, "ws")).catch((error) => {
      console.error(`Failed to process payload for client ${clientId}`, error);
      sendError(clientState, "Server error while handling payload.");
    });
  });

  socket.on("close", () => {
    teardownRtc(clientState);
    clients.delete(clientId);
    if (clientState.name) {
      if (currentGrabber === clientState.name) {
        currentGrabber = null;
      }
      console.log(`User disconnected: ${clientState.name}`);
    }
    broadcastParticipants();
  });
});

httpsServer.listen(PORT, HOST, () => {
  const boundHost = HOST === "0.0.0.0" ? "0.0.0.0 (all interfaces)" : HOST;
  console.log(`Presence server listening on https://${boundHost}:${PORT}`);

  if (HOST === "0.0.0.0") {
    const ifaces = os.networkInterfaces();
    for (const name of Object.keys(ifaces)) {
      for (const iface of ifaces[name]) {
        if (iface.family === "IPv4" && !iface.internal) {
          console.log(` - accessible at https://${iface.address}:${PORT}`);
        }
      }
    }
  } else {
    console.log(` - wss URL: wss://${HOST}:${PORT}`);
  }
});

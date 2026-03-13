import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import https from "node:https";
import fs from "node:fs";
import os from "node:os";
import selfsigned from "selfsigned";

const PORT = Number(process.env.PRESENCE_PORT ?? process.env.PORT ?? 9001);
const MAX_NAME_LENGTH = Number(process.env.MAX_NAME_LENGTH ?? 32);
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_MS ?? 30000);
const SCALE_MIN = Number(process.env.TRANSFORM_SCALE_MIN ?? 0.02);
const SCALE_MAX = Number(process.env.TRANSFORM_SCALE_MAX ?? 5);
const POSITION_LIMIT = Number(process.env.TRANSFORM_POSITION_LIMIT ?? 50);

const defaultTransform = Object.freeze({
  position: [0, 1, -2],
  rotation: [0, 0, 0, 1],
  scale: 0.1,
});

let sharedTransform = cloneTransform(defaultTransform);

const HOST = process.env.PRESENCE_HOST ?? process.env.HOST ?? "0.0.0.0";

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
let sharedAnchor = null;
let hostClientId = null;
const sockets = new Map();

function sanitizeName(raw) {
  if (!raw) return null;
  const trimmed = String(raw).trim().replace(/\s+/g, " ");
  if (!trimmed) return null;
  return trimmed.slice(0, MAX_NAME_LENGTH);
}

function clientsSnapshot() {
  return Array.from(clients.values());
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
  for (const socket of wss.clients) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    }
  }
}

function broadcastTransform() {
  const payload = JSON.stringify({ type: "transform", transform: sharedTransform });
  for (const socket of wss.clients) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    }
  }
}

function sendTransform(socket) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "transform", transform: sharedTransform }));
  }
}

function sendAnchorInfo(socket, clientName = "unknown") {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(JSON.stringify({ type: "anchor", anchor: sharedAnchor }));
    if (sharedAnchor) {
      console.log(`  → sent anchor to ${clientName}: ${sharedAnchor.uuid} (from ${sharedAnchor.hostName})`);
    }
  }
}

function broadcastAnchorInfo() {
  const payload = JSON.stringify({ type: "anchor", anchor: sharedAnchor });
  let count = 0;
  for (const s of wss.clients) {
    if (s.readyState === WebSocket.OPEN) {
      s.send(payload);
      count++;
    }
  }
  if (sharedAnchor) {
    console.log(`Broadcast anchor to ${count} client(s): ${sharedAnchor.uuid}`);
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

wss.on("connection", (socket) => {
  const clientId = randomUUID();
  let assignedName = null;

  sockets.set(clientId, socket);
  scheduleHeartbeat(socket);

  socket.on("message", (raw) => {
    try {
      const parsed = JSON.parse(raw.toString());
      if (parsed?.type === "login") {
        const cleanName = sanitizeName(parsed.name);
        if (!cleanName) {
          socket.send(
            JSON.stringify({ type: "error", message: "A valid name is required." })
          );
          return;
        }
        assignedName = cleanName;
        clients.set(clientId, cleanName);
        broadcastParticipants();
        sendTransform(socket);
        if (hostClientId === null) {
          hostClientId = clientId;
          console.log(`User logged in: ${cleanName} [HOST]`);
        } else {
          console.log(`User logged in: ${cleanName} [guest]`);
        }
        const isHost = hostClientId === clientId;
        socket.send(JSON.stringify({ type: "role", role: isHost ? "host" : "guest" }));
        console.log(`  → sent role: ${isHost ? "host" : "guest"}`);
        sendAnchorInfo(socket, cleanName);
        return;
      }
      if (parsed?.type === "transform:update") {
        if (!assignedName) {
          socket.send(
            JSON.stringify({
              type: "error",
              message: "Login is required before updating transform.",
            })
          );
          return;
        }
        const nextTransform = sanitizeTransformPayload(parsed);
        if (!nextTransform) {
          socket.send(
            JSON.stringify({
              type: "error",
              message: "Invalid transform payload.",
            })
          );
          return;
        }
        sharedTransform = cloneTransform(nextTransform);
        broadcastTransform();
        return;
      }
      if (parsed?.type === "transform:request") {
        sendTransform(socket);
        return;
      }
      if (parsed?.type === "grab:start") {
        if (!assignedName) {
          socket.send(
            JSON.stringify({
              type: "error",
              message: "Login is required before grabbing.",
            })
          );
          return;
        }
        if (currentGrabber && currentGrabber !== assignedName) {
          console.log(`  ✗ grab:start rejected — ${assignedName}, model already grabbed by ${currentGrabber}`);
          socket.send(
            JSON.stringify({
              type: "error",
              message: "Another user is already grabbing the model.",
            })
          );
          return;
        }
        currentGrabber = assignedName;
        console.log(`Model grab: ${assignedName}`);
        broadcastParticipants();
        return;
      }
      if (parsed?.type === "grab:stop") {
        if (currentGrabber === assignedName) {
          console.log(`Model released: ${assignedName}`);
          currentGrabber = null;
          broadcastParticipants();
        }
        return;
      }
      if (parsed?.type === "anchor:set") {
        console.log(`\n[anchor:set] received from ${assignedName}`);
        if (hostClientId !== clientId) {
          console.log(`  ✗ REJECTED — ${assignedName} is not the host (host is ${clients.get(hostClientId)})`);
          socket.send(JSON.stringify({ type: "error", message: "Only the host can set the anchor." }));
          return;
        }
        const uuid = typeof parsed.uuid === "string" ? parsed.uuid.trim() : null;
        if (!uuid || uuid.length < 8 || uuid.length > 64) {
          console.log(`  ✗ REJECTED — invalid UUID: "${uuid}"`);
          socket.send(JSON.stringify({ type: "error", message: "Invalid anchor UUID." }));
          return;
        }
        sharedAnchor = { uuid, hostName: assignedName };
        console.log(`  ✓ ANCHOR PLACED by ${assignedName}`);
        console.log(`    UUID: ${uuid}`);
        broadcastAnchorInfo();
        return;
      }
      if (parsed?.type === "anchor:reset") {
        if (hostClientId !== clientId) {
          console.log(`  ✗ anchor:reset rejected — ${assignedName} is not the host`);
          return;
        }
        console.log(`Anchor reset by ${assignedName}`);
        sharedAnchor = null;
        broadcastAnchorInfo();
        return;
      }
    } catch (error) {
      socket.send(
        JSON.stringify({
          type: "error",
          message: "Invalid payload received.",
        })
      );
    }
  });

  socket.on("close", () => {
    sockets.delete(clientId);
    if (assignedName) {
      clients.delete(clientId);
      const wasHost = hostClientId === clientId;
      if (currentGrabber === assignedName) {
        currentGrabber = null;
        console.log(`  • released grab (was grabbed by ${assignedName})`);
      }
      if (wasHost) {
        hostClientId = null;
        sharedAnchor = null;
        const remaining = [...sockets.keys()].filter(id => id !== clientId);
        if (remaining.length > 0) {
          hostClientId = remaining[0];
          const newHostName = clients.get(hostClientId);
          console.log(`User disconnected: ${assignedName} [was HOST]`);
          console.log(`  → promoted to host: ${newHostName}`);
          sockets.get(hostClientId)?.send(JSON.stringify({ type: "role", role: "host" }));
          broadcastAnchorInfo();
        } else {
          console.log(`User disconnected: ${assignedName} [was HOST, now empty]`);
        }
      } else {
        console.log(`User disconnected: ${assignedName}`);
      }
      broadcastParticipants();
    }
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

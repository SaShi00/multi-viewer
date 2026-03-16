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
let currentQrCode = null;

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
      qrCode: currentQrCode,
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
  const payload = JSON.stringify({
    type: "transform",
    transform: sharedTransform,
    qrCode: currentQrCode,
  });
  for (const socket of wss.clients) {
    if (socket.readyState === WebSocket.OPEN) {
      socket.send(payload);
    }
  }
}

function sendTransform(socket) {
  if (socket.readyState === WebSocket.OPEN) {
    socket.send(
      JSON.stringify({
        type: "transform",
        transform: sharedTransform,
        qrCode: currentQrCode,
      })
    );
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
        console.log(`User logged in: ${cleanName}`);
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
          socket.send(
            JSON.stringify({
              type: "error",
              message: "Another user is already grabbing the model.",
            })
          );
          console.log(`Grab attempt denied for ${assignedName}, already grabbing: ${currentGrabber}`);
          return;
        }
        currentGrabber = assignedName;
        broadcastParticipants();
        console.log(`User started grabbing: ${assignedName}`);
        return;
      }
      if (parsed?.type === "grab:stop") {
        if (currentGrabber === assignedName) {
          currentGrabber = null;
          broadcastParticipants();
          console.log(`User stopped grabbing: ${assignedName}`);
        }
        return;
      }
      if (parsed?.type === "qr:scanned") {
        if (!assignedName) {
          socket.send(
            JSON.stringify({
              type: "error",
              message: "Login is required before reporting QR scans.",
            })
          );
          return;
        }
        const rawCode = typeof parsed.code === "string" ? parsed.code : "";
        const code = rawCode.slice(0, 256);
        if (code) {
          console.log(`${assignedName} scanned QR code: ${code}`);
        } else {
          console.log(`${assignedName} scanned QR code`);
        }
        const trimmed = code.trim();
        const nextCode = trimmed ? trimmed : null;
        const changed = currentQrCode !== nextCode;
        currentQrCode = nextCode;
        if (changed) {
          broadcastTransform();
        }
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
    if (assignedName) {
      clients.delete(clientId);
      if (currentGrabber === assignedName) {
        currentGrabber = null;
      }
      broadcastParticipants();
      console.log(`User disconnected: ${assignedName}`);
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

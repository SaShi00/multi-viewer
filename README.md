# multi-viewer

Multi-user WebXR AR demo built with IWSDK + Vite.

Users join with a name, enter AR mode, and see the same GLTF model transform (position, rotation, scale) synced in real time through a presence server.

## Features

- AR session entry from a simple intro screen.
- Presence panel showing connected users.
- Shared model transform broadcast over WebSocket.
- Single active grabber lock to prevent conflicting edits.
- HTTPS development servers for headset/browser compatibility.

## Tech Stack

- Vite + TypeScript
- `@iwsdk/core` for XR world/entities/interactions
- `three` (via `super-three` alias)
- `ws` + Node HTTPS presence server

## Requirements

- Node.js `>=20.19.0`
- npm
- A browser/headset with WebXR AR support (for immersive testing)

## Quick Start

```bash
npm install
npm run dev
```

`npm run dev` starts both:

- Vite app server on `https://0.0.0.0:8081`
- Presence server on `https://0.0.0.0:9001`

Open the Vite URL in your local browser or headset browser.

## Scripts

- `npm run dev` - runs Vite + presence server concurrently
- `npm run server` - runs presence server only
- `npm run build` - production build
- `npm run preview` - preview build output

## Environment Variables

### Client

- `VITE_PRESENCE_WS` - full WebSocket URL for presence (`ws://` or `wss://`)
	- default: derived as `ws(s)://<host>:<page-port>/presence`

### Presence Server

- `PRESENCE_PORT` (default `9001`)
- `PRESENCE_HOST` (default `0.0.0.0`)
- `MAX_NAME_LENGTH` (default `32`)
- `HEARTBEAT_MS` (default `30000`)
- `TRANSFORM_POSITION_LIMIT` (default `50`)
- `TRANSFORM_SCALE_MIN` (default `0.02`)
- `TRANSFORM_SCALE_MAX` (default `5`)
- `PRESENCE_SSL_KEY` - PEM content or file path
- `PRESENCE_SSL_CERT` - PEM content or file path

If TLS env vars are not provided, the server auto-generates a self-signed cert for development.

## How Sync Works

1. Client logs in with `login` message.
2. Server broadcasts participant list updates.
3. Client requests current transform via `transform:request`.
4. Grab/move actions emit `transform:update` (throttled on client).
5. Server validates and rebroadcasts canonical transform to all clients.

The model starts with:

- Position: `[0, 1, -2]`
- Rotation: `[0, 0, 0, 1]`
- Scale: `0.1`

## Project Structure

```text
index.html
src/index.ts
server/index.mjs
public/gltf/test.glb
vite.config.ts
```

## Remote Headset Testing (ADB)

If your headset is connected over USB and cannot directly access your dev host:

```bash
adb devices
adb reverse tcp:8081 tcp:8081
adb reverse tcp:9001 tcp:9001
```

Then open `https://localhost:8081` in the headset browser.

To clear mappings:

```bash
adb reverse --remove-all
```

## Troubleshooting

- Certificate warning in browser/headset:
	- Accept the local cert for dev, or provide your own cert/key via `PRESENCE_SSL_CERT` and `PRESENCE_SSL_KEY`.
- Presence stuck on "Connecting...":
	- Check `npm run server` logs and verify `wss://<host>:9001` is reachable.
- Model not syncing:
	- Confirm all users are connected to the same presence server and that transform values are within configured limits.
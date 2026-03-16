# QR Code-Based Co-Location Plan

## Context
Currently, when multiple users join an AR session from different physical locations, the 3D model appears at different real-world positions (each user's model is placed relative to their own AR origin). There is no co-location — users cannot see the model at the same physical spot. This plan adds QR code scanning so that all users who scan the same physical QR code get the model placed at the QR code's real-world position.

## Approach

Use the SDK's `CameraSource` + `jsQR` library to detect a QR code from camera frames, then use WebXR hit-test to get the 3D world position of the surface the user is looking at (the QR code's surface). Place the model there.

## UX Flow
1. User enters AR session (existing flow — enter name, click AR)
2. A **"Scan QR"** button appears in the presence panel
3. User taps "Scan QR", points headset at physical QR code
4. Scanning overlay shows status ("Scanning... look at QR code")
5. When QR detected + hit-test surface found → model snaps to that position
6. Scan mode deactivates, camera stops
7. New position is broadcast to all users via existing WebSocket `transform:update`
8. Model remains grabbable/moveable after placement

## Implementation Steps

### 1. Install jsQR
```
npm install jsqr
```
- Pure JS QR detection library (~50KB), works with raw ImageData from canvas

### 2. Add UI elements — `index.html`
- Add "Scan QR" button inside `#presence-panel`, after `#presence-status`
- Add a `#qr-status` text element for scan feedback
- Both hidden by default (`display:none`), button shown when XR session starts

### 3. Client changes — `src/index.ts`

**3a. New imports:**
```typescript
import jsQR from "jsqr";
import { CameraSource, CameraUtils, CameraSystem, CameraFacing } from "@iwsdk/core";
```

**3b. State variables** (inside DOMContentLoaded closure):
```typescript
let qrScanActive = false;
let cameraEntity: any = null;
let hitTestSource: XRHitTestSource | null = null;
const QR_SCAN_INTERVAL_MS = 300;
let lastQrScanTime = 0;
```

**3c. Add `cameraAccess: true`** to the XR features config object.

**3d. Register CameraSystem** (after `World.create` resolves):
```typescript
world.registerSystem(CameraSystem);
```

**3e. Set up WebXR hit-test source:**
- Access XR manager via `(world as any).renderer.xr`
- On `sessionstart` event: request `viewer` reference space, then `requestHitTestSource`
- Store in `hitTestSource` for use in scan system
- Also show the scan button when session starts

**3f. QRScanSystem** (custom ECS system via `createSystem({})`):
- Runs each frame, but only processes when `qrScanActive === true`
- Throttled to scan every 300ms (performance)
- Captures frame via `CameraUtils.captureFrame(cameraEntity)` → returns `HTMLCanvasElement | null`
- Downscales to 320×240 canvas before passing to `jsQR` (performance)
- On QR detection: gets hit-test results from current XR frame via `(this as any).xrFrame`
- Gets reference space via `(this as any).xrManager.getReferenceSpace()`
- Places model at hit-test pose position/rotation via `syncTransformFromServer()` + force `maybeBroadcastTransform()`
- Deactivates scan mode, destroys camera entity via `cameraEntity.destroy?.()`
- Shows success status text for 3 seconds, then hides

**3g. Scan button handler:**
- Creates a tiny invisible mesh with `CameraSource` component (`facing: CameraFacing.Back`)
- Sets `qrScanActive = true`
- Hides button, shows status text "Scanning... look at QR code"

### 4. Server changes — `server/index.mjs`
- **None required** — existing `transform:update` broadcast handles the new position

## Key Risk: Camera Access on Meta Quest

The `CameraSource` component uses `navigator.mediaDevices.getUserMedia()`. On Meta Quest in an immersive AR session, this may not return the passthrough camera feed. Quest 3 requires the `camera-access` WebXR feature flag.

**Mitigation:**
- Added `cameraAccess: true` to the XR features config
- **Fallback plan**: If camera access doesn't work in WebXR, switch to a two-step approach: scan QR before entering AR (in a normal 2D camera view), then enter AR and use hit-test to manually place the model

## Files Modified
| File | Changes |
|------|---------|
| `package.json` | Added `jsqr` dependency |
| `index.html` | Added `#scan-qr-btn` button + `#qr-status` element inside `#presence-panel` |
| `src/index.ts` | Import jsQR + camera APIs, add QR scan state vars, `cameraAccess` XR feature, CameraSystem registration, hit-test setup, QRScanSystem, scan button handler |

## Verification
1. Generate/print a QR code (any content)
2. Start the app, enter AR on Quest
3. Tap "Scan QR", point at the physical QR code
4. Model should snap to the QR code's surface position
5. Second user scans same QR → model appears at same physical location
6. After placement, grab/move model → transform syncs normally via WebSocket

## To connect VR headset
1. connect between the heatset and the laptop via usd.
2. open terminal
3. adb devices # show what andloid devices are connected in your laptop
4. adb reverse tcp:8081 tcp:8081 # bridge between your laptop's localhost:5173 to the vr headset (you need to visit same localhost name on any browser in the headset)
5. adb reverse --remove-all # disconnect
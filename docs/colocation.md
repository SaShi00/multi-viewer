# Co-location Guide

Co-location aligns multiple users' AR coordinate systems so the shared 3D model appears at the same physical location for everyone. It uses WebXR Persistent Anchors on Meta Quest.

---

## How it works

1. The first user to log in becomes the **host**.
2. The host places a spatial anchor on the floor by pointing their controller and squeezing the trigger.
3. The anchor's UUID is broadcast to all connected **guests**.
4. Each guest's headset restores the same physical anchor, aligning all coordinate systems.
5. From that point on, the existing transform sync places the model at the same real-world spot for everyone.

---

## Step-by-step

### 1. Start the server

```bash
node server/index.mjs
```

### 2. Both users open the app and log in

Open the app on two Meta Quest headsets. Enter a name and tap **Enter AR**.

The first user to log in is automatically assigned the **host** role. All subsequent users are **guests**.

### 3. Host places the anchor

- Enter AR mode.
- Point your controller at a flat floor surface. A **cyan ring reticle** appears where the anchor will be placed.
- Squeeze the **trigger** (select gesture) to confirm placement.
- The reticle disappears once the anchor is set. The anchor UUID is sent to the server and forwarded to all guests.

> The reticle is only visible to the host and only before an anchor has been placed.

### 4. Guests restore the anchor

Guest headsets automatically receive the anchor UUID and call `restorePersistentAnchor`. No manual action is needed. Once restored, coordinate systems are aligned.

### 5. Use the app normally

Move, rotate, or scale the shared model. All users see it at the same physical location.

---

## Host disconnect and re-anchoring

If the host disconnects:

- The next connected user is promoted to host and receives a new `role: "host"` message.
- The shared anchor is cleared. The new host must place a new anchor.
- Guests will need to restore the new anchor, which happens automatically when the new host places one.

---

## Requirements

| Requirement | Detail |
|---|---|
| Device | Meta Quest 2 / 3 / Pro |
| Browser | Meta Quest Browser (WebXR required) |
| WebXR features | `anchors`, `hit-test`, `plane-detection` |
| Network | All headsets on the same local network (or reachable server) |

---

## Troubleshooting

**Reticle not appearing**
- Make sure you are in AR mode and pointing at a detected floor surface.
- Plane detection must find a surface before hit-test results are available. Move the controller slowly across the floor to help detection.

**Anchor placement failed**
- Check the browser console for `[anchor] placement failed`.
- Persistent anchors require the `anchors` feature flag, which is requested automatically in the XR session config.

**Anchor restore failed**
- Check the browser console for `[anchor] restore failed` on the guest headset.
- The persistent anchor UUID must have been created in a prior session on the same physical space. If the environment has changed significantly, placement may fail.

**Guest sees model in a different location**
- Co-location has not completed yet. Wait for the host to place the anchor and confirm the guest's headset has restored it (no errors in console).
- Both headsets must be in the same physical room for the persistent anchor to resolve correctly.

**Role not assigned**
- The `role` message is sent on login. If the presence server was restarted between sessions, reconnect by refreshing the page.

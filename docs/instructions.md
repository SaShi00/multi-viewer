# Multi-Viewer App — Instructions

## What this app does

Multiple users wearing Meta Quest headsets can see and manipulate a shared 3D model together in AR. Everyone sees the model at the same physical location in the real world. One person sets a spatial anchor to align all headsets, then anyone can grab and move the model.

---

## Requirements

- Meta Quest 2, 3, or Pro
- Meta Quest Browser
- All headsets on the same Wi-Fi network
- The presence server running and reachable

---

## Workflow overview

```
Start server → User A logs in (becomes host) → User B logs in (becomes guest)
    → Host enters AR → Host places anchor on the floor
    → Guest enters AR → Guest's headset aligns automatically
    → Both users see the model at the same real-world location
    → Either user can grab and move the model
```

---

## Step 1 — Start the server

On the host machine, run:

```bash
node server/index.mjs
```

The terminal will print:
```
Presence server listening on https://0.0.0.0:9001
 - accessible at https://192.168.1.100:9001
```

Note the IP address (e.g., `192.168.1.100:9001`). All headsets need to reach this address.

The server terminal will log events like:
```
User logged in: Alice
Anchor set by Alice: 123e4567-e89b-12d3-a456-426614174000
User logged in: Bob
```

(Client-side logs like `[presence] assigned role: host` appear in the **headset browser console**, not here.)

---

## Step 2 — Open the app on both headsets

Open Meta Quest Browser and navigate to the app URL.

Enter your name in the text field and tap **Enter AR**.

> **Important:** The first person to log in becomes the **host**. All others are **guests**. You can confirm your role by checking the **headset browser console** (F12 in Meta Quest Browser):
> ```
> [presence] assigned role: host
> ```
> or
> ```
> [presence] assigned role: guest
> ```
> (These logs appear on the **client headset**, not on the server terminal.)

---

## Step 3 — Host places the anchor

The anchor aligns everyone's coordinate system to the same physical point on the floor. This step must happen before the model appears in the same spot for all users.

### How to place the anchor

1. **Enter AR mode.** The app switches to passthrough.
2. **Look down at the floor.** A **cyan ring** (the reticle) appears on the floor surface beneath your gaze. This shows where the anchor will be placed.
3. **Move your gaze** to choose the exact floor position you want. The ring follows where you look.
4. **Press the A button** on your right controller to confirm the placement.
5. The ring disappears. The anchor is created and its ID is sent to all connected guests.

Console logs confirming success:
```
[anchor] A button pressed — will place anchor at current reticle position
[anchor] placement triggered
[anchor] creating anchor at selected position...
[anchor] anchor placed successfully — UUID: xxxxxxxx-xxxx-xxxx-xxxx-xxxxxxxxxxxx
```

### Tips for good anchor placement

- Place the anchor on a **flat, textured floor surface**. Plain white or reflective floors may not be detected.
- Pick a spot that is **visible from multiple angles** — both users will need to physically be near this point.
- Avoid placing near the edge of a room or on a mat that may be moved.

### A Button placement

- **Hold your right controller** steady while looking at the floor where you want the anchor.
- **Press and release the A button** to place the anchor at that location.

---

## Step 4 — Guests align automatically

After the host places the anchor, guests receive the anchor UUID automatically. The headset restores the persistent anchor in the background — no action needed.

Console log on the guest headset:
```
[anchor] received anchor from host (Alice) — UUID: xxxxxxxx-...
[anchor] restoring persistent anchor: xxxxxxxx-...
[anchor] anchor restored — coordinate systems are now aligned
```

Once restored, the shared model appears at the same real-world location for everyone.

---

## Step 5 — Use the app

Both users now see the 3D model at the same physical spot.

- **Grab the model** — point at it and squeeze the trigger. The model follows your hand.
- **Move / rotate / scale** — use both hands or controllers to manipulate the model.
- **Release** — release the trigger to let go. The new position is broadcast to all users instantly.

> **Note:** The A button is reserved for anchor placement. Use the trigger to grab the model.

Only one user can grab the model at a time. If another user is already grabbing it, your grab attempt will be denied.

---

## If something goes wrong

### Reticle does not appear
- Look directly down at the floor — the ring follows your gaze (where you look, not where you point).
- Move your head slowly across the floor area to help plane detection find a surface.
- Make sure `[anchor] hit-test source ready` appears in the console. If not, the session may not have the `hit-test` feature enabled.

### A button press is ignored
Check the console. You will see one of these lines every time you press the A button:

| Log | Meaning |
|---|---|
| `placement triggered` | Placement is in progress — wait for the UUID log |
| `A button ignored — no floor surface detected yet` | Look at the floor first until the ring appears |
| `placingAnchor:true` | Anchor placement is already in progress |
| `anchorRestored:true` | Anchor already placed, nothing to do |

### Guest headset does not align
- Both headsets must have visited the same physical space. Meta Quest persistent anchors only resolve when the headset recognises the environment.
- Make sure the guest's headset is in the same room as where the host placed the anchor.
- Check the guest console for `[anchor] restore failed` — if present, the anchor could not be matched to the current environment.

### Host disconnects mid-session
- The next connected user is automatically promoted to host.
- The shared anchor is cleared. The new host must place a new anchor.
- Guests will realign automatically once the new anchor is placed.

### Model appears in the wrong place for one user
- Co-location has not completed. Check the guest console for `anchor restored`.
- If restore failed, the host should reset and place a new anchor (refresh the page).

---

## Console log reference

| Log | Who | Meaning |
|---|---|---|
| `[presence] assigned role: host` | Host | You are the first user logged in |
| `[presence] assigned role: guest` | Guest | Another user logged in before you |
| `[anchor] hit-test source ready` | Host | Floor detection is active |
| `[anchor] trigger accepted` | Host | Anchor placement started |
| `[anchor] anchor placed successfully — UUID: …` | Host | Anchor created and broadcast |
| `[anchor] received anchor from host (Name)` | Guest | Anchor UUID received |
| `[anchor] anchor restored` | Guest | Coordinate systems aligned |
| `[anchor] restore failed` | Guest | Environment not recognised |
| `[anchor] anchor was reset by the server` | All | Host disconnected, new anchor needed |

---

## Where to find logs

### Client logs (headset browser console)

Press **F12** in Meta Quest Browser to open the developer console. All `[presence]` and `[anchor]` logs appear here.

Example:
```
[presence] assigned role: host
[anchor] hit-test source ready
[anchor] A button pressed — will place anchor at current reticle position
[anchor] placement triggered
[anchor] creating anchor at selected position...
[anchor] anchor placed successfully — UUID: 123e4567-e89b-12d3-a456-426614174000
```

### Server logs (terminal)

The server terminal shows when users connect/disconnect and when anchors are placed:

```
User logged in: Alice
Anchor set by Alice: 123e4567-e89b-12d3-a456-426614174000
User logged in: Bob
User stopped grabbing: Alice
User disconnected: Alice
```

If something is wrong with the server or presence protocol, check the server terminal first.

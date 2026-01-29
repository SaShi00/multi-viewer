# IWSDK Starter Template

This folder is a source template used by `scripts/generate-starters.cjs` to produce 8 runnable variants:

- `starter-<vr|ar>-<manual|metaspatial>-<ts|js>`

Do not run this template directly. The generator will:

- Copy a variant-specific `src/index.ts` (see `src/index-*.ts`).
- Install the matching Vite config from `configs/`.
- Keep only the required metaspatial folder (renamed to `metaspatial`).
- Prune unused assets and dev dependencies.

UI is defined in `ui/welcome.uikitml`; the Vite UIKitML plugin compiles it to `public/ui/welcome.json` during build in generated variants.

## Presence server

To keep track of everyone currently logged into the AR scene, run the lightweight WebSocket server that lives in `server/index.mjs` alongside the Vite dev server.

1. Install dependencies (once): `npm install`
2. Start the presence server: `npm run server` (defaults to port 9001, override with `PRESENCE_PORT`)
3. In a second terminal launch the client: `npm run dev`
4. If the presence service sits elsewhere, point the client to it with `VITE_PRESENCE_WS=ws://your-host:port npm run dev`

The server logs user logins, grab starts/stops, and disconnections to the console for monitoring.

### Shared model transform

The same backend also stores the canonical transform (position, quaternion rotation, uniform scale) for the GLTF pile so every headset renders it in the exact spot and size. Any user grabbing the pile in AR will push updates via `transform:update`, and every client applies broadcasts instantly.

- Defaults: position `[0, 1, -2]`, rotation quaternion `[0, 0, 0, 1]`, scale `0.1`
- Hard limits can be tuned with env vars: `TRANSFORM_POSITION_LIMIT` (meters, default 50), `TRANSFORM_SCALE_MIN` (default 0.02), `TRANSFORM_SCALE_MAX` (default 5)
- Inspect current state via `curl http://localhost:9001` which now returns the latest transform payload
- Only one user can grab the model at a time; the grabber's name shows "(grabbing)" in the presence panel


# Android Debug Bridge
This can communicate between laptop and vr headset for debug
## Install adb tool
1. Download "Download SDK Platform-Tools for Windows" from https://developer.android.com/tools/releases/platform-tools#downloads
2. Move "platform-tools" folder location in where you want to storage.
3. Copy this folder path
4. Open setting app and open "Edit environment variables for your account"
5. Navigate: User variables for YOURNAME -> Path -> Edit... -> New. Then, paste the path from the step 3.

## To use
1. connect between the heatset and the laptop via usd.
2. open terminal
3. `adb devices` # show what andloid devices are connected in your laptop
4. `adb reverse tcp:8081 tcp:8081` # bridge between your laptop's localhost:5173 to the vr headset (you need to visit same localhost name on any browser in the headset)
5. `adb reverse --remove-all` # disconnect

 adb reverse tcp:8082 tcp:8082

 scp file pi@adress:/home/.../
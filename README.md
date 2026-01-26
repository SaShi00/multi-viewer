# IWSDK Starter Template

This folder is a source template used by `scripts/generate-starters.cjs` to produce 8 runnable variants:

- `starter-<vr|ar>-<manual|metaspatial>-<ts|js>`

Do not run this template directly. The generator will:

- Copy a variant-specific `src/index.ts` (see `src/index-*.ts`).
- Install the matching Vite config from `configs/`.
- Keep only the required metaspatial folder (renamed to `metaspatial`).
- Prune unused assets and dev dependencies.

UI is defined in `ui/welcome.uikitml`; the Vite UIKitML plugin compiles it to `public/ui/welcome.json` during build in generated variants.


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
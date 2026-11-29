# Ideas for later

Nice-to-haves that are not planned into a milestone yet, roughly most useful first. Move an item to `status.md` when work starts.

## Viewing
- **Prop "func" slider:** drive a prop's `func` value (steering, spotlight pan/tilt, needles) to preview its motion range.
- **Lights on:** show glowMap/emissive "on" materials and lightbar flash patterns (siren controller sequences) as an animation.
- **Paint channels 2–3** and a palette from the vehicle's `info.json` paint presets.
- **Material layers 3–4** (only stages 0–1 are composited now).
- **Generated wheel geometry:** build `pressureWheels` nodes/beams so tyres show in the node/beam view.
- **Triangles / collision surfaces** (`triangles`, `quads`) as a toggle.
- **Measure tool:** distance between two clicked nodes; show node names/IDs on hover.
- **Compare view:** two configs side by side, or a diff of nodes/parts between two `.pc` files.
- **Screenshot / turntable export** to PNG for mod pages.

## Editing
- **Part swapping in the tree:** pick another part for a slot and re-render; "Save as .pc" writes the result.
- **Variables panel:** sliders for `.pc` vars (ride height, camber) with live re-render.
- **Problems Quick Fixes:** e.g. create a missing slot part stub, fix a misspelled mesh name to the nearest match.
- **Jump from mesh to material:** click a mesh → open its `materials.json` entry and the texture files.

## Look and feel
- **Nicer buttons** (user, 2026-11-29): icons, grouped toolbars and clearer states across the viewer, edit bar and skin bar. For now the buttons use VS Code's own colours.

## Robustness / performance
- **`$>>` component redirects** and remaining loader gaps (see `status.md` → Known gaps).
- **Texture resolution setting** (cap at 1K/2K) for low-end GPUs; CPU BC7 decode fallback when the GPU lacks it.
- **Persistent shape cache** for parsed DAE files (large mods reload faster).
- **Faster test suite:** share one mounted game VFS across integration tests.

## Distribution
- **`.vsix` packaging** with an icon, README and changelog; optional Marketplace publish.
- **Linux/Proton paths** for the game and user folder auto-detection.

# .cdae format (TSShape v31 as MessagePack)

Sources: https://documentation.beamng.com/modding/file_formats/cdae/ and its `cdae_dump_info.py`. Implemented in `src/mesh/cdae.ts`. Facts marked **[verified]** were checked on `etk800.cdae` (game v0.39).

## File
| Offset | Type | Meaning |
|---|---|---|
| 0 | int32 LE | version: low byte = 31 (shape version), high 16 bits = exporter version (124 in v0.39) |
| 4 | uint32 LE | headerSize |
| 8 | msgpack map | header: `info` (text), `compression` (bool), `bodysize`, `objectNames` (string[]) **[verified]** |
| 8+headerSize | bytes | body; **zstd** when `compression` is true (decoded with `fzstd`) |

`objectNames` lets the mesh index list objects without decoding geometry (`MeshIndex` reads only a prefix of the file).

## Body: one msgpack stream, read in this order
1. `smallestVisibleSize` (float), `smallestVisibleDL` (int), `radius`, `tubeRadius`, `center` (3 floats: list or 12-byte bin), `bounds` (6 floats).
2. Vectors, each written as `size`, `elemSize`, `bin data` (little-endian elements):
   - `nodes` (20 B: nameIndex, parentIndex, firstObject, firstChild, nextSibling)
   - `objects` (24 B: nameIndex, numMeshes, startMeshIndex, nodeIndex, nextSibling, firstDecal)
   - `subShapeFirstNode`, `subShapeFirstObject`, `subShapeNumNodes`, `subShapeNumObjects`
   - `defaultRotations` (Quat16: 4×int16 x,y,z,w / 32767), `defaultTranslations` (3 floats)
   - `nodeRotations`, `nodeTranslations`, `nodeUniformScales`, `nodeAlignedScales`, `nodeArbitraryScaleFactors`, `nodeArbitraryScaleRots`, `groundTranslations`, `groundRotations`, `objectStates`, `triggers`
   - `details` (52 B: nameIndex, subShapeNum, objectDetailNum, size (float), …)
3. `names`: count, then strings.
4. `meshes`: count, then per mesh:
   - `type` (0 standard, 1 skin, 2 decal, 3 sorted, 4 null; a null mesh has no further fields)
   - numFrames, numMatFrames, parentMesh, bounds, center, radius
   - vectors: `verts` (3f), `tverts` (2f), `tverts2`, `colors` (4×u8), `norms` (3f), `encodedNorms`, `primitives` (start, numElements, matIndex), `indices` (elemSize 4 = u32; 2 = u16), `tangents`
   - vertsPerFrame, flags
   - skin meshes have extra vectors (see the decoder)
5. `sequences`: count, then 15 scalars + 6 integer sets each.
6. `materialList` (optional): count, then name + 6 fields each. Primitive `matIndex & 0x0FFFFFFF` indexes this list; `0x10000000` means no material.
   - Primitive type is bits 30-31 of `matIndex`: 0 triangles, 1 strip, 2 fan.

## How the viewer uses it
- **Object → mesh:** `meshes[startMeshIndex + detail.objectDetailNum]` for the largest detail with `size >= 0`. Vanilla vehicle shapes have a single detail (`detail2`) **[verified]**.
- **Node transforms:** world = the parent chain of `defaultRotations`/`defaultTranslations`. **Quaternions rotate by the conjugate** (same as BeamNG `vec:setRotate`). Verified: `etk800_sunvisor_L` in `etk800.dae` has matrix row 0 = (0.985, −0.159, 0.058). The standard rotation of the stored quat gives +0.159 in that position; the conjugate matches **[verified]**.
- **Units/axes:** shape space = vehicle space (metres, Z up). Vanilla vehicle meshes are modelled in place.
- **UVs:** used as stored, with textures uploaded unflipped (DirectX convention throughout).
- **Mod meshes:** mods usually ship only `.dae`. The game writes `<userFolder>/temp/<same vpath>.cdae` when it spawns the vehicle. The viewer reads that cache and warns if it is older than the `.dae`.

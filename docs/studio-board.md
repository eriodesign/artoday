# Studio Infinite Canvas Maintenance Guide

> **English** · [简体中文](zh-CN/studio-board.md)

## From Entry to Save

| Stage | Code Location (relative to `frontend/src`) | Responsibility |
| --- | --- | --- |
| Project lifecycle | `views/StudioView.tsx` | Open, retry, switch projects, autosave, leave-page prompt |
| Film production | `stores/filmDesk.ts`, `components/studio/FilmNode.tsx`, `EpisodeStudio.tsx`, `EpisodeMixPanel.tsx`, `FilmDesk.tsx`, `lib/canvasFilm.ts` | Plan nodes, scene scheduling, measured dialogue durations, tail-frame continuity, 4-bus mixing with built-in SFX library, shot-by-shot review, FCPXML/MP4 export, and full `film_*` MCP control |
| Document | `types/board.ts`, `stores/board.ts` | `creator.board` v1, elements and selection, undo/redo, per-project queued saving |
| View | `components/studio/BoardCanvas.tsx`, `lib/flowIndex.ts` | Display assets, operation nodes, and edges on one canvas; temporarily uses React Flow coordinates during drag |
| Layout | `lib/boardLayout.ts`, `lib/layers.ts` | Initial viewport, asset placement, artboard ownership |
| Upload | `lib/boardUpload.ts`, `lib/uploadPreview.ts` | Render local `blob:` original immediately, show real-time progress during async upload, seamlessly swap and revoke `blob:` once cloud decoding completes without persisting `blob:` to `canvas_json` |
| Save feedback | `components/studio/StudioTopBar.tsx` | Unsaved, saving, and manual retry status |
| Drafts & conflicts | `lib/boardDrafts.ts`, `components/studio/BoardRecovery.tsx` | Browser backup, draft list, and save-as-copy |
| Guides | `lib/boardSnap.ts`, `components/studio/canvas/SnapGuides.tsx` | Compute snap offsets and render alignment guides and spacing readouts |

The design canvas and node workflows share the same project and viewport. The legacy standalone workflow editor is outside this path. Current Studio uses `BoardDoc` in `types/board.ts`, which differs from the legacy fixed-size `CanvasDoc` recorded in `docs/canvas-schema.md`. The backend reads and writes the entire JSON blob. Empty objects are permitted for new projects; unsupported non-empty documents must be preserved intact—inspect their format before considering migration.

## Interaction Conventions

- Projects and `/workflow` compatibility links open the same canvas. Hiding edges changes only line visibility; all nodes, intermediate results, and layers remain interactive. Select All excludes hidden, locked, and temporary placeholder elements.
- The left sidebar opens the node library on empty projects and displays layers when content exists. Manual switches preserve the chosen tab. Press `Ctrl + /` or `Command + /` to search nodes. When an asset is selected, use **Downstream** to filter and auto-connect compatible downstream nodes.
- Double-clicking empty canvas opens the node library. It starts with Image Library, Upload Image, Upload Video, and Text Input, followed by searchable models, outputs, and local processing nodes. Placement uses the double-click canvas coordinates. Dragging an output port onto empty space queries downstream nodes; dragging an input port queries upstream nodes able to supply matching content. Menus support arrow keys, Enter, and Esc. Multi-input nodes let you specify the target port. Only compatible types connect, and cycles are prevented.
- Images, videos, and text are wireable data types. Ratings are terminal outputs, and masks carry image payloads. Gray mask ports accept existing grayscale images. Dragging a mask prioritizes nodes accepting masks and prefers their mask ports. Generate grayscale images via **Convert transparency to mask** or **Luminance to Mask**, connect to **Refine Mask**, and output transparent PNGs via **Apply Mask**. Frontend specs live in `lib/opNodes.ts` and server parameter tables in `backend/internal/flowrun/ports.json`; keep both synchronized when changing ports. Standalone entries may reuse `transform_image`'s `operation` or `prompt_template`'s `text_mode`, persisting native nodes and parameters when saved.
- Time preference defaults to `Asia/Shanghai` (Beijing UTC+8). Database timestamps without offsets are parsed as Beijing time; ISO timestamps with `Z` or an offset convert by absolute instant.
- Dragging an artboard and arrow-key nudging move only unlocked child layers within the current view. Arrow keys move 1 pixel, or 10 pixels with Shift held. Hold Space to pan temporarily; window blur releases it.
- Press `Ctrl + 0` or `Command + 0` to fit all, and `Ctrl + 1` or `Command + 1` to return to 100%. On reopen, Studio prefers restoring a viewport showing visible content at ≥ 40% zoom; otherwise it focuses the most recent work.
- Dragging aligns by selection bounding box, edge-to-edge and center-to-center. Snap distance is 5 screen pixels, and spacing is shown in canvas coordinates. Hold Alt or Option when starting a drag to duplicate; hold Ctrl or Command mid-drag to pause snapping. Snap targets include only visible objects inside the viewport, excluding placeholders, the active selection, and child layers moving with it. Rotated layers use their unrotated selection box.
- Panning and zooming update only the local viewport and sync alongside the next document edit, avoiding save conflicts during read-only viewing.
- History is recorded only after movement ends. Batch height measurements do not trigger standalone saves. Temporary placeholders are never written to the document or history.

## Multi-Product Workflow Overview

- Click **Workflow overview** on an editable canvas or press `Shift + 3`. Projects with 24 or more workflows open in overview mode by default, with 36 cards per page. The current tab remembers an explicit choice of overview or full canvas per project. Switching views never modifies layer coordinates, hidden states, edges, or project structure.
- Cards are grouped by edges connecting processing nodes, supporting both live upstream links and pinned results. Standalone uploaded images and layers not wired to processing nodes remain in the full canvas. Multiple products can share one model image. Generated reference images referenced multiple times keep their own source workflow. A single node batch-processing multiple images still counts as one workflow.
- Search by filename, layer name, or node name, and filter by pending, running, awaiting confirmation, failed, or completed. Click a card to enter single-workflow editing, and use left/right buttons to navigate filtered results. Clear selection and press Esc to return to the overview. **Shared assets** locates references; **Select workflow** selects editable layers exclusive to the current workflow, preserving shared references when duplicated.
- The overview Run button acts on all filtered results across pages, requiring confirmation before submission. Estimates count only nodes needing execution, counting shared upstreams once. Single-workflow editing estimates against the current view. After batch confirmation, the system re-verifies nodes, call counts, and cost estimates.
- Only **One row per workflow** rearranges coordinates. Processing nodes are laid out left-to-right by dependency depth, with multiple outputs stacked vertically in the same row. It avoids shared assets, other unselected workflows, locked or hidden layers, groups, artboards, and running items. The entire arrangement can be undone in one step.

## Copy and Cut

| Action | Shortcut |
| --- | --- |
| Drag to create a copy; press Esc before releasing the mouse to cancel | `Option` or `Alt` + Drag |
| Copy, Cut, Paste | `Command` or `Ctrl` + `C`, `X`, `V` |
| Paste in place | `Command` or `Ctrl` + `Shift` + `V` |
| Duplicate in nearby open space | `Command` or `Ctrl` + `D` |
| Group, Ungroup | `Command` or `Ctrl` + `G`, `Shift` + `G` |
| Fit all, Fit selection, Toggle overview | `Shift` + `1`, `2`, `3` |

Click the keyboard button in the bottom canvas toolbar to view shortcuts. Native editing behavior is preserved while editing text, using search fields, or operating dialogs. Pasting media files from outside uses the standard asset upload flow.

The canvas clipboard is valid only within the same user's current tab. Only a temporary identifier is written to the system clipboard—never private image URLs, prompts, or model parameters. Copies receive new IDs and layer numbers, rebuilding internal inputs, results, selected versions, and groups. Execution receipts, costs, and review records are not copied, nor is generation automatically triggered. Locked and running layers cannot be cut. The first paste after a cut within the same editing session of the original project restores the original IDs and any adjacent node connections that have not been modified elsewhere.

## Save Boundaries

Regular edits trigger a ~1.5-second save timer, while generated results can shorten it to ~400 ms via `saveSoon`. After a save failure, the pending-save state is retained, the top bar supports immediate retry, and automatic retry runs after ~30 seconds while the page remains open. Switching projects submits the last edit, and reopening the same project waits for queued writes.

Current clients use [Canvas API version validation](api.md#canvas). On HTTP 409, autosave pauses and the user can save the current content into a new project. No automatic merge is performed. Deploy the backend before the frontend. Older clients omitting a version number can still overwrite content.

Uncommitted edits are backed up roughly every 500 ms during editing, as well as before saving and when the page moves to the background. IndexedDB isolates data by user, project, canvas, and editing session. Cloud confirmation clears only the matching local snapshot. Reopening a project allows recovering a draft into a new project or deleting it manually. Copies include canvas elements, asset references, and in-document chat logs, without copying media files. Drafts are available only in the current browser and are cleared if site data is wiped. Reopening a project still requires network access. Disabled browser storage, force-closing before backup completes, or in-flight uploads may prevent recovery.

## 1,000-Node Spot Benchmark

Local Chromium development mode with 1,000 image nodes sharing a single tiny SVG and 16 nodes inside the canvas viewport. Recorded elapsed time over 4 frames after injecting elements, and over 2 frames after each of 8 consecutive selection switches. The left layer list uses a fixed 35px row height with overscan on both sides; scrolling to the bottom verified row 1,000 is reachable.

| Metric | Before | After |
| --- | ---: | ---: |
| Mounted layer rows | 1,000 | 27 |
| 4 frames after injection | 385 ms | 281–302 ms |
| 2 frames per selection switch | 65–85 ms | 32–34 ms |

This is a small-sample interaction spot benchmark and does not represent real-world HD asset downloads, decoding, or VRAM pressure.

## Verification

In `frontend/`, run `node --test tests/board.test.mjs tests/nodePorts.test.mjs tests/recordTime.test.mjs`, `npm run typecheck`, and `npm run build`.

For browser regression testing, use a project with two-step dependencies, one artboard, and locked layers to verify Select All, nudging, undo, and dragging. Simulated load failures should show only the retry page. Simulated write failures should allow retrying from the top bar. Performance re-tests can separately record elapsed time and React commit counts for initial framing, marquee selection, and batch measurement on large projects.

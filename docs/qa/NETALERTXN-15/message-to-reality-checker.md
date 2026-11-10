# Forensic Verification Proof Packet: NETALERTXN-15 & NETALERTXN-16 (Canvas 2D Features)

**Tickets:**
- `NETALERTXN-15` — `[Plugin 4A / Canvas 2D Batch Renderer & Dual Layout] State-Sorted Path2D Link Batching, 4-Tier Semantic LOD, Sprite Icon Atlas & Radial/Horizontal Layout`
- `NETALERTXN-16` (Canvas 2D Interactive Features) — `O(log N) Quadtree Hit-Testing (mousemove & click), Interactive Minimap Radar (#naxCanvasMinimap) & Search Spotlight Dimming`

**Requirement Traceability:** `REQ-CANVAS-BATCH`, `REQ-CANVAS-LOD`, `REQ-CANVAS-RADIAL`, `REQ-CANVAS-ATLAS`, `REQ-CANVAS-HITTEST`, `REQ-CANVAS-MINIMAP`, `REQ-CANVAS-SPOTLIGHT`
**Target Files:** `front/js/network-map-canvas.js`, `test/unit/network_map_canvas.test.js`

---

## 1. Requirement-to-Implementation & Proof Mapping

| Requirement / Scoped Action | Target File(s) & Line Numbers | Verification Proof Artifact |
| :--- | :--- | :--- |
| **1. Dual Layout Engine (`layoutMode: 'horizontal' \| 'radial'`)**<br>- `horizontal`: Fixed-pitch world coordinates via `NetworkScaleEngine.computeTreeLayout` (`COL_STEP = 270`, `ROW_STEP = 56`)<br>- `radial`: Concentric orbit layout (`computeRadialOrbitLayout`) placing `Internet` at `(0, 0)` (Ring 0), Hop 1 gateways on Inner Ring 1 (`radius = 360`), Switches/APs on Ring 2 (`radius = 780`), and distributing leaf nodes across 360-degree sector arcs around their parent switch/AP | `front/js/network-map-canvas.js` (`L418-L780`) | `docs/qa/NETALERTXN-15/unit-test-results.txt`<br>`docs/qa/NETALERTXN-15/screenshots/canvas-horizontal-and-radial.png`<br>`docs/qa/NETALERTXN-15/git-diff.patch` |
| **2. 4-Tier Semantic LOD Pipeline**<br>- `LOD 0 (k < 0.22)`: Batches all visible links into 5 `beginPath()/stroke()` calls by `getRelationshipConf` color (`#f39c12`, `#dd4b39`, `#0060df`, `#00a65a`, `#5B5B66`) and batches all 30,000 leaf nodes into 6 `beginPath()/fill()` calls by status color (`#00a65a`, `#f39c12`, `#00c0ef`, `#808080`, `#dd4b39`), plus prominent labeled badges for infrastructure switches/APs (`devIsNetworkNodeDynamic == 1`)<br>- `LOD 1 (0.22 <= k < 0.55)`: Uses `Quadtree2D.queryRange` frustum culling; draws compact status-bordered pills (`110x22px`) with truncated `devName`<br>- `LOD 2 (0.55 <= k < 1.2)` & `LOD 3 (k >= 1.2)`: Draws full `190x42px` rounded cards on Canvas including port badge (`devParentPort`), medium glyph (`WiFi` / `Eth` / `?`), pre-rasterized `devIcon` from bounded LRU sprite atlas, `devName`, `VLAN/SSID` chip, and `devLastIP` (at `LOD 3`) | `front/js/network-map-canvas.js` (`L82-L124`, `L137-L159`, `L1420-L1890`) | `docs/qa/NETALERTXN-15/unit-test-results.txt`<br>`docs/qa/NETALERTXN-15/screenshots/canvas-horizontal-and-radial.png` |
| **3. Bounded LRU Sprite Icon Atlas (`max 128`) & Canvas Backing Store Clamp (`<= 4096x4096`, `DPR <= 2`)**<br>- `SpriteIconAtlas`: Rejects `http://`, `https://`, `javascript:`, `vbscript:`, `data:`, and protocol-relative URLs with zero external fetches (`externalFetchCount === 0`); rasterizes sanitized SVG/FontAwesome strings via `NetworkScaleEngine.sanitizeSvgIcon` into a 128-entry LRU cache<br>- `clampCanvasDimensions`: Clamps `devicePixelRatio` to `Math.min(window.devicePixelRatio \|\| 1, 2)` and backing store dimensions to `<= 4096 x 4096` pixels | `front/js/network-map-canvas.js` (`L161-L415`) | `docs/qa/NETALERTXN-15/unit-test-results.txt` |
| **4. `O(log N)` Quadtree Hit-Testing (`mousemove` & `click`)**<br>- Converts pointer `(clientX, clientY)` to world coordinates `((x - tx)/k, (y - ty)/k)` via `screenToWorld` and queries `Quadtree2D` in `hitTestWorld`<br>- Shows `#hover-box` tooltip on hover (`handlePointerHover`), toggles subtree/cluster collapse when clicking the `[+/-]` badge region, and invokes `handleNodeClick` + `NaxMapHost.highlightNode` when clicking a node body | `front/js/network-map-canvas.js` (`L2020-L2275`) | `docs/qa/NETALERTXN-15/unit-test-results.txt` |
| **5. Interactive Minimap Radar (`#naxCanvasMinimap`) & Search Spotlight Dimming**<br>- `renderMinimap` & `handleMinimapPointer`: Renders the `180x120px` overview radar canvas showing the full 30,000-node footprint and draggable camera viewport box<br>- `computeSearchSpotlight`: When `searchQuery` is non-empty, dims non-matching nodes to `globalAlpha = 0.12` and highlights matching nodes + their upstream ancestor path back to `Internet` at `globalAlpha = 1.0` | `front/js/network-map-canvas.js` (`L790-L875`, `L1895-L2015`) | `docs/qa/NETALERTXN-15/unit-test-results.txt`<br>`docs/qa/NETALERTXN-15/screenshots/canvas-horizontal-and-radial.png` |

---

## 2. Mandatory Unit Tests & Coverage Summary

Executed via `node --test --experimental-test-coverage test/unit/network_map_canvas.test.js` (full raw output in `docs/qa/NETALERTXN-15/unit-test-results.txt`):

- **Total Tests:** `14 passed, 0 failed` (`duration_ms: 1191.35ms`)
- **Positive Tests:**
  - `NaxCanvasRenderer` computes both `horizontal` and `radial` layouts for `1`, `100`, `1,000`, and `30,000` nodes and executes a full `renderFrame()` pass across `LOD 0`, `LOD 1`, `LOD 2`, and `LOD 3` in `< 50 ms` per frame.
  - Verifies `radial` orbit placement (`Internet` at `(0, 0)`, Hop 1 gateways on Ring 1 `r = 360`, Switches/APs on Ring 2 `r = 780`, leaves on 360-degree sector arcs around parent switch/AP).
  - Verifies `O(log N)` Quadtree hit-testing for `#hover-box` tooltip, `[+/-]` subtree/cluster collapse toggle, and node body click (`handleNodeClick`).
  - Verifies `180x120px` `#naxCanvasMinimap` radar rendering and camera panning on click/drag.
  - Verifies Search Spotlight dimming (`globalAlpha = 0.12` on non-matching nodes and `1.0` on matching nodes + upstream ancestor path to `Internet`).
- **Negative / Security Tests:**
  - `SpriteIconAtlas` rejects `http://`, `https://`, `javascript:`, `vbscript:`, `data:`, and `//` URLs (raw and base64-encoded) with `externalFetchCount === 0`, and enforces the 128-entry LRU cap on sanitized SVG/FontAwesome icons.
  - `clampCanvasDimensions` clamps `devicePixelRatio <= 2` and oversized viewports (`10000 x 8000`) to `<= 4096 x 4096` pixels.
- **Edge / Boundary Tests:**
  - `N = 1` (`Internet` only) and `N = 30,000` (unclustered) both render in `horizontal` and `radial` modes with finite coordinates and zero `NaN` / `Infinity` camera transforms.
- **Scoped File Coverage (`>= 80%` requirement):**
  - `front/js/network-map-canvas.js`: **94.63%** line coverage, **100.00%** function coverage
  - `test/unit/network_map_canvas.test.js`: **97.62%** line coverage

---

## 3. Build & Syntax Check Verification

Full raw output in `docs/qa/NETALERTXN-15/build-check.txt`:
- `node --check front/js/network-map-canvas.js` -> `EXIT_CODE=0`
- `node --check test/unit/network_map_canvas.test.js` -> `EXIT_CODE=0`

---

## 4. Proof Bundle Inventory (`docs/qa/NETALERTXN-15/`)

1. `docs/qa/NETALERTXN-15/git-diff.patch` — Unified diff scoped to `front/js/network-map-canvas.js` and `test/unit/network_map_canvas.test.js`.
2. `docs/qa/NETALERTXN-15/changed-files-manifest.txt` — `sha256sum` and `wc -l` of `front/js/network-map-canvas.js` and `test/unit/network_map_canvas.test.js`.
3. `docs/qa/NETALERTXN-15/unit-test-results.txt` — Unedited console output of `node --test --experimental-test-coverage test/unit/network_map_canvas.test.js` (`14/14` passing, `94.63%` line coverage on `front/js/network-map-canvas.js`).
4. `docs/qa/NETALERTXN-15/build-check.txt` — Unedited console output of `node --check front/js/network-map-canvas.js` and `node --check test/unit/network_map_canvas.test.js`.
5. `docs/qa/NETALERTXN-15/screenshots/canvas-horizontal-and-radial.png` — Headless Chromium Playwright screenshot showing Canvas 2D in both Horizontal (`LOD 3` full `190x42px` cards + IP + Minimap Radar) and Radial Concentric Orbit (`Internet` at `(0,0)`, Ring 1 Gateways, Ring 2 Switches, 360-degree leaf sectors + Search Spotlight Dimming + Minimap Radar) layout modes.
6. `docs/qa/NETALERTXN-15/message-to-reality-checker.md` — This requirement-to-evidence traceability manifest.

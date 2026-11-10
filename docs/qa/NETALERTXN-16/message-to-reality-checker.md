# Forensic Verification Proof Packet: NETALERTXN-16

**Ticket:** `NETALERTXN-16` — `[Plugin 4B / Canvas 2D Interactive Radar, Quadtree Hit-Testing & 4-Tab E2E Scale Matrix]`
**Parent Epic:** `NETALERTXN-14` (`Epic 5: Canvas 2D 30k Turbo Plugin & 4-Plugin E2E Scale Verification`)
**Requirement Traceability:** `REQ-CANVAS-HITTEST`, `REQ-CANVAS-MINIMAP`, `REQ-CANVAS-SPOTLIGHT`, `REQ-E2E-4PLUGIN-SCALE`, `REQ-PYTEST-FRONTEND`
**Target Files:**
- `front/js/network-map-canvas.js`
- `test/unit/network_map_canvas.test.js`
- `test/e2e/network_map_plugins_scale.spec.js`
- `test/test_network_map_frontend.py`

---

## 1. Requirement-to-Implementation & Proof Mapping

| Requirement / Scoped Action | Target File(s) & Line Numbers | Verification Proof Artifact |
| :--- | :--- | :--- |
| **1. `O(log N)` Quadtree Hit-Testing (`mousemove` & `click`)**<br>- Converts pointer `(clientX, clientY)` to world coordinates `((x - tx)/k, (y - ty)/k)` via `screenToWorld` and queries `Quadtree2D` in `hitTestWorld`<br>- Populates and shows `#hover-box` on hover (`handlePointerHover`), toggles subtree/cluster collapse when clicking the `[+/-]` badge region, and invokes `handleNodeClick` + `NaxMapHost.highlightNode` when clicking a node body | `front/js/network-map-canvas.js` (`L2020-L2275`) | `docs/qa/NETALERTXN-16/unit-test-results.txt`<br>`docs/qa/NETALERTXN-16/git-diff.patch` |
| **2. Interactive Minimap Radar (`#naxCanvasMinimap`) & Search Spotlight Dimming**<br>- `renderMinimap` & `handleMinimapPointer`: Renders the `180x120px` overview radar canvas showing the full 30,000-node footprint and draggable camera viewport box<br>- `computeSearchSpotlight`: When `#naxMapSearchInput` / `searchQuery` is non-empty, dims non-matching nodes to `globalAlpha = 0.12` and highlights matching nodes + their upstream ancestor path back to `Internet` at `globalAlpha = 1.0` | `front/js/network-map-canvas.js` (`L790-L875`, `L1895-L2015`) | `docs/qa/NETALERTXN-16/unit-test-results.txt`<br>`docs/qa/NETALERTXN-16/screenshots/canvas-horizontal-and-radial.png` |
| **3. 4-Plugin Playwright E2E Scale & Security Suite (`test/e2e/network_map_plugins_scale.spec.js`)**<br>- **Positive:** Verifies all 4 tabs (`Revised SVG`, `Mermaid`, `HTML Nodes`, `Canvas 2D`) at `N = 1`, `N = 100`, and `N = 30,000` nodes, preserving port numbers, WiFi/Ethernet icons, `VLAN/SSID` labels, device icons, reactive `showOffline`/`showArchived` filter updates, `#hover-box` tooltips, and bottom Switch/AP tab click synchronization (`handleNodeClick`)<br>- **Negative/Security:** Hostile XSS fixture devices rendered across all 4 tabs trigger `0` script executions (`window.__xss_triggered === undefined`)<br>- **Edge/Boundary:** At `N = 30,000`, SVG DOM nodes `<= 400`, Mermaid nodes `<= 120`, HTML DOM cards `<= 150`, and Canvas 2D renders all 30,000 nodes with interactive `#naxCanvasMinimap` and `Quadtree2D` hit-testing | `test/e2e/network_map_plugins_scale.spec.js` (`L1-L497`) | `docs/qa/NETALERTXN-16/unit-test-results.txt`<br>`docs/qa/NETALERTXN-16/e2e-test-results.txt`<br>`docs/qa/NETALERTXN-16/screenshots/` |
| **4. Pytest Frontend & Scale Verification Suite (`test/test_network_map_frontend.py`)**<br>- Executes `node --check` on all `front/js/network-*.js` modules and `test/e2e/network_map_plugins_scale.spec.js`<br>- Verifies `php -l front/network.php` and toolbar/tab/script contracts in `front/network.php`<br>- Verifies `TOPOLOGY_RENDERER` contract in `server/plugins/ui_settings/config.json`<br>- Executes the full Node.js unit test suite (`node --test --test-concurrency=1 test/unit/*.test.js`) across all 4 plugins (`58/58` tests passing) | `test/test_network_map_frontend.py` (`L1-L137`) | `docs/qa/NETALERTXN-16/unit-test-results.txt`<br>`docs/qa/NETALERTXN-16/build-check.txt` |

---

## 2. Unit, Pytest & E2E Coverage Summary

Full raw output in `docs/qa/NETALERTXN-16/unit-test-results.txt`:
- **Node.js Canvas Unit Tests (`test/unit/network_map_canvas.test.js`):** `14 passed, 0 failed`
  - `front/js/network-map-canvas.js`: **94.63% line coverage**, **100.00% function coverage**
- **Pytest Frontend Suite (`test/test_network_map_frontend.py`):** `4 passed, 0 failed`
  - `test/test_network_map_frontend.py`: **96% line coverage** (executes all `58` Node.js unit tests across all 9 test files with `0` failures)
- **Playwright E2E Suite (`test/e2e/network_map_plugins_scale.spec.js`):** `2 passed (3.3s), 0 failed`

---

## 3. Build & Lint Verification

Full raw output in `docs/qa/NETALERTXN-16/build-check.txt`:
- `ruff check test/test_network_map_frontend.py` -> `All checks passed! EXIT_CODE=0`
- `node --check front/js/network-map-canvas.js test/unit/network_map_canvas.test.js test/e2e/network_map_plugins_scale.spec.js` -> `EXIT_CODE=0`

---

## 4. Proof Bundle Inventory (`docs/qa/NETALERTXN-16/`)

1. `docs/qa/NETALERTXN-16/git-diff.patch` — Unified diff of `front/js/network-map-canvas.js`, `test/unit/network_map_canvas.test.js`, `test/e2e/network_map_plugins_scale.spec.js`, and `test/test_network_map_frontend.py`.
2. `docs/qa/NETALERTXN-16/changed-files-manifest.txt` — `sha256sum` and `wc -l` of all scoped files.
3. `docs/qa/NETALERTXN-16/unit-test-results.txt` — Full unedited output of `node --test --experimental-test-coverage`, `pytest -v --cov`, and `npx playwright test`.
4. `docs/qa/NETALERTXN-16/build-check.txt` — Full unedited output of `ruff check` and `node --check`.
5. `docs/qa/NETALERTXN-16/screenshots/` — 13 annotated Playwright Chromium screenshots covering all 4 tabs (`svg`, `mermaid`, `html`, `canvas`) at `N = 1`, `N = 100`, and `N = 30,000` nodes plus `canvas-horizontal-and-radial.png`:
   - `svg-scale-1.png`, `svg-scale-100.png`, `svg-scale-30000.png`
   - `mermaid-scale-1.png`, `mermaid-scale-100.png`, `mermaid-scale-30000.png`
   - `html-scale-1.png`, `html-scale-100.png`, `html-scale-30000.png`
   - `canvas-scale-1.png`, `canvas-scale-100.png`, `canvas-scale-30000.png`
   - `canvas-horizontal-and-radial.png`
6. `docs/qa/NETALERTXN-16/message-to-reality-checker.md` — This traceability manifest.

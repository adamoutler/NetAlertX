# Forensic Verification Proof Packet: NETALERTXN-4

**Ticket:** `NETALERTXN-4` — `[Tabbed Host Shell & Lazy Bottom Tabs] Single NetAlertX Network Map Toolbar, 4-Plugin Tab Switcher, Reactive Filters & Lazy Switch/AP Tables`
**Requirement Traceability:** `REQ-HOST-TABS`, `REQ-LAZY-TABS`, `REQ-REACTIVE-FILTERS`
**Dependencies:** `Parent: NETALERTXN-1`, `Depends on: NETALERTXN-3`

---

## 1. Requirement-to-Implementation & Proof Mapping

| Requirement / Scoped Action | Target File(s) & Line Numbers | Verification Proof Artifact |
| :--- | :--- | :--- |
| **1. Unified `.nax-netmap-toolbar` in `front/network.php`**<br>- `#networkRendererTabs` with 4 tabs: `data-renderer="svg"` (`Revised SVG`), `data-renderer="mermaid"` (`Mermaid`), `data-renderer="html"` (`HTML Nodes`), `data-renderer="canvas"` (`Canvas 2D`)<br>- Search input `#naxMapSearchInput` & match badge `#naxMapSearchCount`<br>- Auto-Cluster checkbox `#toggleAutoCluster` & `#toggleFilters` (`#showOffline`, `#showArchived`)<br>- Action buttons `#naxBtnLayoutMode`, `#naxBtnZoomIn`, `#naxBtnZoomOut`, `#naxBtnFitView`, `#naxBtnCopyMermaid`<br>- Synthetic scale selector `#naxSyntheticScaleSelect` (Live / 1 / 100 / 1,000 / 30,000)<br>- Breadcrumb bar `#naxMapBreadcrumb` & stats badge `#naxMapStatsBadge`<br>- Script includes for `js/network-scale-engine.js`, `js/network-map-host.js`, `js/network-map-svg.js`, `js/network-map-mermaid.js`, `js/network-map-html.js`, `js/network-map-canvas.js` | `front/network.php` (`L13-L137`, `L165-L178`)<br>`server/plugins/ui_settings/config.json` (`TOPOLOGY_RENDERER` setting) | `docs/qa/NETALERTXN-4/git-diff.patch`<br>`docs/qa/NETALERTXN-4/build-check.txt`<br>`docs/qa/NETALERTXN-4/screenshots/host-toolbar.png` |
| **2. Light & Dark Theme Stylesheets for Host Toolbar & 4 Plugin Containers**<br>- `.nax-netmap-toolbar`, `#networkRendererTabs`, `#naxMapBreadcrumb`<br>- `.nax-svg-canvas`, `.nax-mermaid-stage`, `.nax-html-stage`, `.nax-html-card`, `.nax-port-chip`, `.nax-cluster-card`, `.nax-canvas-stage`, `#naxCanvasMinimap`, `.nax-zoom-macro`, `.nax-zoom-detail` | `front/css/app.css` (`L3148-L3613`)<br>`front/css/dark-patch.css` (`L751-L903`) | `docs/qa/NETALERTXN-4/git-diff.patch`<br>`docs/qa/NETALERTXN-4/screenshots/host-toolbar.png` |
| **3. `NaxMapHost` 4-Plugin Registry & Reactive State Coordinator (`REQ-HOST-TABS`)**<br>- Implements `registerRenderer(id, plugin)`, `switchRenderer(id)`, `applyFilters()`, `setSearchQuery(q)`, `focusSubtree(mac)`, `highlightNode(mac)`, `setSyntheticScale(count)`<br>- Persists active renderer in `CACHE_KEYS.ACTIVE_MAP_RENDERER` (`nax_active_map_renderer`)<br>- Supports `?renderer=svg\|mermaid\|html\|canvas&synthetic=1\|100\|1000\|30000` URL params with strict allowlist sanitization | `front/js/network-map-host.js` (`L1-L1275`)<br>`front/js/network-init.js` (`L1-L192`) | `docs/qa/NETALERTXN-4/unit-test-results.txt`<br>`docs/qa/NETALERTXN-4/build-check.txt` |
| **4. Reactive In-Memory Filtering (`REQ-REACTIVE-FILTERS`)**<br>- Replaces `location.reload()` in `front/js/network-events.js` on `#showOffline`/`#showArchived` change with reactive in-memory `NaxMapHost.applyFilters()` | `front/js/network-events.js` (`L1-L181`) | `docs/qa/NETALERTXN-4/unit-test-results.txt`<br>`docs/qa/NETALERTXN-4/git-diff.patch` |
| **5. Lazy Bottom Switch/AP Tab Loading (`REQ-LAZY-TABS`)**<br>- Eliminates eager `loadConnectedDevices(node.devMac)` calls for inactive tabs on startup in `renderNetworkTabContent`<br>- Loads only the single active bottom tab immediately and lazy-loads inactive tabs on `shown.bs.tab` / click using `loadedNetworkTabs` (`Set`) | `front/js/network-tabs.js` (`L1-L408`) | `docs/qa/NETALERTXN-4/unit-test-results.txt`<br>`docs/qa/NETALERTXN-4/git-diff.patch` |

---

## 2. Mandatory Unit Tests & Line Coverage Summary

Executed via `node --test --experimental-test-coverage test/unit/network_map_host.test.js` (full raw output in `docs/qa/NETALERTXN-4/unit-test-results.txt`):

- **Total Tests:** `5 passed, 0 failed` (`duration_ms: 210.82ms`)
- **Test Case 1 (Positive):** `NaxMapHost` registers all 4 renderer plugins (`svg`, `mermaid`, `html`, `canvas`), activates the selected tab, persists active tab state in `CACHE_KEYS.ACTIVE_MAP_RENDERER`, and dispatches filter/search/breadcrumb changes without reloading the page.
- **Test Case 2 (Negative / Security):** Unknown `?renderer=evil` or non-numeric/hostile `?synthetic=evil` query parameters fall back safely to default `"svg"` and `0` without DOM/HTML injection.
- **Test Case 3 (Edge / Boundary):** With 200 bottom network infrastructure nodes (`devIsNetworkNodeDynamic == 1`), initial page load invokes `loadConnectedDevices` exactly `1` time (for the active tab) rather than `200` times, and lazy-loads subsequent tabs once on `shown.bs.tab`.
- **Scoped File Coverage (all > 80% requirement):**
  - `front/js/network-map-host.js`: **91.37%** line coverage (`89.47%` functions)
  - `front/js/network-events.js`: **86.19%** line coverage (`75.00%` functions)
  - `front/js/network-tabs.js`: **85.05%** line coverage (`85.00%` functions)
  - `front/js/network-init.js`: **84.38%** line coverage (`77.78%` functions)
  - `test/unit/network_map_host.test.js`: **98.11%** line coverage

---

## 3. Build, Lint & Plugin Convention Verification

Full raw output in `docs/qa/NETALERTXN-4/build-check.txt`:
- `php -l front/network.php` -> `No syntax errors detected in front/network.php` (Exit Code `0`)
- `node --check front/js/network-map-host.js front/js/network-init.js front/js/network-tabs.js front/js/network-events.js` -> Exit Code `0`
- `pytest test/plugins/test_plugin_conventions.py -q` -> `432 passed in 0.68s`

---

## 4. Proof Bundle Inventory (`docs/qa/NETALERTXN-4/`)

1. `docs/qa/NETALERTXN-4/git-diff.patch` — Unified diff of all `NETALERTXN-4` target files.
2. `docs/qa/NETALERTXN-4/changed-files-manifest.txt` — `sha256sum` and `wc -l` of all modified/created files.
3. `docs/qa/NETALERTXN-4/unit-test-results.txt` — Unedited console output of `node --test --experimental-test-coverage test/unit/network_map_host.test.js`.
4. `docs/qa/NETALERTXN-4/build-check.txt` — Unedited console output of `php -l`, `node --check`, and `pytest test/plugins/test_plugin_conventions.py`.
5. `docs/qa/NETALERTXN-4/screenshots/host-toolbar.png` — Headless Chromium Playwright screenshot of the rendered 4-tab Network Map toolbar, search match count, 100-node synthetic scale selector, filter toggles, breadcrumb bar (`Focus: Internet / Router-1`), node preview cards, and bottom lazy-loaded tabs.
6. `docs/qa/NETALERTXN-4/message-to-reality-checker.md` — This requirement-to-evidence traceability manifest.

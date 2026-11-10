# Forensic Verification Proof Packet: NETALERTXN-6

**Ticket:** `NETALERTXN-6` — `[Plugin 1A / Revised SVG Core] Pure SVG Card Geometry (190x42px), Port/WiFi/Icon <defs> Symbols & Semantic Zoom Tiers`
**Requirement Traceability:** `REQ-SVG-CORE`, `REQ-SVG-DEFS`, `REQ-SVG-SEMANTIC-ZOOM`, `REQ-SECURITY-TEXTCONTENT`
**Dependencies:** `Parent: NETALERTXN-5`, `Depends on: NETALERTXN-4`

---

## 1. Requirement-to-Implementation & Proof Mapping

| Requirement / Scoped Action | Target File(s) & Line Numbers | Verification Proof Artifact |
| :--- | :--- | :--- |
| **1. `<svg class="nax-svg-canvas">` via `document.createElementNS` & Deduplicated `<defs>` Symbols**<br>- Constructs `<svg class="nax-svg-canvas">` strictly using `document.createElementNS('http://www.w3.org/2000/svg', ...)`<br>- Populates `<defs>` with connection medium symbols (`#nax-icon-wifi`, `#nax-icon-ethernet`, `#nax-icon-unknown`, `#nax-icon-hw`, `#nax-icon-cluster`, `#nax-icon-device-default`) and sanitized, deduplicated `<symbol>` definitions for unique `devIcon` graphics | `front/js/network-map-svg.js` (`L37-L162`, `L570-L824`, `L1802-L1854`) | `docs/qa/NETALERTXN-6/git-diff.patch`<br>`docs/qa/NETALERTXN-6/unit-test-results.txt`<br>`docs/qa/NETALERTXN-6/screenshots/svg-card-geometry.png` |
| **2. Fixed-Pitch (`190x42px`, `rx=8`) Pure SVG Card Geometry**<br>- Renders each node at constant world dimensions (`width="190"`, `height="42"`, `rx="8"`) regardless of leaf count (1 or 500)<br>- Status color accent bar (`online` `#00a65a`, `flapping` `#f39c12`, `sleeping` `#00c0ef`, `archived` `#808080`, `down` `#dd4b39`, `offline` `#808080`)<br>- Left port chip showing `portLabel` (`devParentPort`) + medium icon (`#nax-icon-wifi` when `devSSID !== ""`, `#nax-icon-ethernet` when numeric port, else `#nax-icon-unknown`)<br>- Sanitized device icon `<use>` tinted with status color, `devName` `<text>` bound strictly via `.textContent`, `fa-hard-drive` (`#nax-icon-hw`) badge when `devIsNetworkNodeDynamic == 1`, and `[+/-]` collapse button with child count | `front/js/network-map-svg.js` (`L38-L51`, `L178-L214`, `L826-L1088`) | `docs/qa/NETALERTXN-6/git-diff.patch`<br>`docs/qa/NETALERTXN-6/unit-test-results.txt`<br>`docs/qa/NETALERTXN-6/screenshots/svg-card-geometry.png` |
| **3. Cubic Bézier Links (`<path class="nax-svg-link">`) & Midpoint VLAN/SSID Labels**<br>- Colored by `getRelationshipConf(devParentRelType).color`<br>- `solid` for Ethernet, `dashed` (`stroke-dasharray="6,4"`) for WiFi, `dotted` (`stroke-dasharray="2,3"`) for Virtual<br>- Midpoint `<text class="nax-link-label">` badge for `devVlan/devSSID` | `front/js/network-map-svg.js` (`L319-L386`, `L1319-L1432`) | `docs/qa/NETALERTXN-6/git-diff.patch`<br>`docs/qa/NETALERTXN-6/unit-test-results.txt`<br>`docs/qa/NETALERTXN-6/screenshots/svg-card-geometry.png` |
| **4. Camera Pan/Zoom Transform & 3-Tier Semantic Zoom Classes**<br>- Applies `translate(tx, ty) scale(k)` to `<g class="nax-svg-viewport">`<br>- Toggles `.nax-zoom-macro` (`k < 0.45`), standard (`0.45 <= k <= 1.25`), and `.nax-zoom-detail` (`k > 1.25`, revealing `devLastIP`) | `front/js/network-map-svg.js` (`L44-L45`, `L1434-L1579`, `L2037-L2127`) | `docs/qa/NETALERTXN-6/git-diff.patch`<br>`docs/qa/NETALERTXN-6/unit-test-results.txt` |
| **5. Backward-Compatible Delegation in `front/js/network-tree.js`**<br>- Delegates `initTree()` and `toggleSubTree()` to `NaxMapHost` / `NaxSvgRenderer` when present while preserving fallback support for standalone tests | `front/js/network-tree.js` (`L137-L148`, `L383-L407`) | `docs/qa/NETALERTXN-6/git-diff.patch`<br>`docs/qa/NETALERTXN-6/unit-test-results.txt` |

---

## 2. Mandatory Unit Tests & Line Coverage Summary

Executed via `node --test --experimental-test-coverage test/unit/network_map_svg.test.js test/unit/network_map_svg_scale.test.js` (full raw output in `docs/qa/NETALERTXN-6/unit-test-results.txt`):

- **Total Tests:** `13 passed, 0 failed` (`duration_ms: 1147.31ms`)
- **Test Case 1 (Positive):** `NaxSvgRenderer` renders nodes with constant `width="190"` and `height="42"` regardless of whether leaf count is `1` or `500`, and outputs accurate port numbers, WiFi/Ethernet symbols, link dash styles, and `VLAN/SSID` edge labels (`test/unit/network_map_svg.test.js`).
- **Test Case 2 (Negative / Security):** Hostile `devName = '<script>alert(1)</script>'` and `devParentPort = '"><img onerror=alert(1)>'` are assigned via `.textContent` and produce `0` `<script>` or `<img>` elements in the SVG DOM (`test/unit/network_map_svg.test.js`).
- **Test Case 3 (Edge / Boundary):** Zoom scale transitions (`k = 0.2`, `k = 0.8`, `k = 1.6`) toggle `.nax-zoom-macro` and `.nax-zoom-detail` classes accurately; `1`-node topology (`Internet` only) renders with `0` links and valid centered camera transform (`test/unit/network_map_svg.test.js`).
- **Scoped File Coverage (all > 80% requirement):**
  - `front/js/network-map-svg.js`: **92.76%** line coverage (`83.19%` functions)
  - `front/js/network-tree.js`: **98.66%** line coverage (`100.00%` functions)
  - `test/unit/network_map_svg.test.js`: **100.00%** line coverage
  - `test/unit/network_map_svg_scale.test.js`: **100.00%** line coverage

---

## 3. Build & Syntax Check Verification

Full raw output in `docs/qa/NETALERTXN-6/build-check.txt`:
- `node --check front/js/network-map-svg.js front/js/network-tree.js test/unit/network_map_svg.test.js test/unit/network_map_svg_scale.test.js` -> `EXIT_CODE=0`

---

## 4. Proof Bundle Inventory (`docs/qa/NETALERTXN-6/`)

1. `docs/qa/NETALERTXN-6/git-diff.patch` — Unified diff of all Plugin 1 (`Revised SVG`) target files.
2. `docs/qa/NETALERTXN-6/changed-files-manifest.txt` — `sha256sum` and `wc -l` of all modified/created files and screenshots.
3. `docs/qa/NETALERTXN-6/unit-test-results.txt` — Unedited console output of `node --test --experimental-test-coverage test/unit/network_map_svg.test.js test/unit/network_map_svg_scale.test.js`.
4. `docs/qa/NETALERTXN-6/build-check.txt` — Unedited console output of `node --check`.
5. `docs/qa/NETALERTXN-6/screenshots/svg-card-geometry.png` — Headless Chromium Playwright screenshot showing crisp `190x42px` SVG node cards with status accent bars, port chips, WiFi/Ethernet symbols, hardware badges, cubic Bézier links, and `VLAN/SSID` midpoint labels.
6. `docs/qa/NETALERTXN-6/message-to-reality-checker.md` — This requirement-to-evidence traceability manifest.

# Forensic Verification Proof Packet: NETALERTXN-13

**Ticket:** `NETALERTXN-13` - `[Plugin 3B / HTML Nodes 30k Virtualization] Fixed-Size Recycled DOM Pool (<=150 Cards), Frustum Windowing & Cluster Drill-Down`
**Parent Epic:** `NETALERTXN-11` (`[Plugin 3 Epic / HTML Nodes Renderer]`)
**Requirement Traceability:** `REQ-HTML-POOL-150`, `REQ-HTML-QUADTREE-FRUSTUM`, `REQ-HTML-SUPER-CLUSTERS`, `REQ-HTML-RECYCLE-SCRUB`, `REQ-HTML-60FPS-BUDGET`

---

## 1. Requirement-to-Implementation Traceability

| Requirement | Implementation Details | Target File & Line Numbers | Verification Proof Artifact |
| :--- | :--- | :--- | :--- |
| **1. Fixed-Size Recycled DOM Pool (`POOL_SIZE = 150`) (`REQ-HTML-POOL-150`)** | Pre-allocates and strictly caps the `.nax-html-card` DOM pool at `POOL_SIZE = 150` elements (`runtime.cardPool`, `runtime.freePool`, `runtime.activeCardMap: Map<nodeId, HTMLElement>`), positioning active cards via GPU-composited `transform: translate3d(x, y, 0)` | `front/js/network-map-html.js` (`L39`, `L754-L785`, `L905-L919`, `L1055-L1057`, `L1539-L1579`) | `test/unit/network_map_html_scale.test.js` (`L37-L101`)<br>`docs/qa/NETALERTXN-13/screenshots/html-nodes-30k-pool.png` |
| **2. Quadtree Frustum Windowing & >150 Super-Node Clustering (`REQ-HTML-QUADTREE-FRUSTUM`, `REQ-HTML-SUPER-CLUSTERS`)** | Queries `layout.quadtree.queryRange(viewMinX, viewMinY, viewMaxX, viewMaxY)` on pan/zoom. When `> 150` nodes fall inside the frustum, groups excess leaf nodes into Super-Node Cluster cards (`+N devices` grouped by SSID/VLAN/Port range) and draws macro summary points on `<canvas class="nax-html-links-canvas">` so live `.nax-html-card` count never exceeds `150` | `front/js/network-map-html.js` (`L1343-L1534`, `L1704-L1717`, `L1759-L1834`) | `test/unit/network_map_html_scale.test.js` (`L62-L101`)<br>`docs/qa/NETALERTXN-13/screenshots/html-nodes-30k-pool.png` |
| **3. Inline Cluster Pagination & 1-Click Subtree Focus (`REQ-HTML-SUPER-CLUSTERS`)** | Supports inline cluster pagination (`◀ 1-25 of N ▶` via `data-cluster-action="prev|next"`) and 1-click / Shift-click / double-click subtree focus synced with `#naxMapBreadcrumb`, `#hover-box` (`buildHoverNodeHtml`), and `handleNodeClick` | `front/js/network-map-html.js` (`L833-L850`, `L1124-L1145`, `L1887-L1994`) | `test/unit/network_map_html_scale.test.js` (`L103-L177`)<br>`docs/qa/NETALERTXN-13/unit-test-results.txt` |
| **4. Recycled Card Attribute & Script Scrubbing (`REQ-HTML-RECYCLE-SCRUB`)** | `resetPooledCard(card)` and `bindCardToNode(card, layoutNode, state)` scrub all `ALL_CARD_DATA_ATTRS`, custom `data-*` attributes, `on*` attributes, `dataset` keys, classes, and child text/HTML before re-binding a pooled card from Device A to Device B | `front/js/network-map-html.js` (`L49-L78`, `L924-L984`, `L1017-L1189`) | `test/unit/network_map_html_scale.test.js` (`L183-L303`)<br>`docs/qa/NETALERTXN-13/unit-test-results.txt` |
| **5. Sub-16ms Viewport Pan/Zoom Budget at N = 30,000 (`REQ-HTML-60FPS-BUDGET`)** | Executes `panBy`, `zoomIn`, `zoomOut`, and `setViewport` frustum updates at `N = 30,000` nodes in `~0.9-1.5 ms` average (`< 16 ms` / `>= 60 FPS`) | `front/js/network-map-html.js` (`L1759-L1834`, `L2119-L2172`) | `test/unit/network_map_html_scale.test.js` (`L308-L355`)<br>`docs/qa/NETALERTXN-13/screenshots/html-nodes-30k-pool.png` |

---

## 2. Mandatory Unit Tests & Line Coverage Summary

Executed via `node --test --experimental-test-coverage test/unit/network_map_html_scale.test.js` (raw output in `docs/qa/NETALERTXN-13/unit-test-results.txt`):

- **Total Tests:** `3 passed, 0 failed`
- **Scoped File Coverage (exceeds >= 80% requirement):**
  - `front/js/network-map-html.js`: **88.83%** line coverage (`85.59%` functions) in standalone `NETALERTXN-13` run; **94.23%** line coverage (`90.27%` functions) when combined with `test/unit/network_map_html.test.js`
  - `test/unit/network_map_html_scale.test.js`: **100.00%** line coverage

---

## 3. Build & Syntax Check Verification

Raw output in `docs/qa/NETALERTXN-13/build-check.txt`:
- `node --check front/js/network-map-html.js test/unit/network_map_html.test.js test/unit/network_map_html_scale.test.js` -> `EXIT_CODE=0`

---

## 4. Proof Bundle Inventory (`docs/qa/NETALERTXN-13/`)

1. `docs/qa/NETALERTXN-13/git-diff.patch` - Unified diff scoped to `front/js/network-map-html.js`, `test/unit/network_map_html.test.js`, and `test/unit/network_map_html_scale.test.js`.
2. `docs/qa/NETALERTXN-13/changed-files-manifest.txt` - `sha256sum` and `wc -l` of all modified/created files and screenshots.
3. `docs/qa/NETALERTXN-13/unit-test-results.txt` - Raw console output of `node --test --experimental-test-coverage test/unit/network_map_html_scale.test.js`.
4. `docs/qa/NETALERTXN-13/build-check.txt` - Raw console output of `node --check`.
5. `docs/qa/NETALERTXN-13/screenshots/html-nodes-30k-pool.png` - Headless Chromium Playwright screenshot of the HTML Nodes tab at `30,000` nodes verifying `22 / 150` mounted `.nax-html-card` elements (`<= 150` pool cap), `16` Super-Node Clusters, and `1.00 ms` (`< 16 ms` / `60 FPS`) pan/zoom frame time.
6. `docs/qa/NETALERTXN-13/message-to-reality-checker.md` - This forensic verification manifest.

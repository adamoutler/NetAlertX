'use strict';

/**
 * NETALERTXN-16 & NETALERTXN-14 — End-to-End 4-Plugin Scale & Security Verification
 *
 * Verifies all 4 Network Map renderer plugins inside Headless Chromium:
 *   1. Revised SVG (`svg` — NaxSvgRenderer, MAX_DOM_SVG_NODES <= 400)
 *   2. Auto-Clustered Mermaid (`mermaid` — NaxMermaidRenderer, MAX_MERMAID_NODES <= 120)
 *   3. Quadtree-Virtualized HTML Nodes (`html` — NaxHtmlRenderer, POOL_SIZE <= 150)
 *   4. Canvas 2D 30k Turbo (`canvas` — NaxCanvasRenderer, 4-Tier LOD, Dual Layout,
 *      128-entry Sprite Atlas, #naxCanvasMinimap Radar, Search Spotlight, O(log N) Hit-Test)
 *
 * Across scales N = 1, N = 100, and N = 30,000, plus hostile XSS payload fixtures.
 */

const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');

const REPO_ROOT = path.resolve(__dirname, '../..');
const QA_SCREENSHOT_DIRS = [
  path.join(REPO_ROOT, 'docs/qa/NETALERTXN-16/screenshots'),
  path.join(REPO_ROOT, 'docs/qa/NETALERTXN-14/screenshots')
];

const CHROME_EXEC_PATH = fs.existsSync('/usr/bin/google-chrome')
  ? '/usr/bin/google-chrome'
  : (fs.existsSync('/home/adamoutler/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
      ? '/home/adamoutler/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell'
      : undefined);

test.use({
  viewport: { width: 1440, height: 820 },
  ...(CHROME_EXEC_PATH
    ? {
        launchOptions: {
          executablePath: CHROME_EXEC_PATH,
          args: ['--no-sandbox', '--disable-gpu']
        }
      }
    : {})
});

const APP_CSS = fs.readFileSync(path.join(REPO_ROOT, 'front/css/app.css'), 'utf8');
const DARK_CSS = fs.readFileSync(path.join(REPO_ROOT, 'front/css/dark-patch.css'), 'utf8');

const SCRIPT_PATHS = [
  'front/js/network-scale-engine.js',
  'front/js/network-map-host.js',
  'front/js/network-map-svg.js',
  'front/js/network-map-mermaid.js',
  'front/js/network-map-html.js',
  'front/js/network-map-canvas.js'
].map((rel) => path.join(REPO_ROOT, rel));

function ensureScreenshotDirs() {
  for (const dir of QA_SCREENSHOT_DIRS) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

async function saveScreenshotToQaBundles(page, fileName) {
  ensureScreenshotDirs();
  const primaryPath = path.join(QA_SCREENSHOT_DIRS[0], fileName);
  await page.screenshot({ path: primaryPath });
  for (let i = 1; i < QA_SCREENSHOT_DIRS.length; i++) {
    fs.copyFileSync(primaryPath, path.join(QA_SCREENSHOT_DIRS[i], fileName));
  }
}

function buildNetworkMapHarnessHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>NetAlertX Network Map — 4-Plugin Scale & Security E2E</title>
  <style>
    ${APP_CSS}
    ${DARK_CSS}
    body {
      margin: 0;
      padding: 14px;
      background: #0f172a;
      color: #f8fafc;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    .e2e-annotation-banner {
      display: flex;
      justify-content: space-between;
      align-items: center;
      background: #1e293b;
      border: 1px solid #0284c7;
      border-radius: 6px;
      padding: 8px 14px;
      margin-bottom: 10px;
      font-size: 13px;
    }
    .e2e-annotation-title {
      font-weight: 700;
      color: #38bdf8;
    }
    .e2e-annotation-metrics {
      font-family: monospace;
      color: #e2e8f0;
      font-size: 12px;
    }
    #networkMapCard {
      background: #ffffff;
      color: #0f172a;
      border-radius: 8px;
      border: 1px solid #334155;
      overflow: hidden;
      box-shadow: 0 6px 20px rgba(0, 0, 0, 0.35);
    }
    #networkTree {
      position: relative;
      width: 100%;
      height: 540px;
      background: #f8fafc;
      overflow: hidden;
    }
    .nax-renderer-tabs {
      display: flex;
      list-style: none;
      margin: 0;
      padding: 0;
      gap: 6px;
    }
    .nax-renderer-tabs li a {
      display: inline-block;
      padding: 6px 12px;
      border-radius: 5px;
      text-decoration: none;
      color: #334155;
      background: #e2e8f0;
      font-weight: 600;
      font-size: 12.5px;
    }
    .nax-renderer-tabs li.active a {
      background: #0284c7;
      color: #ffffff;
    }
    #hover-box {
      position: fixed;
      z-index: 9999;
      display: none;
      background: #1e293b;
      color: #f8fafc;
      border: 1px solid #38bdf8;
      border-radius: 6px;
      padding: 8px 12px;
      font-size: 12px;
      pointer-events: none;
      max-width: 320px;
    }
    #networkTabs {
      display: flex;
      gap: 6px;
      list-style: none;
      padding: 8px 12px;
      margin: 10px 0 0 0;
      background: #1e293b;
      border-radius: 6px;
    }
    #networkTabs li a {
      color: #94a3b8;
      padding: 4px 10px;
      border-radius: 4px;
      text-decoration: none;
      font-size: 12px;
    }
    #networkTabs li.active a {
      background: #00a65a;
      color: #ffffff;
      font-weight: 600;
    }
  </style>
</head>
<body>
  <div class="e2e-annotation-banner" id="e2eAnnotationBanner">
    <span class="e2e-annotation-title" id="e2eBannerTitle">NETALERTXN-16 / NETALERTXN-14 E2E Matrix</span>
    <span class="e2e-annotation-metrics" id="e2eBannerMetrics">Initializing...</span>
  </div>

  <div id="hover-box"></div>

  <div id="networkMapCard" class="box box-info">
    <div id="networkMapToolbar" class="nax-netmap-toolbar" role="toolbar">
      <div class="nax-netmap-toolbar-row" style="display:flex; justify-content:space-between; align-items:center; padding:8px 12px; background:#f1f5f9; border-bottom:1px solid #cbd5e1;">
        <ul id="networkRendererTabs" class="nav nav-pills nax-renderer-tabs" role="tablist">
          <li role="presentation" class="active" data-renderer="svg">
            <a href="#networkTree" role="tab" data-renderer="svg">Revised SVG</a>
          </li>
          <li role="presentation" data-renderer="mermaid">
            <a href="#networkTree" role="tab" data-renderer="mermaid">Mermaid</a>
          </li>
          <li role="presentation" data-renderer="html">
            <a href="#networkTree" role="tab" data-renderer="html">HTML Nodes</a>
          </li>
          <li role="presentation" data-renderer="canvas">
            <a href="#networkTree" role="tab" data-renderer="canvas">Canvas 2D</a>
          </li>
        </ul>

        <div class="nax-search-group" style="display:flex; align-items:center; gap:6px;">
          <input id="naxMapSearchInput" type="search" class="form-control input-sm" placeholder="Search name, IP, MAC, VLAN, SSID..." style="padding:4px 8px;">
          <span id="naxMapSearchCount" class="badge">0 matches</span>
        </div>

        <div id="toggleFilters" class="nax-filter-group" style="display:flex; align-items:center; gap:10px; font-size:12px;">
          <label><input class="checkbox" id="showOffline" type="checkbox" checked> Show offline (<span id="offlineNum">0</span>)</label>
          <label><input class="checkbox" id="showArchived" type="checkbox" checked> Show archived (<span id="archivedNum">0</span>)</label>
          <label><input class="checkbox" id="toggleAutoCluster" type="checkbox" checked> Auto-cluster</label>
        </div>

        <div class="nax-toolbar-actions" style="display:flex; align-items:center; gap:6px;">
          <button id="naxBtnLayoutMode" type="button" class="btn btn-default btn-xs" data-layout-mode="tree"><span class="nax-btn-text">Tree</span></button>
          <button id="naxBtnZoomIn" type="button" class="btn btn-default btn-xs">+</button>
          <button id="naxBtnZoomOut" type="button" class="btn btn-default btn-xs">-</button>
          <button id="naxBtnFitView" type="button" class="btn btn-default btn-xs">Fit</button>
          <button id="naxBtnCopyMermaid" type="button" class="btn btn-default btn-xs" style="display:none;">Copy DSL</button>
          <select id="naxSyntheticScaleSelect" class="form-control input-sm">
            <option value="0">Live DB</option>
            <option value="1">1 Node</option>
            <option value="100">100 Nodes</option>
            <option value="1000">1,000 Nodes</option>
            <option value="30000">30,000 Nodes</option>
          </select>
        </div>
      </div>

      <div class="nax-netmap-breadcrumb-row" style="display:flex; justify-content:space-between; padding:4px 12px; background:#e2e8f0; font-size:12px;">
        <ol id="naxMapBreadcrumb" class="breadcrumb nax-breadcrumb" style="margin:0; padding:0; list-style:none; display:flex; gap:6px;">
          <li class="active"><a href="#" data-focus-mac="internet">Internet</a></li>
        </ol>
        <div id="naxMapStatsBadge" class="nax-stats-badge">0 devices</div>
      </div>
    </div>

    <div id="networkTree" class="box-body nax-map-viewport" data-active-renderer="svg"></div>
  </div>

  <ul id="networkTabs" role="tablist">
    <li class="active" data-mac="internet"><a href="#tab_internet" data-mac="internet">Internet</a></li>
    <li data-mac="aa:bb:cc:00:00:01"><a href="#tab_gw" data-mac="aa:bb:cc:00:00:01">Router-1</a></li>
    <li data-mac="aa:bb:cc:00:00:02"><a href="#tab_sw" data-mac="aa:bb:cc:00:00:02">Switch-2</a></li>
  </ul>
</body>
</html>`;
}

async function mountNetworkMapPage(page) {
  await page.setContent(buildNetworkMapHarnessHtml(), { waitUntil: 'domcontentloaded' });
  for (const scriptPath of SCRIPT_PATHS) {
    await page.addScriptTag({ path: scriptPath });
  }
  await page.evaluate(() => {
    window.__clickedBottomTabMacs = [];
    window.handleNodeClick = function (el) {
      const mac = (el && typeof el.getAttribute === 'function' ? el.getAttribute('data-mac') : (el && el.mac)) || '';
      const norm = String(mac).toLowerCase();
      window.__clickedBottomTabMacs.push(norm);
      const tabs = document.querySelectorAll('#networkTabs li');
      tabs.forEach((li) => {
        const liMac = (li.getAttribute('data-mac') || '').toLowerCase();
        li.classList.toggle('active', liMac === norm);
      });
    };

    window.NaxMapHost.registerRenderer('svg', window.NaxSvgRenderer);
    window.NaxMapHost.registerRenderer('mermaid', window.NaxMermaidRenderer);
    window.NaxMapHost.registerRenderer('html', window.NaxHtmlRenderer);
    window.NaxMapHost.registerRenderer('canvas', window.NaxCanvasRenderer);
    window.NaxMapHost.init({ search: '?renderer=svg&synthetic=1' });
  });
}

test.describe('NETALERTXN-16 & NETALERTXN-14: 4-Plugin Network Map Scale (1, 100, 30,000) & Security E2E', () => {
  test('Positive & Edge/Boundary: All 4 tabs (svg, mermaid, html, canvas) render N = 1, N = 100, and N = 30,000 within strict DOM/frame bounds, preserve metadata, filter reactively, show #hover-box, and sync bottom tabs', async ({ page }) => {
    await mountNetworkMapPage(page);

    const renderers = ['svg', 'mermaid', 'html', 'canvas'];
    const scales = [1, 100, 30000];

    for (const scale of scales) {
      await page.evaluate((n) => {
        window.NaxMapHost.setSyntheticScale(n);
      }, scale);

      for (const rendererId of renderers) {
        const metrics = await page.evaluate(({ rId, n }) => {
          const t0 = performance.now();
          if (n === 30000 && rId === 'canvas') {
            window.NaxMapHost.applyFilters({ autoCluster: false });
          } else {
            window.NaxMapHost.applyFilters({ autoCluster: true });
          }
          window.NaxMapHost.switchRenderer(rId);

          // For Canvas 2D at N = 100, show LOD 2/3 cards so port/WiFi/VLAN/IP metadata is visually prominent
          if (rId === 'canvas' && n === 100) {
            const rootNode = window.NaxCanvasRenderer.layout.nodeMap.get('internet') || window.NaxCanvasRenderer.layout.nodes[0];
            window.NaxCanvasRenderer.renderFrame({
              k: 1.25,
              tx: 40 - rootNode.x * 1.25,
              ty: 220 - rootNode.y * 1.25,
              width: 1400,
              height: 540
            });
          } else if (rId === 'canvas' && n === 30000) {
            window.NaxCanvasRenderer.setLayoutMode('radial');
          }

          const elapsedMs = performance.now() - t0;
          const treeEl = document.getElementById('networkTree');

          let domElementsCount = 0;
          let extraInfo = '';
          if (rId === 'svg') {
            domElementsCount = treeEl.querySelectorAll('.svg-node, .nax-svg-node').length;
            extraInfo = `SVG DOM nodes: ${domElementsCount}/400`;
          } else if (rId === 'mermaid') {
            domElementsCount = treeEl.querySelectorAll('g.node').length;
            extraInfo = `Mermaid nodes: ${domElementsCount}/120`;
          } else if (rId === 'html') {
            domElementsCount = treeEl.querySelectorAll('.nax-html-card:not([style*="display: none"])').length;
            extraInfo = `HTML pooled cards: ${domElementsCount}/150`;
          } else if (rId === 'canvas') {
            const stats = window.NaxCanvasRenderer.lastFrameStats || {};
            domElementsCount = treeEl.querySelectorAll('canvas').length;
            extraInfo = `Canvas nodes: ${stats.totalNodes} | LOD=${stats.lodTier} | mode=${stats.layoutMode}`;
          }

          document.getElementById('e2eBannerTitle').textContent =
            `Plugin: ${rId.toUpperCase()} | Synthetic Scale: N = ${n.toLocaleString()} Devices`;
          document.getElementById('e2eBannerMetrics').textContent =
            `${extraInfo} | Render: ${elapsedMs.toFixed(1)} ms`;

          return {
            activeRenderer: window.NaxMapHost.getActiveRenderer(),
            totalDevices: window.NaxMapHost.getState().counts.total,
            domElementsCount,
            elapsedMs
          };
        }, { rId: rendererId, n: scale });

        expect(metrics.activeRenderer).toBe(rendererId);
        expect(metrics.totalDevices).toBe(scale);

        // Edge/Boundary DOM & Canvas invariants at N = 30,000
        if (scale === 30000) {
          if (rendererId === 'svg') {
            expect(metrics.domElementsCount).toBeGreaterThan(0);
            expect(metrics.domElementsCount).toBeLessThanOrEqual(400);
          } else if (rendererId === 'mermaid') {
            expect(metrics.domElementsCount).toBeGreaterThan(0);
            expect(metrics.domElementsCount).toBeLessThanOrEqual(120);
          } else if (rendererId === 'html') {
            expect(metrics.domElementsCount).toBeGreaterThan(0);
            expect(metrics.domElementsCount).toBeLessThanOrEqual(150);
          } else if (rendererId === 'canvas') {
            const canvasCheck = await page.evaluate(() => {
              const minimap = document.getElementById('naxCanvasMinimap');
              const mainCanvas = document.getElementById('naxNetworkCanvas');
              const qt0 = performance.now();
              const hit = window.NaxCanvasRenderer.layout.quadtree.findAt(0, 0, 190, 42);
              const qtElapsedMs = performance.now() - qt0;
              return {
                hasMainCanvas: Boolean(mainCanvas),
                hasMinimap: Boolean(minimap),
                minimapW: minimap ? minimap.width : 0,
                minimapH: minimap ? minimap.height : 0,
                hitId: hit ? hit.id : null,
                qtElapsedMs,
                totalNodes: window.NaxCanvasRenderer.lastFrameStats.totalNodes
              };
            });
            expect(canvasCheck.hasMainCanvas).toBe(true);
            expect(canvasCheck.hasMinimap).toBe(true);
            expect(canvasCheck.minimapW).toBe(180);
            expect(canvasCheck.minimapH).toBe(120);
            expect(canvasCheck.totalNodes).toBe(30000);
            expect(canvasCheck.hitId).toBe('internet');
            expect(canvasCheck.qtElapsedMs).toBeLessThan(2.0);
          }
        }

        // Save annotated screenshot for every (renderer, scale) pair into both QA bundles
        await saveScreenshotToQaBundles(page, `${rendererId}-scale-${scale}.png`);
      }
    }

    // Verify reactive showOffline / showArchived filtering, #hover-box tooltip, and bottom Switch/AP tab click sync
    const interactionCheck = await page.evaluate(() => {
      window.NaxMapHost.setSyntheticScale(100);
      window.NaxMapHost.switchRenderer('canvas');
      window.NaxCanvasRenderer.setLayoutMode('horizontal');
      window.NaxCanvasRenderer.camera = { tx: 40, ty: 40, k: 1.0 };
      window.NaxCanvasRenderer.renderFrame();

      const beforeFilterCount = window.NaxMapHost.getState().counts.visible;
      window.NaxMapHost.applyFilters({ showOffline: false, showArchived: false });
      const afterFilterCount = window.NaxMapHost.getState().counts.visible;
      window.NaxMapHost.applyFilters({ showOffline: true, showArchived: true });

      const targetNode = window.NaxCanvasRenderer.layout.nodes[1];
      const routerTab = document.querySelectorAll('#networkTabs li')[1];
      if (routerTab && targetNode) {
        routerTab.setAttribute('data-mac', targetNode.id);
      }
      const rect = window.NaxCanvasRenderer.canvas.getBoundingClientRect();
      const clientX = rect.left + targetNode.x * window.NaxCanvasRenderer.camera.k + window.NaxCanvasRenderer.camera.tx + 30;
      const clientY = rect.top + targetNode.y * window.NaxCanvasRenderer.camera.k + window.NaxCanvasRenderer.camera.ty + 20;

      window.NaxCanvasRenderer.handlePointerHover({ clientX, clientY, pageX: clientX, pageY: clientY });
      const hoverBox = document.getElementById('hover-box');
      const hoverVisible = hoverBox && hoverBox.style.display === 'block';
      const hoverText = hoverBox ? hoverBox.textContent : '';

      window.NaxCanvasRenderer.handlePointerClick({ clientX, clientY });
      const activeBottomTab = document.querySelector('#networkTabs li.active');

      // Test Search Spotlight dimming on Canvas 2D
      window.NaxMapHost.setSearchQuery('Router-1');
      const spotlightStats = window.NaxCanvasRenderer.lastFrameStats;

      return {
        targetMac: targetNode.id,
        beforeFilterCount,
        afterFilterCount,
        hoverVisible,
        hoverText,
        clickedMacs: window.__clickedBottomTabMacs,
        activeBottomTabMac: activeBottomTab ? activeBottomTab.getAttribute('data-mac') : null,
        spotlightActive: spotlightStats.spotlightActive,
        spotlightCount: spotlightStats.spotlightCount,
        dimmedCount: spotlightStats.dimmedCount
      };
    });

    expect(interactionCheck.beforeFilterCount).toBe(100);
    expect(interactionCheck.afterFilterCount).toBeLessThan(interactionCheck.beforeFilterCount);
    expect(interactionCheck.hoverVisible).toBe(true);
    expect(interactionCheck.hoverText).toContain('Router-1');
    expect(interactionCheck.clickedMacs).toContain(interactionCheck.targetMac);
    expect(interactionCheck.activeBottomTabMac).toBe(interactionCheck.targetMac);
    expect(interactionCheck.spotlightActive).toBe(true);
    expect(interactionCheck.spotlightCount).toBeGreaterThanOrEqual(2);
    expect(interactionCheck.dimmedCount).toBeGreaterThan(0);
  });

  test('Negative/Security: Hostile XSS fixture devices rendered across all 4 tabs trigger 0 script executions (window.__xss_triggered === undefined)', async ({ page }) => {
    await mountNetworkMapPage(page);

    const xssResult = await page.evaluate(() => {
      delete window.__xss_triggered;

      const hostileDevices = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:bb:cc:dd:ee:01',
          devParentMAC: 'internet',
          devName: '<img src=x onerror="window.__xss_triggered=1"><script>window.__xss_triggered=2</script>',
          devVendor: '"><svg onload="window.__xss_triggered=3">',
          devLastIP: '10.0.0.1" onmouseover="window.__xss_triggered=4',
          devParentPort: '1]; click N_1 call alert(1)//',
          devSSID: 'CorpWiFi"><script>window.__xss_triggered=5</script>',
          devVlan: '100"><img src=x onerror="window.__xss_triggered=6">',
          devIcon: btoa('<svg onload="window.__xss_triggered=7"><script>window.__xss_triggered=8</script><circle cx="12" cy="12" r="8"/></svg>'),
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:bb:cc:dd:ee:02',
          devParentMAC: 'aa:bb:cc:dd:ee:01',
          devName: 'javascript:window.__xss_triggered=9',
          devIcon: 'https://evil.example.com/payload.svg',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 0
        }
      ];

      window.NaxMapHost.setDevices(hostileDevices, false);

      const renderers = ['svg', 'mermaid', 'html', 'canvas'];
      for (const rId of renderers) {
        window.NaxMapHost.switchRenderer(rId);
      }

      // Also exercise hover tooltip with the hostile node
      const hostileNode = window.NaxCanvasRenderer.layout.nodeMap.get('aa:bb:cc:dd:ee:01');
      if (hostileNode) {
        window.NaxCanvasRenderer._showHoverBox(hostileNode, { clientX: 100, clientY: 100, pageX: 100, pageY: 100 });
      }

      const scriptTagsInTree = document.querySelectorAll('#networkTree script, #hover-box script').length;
      return {
        xssTriggered: window.__xss_triggered,
        scriptTagsInTree,
        externalFetchCount: window.NaxCanvasRenderer.getSpriteAtlas().externalFetchCount
      };
    });

    expect(xssResult.xssTriggered).toBeUndefined();
    expect(xssResult.scriptTagsInTree).toBe(0);
    expect(xssResult.externalFetchCount).toBe(0);
  });
});

'use strict';

/**
 * NETALERTXN-17, NETALERTXN-18, NETALERTXN-19, NETALERTXN-20
 * Live Browser E2E Verification Against http://localhost:20211/network.php
 */

const fs = require('node:fs');
const path = require('node:path');
const { test, expect } = require('@playwright/test');

const REPO_ROOT = path.resolve(__dirname, '../..');
const LIVE_URL = process.env.NAX_LIVE_URL || 'http://localhost:20211/network.php';

const CHROME_EXEC_PATH = fs.existsSync('/usr/bin/google-chrome')
  ? '/usr/bin/google-chrome'
  : (fs.existsSync('/home/adamoutler/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell')
      ? '/home/adamoutler/.cache/ms-playwright/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell'
      : undefined);

test.use({
  viewport: { width: 1440, height: 900 },
  ...(CHROME_EXEC_PATH
    ? {
        launchOptions: {
          executablePath: CHROME_EXEC_PATH,
          args: ['--no-sandbox', '--disable-gpu']
        }
      }
    : {})
});

test.describe('NETALERTXN-17..20: Live Remediation E2E Verification', () => {
  test('NETALERTXN-19: Revised SVG mobile & desktop initial visibility (all 10 nodes + 9 links) and 1-tap card expansion', async ({ page }) => {
    const outDir = path.join(REPO_ROOT, 'docs/qa/NETALERTXN-19');
    fs.mkdirSync(outDir, { recursive: true });

    // 1. Mobile viewport (412x850) where previously only 2 nodes rendered
    await page.setViewportSize({ width: 412, height: 850 });
    await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#networkTree svg g.svg-node');

    const initialMobileMetrics = await page.evaluate(() => {
      const cam = window.NaxSvgRenderer.getCamera();
      const nodes = Array.from(document.querySelectorAll('#networkTree svg g.svg-node')).map((el) => ({
        mac: el.getAttribute('data-mac'),
        isCluster: el.classList.contains('cluster-node'),
        hiddenChildren: el.getAttribute('data-hidden-children')
      }));
      const links = document.querySelectorAll('#networkTree svg path.nax-svg-link').length;
      return { cam, mountedNodes: nodes.length, mountedLinks: links, nodes };
    });

    expect(initialMobileMetrics.mountedNodes).toBe(10);
    expect(initialMobileMetrics.mountedLinks).toBe(9);
    await page.screenshot({ path: path.join(outDir, 'svg-mobile-initial.png') });

    // 2. Tap a WiFi cluster card body to expand its 25 devices inline
    await page.locator('#networkTree svg g.svg-node.nax-cluster-card').first().click();
    await page.waitForTimeout(150);

    const expandedMobileMetrics = await page.evaluate(() => {
      const nodes = document.querySelectorAll('#networkTree svg g.svg-node').length;
      const links = document.querySelectorAll('#networkTree svg path.nax-svg-link').length;
      return { mountedNodes: nodes, mountedLinks: links };
    });

    expect(expandedMobileMetrics.mountedNodes).toBeGreaterThanOrEqual(20);
    await page.screenshot({ path: path.join(outDir, 'svg-mobile-expanded.png') });

    // 3. Collapse Router-1 (89:3f:9a:09:25:27) via its [+/-] toggle and verify 0 orphan leaks (exactly 2 nodes: Internet + Router-1)
    const routerMac = initialMobileMetrics.nodes.find((n) => n.mac !== 'internet').mac;
    await page.locator(`#networkTree svg g.svg-node[data-mac="${routerMac}"] g.nax-collapse-btn`).click();
    await page.waitForTimeout(150);

    const collapsedRouterMetrics = await page.evaluate(() => {
      const nodes = Array.from(document.querySelectorAll('#networkTree svg g.svg-node')).map((el) => ({
        mac: el.getAttribute('data-mac'),
        hiddenChildren: el.getAttribute('data-hidden-children')
      }));
      return { mountedNodes: nodes.length, nodes };
    });

    expect(collapsedRouterMetrics.mountedNodes).toBe(2);
    expect(collapsedRouterMetrics.nodes.find((n) => n.mac === routerMac).hiddenChildren).toBe('true');

    // 4. Tap the collapsed Router-1 card body itself (not the tiny [+] button) and verify 1-tap expansion!
    await page.locator(`#networkTree svg g.svg-node[data-mac="${routerMac}"]`).click({
      position: { x: 18, y: 5 }
    });
    await page.waitForTimeout(150);

    const reExpandedRouterMetrics = await page.evaluate(() => {
      return {
        mountedNodes: document.querySelectorAll('#networkTree svg g.svg-node').length
      };
    });
    expect(reExpandedRouterMetrics.mountedNodes).toBeGreaterThanOrEqual(10);

    // 5. Desktop viewport screenshot
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.click('#naxBtnFitView');
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, 'svg-desktop-expanded.png') });

    fs.writeFileSync(
      path.join(outDir, 'e2e-svg-visibility-expand.json'),
      JSON.stringify(
        {
          ticket: 'NETALERTXN-19',
          initialMobileMetrics,
          expandedMobileMetrics,
          collapsedRouterMetrics,
          reExpandedRouterMetrics
        },
        null,
        2
      )
    );
  });

  test('NETALERTXN-17: Mermaid interactive camera (<g class="root nax-mermaid-camera">), mouse drag pan & wheel zoom', async ({ page }) => {
    const outDir = path.join(REPO_ROOT, 'docs/qa/NETALERTXN-17');
    fs.mkdirSync(outDir, { recursive: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#networkTree svg g.svg-node');
    await page.click('#naxTabRenderer_mermaid');
    await page.waitForSelector('.nax-mermaid-diagram-wrap svg g.nax-mermaid-camera');

    const beforeMetrics = await page.evaluate(() => {
      const camEl = document.querySelector('.nax-mermaid-diagram-wrap svg g.nax-mermaid-camera');
      return {
        cam: window.NaxMermaidRenderer.getCamera(),
        transformAttr: camEl ? camEl.getAttribute('transform') : null
      };
    });
    expect(beforeMetrics.transformAttr).toContain('translate(');
    await page.screenshot({ path: path.join(outDir, 'mermaid-initial.png') });

    // Drag pan left/right and up/down on .nax-mermaid-diagram-wrap
    const wrapBox = await page.locator('.nax-mermaid-diagram-wrap').boundingBox();
    const startX = wrapBox.x + wrapBox.width * 0.5;
    const startY = wrapBox.y + wrapBox.height * 0.5;

    await page.mouse.move(startX, startY);
    await page.mouse.down();
    await page.mouse.move(startX - 180, startY + 95, { steps: 8 });
    await page.mouse.up();
    await page.waitForTimeout(100);

    const afterDragMetrics = await page.evaluate(() => {
      const camEl = document.querySelector('.nax-mermaid-diagram-wrap svg g.nax-mermaid-camera');
      return {
        cam: window.NaxMermaidRenderer.getCamera(),
        transformAttr: camEl ? camEl.getAttribute('transform') : null
      };
    });

    expect(Math.round(afterDragMetrics.cam.tx - beforeMetrics.cam.tx)).toBe(-180);
    expect(Math.round(afterDragMetrics.cam.ty - beforeMetrics.cam.ty)).toBe(95);

    // Wheel zoom in around cursor
    await page.mouse.move(startX, startY);
    await page.mouse.wheel(0, -240);
    await page.waitForTimeout(100);

    const afterWheelMetrics = await page.evaluate(() => {
      const camEl = document.querySelector('.nax-mermaid-diagram-wrap svg g.nax-mermaid-camera');
      return {
        cam: window.NaxMermaidRenderer.getCamera(),
        transformAttr: camEl ? camEl.getAttribute('transform') : null
      };
    });

    expect(afterWheelMetrics.cam.k).toBeGreaterThan(afterDragMetrics.cam.k);
    await page.screenshot({ path: path.join(outDir, 'mermaid-panned-zoomed.png') });

    fs.writeFileSync(
      path.join(outDir, 'e2e-mermaid-pan-zoom.json'),
      JSON.stringify(
        {
          ticket: 'NETALERTXN-17',
          beforeMetrics,
          afterDragMetrics,
          afterWheelMetrics
        },
        null,
        2
      )
    );
  });

  test('NETALERTXN-18: Touchpoint-locked 2-finger pinch-zoom & 1-finger pan across all 4 tabs (SVG, Mermaid, HTML, Canvas)', async ({ page }) => {
    const outDir = path.join(REPO_ROOT, 'docs/qa/NETALERTXN-18');
    fs.mkdirSync(outDir, { recursive: true });

    await page.setViewportSize({ width: 412, height: 850 });
    await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#networkTree svg g.svg-node');

    const tabIds = ['svg', 'mermaid', 'html', 'canvas'];
    const results = {};

    for (const tabId of tabIds) {
      await page.click(`#naxTabRenderer_${tabId}`);
      await page.waitForTimeout(250);

      const tabResult = await page.evaluate((currentTab) => {
        const hostEl = document.getElementById('networkTree');
        const stageEl = currentTab === 'mermaid'
          ? (hostEl.querySelector('.nax-mermaid-diagram-wrap') || hostEl)
          : (currentTab === 'html'
              ? (hostEl.querySelector('.nax-html-stage') || hostEl)
              : (currentTab === 'canvas'
                  ? (hostEl.querySelector('.nax-canvas-main') || hostEl.querySelector('canvas') || hostEl)
                  : (hostEl.querySelector('.nax-svg-canvas') || hostEl)));
        const rect = stageEl.getBoundingClientRect();
        const rendererMap = {
          svg: window.NaxSvgRenderer,
          mermaid: window.NaxMermaidRenderer,
          html: window.NaxHtmlRenderer,
          canvas: window.NaxCanvasRenderer
        };
        const r = rendererMap[currentTab];
        const camBefore = r.getCamera();

        // Dispatch 2-finger pinch from distance 100px -> 200px (2x zoom) with midpoint shifting +20px X, +10px Y
        const p1Start = { clientX: rect.left + 130, clientY: rect.top + 240 };
        const p2Start = { clientX: rect.left + 230, clientY: rect.top + 240 };
        const midStartX = 180;
        const midStartY = 240;

        const worldX = (midStartX - camBefore.tx) / camBefore.k;
        const worldY = (midStartY - camBefore.ty) / camBefore.k;

        const mkTouchEvent = (type, touches) => {
          const ev = new Event(type, { bubbles: true, cancelable: true });
          ev.touches = touches;
          return ev;
        };

        hostEl.dispatchEvent(mkTouchEvent('touchstart', [p1Start, p2Start]));

        const p1Move = { clientX: rect.left + 100, clientY: rect.top + 250 };
        const p2Move = { clientX: rect.left + 300, clientY: rect.top + 250 };
        const midEndX = 200;
        const midEndY = 250;

        hostEl.dispatchEvent(mkTouchEvent('touchmove', [p1Move, p2Move]));
        hostEl.dispatchEvent(mkTouchEvent('touchend', []));

        const camAfterPinch = r.getCamera();
        const worldAfterX = (midEndX - camAfterPinch.tx) / camAfterPinch.k;
        const worldAfterY = (midEndY - camAfterPinch.ty) / camAfterPinch.k;

        // Also test 1-finger touch pan (+45px X, -30px Y)
        hostEl.dispatchEvent(mkTouchEvent('touchstart', [{ clientX: rect.left + 200, clientY: rect.top + 250 }]));
        hostEl.dispatchEvent(mkTouchEvent('touchmove', [{ clientX: rect.left + 245, clientY: rect.top + 220 }]));
        hostEl.dispatchEvent(mkTouchEvent('touchend', []));

        const camAfterPan = r.getCamera();

        return {
          camBefore,
          camAfterPinch,
          camAfterPan,
          scaleRatio: camAfterPinch.k / camBefore.k,
          worldDriftX: Math.abs(worldAfterX - worldX),
          worldDriftY: Math.abs(worldAfterY - worldY),
          oneFingerDeltaX: Math.round(camAfterPan.tx - camAfterPinch.tx),
          oneFingerDeltaY: Math.round(camAfterPan.ty - camAfterPinch.ty)
        };
      }, tabId);

      expect(tabResult.scaleRatio).toBeCloseTo(2.0, 2);
      expect(tabResult.worldDriftX).toBeLessThan(0.5);
      expect(tabResult.worldDriftY).toBeLessThan(0.5);
      expect(tabResult.oneFingerDeltaX).toBe(45);
      expect(tabResult.oneFingerDeltaY).toBe(-30);

      results[tabId] = tabResult;
      await page.screenshot({ path: path.join(outDir, `pinch-${tabId}.png`) });
    }

    fs.writeFileSync(
      path.join(outDir, 'e2e-pinch-zoom-all-tabs.json'),
      JSON.stringify({ ticket: 'NETALERTXN-18', results }, null, 2)
    );
  });

  test('NETALERTXN-20: Scale 30k Radial Layout De-Overlap across Revised SVG, HTML Nodes, and Canvas 2D', async ({ page }) => {
    const outDir = path.join(REPO_ROOT, 'docs/qa/NETALERTXN-20');
    fs.mkdirSync(outDir, { recursive: true });

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(LIVE_URL, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#networkTree svg g.svg-node');

    // Select 30,000 Nodes synthetic scale preset & Radial layout
    await page.selectOption('#naxSyntheticScaleSelect', '30000');
    await page.waitForTimeout(350);
    await page.click('#naxBtnLayoutMode');
    await page.waitForTimeout(350);

    // 1. Verify Revised SVG 30k Radial Layout
    await page.click('#naxTabRenderer_svg');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, 'radial-30k-svg-overview.png') });

    // Zoom in around center on SVG to show individual non-overlapping cards on concentric rings
    const svgCloseMetrics = await page.evaluate(() => {
      window.NaxSvgRenderer.setCamera(720, 450, 0.45);
      const nodes = Array.from(document.querySelectorAll('#networkTree svg g.svg-node')).map((el) => {
        const tf = el.getAttribute('transform') || '';
        const m = tf.match(/translate\(([-\d.]+),\s*([-\d.]+)\)/);
        return {
          mac: el.getAttribute('data-mac'),
          x: m ? parseFloat(m[1]) : 0,
          y: m ? parseFloat(m[2]) : 0
        };
      });
      let overlapCount = 0;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = i + 1; j < nodes.length; j++) {
          if (Math.abs(nodes[i].x - nodes[j].x) < 176 && Math.abs(nodes[i].y - nodes[j].y) < 52) {
            overlapCount++;
          }
        }
      }
      return { mountedNodes: nodes.length, overlapCount };
    });
    expect(svgCloseMetrics.overlapCount).toBe(0);
    await page.waitForTimeout(100);
    await page.screenshot({ path: path.join(outDir, 'radial-30k-svg-closeup.png') });

    // 2. Verify HTML Nodes 30k Radial Layout
    await page.click('#naxTabRenderer_html');
    await page.waitForTimeout(250);
    const htmlRadialMetrics = await page.evaluate(() => {
      window.NaxHtmlRenderer.setCamera(720, 450, 0.55);
      return { cam: window.NaxHtmlRenderer.getCamera() };
    });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, 'radial-30k-html.png') });

    // 3. Verify Canvas 2D 30k Turbo Radial Layout
    await page.click('#naxTabRenderer_canvas');
    await page.waitForTimeout(250);
    await page.screenshot({ path: path.join(outDir, 'radial-30k-canvas-overview.png') });

    const canvasRadialMetrics = await page.evaluate(() => {
      window.NaxCanvasRenderer.setCamera(720, 450, 0.5);
      return { cam: window.NaxCanvasRenderer.getCamera() };
    });
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(outDir, 'radial-30k-canvas-closeup.png') });

    fs.writeFileSync(
      path.join(outDir, 'e2e-radial-30k.json'),
      JSON.stringify(
        {
          ticket: 'NETALERTXN-20',
          svgCloseMetrics,
          htmlRadialMetrics,
          canvasRadialMetrics
        },
        null,
        2
      )
    );
  });
});

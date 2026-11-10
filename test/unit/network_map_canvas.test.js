'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

const Engine = require('../../front/js/network-scale-engine.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxCanvasRenderer = require('../../front/js/network-map-canvas.js');

/**
 * Create a lightweight recording 2D Canvas Context spy for fast, deterministic assertions.
 */
function createMockCanvasContext() {
  const alphaHistory = [];
  const strokeStyles = [];
  const fillStyles = [];
  const texts = [];
  let currentAlpha = 1.0;
  let currentStroke = '#000000';
  let currentFill = '#000000';

  const ctx = {
    beginPathCalls: 0,
    strokeCalls: 0,
    fillCalls: 0,
    rectCalls: 0,
    fillRectCalls: 0,
    strokeRectCalls: 0,
    drawImageCalls: 0,
    moveToCalls: 0,
    lineToCalls: 0,
    bezierCalls: 0,
    arcCalls: 0,
    alphaHistory,
    strokeStyles,
    fillStyles,
    texts,
    lineWidth: 1,
    font: '12px sans-serif',
    textAlign: 'left',
    textBaseline: 'alphabetic',

    get globalAlpha() {
      return currentAlpha;
    },
    set globalAlpha(val) {
      currentAlpha = val;
      if (alphaHistory.length < 256) {
        alphaHistory.push(val);
      }
    },

    get strokeStyle() {
      return currentStroke;
    },
    set strokeStyle(val) {
      currentStroke = val;
      if (strokeStyles.length < 128) {
        strokeStyles.push(val);
      }
    },

    get fillStyle() {
      return currentFill;
    },
    set fillStyle(val) {
      currentFill = val;
      if (fillStyles.length < 128) {
        fillStyles.push(val);
      }
    },

    save() {},
    restore() {},
    setTransform() {},
    translate() {},
    scale() {},
    clearRect() {},
    setLineDash() {},
    beginPath() {
      this.beginPathCalls++;
    },
    stroke() {
      this.strokeCalls++;
    },
    fill() {
      this.fillCalls++;
    },
    moveTo() {
      this.moveToCalls++;
    },
    lineTo() {
      this.lineToCalls++;
    },
    bezierCurveTo() {
      this.bezierCalls++;
    },
    quadraticCurveTo() {},
    roundRect() {
      this.rectCalls++;
    },
    rect() {
      this.rectCalls++;
    },
    arc() {
      this.arcCalls++;
    },
    fillRect() {
      this.fillRectCalls++;
    },
    strokeRect() {
      this.strokeRectCalls++;
    },
    drawImage() {
      this.drawImageCalls++;
    },
    fillText(str) {
      if (texts.length < 256) {
        texts.push(String(str));
      }
    }
  };

  return ctx;
}

describe('NETALERTXN-15 & NETALERTXN-16: Canvas 2D 30k Turbo Renderer, Dual Layout, 4-Tier LOD, Sprite Atlas, Quadtree Hit-Test, Minimap & Spotlight', () => {
  beforeEach(() => {
    global.NetworkScaleEngine = Engine;
    global.NaxMapHost = NaxMapHost;
    Engine.resetClusterState();
    Engine.iconCache.clear();
    NaxMapHost.reset();
    NaxCanvasRenderer.reset();
    NaxMapHost.registerRenderer('canvas', NaxCanvasRenderer);
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: 1, 100, 1,000 & 30,000 Scales, Dual Layout & 4-Tier LOD
  // ---------------------------------------------------------------------------
  describe('Positive: Dual Layout (horizontal & radial), 4-Tier Semantic LOD (< 50 ms), Hit-Test, Minimap & Search Spotlight', () => {
    const scales = [1, 100, 1000, 30000];
    const lodScales = [
      { tier: 0, k: 0.12 },
      { tier: 1, k: 0.35 },
      { tier: 2, k: 0.85 },
      { tier: 3, k: 1.45 }
    ];

    for (const count of scales) {
      it(`computes horizontal and radial layouts for ${count.toLocaleString()} nodes and executes renderFrame() across LOD 0, 1, 2, and 3 in < 50 ms`, () => {
        const devices = Engine.generateSyntheticTopologyJS(count, 42, false);
        const hierarchy = Engine.buildHierarchy(devices, {
          showOffline: true,
          showArchived: true,
          order: 'Port'
        });

        for (const mode of ['horizontal', 'radial']) {
          const layout = NaxCanvasRenderer.computeLayout(hierarchy, mode);
          assert.equal(layout.layoutMode, mode);
          assert.equal(layout.nodes.length, count);
          assert.equal(layout.quadtree.size, count);

          if (mode === 'radial') {
            const rootNode = layout.nodeMap.get('internet');
            assert.ok(rootNode, 'Expected internet root in radial layout');
            assert.equal(rootNode.x, 0);
            assert.equal(rootNode.y, 0);
            assert.equal(rootNode.ring, 0);
            assert.equal(rootNode.radius, 0);
          }

          for (const { tier, k } of lodScales) {
            const mockCtx = createMockCanvasContext();
            const minimapCtx = createMockCanvasContext();
            const anchorNode = layout.nodes[0] || { x: 0, y: 0 };
            const tx = Math.round(240 - anchorNode.x * k);
            const ty = Math.round(240 - anchorNode.y * k);

            const t0 = performance.now();
            const stats = NaxCanvasRenderer.renderFrame({
              layout,
              ctx: mockCtx,
              minimapCtx,
              k,
              tx,
              ty,
              width: 1280,
              height: 720
            });
            const elapsedMs = performance.now() - t0;

            assert.equal(stats.lodTier, tier);
            assert.equal(stats.totalNodes, count);
            assert.ok(
              elapsedMs < 50,
              `Expected renderFrame(count=${count}, mode=${mode}, LOD=${tier}) < 50 ms, took ${elapsedMs.toFixed(2)} ms`
            );

            if (tier === 0) {
              assert.equal(stats.linkBatchCalls, 5, 'LOD 0 must batch links into 5 beginPath()/stroke() calls by relationship color');
              assert.equal(stats.leafBatchCalls, 6, 'LOD 0 must batch leaf nodes into 6 beginPath()/fill() calls by status color');
              assert.ok(stats.infraBadgesDrawn >= 1, 'LOD 0 must draw prominent badges for infrastructure switches/APs');
            } else if (tier === 1) {
              assert.ok(stats.pillsDrawn >= 1, 'LOD 1 must draw compact 110x22px status pills for visible frustum nodes');
            } else if (tier === 2) {
              assert.ok(stats.cardsDrawn >= 1, 'LOD 2 must draw 190x42px cards for visible frustum nodes');
            } else if (tier === 3) {
              assert.ok(stats.cardsDrawn >= 1, 'LOD 3 must draw 190x42px cards');
              assert.ok(stats.ipsDrawn >= 1, 'LOD 3 must draw devLastIP on visible cards');
            }
          }
        }
      });
    }

    it('radial layout places Internet at (0, 0), Hop 1 gateways on Inner Ring 1, Switches/APs on Ring 2, and leaf nodes on 360-degree sector arcs around their parent switch/AP', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:01', devParentMAC: 'internet', devName: 'Gateway-1', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:02', devParentMAC: 'aa:00:00:00:00:01', devName: 'Switch-2', devParentPort: 2, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:03', devParentMAC: 'aa:00:00:00:00:02', devName: 'Leaf-A', devParentPort: 3, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 },
        { devMac: 'aa:00:00:00:00:04', devParentMAC: 'aa:00:00:00:00:02', devName: 'Leaf-B', devSSID: 'Corp-WiFi', devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 },
        { devMac: 'aa:00:00:00:00:05', devParentMAC: 'aa:00:00:00:00:02', devName: 'Leaf-C', devParentPort: 5, devPresentLastScan: 0, devAlertDown: 1, devIsNetworkNodeDynamic: 0 }
      ];

      const radial = NaxCanvasRenderer.computeLayout(devices, 'radial');
      const internet = radial.nodeMap.get('internet');
      const gw1 = radial.nodeMap.get('aa:00:00:00:00:01');
      const sw2 = radial.nodeMap.get('aa:00:00:00:00:02');
      const leafA = radial.nodeMap.get('aa:00:00:00:00:03');
      const leafB = radial.nodeMap.get('aa:00:00:00:00:04');
      const leafC = radial.nodeMap.get('aa:00:00:00:00:05');

      assert.equal(internet.x, 0);
      assert.equal(internet.y, 0);
      assert.equal(internet.ring, 0);

      assert.equal(gw1.ring, 1);
      assert.equal(gw1.radius, 360);

      assert.equal(sw2.ring, 2);
      assert.equal(sw2.radius, 780);

      // Verify leaves orbit around their parent switch sw2 across 360-degree sector angles
      assert.equal(leafA.orbitCenterX, sw2.x);
      assert.equal(leafA.orbitCenterY, sw2.y);
      assert.ok(leafB.sectorAngle > leafA.sectorAngle);
      assert.ok(leafC.sectorAngle > leafB.sectorAngle);
    });

    it('supports O(log N) Quadtree hit-testing for hover (#hover-box), [+/-] subtree/cluster collapse, and node body click (handleNodeClick)', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devLastIP: '192.0.2.1', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:01', devParentMAC: 'internet', devName: 'Core-Switch', devLastIP: '10.0.0.1', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:02', devParentMAC: 'aa:bb:cc:00:00:01', devName: 'Workstation-1', devLastIP: '10.0.0.50', devParentPort: 5, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 }
      ];

      let clickedMac = null;
      const hoverBoxEl = {
        id: 'hover-box',
        innerHTML: '',
        style: { display: 'none', left: '0px', top: '0px' }
      };

      const prevDoc = global.document;
      const prevHandleNodeClick = global.handleNodeClick;
      try {
        global.document = {
          getElementById(id) {
            return id === 'hover-box' ? hoverBoxEl : null;
          },
          createElement(tag) {
            return {
              tagName: tag.toUpperCase(),
              style: {},
              setAttribute() {},
              appendChild() {},
              addEventListener() {},
              getBoundingClientRect() {
                return { left: 0, top: 0, width: 1200, height: 640 };
              },
              getContext() {
                return createMockCanvasContext();
              }
            };
          }
        };
        global.handleNodeClick = function (el) {
          clickedMac = el.getAttribute('data-mac');
        };

        NaxMapHost.init({ search: '?renderer=canvas', devices });
        NaxCanvasRenderer.camera = { tx: 50, ty: 60, k: 1.0 };
        NaxCanvasRenderer.renderFrame();

        const swNode = NaxCanvasRenderer.layout.nodeMap.get('aa:bb:cc:00:00:01');
        assert.ok(swNode);

        // 1. Hover over Core-Switch body -> populates and shows #hover-box
        const bodyScreenX = swNode.x * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.tx + 30;
        const bodyScreenY = swNode.y * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.ty + 20;

        const hoverHit = NaxCanvasRenderer.handlePointerHover({
          clientX: bodyScreenX,
          clientY: bodyScreenY,
          pageX: bodyScreenX,
          pageY: bodyScreenY
        });
        assert.ok(hoverHit);
        assert.equal(hoverHit.node.id, 'aa:bb:cc:00:00:01');
        assert.equal(hoverHit.region, 'body');
        assert.equal(hoverBoxEl.style.display, 'block');
        assert.ok(hoverBoxEl.innerHTML.includes('Core-Switch'));
        assert.ok(hoverBoxEl.innerHTML.includes('10.0.0.1'));

        // Hover over empty space -> hides #hover-box
        const missHover = NaxCanvasRenderer.handlePointerHover({ clientX: -5000, clientY: -5000 });
        assert.equal(missHover, null);
        assert.equal(hoverBoxEl.style.display, 'none');

        // 2. Click on Core-Switch body -> triggers handleNodeClick and highlights node
        const clickBodyRes = NaxCanvasRenderer.handlePointerClick({
          clientX: bodyScreenX,
          clientY: bodyScreenY
        });
        assert.ok(clickBodyRes);
        assert.equal(clickBodyRes.action, 'node-click');
        assert.equal(clickedMac, 'aa:bb:cc:00:00:01');
        assert.equal(NaxMapHost.getState().highlightedMac, 'aa:bb:cc:00:00:01');

        // 3. Click on [+/-] collapse badge on Core-Switch -> collapses its subtree
        const badgeScreenX = (swNode.x + swNode.width - 10) * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.tx;
        const badgeScreenY = (swNode.y + 12) * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.ty;

        const collapseRes = NaxCanvasRenderer.handlePointerClick({
          clientX: badgeScreenX,
          clientY: badgeScreenY
        });
        assert.ok(collapseRes);
        assert.equal(collapseRes.action, 'toggle-subtree');
        assert.equal(collapseRes.collapsed, true);
        assert.equal(NaxCanvasRenderer.layout.nodeMap.has('aa:bb:cc:00:00:02'), false, 'Child workstation should be hidden when parent switch is collapsed');

        // Click [+/-] badge again -> expands subtree back
        const swNodeAfter = NaxCanvasRenderer.layout.nodeMap.get('aa:bb:cc:00:00:01');
        const expandScreenX = (swNodeAfter.x + swNodeAfter.width - 10) * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.tx;
        const expandScreenY = (swNodeAfter.y + 12) * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.ty;
        const expandRes = NaxCanvasRenderer.handlePointerClick({
          clientX: expandScreenX,
          clientY: expandScreenY
        });
        assert.equal(expandRes.action, 'toggle-subtree');
        assert.equal(expandRes.collapsed, false);
        assert.equal(NaxCanvasRenderer.layout.nodeMap.has('aa:bb:cc:00:00:02'), true);

        // 4. Test clicking [+/-] badge on a Super-Node Cluster (at scale 1000 where switches have > 24 leaves)
        NaxMapHost.setSyntheticScale(1000);
        NaxCanvasRenderer.camera = { tx: 20, ty: 20, k: 1.0 };
        const clusterNode = NaxCanvasRenderer.layout.nodes.find((n) => n.isCluster);
        assert.ok(clusterNode, 'Expected at least one Super-Node cluster at scale 1000');
        const clusterBadgeX = (clusterNode.x + clusterNode.width - 10) * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.tx;
        const clusterBadgeY = (clusterNode.y + 12) * NaxCanvasRenderer.camera.k + NaxCanvasRenderer.camera.ty;
        const clusterClick = NaxCanvasRenderer.handlePointerClick({
          clientX: clusterBadgeX,
          clientY: clusterBadgeY
        });
        assert.equal(clusterClick.action, 'toggle-cluster');
      } finally {
        global.document = prevDoc;
        global.handleNodeClick = prevHandleNodeClick;
      }
    });

    it('renders the 180x120px Minimap Radar (#naxCanvasMinimap) and pans camera on minimap click/drag', () => {
      const devices = Engine.generateSyntheticTopologyJS(100, 42, false);
      const layout = NaxCanvasRenderer.computeLayout(devices, 'horizontal');
      NaxCanvasRenderer.layout = layout;
      NaxCanvasRenderer.camera = { tx: 40, ty: 40, k: 0.8 };

      const minimapCtx = createMockCanvasContext();
      const radar = NaxCanvasRenderer.renderMinimap(minimapCtx, layout);
      assert.ok(radar);
      assert.equal(radar.minimapWidth, 180);
      assert.equal(radar.minimapHeight, 120);
      assert.ok(radar.viewportBox.width >= 8);
      assert.ok(radar.viewportBox.height >= 8);
      assert.ok(minimapCtx.strokeRectCalls >= 1);

      const prevTx = NaxCanvasRenderer.camera.tx;
      const prevTy = NaxCanvasRenderer.camera.ty;
      const panResult = NaxCanvasRenderer.handleMinimapPointer({ clientX: 140, clientY: 90 });
      assert.ok(panResult);
      assert.ok(Number.isFinite(panResult.tx));
      assert.ok(Number.isFinite(panResult.ty));
      assert.ok(panResult.tx !== prevTx || panResult.ty !== prevTy);
    });

    it('Search Spotlight Dimming dims non-matching nodes to globalAlpha = 0.12 and highlights matching nodes + their upstream ancestor path back to Internet', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:01', devParentMAC: 'internet', devName: 'Core-Router', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:02', devParentMAC: 'aa:00:00:00:00:01', devName: 'Distribution-Switch', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:03', devParentMAC: 'aa:00:00:00:00:02', devName: 'Target-Vault-Server', devLastIP: '10.99.88.77', devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 },
        { devMac: 'aa:00:00:00:00:04', devParentMAC: 'internet', devName: 'Unrelated-Branch-Switch', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:05', devParentMAC: 'aa:00:00:00:00:04', devName: 'Unrelated-Laptop', devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 }
      ];

      const layout = NaxCanvasRenderer.computeLayout(devices, 'horizontal');
      const spotlight = NaxCanvasRenderer.computeSearchSpotlight(layout, '10.99.88.77');

      assert.equal(spotlight.active, true);
      assert.deepEqual(Array.from(spotlight.directMatchSet), ['aa:00:00:00:00:03']);

      // Upstream ancestor path must include Target-Vault-Server -> Distribution-Switch -> Core-Router -> Internet
      assert.equal(spotlight.spotlightSet.has('aa:00:00:00:00:03'), true);
      assert.equal(spotlight.spotlightSet.has('aa:00:00:00:00:02'), true);
      assert.equal(spotlight.spotlightSet.has('aa:00:00:00:00:01'), true);
      assert.equal(spotlight.spotlightSet.has('internet'), true);

      // Unrelated branch nodes must NOT be in the spotlight set
      assert.equal(spotlight.spotlightSet.has('aa:00:00:00:00:04'), false);
      assert.equal(spotlight.spotlightSet.has('aa:00:00:00:00:05'), false);

      // Verify renderFrame applies globalAlpha = 0.12 to non-matching nodes and 1.0 to spotlight nodes
      const mockCtx = createMockCanvasContext();
      const frameStats = NaxCanvasRenderer.renderFrame({
        layout,
        ctx: mockCtx,
        k: 0.9,
        tx: 20,
        ty: 20,
        width: 1600,
        height: 900,
        searchQuery: '10.99.88.77'
      });

      assert.equal(frameStats.spotlightActive, true);
      assert.equal(frameStats.spotlightCount, 4);
      assert.equal(frameStats.dimmedCount, 2);
      assert.ok(mockCtx.alphaHistory.includes(0.12), 'Expected ctx.globalAlpha = 0.12 to be applied to dimmed nodes');
      assert.ok(mockCtx.alphaHistory.includes(1.0), 'Expected ctx.globalAlpha = 1.0 to be applied to spotlight nodes');

      // Also verify spotlight rendering in LOD 0 (k = 0.12) and LOD 1 (k = 0.35), plus Set/Array external matches
      const lod0Stats = NaxCanvasRenderer.renderFrame({
        layout,
        ctx: createMockCanvasContext(),
        k: 0.12,
        tx: 20,
        ty: 20,
        width: 1600,
        height: 900,
        searchQuery: 'vault'
      });
      assert.equal(lod0Stats.lodTier, 0);
      assert.equal(lod0Stats.spotlightActive, true);
      assert.equal(lod0Stats.dimmedCount, 2);

      const fallbackCtx = createMockCanvasContext();
      delete fallbackCtx.roundRect;
      const lod1Stats = NaxCanvasRenderer.renderFrame({
        layout,
        ctx: fallbackCtx,
        k: 0.35,
        tx: 20,
        ty: 20,
        width: 1600,
        height: 900,
        searchQuery: 'vault',
        searchMatches: ['aa:00:00:00:00:03']
      });
      assert.equal(lod1Stats.lodTier, 1);
      assert.equal(lod1Stats.spotlightActive, true);
      assert.equal(lod1Stats.dimmedCount, 2);

      const setSpotlight = NaxCanvasRenderer.computeSearchSpotlight(
        layout,
        'vault',
        new Set(['aa:00:00:00:00:03'])
      );
      assert.equal(setSpotlight.active, true);
      assert.equal(setSpotlight.spotlightSet.has('internet'), true);
    });

    it('mounts DOM stage, binds mouse/wheel/minimap events, and handles zoom/fit/layout transitions via NaxMapHost', () => {
      const canvasListeners = {};
      const minimapListeners = {};
      const makeCanvasEl = () => {
        const el = {
          id: '',
          className: '',
          width: 1200,
          height: 640,
          attributes: {},
          setAttribute(k, v) { this.attributes[k] = String(v); },
          getAttribute(k) { return this.attributes[k] || ''; },
          getBoundingClientRect() { return { left: 0, top: 0, width: 1200, height: 640 }; },
          addEventListener(evt, fn) {
            if (this.id === 'naxNetworkCanvas') {
              canvasListeners[evt] = fn;
            } else if (this.id === 'naxCanvasMinimap') {
              minimapListeners[evt] = fn;
            }
          },
          getContext() { return createMockCanvasContext(); }
        };
        return el;
      };

      const containerEl = {
        clientWidth: 1200,
        clientHeight: 640,
        innerHTML: '',
        children: [],
        appendChild(child) {
          this.children.push(child);
          child.parentNode = this;
        }
      };

      const prevDoc = global.document;
      try {
        global.document = {
          getElementById(id) {
            return id === 'networkTree' ? containerEl : null;
          },
          createElement(tag) {
            if (tag === 'div') {
              return {
                className: '',
                attributes: {},
                children: [],
                setAttribute(k, v) { this.attributes[k] = String(v); },
                appendChild(c) { this.children.push(c); }
              };
            }
            return makeCanvasEl();
          }
        };

        NaxMapHost.init({ search: '?renderer=canvas&synthetic=100' });
        assert.equal(NaxMapHost.getActiveRenderer(), 'canvas');
        assert.ok(NaxCanvasRenderer.canvas);
        assert.ok(NaxCanvasRenderer.minimapCanvas);

        // Exercise pan drag, wheel zoom, and minimap drag events
        canvasListeners.mousedown({ clientX: 100, clientY: 100 });
        canvasListeners.mousemove({ clientX: 150, clientY: 140 });
        canvasListeners.mouseup({});
        canvasListeners.click({ clientX: 150, clientY: 140 });
        canvasListeners.wheel({ clientX: 300, clientY: 200, deltaY: -100, preventDefault() {} });
        canvasListeners.wheel({ clientX: 300, clientY: 200, deltaY: 100, preventDefault() {} });
        canvasListeners.mouseleave({});

        minimapListeners.mousedown({ clientX: 50, clientY: 40 });
        minimapListeners.mousemove({ clientX: 70, clientY: 60 });
        minimapListeners.mouseup({});
        minimapListeners.mouseleave({});
        minimapListeners.click({ clientX: 80, clientY: 60 });

        // Exercise host toolbar actions
        NaxMapHost.zoomIn();
        NaxMapHost.zoomOut();
        NaxMapHost.fitView();
        NaxMapHost.setLayoutMode('radial');
        assert.equal(NaxCanvasRenderer.layoutMode, 'radial');
        NaxMapHost.setLayoutMode('tree');
        assert.equal(NaxCanvasRenderer.layoutMode, 'horizontal');
        NaxMapHost.focusSubtree('internet');
        NaxMapHost.setSearchQuery('Host-10');
        NaxMapHost.applyFilters({ showOffline: false });

        // Exercise direct renderer helper aliases
        NaxCanvasRenderer.mount(containerEl, NaxMapHost.getState(), NaxMapHost);
        NaxCanvasRenderer.setSearchQuery('Host-10', ['aa:bb:cc:00:00:0a']);
        NaxCanvasRenderer.focusSubtree('internet', NaxMapHost.getState().fullHierarchy, NaxMapHost.getState());
        NaxCanvasRenderer.highlightNode('internet');
        NaxCanvasRenderer.unmount(containerEl);
      } finally {
        global.document = prevDoc;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Sprite Icon Atlas URL Rejection, 128-LRU & 4096 Clamp
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Sprite Icon Atlas URL Rejection, 128-Entry LRU & 4096px Backing Store Clamp', () => {
    it('rejects http://, https://, javascript:, vbscript:, data:, and protocol-relative URLs with zero external fetches', () => {
      const atlas = NaxCanvasRenderer.getSpriteAtlas();
      NaxCanvasRenderer.clearAtlas();

      const hostileInputs = [
        'http://evil.example.com/icon.svg',
        'https://evil.example.com/malware.png',
        'javascript:alert(1)',
        'vbscript:msgbox(1)',
        'data:text/html,<script>alert(1)</script>',
        '//evil.example.com/steal.svg',
        Buffer.from('http://evil.example.com/tracker.svg').toString('base64'),
        Buffer.from('https://evil.example.com/tracker.png').toString('base64'),
        Buffer.from('javascript:alert(document.cookie)').toString('base64'),
        Buffer.from('<script>alert(1)</script>').toString('base64'),
        Buffer.from('<img src="https://evil.example.com/x.png" onerror="alert(1)">').toString('base64'),
        '',
        null,
        undefined
      ];

      for (const bad of hostileInputs) {
        const res = NaxCanvasRenderer.getSprite(bad);
        assert.equal(res, null, `Expected sprite atlas to reject hostile icon input: ${String(bad)}`);
      }

      assert.equal(NaxCanvasRenderer.getAtlasSize(), 0, 'Rejected icons must never be inserted into the sprite atlas');
      assert.equal(atlas.externalFetchCount, 0, 'Sprite atlas must never perform external URL fetches');
      assert.ok(atlas.rejectedCount >= hostileInputs.length);
    });

    it('rasterizes sanitized SVG and FontAwesome icons and enforces the bounded 128-entry LRU cap', () => {
      const atlas = NaxCanvasRenderer.getSpriteAtlas();
      atlas.clear();

      // Test FontAwesome glyph classification variants
      const faIcons = [
        '<i class="fa-solid fa-globe"></i>',
        '<i class="fa-solid fa-server"></i>',
        '<i class="fa-solid fa-network-wired"></i>',
        '<i class="fa-solid fa-wifi"></i>',
        '<i class="fa-solid fa-laptop"></i>',
        '<i class="fa-solid fa-mobile"></i>',
        '<i class="fa-solid fa-microchip"></i>',
        '<i class="fa-solid fa-hard-drive"></i>',
        '<i class="fa-solid fa-circle-question"></i>'
      ];
      for (const fa of faIcons) {
        const faSprite = NaxCanvasRenderer.getSprite(fa);
        assert.ok(faSprite);
        assert.equal(faSprite.rasterized, true);
      }
      // Exercise cache hit
      const hitSprite = NaxCanvasRenderer.getSprite(faIcons[0]);
      assert.ok(hitSprite);
      assert.ok(atlas.hitCount >= 1);

      atlas.clear();

      // Hostile attributes inside otherwise valid SVG must be stripped before caching
      const dirtySvg = '<svg onload="alert(1)" viewBox="0 0 24 24"><circle cx="12" cy="12" r="10" fill="#00a65a"/></svg>';
      const sprite0 = NaxCanvasRenderer.getSprite(Buffer.from(dirtySvg).toString('base64'));
      assert.ok(sprite0);
      assert.equal(sprite0.rasterized, true);
      assert.ok(!sprite0.sanitized.includes('onload'));
      assert.equal(atlas.size, 1);

      // Insert 150 distinct valid SVG icons and verify size never exceeds 128
      for (let i = 1; i <= 150; i++) {
        const rawSvg = `<svg viewBox="0 0 24 24"><circle cx="${i}" cy="12" r="8" fill="#00a65a"/></svg>`;
        const sp = NaxCanvasRenderer.getSprite(rawSvg);
        assert.ok(sp);
        assert.ok(
          atlas.size <= NaxCanvasRenderer.MAX_SPRITE_ATLAS_SIZE,
          `Atlas size ${atlas.size} exceeded max ${NaxCanvasRenderer.MAX_SPRITE_ATLAS_SIZE}`
        );
      }

      assert.equal(atlas.size, 128);
      assert.ok(atlas.evictionCount >= 23, 'Expected oldest LRU entries to be evicted once > 128 unique icons are added');
      assert.equal(atlas.externalFetchCount, 0);
    });

    it('clamps canvas backing store dimensions to devicePixelRatio <= 2 and max 4096 x 4096 pixels', () => {
      const c1 = NaxCanvasRenderer.clampCanvasDimensions(1920, 1080, 1.5);
      assert.equal(c1.dpr, 1.5);
      assert.equal(c1.width, 2880);
      assert.equal(c1.height, 1620);
      assert.equal(c1.clamped, false);

      // Oversized DPR = 4 and oversized viewport = 10000 x 8000 must clamp to DPR = 2 and 4096 x 4096
      const c2 = NaxCanvasRenderer.clampCanvasDimensions(10000, 8000, 4);
      assert.equal(c2.dpr, 2);
      assert.equal(c2.width, 4096);
      assert.equal(c2.height, 4096);
      assert.equal(c2.clamped, true);

      // Invalid/negative dimensions fall back safely to finite positive bounds <= 4096
      const c3 = NaxCanvasRenderer.clampCanvasDimensions(-500, NaN, -2);
      assert.ok(c3.width >= 1 && c3.width <= 4096);
      assert.ok(c3.height >= 1 && c3.height <= 4096);
      assert.equal(c3.dpr, 1);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: N = 1 (Internet only) & N = 30,000 (Unclustered)
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: N = 1 (Internet Only) and N = 30,000 (Unclustered) Finite Transforms', () => {
    for (const count of [1, 30000]) {
      it(`renders N = ${count.toLocaleString()} unclustered nodes in horizontal and radial modes with finite coordinates and zero NaN/Infinity transforms`, () => {
        const devices = Engine.generateSyntheticTopologyJS(count, 99, false);
        const hierarchy = Engine.buildHierarchy(devices, {
          showOffline: true,
          showArchived: true,
          order: 'Port'
        });

        for (const mode of ['horizontal', 'radial']) {
          const layout = NaxCanvasRenderer.computeLayout(hierarchy, mode);
          assert.equal(layout.nodes.length, count);

          // Verify every node has finite x, y, width, height
          for (let i = 0; i < layout.nodes.length; i++) {
            const n = layout.nodes[i];
            assert.ok(Number.isFinite(n.x), `Node ${i} x is not finite: ${n.x}`);
            assert.ok(Number.isFinite(n.y), `Node ${i} y is not finite: ${n.y}`);
            assert.ok(Number.isFinite(n.width) && n.width > 0);
            assert.ok(Number.isFinite(n.height) && n.height > 0);
          }

          // Verify bounds are finite
          assert.ok(Number.isFinite(layout.bounds.minX));
          assert.ok(Number.isFinite(layout.bounds.minY));
          assert.ok(Number.isFinite(layout.bounds.maxX));
          assert.ok(Number.isFinite(layout.bounds.maxY));
          assert.ok(Number.isFinite(layout.bounds.width));
          assert.ok(Number.isFinite(layout.bounds.height));

          // Verify fitView produces finite camera transform (tx, ty, k) with zero NaN/Infinity
          NaxCanvasRenderer.layout = layout;
          const cam = NaxCanvasRenderer.fitView({ layout }, null, null, false);
          assert.ok(Number.isFinite(cam.k) && cam.k > 0, `Camera k is not finite positive: ${cam.k}`);
          assert.ok(Number.isFinite(cam.tx), `Camera tx is not finite: ${cam.tx}`);
          assert.ok(Number.isFinite(cam.ty), `Camera ty is not finite: ${cam.ty}`);

          const mockCtx = createMockCanvasContext();
          const minimapCtx = createMockCanvasContext();
          const stats = NaxCanvasRenderer.renderFrame({
            layout,
            ctx: mockCtx,
            minimapCtx,
            k: cam.k,
            tx: cam.tx,
            ty: cam.ty
          });

          assert.equal(stats.totalNodes, count);
          assert.ok(Number.isFinite(stats.scale));
          assert.ok(Number.isFinite(stats.tx));
          assert.ok(Number.isFinite(stats.ty));
        }
      });
    }
  });
});

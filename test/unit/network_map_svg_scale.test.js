'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

const Engine = require('../../front/js/network-scale-engine.js');
const CacheModule = require('../../front/js/cache.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxSvgRenderer = require('../../front/js/network-map-svg.js');
const UiComponents = require('../../front/js/ui_components.js');

describe('NETALERTXN-7: [Plugin 1B / Revised SVG 30k Scale] Quadtree Frustum Culling, Super-Node Cluster Pills & 1-to-30,000 Verification', () => {
  let prevDocument;
  let testDoc;
  let container;

  beforeEach(() => {
    prevDocument = global.document;
    testDoc = NaxSvgRenderer.createTestDocument();
    container = testDoc.getElementById('networkTree');
    global.document = testDoc;

    CacheModule.getMemoryCacheMap().clear();
    global.CACHE_KEYS = CacheModule.CACHE_KEYS;
    global.getCache = CacheModule.getCache;
    global.setCache = CacheModule.setCache;
    global.NetworkScaleEngine = Engine;
    global.NaxMapHost = NaxMapHost;
    global.NaxSvgRenderer = NaxSvgRenderer;

    Engine.resetClusterState();
    NaxMapHost.reset();
    NaxSvgRenderer.registerWithHost(NaxMapHost);
  });

  afterEach(() => {
    NaxSvgRenderer.destroy(container);
    global.document = prevDocument;
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: 30,000 Nodes <= 400 DOM Nodes, Super-Node Cluster Pills,
  //    Paging, 1-Click Drill-Down, Hover-Box & handleNodeClick Delegation
  // ---------------------------------------------------------------------------
  describe('Positive: 30,000-Node Frustum Culling, Super-Node Cluster Pills, Paging, Drill-Down & Hover/Click', () => {
    it('at N = 30,000 nodes, mounts <= 400 SVG <g class="svg-node"> elements, renders Super-Node Cluster Pills with accurate status counts, and pages/expands/drills-down on click', () => {
      NaxMapHost.init({ renderer: 'svg', synthetic: 30000 });

      const svg = container.querySelector('svg.nax-svg-canvas');
      assert.ok(svg);

      const mountedNodes = svg.querySelectorAll('g.svg-node');
      assert.ok(mountedNodes.length > 0, 'Expected visible SVG nodes to be mounted');
      assert.ok(
        mountedNodes.length <= NaxSvgRenderer.MAX_DOM_SVG_NODES,
        `Expected <= 400 mounted SVG nodes at N=30,000, got ${mountedNodes.length}`
      );
      assert.equal(NaxSvgRenderer.getMountedNodeCount(), mountedNodes.length);

      // Verify Super-Node Cluster Pills are rendered with accurate status counts
      const clusterCards = svg.querySelectorAll('g.nax-cluster-card');
      assert.ok(clusterCards.length > 0, 'Expected Super-Node Cluster Pills (.nax-cluster-card) in viewport');

      const firstCluster = clusterCards[0];
      const clusterId = firstCluster.getAttribute('data-cluster-id');
      const parentMac = firstCluster.getAttribute('data-parentmac');
      const total = Number(firstCluster.getAttribute('data-total'));
      const online = Number(firstCluster.getAttribute('data-online'));
      const offline = Number(firstCluster.getAttribute('data-offline'));
      const down = Number(firstCluster.getAttribute('data-down'));

      assert.ok(clusterId.includes('__cluster__'));
      assert.ok(total > 0);
      assert.equal(online + offline + down <= total, true);

      const onlineBadge = firstCluster.querySelector('.nax-badge-online');
      const offlineBadge = firstCluster.querySelector('.nax-badge-offline');
      const downBadge = firstCluster.querySelector('.nax-badge-down');
      assert.equal(onlineBadge.textContent, `●${online}`);
      assert.equal(offlineBadge.textContent, `●${offline}`);
      assert.equal(downBadge.textContent, `●${down}`);

      const pageLabel = firstCluster.querySelector('.nax-cluster-page-label');
      assert.ok(pageLabel.textContent.includes(`of ${total}`));

      // Click toggle button on the cluster pill to expand bucket inline
      const toggleBtn = firstCluster.querySelector('.nax-cluster-toggle');
      assert.ok(toggleBtn);
      toggleBtn.click();

      const expandedCluster = svg.querySelector(`g.nax-cluster-card[data-cluster-id="${clusterId}"]`);
      assert.ok(expandedCluster);
      assert.equal(expandedCluster.getAttribute('data-expanded'), 'true');
      assert.ok(svg.querySelectorAll('g.svg-node').length <= NaxSvgRenderer.MAX_DOM_SVG_NODES);

      // Test multi-page cluster pagination (60 WiFi leaves on "guest net wifi") and 1-click drill-down
      const wifiClusterTopology = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:10', devParentMAC: 'internet', devName: 'Campus-AP-01', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      for (let i = 1; i <= 60; i++) {
        wifiClusterTopology.push({
          devMac: `aa:bb:cc:01:00:${i.toString(16).padStart(2, '0')}`,
          devParentMAC: 'aa:bb:cc:00:00:10',
          devName: `Guest-Phone-${i}`,
          devSSID: 'guest net wifi',
          devVlan: '20',
          devPresentLastScan: i % 3 === 0 ? 0 : 1,
          devAlertDown: i === 3 ? 1 : 0,
          devIsNetworkNodeDynamic: 0
        });
      }

      NaxMapHost.setSyntheticScale(0);
      NaxMapHost.setDevices(wifiClusterTopology, true);

      const wifiCard = svg.querySelector('g.nax-cluster-card');
      assert.ok(wifiCard);
      assert.ok(wifiCard.querySelector('.nax-cluster-title').textContent.includes('guest net wifi'));
      assert.equal(wifiCard.getAttribute('data-total'), '60');
      assert.equal(wifiCard.getAttribute('data-online'), '40');
      assert.equal(wifiCard.getAttribute('data-down'), '1');
      assert.equal(wifiCard.getAttribute('data-offline'), '19');
      assert.equal(wifiCard.querySelector('.nax-cluster-page-label').textContent, '◀ 1-25 of 60 ▶');

      // Expand cluster by clicking card body
      wifiCard.click();
      const wifiCardAfterExpand = svg.querySelector('g.nax-cluster-card');
      assert.equal(wifiCardAfterExpand.getAttribute('data-expanded'), 'true');

      // Click next page button (▶) -> 26-50 of 60
      const nextBtn = wifiCardAfterExpand.querySelector('.nax-cluster-page-next');
      nextBtn.click();
      const wifiCardPage2 = svg.querySelector('g.nax-cluster-card');
      assert.equal(wifiCardPage2.querySelector('.nax-cluster-page-label').textContent, '◀ 26-50 of 60 ▶');

      // Click prev page button (◀) -> 1-25 of 60
      const prevBtn = wifiCardPage2.querySelector('.nax-cluster-page-prev');
      prevBtn.click();
      const wifiCardPage1 = svg.querySelector('g.nax-cluster-card');
      assert.equal(wifiCardPage1.querySelector('.nax-cluster-page-label').textContent, '◀ 1-25 of 60 ▶');

      // Click 1-click drill-down button (⌖) to focus parent AP in breadcrumb bar
      const drillBtn = wifiCardPage1.querySelector('.nax-cluster-drilldown');
      drillBtn.click();
      assert.equal(NaxMapHost.getState().focusedSubtreeMac, 'aa:bb:cc:00:00:10');
      assert.equal(NaxMapHost.getState().breadcrumbPath.length, 2);
      assert.equal(NaxMapHost.getState().breadcrumbPath[1].mac, 'aa:bb:cc:00:00:10');
      assert.ok(parentMac.length > 0);
    });

    it('wires .hover-node-info data attributes and handleNodeClick delegation for #hover-box and bottom Switch/AP tab sync', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        {
          devMac: 'aa:bb:cc:00:00:01',
          devParentMAC: 'internet',
          devName: 'Core-Switch',
          devLastIP: '10.10.0.1',
          devVendor: 'Cisco Systems',
          devType: 'Switch',
          devParentPort: 1,
          devSSID: '',
          devSite: 'DC-East',
          devParentRelType: 'nic',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        }
      ];

      let clickedMac = null;
      const prevHandleNodeClick = global.handleNodeClick;
      global.handleNodeClick = function (el) {
        clickedMac = el.getAttribute('data-mac');
      };

      try {
        NaxMapHost.init({ renderer: 'svg', devices });
        const svg = container.querySelector('svg.nax-svg-canvas');
        const switchNode = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:00:00:01"]');
        assert.ok(switchNode);
        assert.equal(switchNode.classList.contains('hover-node-info'), true);
        assert.equal(switchNode.getAttribute('data-name'), 'Core-Switch');
        assert.equal(switchNode.getAttribute('data-ip'), '10.10.0.1');
        assert.equal(switchNode.getAttribute('data-vendor'), 'Cisco Systems');
        assert.equal(switchNode.getAttribute('data-site'), 'DC-East');

        // Verify #hover-box HTML builder reads the SVG node data attributes cleanly
        const hoverHtml = UiComponents.buildHoverNodeHtml({
          data(k) { return switchNode.getAttribute(`data-${k}`); },
          attr(k) { return switchNode.getAttribute(k); }
        });
        assert.ok(hoverHtml.includes('Core-Switch'));
        assert.ok(hoverHtml.includes('10.10.0.1'));
        assert.ok(hoverHtml.includes('Cisco Systems'));

        // Click the SVG node and verify handleNodeClick and highlightNode are triggered
        switchNode.click();
        assert.equal(clickedMac, 'aa:bb:cc:00:00:01');
        assert.equal(NaxMapHost.getState().highlightedMac, 'aa:bb:cc:00:00:01');
        assert.equal(switchNode.classList.contains('is-highlighted'), true);
      } finally {
        global.handleNodeClick = prevHandleNodeClick;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Rapid Pan/Zoom & 10,000-Leaf Switch Expand
  //    Never Exceeds MAX_DOM_SVG_NODES = 400
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Hard DOM Ceiling (MAX_DOM_SVG_NODES = 400) Under Rapid Pan/Zoom & 10,000-Leaf Switch', () => {
    it('rapid pan/zoom or clicking expand on a 10,000-leaf switch never exceeds MAX_DOM_SVG_NODES = 400 in the DOM', () => {
      const tenKSwitchDevices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:10:00:00', devParentMAC: 'internet', devName: 'Mega-Switch-10k', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      for (let i = 1; i <= 10000; i++) {
        const b3 = ((i >>> 8) & 0xff).toString(16).padStart(2, '0');
        const b4 = (i & 0xff).toString(16).padStart(2, '0');
        tenKSwitchDevices.push({
          devMac: `10:00:00:00:${b3}:${b4}`,
          devParentMAC: 'aa:bb:cc:10:00:00',
          devName: `Port-Leaf-${i}`,
          devParentPort: i,
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 0
        });
      }

      NaxMapHost.init({ renderer: 'svg', devices: tenKSwitchDevices });
      const svg = container.querySelector('svg.nax-svg-canvas');
      assert.ok(svg.querySelectorAll('g.svg-node').length <= 400);

      // Disable autoCluster so all 10,000 leaves are unclustered children of Mega-Switch-10k
      NaxMapHost.applyFilters({ autoCluster: false });
      assert.equal(NaxMapHost.getState().layout.nodes.length, 10002);
      assert.ok(
        svg.querySelectorAll('g.svg-node').length <= 400,
        `Expected <= 400 DOM nodes when 10,000-leaf switch is expanded, got ${svg.querySelectorAll('g.svg-node').length}`
      );

      // Zoom out to extreme macro scale (k = 0.08) in tree mode and verify frustum culling <= 400
      NaxSvgRenderer.setZoom(0.08);
      assert.ok(
        svg.querySelectorAll('g.svg-node').length <= 400,
        'Expected <= 400 mounted SVG nodes at macro zoom in tree layout'
      );

      // Switch to radial layout where all 10,002 nodes sit within radius 540 inside the camera frustum
      NaxMapHost.setLayoutMode('radial');
      NaxSvgRenderer.setZoom(0.5);
      assert.equal(
        svg.querySelectorAll('g.svg-node').length,
        400,
        'Expected hard ceiling of exactly 400 mounted SVG nodes when all 10,002 nodes are inside the frustum'
      );
      NaxMapHost.setLayoutMode('tree');

      // Perform 25 rapid pan/zoom cycles and wheel/drag events
      for (let step = 0; step < 25; step++) {
        NaxSvgRenderer.panBy(step % 2 === 0 ? -180 : 140, -600);
        NaxSvgRenderer.setZoom(0.1 + (step % 5) * 0.35);
        const count = svg.querySelectorAll('g.svg-node').length;
        assert.ok(
          count <= 400,
          `DOM node cap violated at step ${step}: ${count} > 400`
        );
      }

      // Exercise mouse drag pan and wheel zoom listeners directly
      svg.dispatchEvent({ type: 'mousedown', button: 0, clientX: 400, clientY: 300 });
      svg.dispatchEvent({ type: 'mousemove', clientX: 250, clientY: 120 });
      svg.dispatchEvent({ type: 'mouseup' });
      svg.dispatchEvent({ type: 'wheel', deltaY: -120, offsetX: 600, offsetY: 350 });
      assert.ok(svg.querySelectorAll('g.svg-node').length <= 400);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: N = 1, 100, 1,000, and 30,000 Render in < 250 ms
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: Frame Render Latency < 250 ms Across N = 1, 100, 1,000, and 30,000 Nodes', () => {
    const scales = [1, 100, 1000, 30000];

    for (const count of scales) {
      it(`renders N = ${count.toLocaleString()} nodes in < 250 ms per frame with <= 400 DOM nodes`, () => {
        const devices = Engine.generateSyntheticTopologyJS(count, 42, false);
        const hierarchy = Engine.buildHierarchy(devices, { showOffline: true, showArchived: true, order: 'Port' });
        const clusteredTree = Engine.buildClusteredTree(hierarchy, { clusterThreshold: 24, bucketSize: 25, pageSize: 25 });
        const layout = Engine.computeTreeLayout(clusteredTree);

        const state = {
          syntheticScale: count,
          layoutMode: 'tree',
          focusedSubtreeMac: 'internet',
          highlightedMac: null,
          searchMatchSet: new Set(),
          fullHierarchy: hierarchy,
          clusteredTree,
          layout
        };

        const t0 = performance.now();
        NaxSvgRenderer.render(state, container, NaxMapHost);
        const renderElapsedMs = performance.now() - t0;

        assert.ok(
          renderElapsedMs < 250,
          `Expected initial SVG frame render for N=${count} in < 250 ms, took ${renderElapsedMs.toFixed(2)} ms`
        );

        const tPan0 = performance.now();
        NaxSvgRenderer.panBy(-200, -150);
        const panElapsedMs = performance.now() - tPan0;

        assert.ok(
          panElapsedMs < 250,
          `Expected pan/cull frame update for N=${count} in < 250 ms, took ${panElapsedMs.toFixed(2)} ms`
        );

        const mountedCount = container.querySelectorAll('g.svg-node').length;
        assert.ok(mountedCount >= 1);
        assert.ok(mountedCount <= NaxSvgRenderer.MAX_DOM_SVG_NODES);
      });
    }
  });
});

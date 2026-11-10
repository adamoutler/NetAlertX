'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

const Engine = require('../../front/js/network-scale-engine.js');
const CacheModule = require('../../front/js/cache.js');
const UiComponents = require('../../front/js/ui_components.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxHtmlRenderer = require('../../front/js/network-map-html.js');

describe('NETALERTXN-13: Plugin 3B / HTML Nodes 30k Virtualization, Fixed 150-Card Pool & <16ms Frustum Updates', () => {
  let vDoc;
  let container;

  beforeEach(() => {
    CacheModule.getMemoryCacheMap().clear();
    Engine.resetClusterState();
    Engine.iconCache.clear();
    global.CACHE_KEYS = CacheModule.CACHE_KEYS;
    global.getCache = CacheModule.getCache;
    global.setCache = CacheModule.getCache;
    global.NetworkScaleEngine = Engine;
    global.getRelationshipConf = UiComponents.getRelationshipConf;
    global.NaxMapHost = NaxMapHost;

    NaxMapHost.reset();
    NaxMapHost.registerRenderer('html', NaxHtmlRenderer);

    vDoc = NaxHtmlRenderer.createVirtualDocument();
    container = vDoc.createElement('div');
    container.id = 'networkTree';
    container.clientWidth = 1280;
    container.clientHeight = 600;
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: 30,000 Nodes <= 150 DOM Pool Cap, Clusters, Pagination & Focus
  // ---------------------------------------------------------------------------
  describe('Positive: 30,000-Node Pool Cap (<= 150 Cards), Super-Node Clusters, Pagination & Subtree Focus', () => {
    it('at N = 30,000 nodes, mounts <= 150 .nax-html-card elements across all zoom levels and viewport pan positions, and supports cluster pagination and 1-click subtree focus', () => {
      NaxMapHost.init({ search: '?renderer=html&synthetic=30000' });
      const state = NaxMapHost.getState();
      assert.equal(state.rawDevices.length, 30000);
      assert.equal(state.fullHierarchy.totalNodes, 30000);

      // 1. Initial render at N = 30,000
      const r0 = NaxHtmlRenderer.render(state, container, NaxMapHost);
      assert.ok(r0.mountedCount > 0 && r0.mountedCount <= NaxHtmlRenderer.POOL_SIZE);
      assert.ok(
        container.querySelectorAll('.nax-html-card').length <= 150,
        `Expected <= 150 mounted .nax-html-card elements, got ${container.querySelectorAll('.nax-html-card').length}`
      );

      // 2. Zoom all the way out (fitView + extreme macro zoom 0.02) so all 1,300+ clustered nodes fall inside the frustum
      NaxHtmlRenderer.fitView();
      const poolFit = NaxHtmlRenderer.getPoolState();
      assert.ok(poolFit.frustumCount > 150, `Expected > 150 nodes in full-extents frustum, got ${poolFit.frustumCount}`);
      assert.equal(poolFit.mountedCount, 150, 'Mounted card count must cap at exactly POOL_SIZE = 150');
      assert.equal(container.querySelectorAll('.nax-html-card').length, 150);
      assert.ok(poolFit.macroCount > 0, 'Excess frustum nodes beyond 150 must be drawn as macro summary points on canvas');
      assert.equal(
        container.querySelector('canvas.nax-html-links-canvas').getAttribute('data-macro-point-count'),
        String(poolFit.macroCount)
      );

      // 3. Also test with autoCluster = false (raw 30,000 nodes in layout) across multiple pan/zoom sweeps
      NaxMapHost.applyFilters({ autoCluster: false });
      NaxHtmlRenderer.render(NaxMapHost.getState(), container, NaxMapHost);
      NaxHtmlRenderer.setViewport(-10000, -10000, 50000, 2000000);
      assert.ok(container.querySelectorAll('.nax-html-card').length <= 150);
      assert.ok(container.querySelectorAll('.nax-cluster-card').length > 0, 'Expected Frustum Super-Node Cluster cards when >150 raw leaves fall inside frustum');

      // Re-enable autoCluster and test pan/zoom sweeps
      NaxMapHost.applyFilters({ autoCluster: true });
      NaxHtmlRenderer.render(NaxMapHost.getState(), container, NaxMapHost);

      const zoomLevels = [2.0, 1.0, 0.5, 0.25, 0.08, 0.02];
      for (const z of zoomLevels) {
        NaxHtmlRenderer.setViewport({ zoom: z, panX: 20, panY: -200 });
        const mounted = container.querySelectorAll('.nax-html-card').length;
        assert.ok(
          mounted <= 150,
          `At zoom=${z}, expected <= 150 .nax-html-card elements, got ${mounted}`
        );
      }

      // 4. Test inline Super-Node Cluster pagination (◀ 1-25 of N ▶) and cluster expansion
      const clusters = NaxMapHost.getState().clusteredTree.clusters || [];
      assert.ok(clusters.length > 0, 'Expected Super-Node clusters at 30,000 nodes');
      const targetCluster = clusters.find((c) => c.members && c.members.length > 25) || clusters[0];
      assert.ok(targetCluster);

      // Position viewport directly over targetCluster so it is mounted in the 150-card pool
      const clusterLayoutNode = NaxMapHost.getState().layout.nodeMap.get(targetCluster.id);
      assert.ok(clusterLayoutNode);
      NaxHtmlRenderer.setViewport(
        clusterLayoutNode.x - 100,
        clusterLayoutNode.y - 100,
        clusterLayoutNode.x + 400,
        clusterLayoutNode.y + 400
      );

      let clusterCard = container.querySelector(`[data-cluster-id="${targetCluster.clusterId}"]`);
      assert.ok(clusterCard, 'Expected target Super-Node cluster card to be mounted in viewport');
      assert.ok(clusterCard.classList.contains('nax-cluster-card'));
      assert.ok(clusterCard.querySelector('.nax-cluster-range').textContent.includes(`1-25 of ${targetCluster.members.length}`));

      // Click next page button (▶) on the cluster card
      const nextBtn = clusterCard.querySelector('.nax-cluster-next');
      const stage = container.querySelector('.nax-html-stage');
      stage.dispatchEvent({ type: 'click', target: nextBtn, stopPropagation() {} });

      const updatedClusterLayout = NaxMapHost.getState().layout.nodeMap.get(targetCluster.id);
      assert.ok(updatedClusterLayout);
      NaxHtmlRenderer.setViewport(
        updatedClusterLayout.x - 100,
        updatedClusterLayout.y - 100,
        updatedClusterLayout.x + 400,
        updatedClusterLayout.y + 400
      );
      clusterCard = container.querySelector(`[data-cluster-id="${targetCluster.clusterId}"]`);
      assert.ok(clusterCard.querySelector('.nax-cluster-range').textContent.includes('26-'));

      // 5. Test 1-click subtree focus synced with #naxMapBreadcrumb, #hover-box, and handleNodeClick
      let handleNodeClickTarget = null;
      global.handleNodeClick = function (el) {
        handleNodeClickTarget = el;
      };
      try {
        NaxHtmlRenderer.setViewport(0, 0, 1200, 600);
        const routerNode = NaxMapHost.getState().fullHierarchy.children[0];
        assert.ok(routerNode);
        const routerLayout = NaxMapHost.getState().layout.nodeMap.get(routerNode.devMac);
        NaxHtmlRenderer.setViewport(
          routerLayout.x - 100,
          routerLayout.y - 100,
          routerLayout.x + 500,
          routerLayout.y + 500
        );

        const routerCard = container.querySelector(`[data-mac="${routerNode.devMac}"]`);
        assert.ok(routerCard);

        // Verify #hover-box HTML builder works cleanly with the pooled card's data-* attributes
        const hoverHtml = UiComponents.buildHoverNodeHtml({
          name: routerCard.getAttribute('data-name'),
          ip: routerCard.getAttribute('data-ip'),
          mac: routerCard.getAttribute('data-mac'),
          vendor: routerCard.getAttribute('data-vendor'),
          type: routerCard.getAttribute('data-type'),
          relationship: routerCard.getAttribute('data-relationship'),
          port: routerCard.getAttribute('data-port'),
          present: routerCard.getAttribute('data-present'),
          alertdown: routerCard.getAttribute('data-alertdown'),
          flapping: routerCard.getAttribute('data-flapping'),
          icon: routerCard.getAttribute('data-icon')
        });
        assert.ok(hoverHtml.includes(routerNode.devName));

        // Click card with shiftKey=true to trigger handleNodeClick + highlightNode + 1-click focusSubtree
        stage.dispatchEvent({
          type: 'click',
          target: routerCard,
          shiftKey: true,
          stopPropagation() {}
        });

        assert.equal(handleNodeClickTarget, routerCard);
        assert.equal(NaxMapHost.getState().highlightedMac, routerNode.devMac);
        assert.equal(NaxMapHost.getState().focusedSubtreeMac, routerNode.devMac);
        assert.equal(NaxMapHost.getState().breadcrumbPath[1].mac, routerNode.devMac);
      } finally {
        delete global.handleNodeClick;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Pooled Card Recycling Isolation
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Recycled Card Attribute & Script Scrubbing', () => {
    it('recycling a pooled card from Device A to Device B completely overwrites all data-* attributes and text fields without leaking stale attributes or executing scripts', () => {
      const card = vDoc.createElement('div');
      const pooledCard = NaxHtmlRenderer.createVirtualDocument().createElement('div');
      assert.ok(card && pooledCard);

      // Initialize renderer with Device A containing hostile strings and extra custom data-* attributes
      const deviceAList = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:11:11:11:11:11',
          devParentMAC: 'internet',
          devName: 'Device-A"><script>alert("stale")</script>',
          devVendor: 'Vendor-A-Secret',
          devLastIP: '10.11.11.11',
          devParentPort: '48',
          devSSID: 'Secret-SSID-A',
          devVlan: '999',
          devSite: 'Classified-Site-A',
          devParentRelType: 'nic',
          devPresentLastScan: 0,
          devAlertDown: 1,
          devFlapping: 1,
          devIsSleeping: 0,
          devIsArchived: 0,
          devIsNew: 1,
          devIsNetworkNodeDynamic: 1,
          devIcon: Buffer.from('<svg onload="alert(1)"><path d="M0 0h10v10H0z"/></svg>').toString('base64')
        }
      ];

      NaxMapHost.init({ search: '?renderer=html', devices: deviceAList });
      NaxHtmlRenderer.render(NaxMapHost.getState(), container, NaxMapHost);

      const cardA = container.querySelector('[data-mac="aa:11:11:11:11:11"]');
      assert.ok(cardA);
      // Inject an extra custom stale data-* attribute and simulated inline attribute on cardA
      cardA.setAttribute('data-stale-secret', 'TOP_SECRET_TOKEN');
      cardA.setAttribute('onclick', 'alert("evil")');

      // Now replace topology with Device B (minimal clean leaf device) so cardA is recycled into the pool and rebound to Device B
      const deviceBList = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'bb:22:22:22:22:22',
          devParentMAC: 'internet',
          devName: 'Clean-Device-B',
          devVendor: 'Vendor-B',
          devLastIP: '192.168.1.50',
          devParentPort: '',
          devSSID: '',
          devVlan: '',
          devSite: '',
          devParentRelType: 'child',
          devPresentLastScan: 1,
          devAlertDown: 0,
          devFlapping: 0,
          devIsSleeping: 0,
          devIsArchived: 0,
          devIsNew: 0,
          devIsNetworkNodeDynamic: 0,
          devIcon: ''
        }
      ];

      NaxMapHost.setDevices(deviceBList, true);
      NaxHtmlRenderer.render(NaxMapHost.getState(), container, NaxMapHost);

      const cardB = container.querySelector('[data-mac="bb:22:22:22:22:22"]');
      assert.ok(cardB);
      assert.equal(cardB, cardA, 'Expected Device B to recycle the exact pooled HTMLElement previously bound to Device A');

      // Verify zero stale attributes or text leaked from Device A
      assert.equal(cardB.getAttribute('data-stale-secret'), null, 'Custom data-stale-secret must be scrubbed on recycle');
      assert.equal(cardB.getAttribute('onclick'), null, 'Inline onclick attribute must be scrubbed on recycle');
      assert.equal(cardB.getAttribute('data-mac'), 'bb:22:22:22:22:22');
      assert.equal(cardB.getAttribute('data-name'), 'Clean-Device-B');
      assert.equal(cardB.getAttribute('data-vendor'), 'Vendor-B');
      assert.equal(cardB.getAttribute('data-ip'), '192.168.1.50');
      assert.equal(cardB.getAttribute('data-port'), '');
      assert.equal(cardB.getAttribute('data-ssid'), '');
      assert.equal(cardB.getAttribute('data-vlan'), '');
      assert.equal(cardB.getAttribute('data-site'), '');
      assert.equal(cardB.getAttribute('data-alertdown'), '0');
      assert.equal(cardB.getAttribute('data-flapping'), '0');
      assert.equal(cardB.getAttribute('data-devisnetworknodedynamic'), '0');
      assert.ok(cardB.classList.contains('status-online'));
      assert.ok(!cardB.classList.contains('status-down'));
      assert.ok(!cardB.classList.contains('node-network-device'));

      const cardBHtml = cardB.outerHTML;
      assert.ok(!cardBHtml.includes('Device-A'));
      assert.ok(!cardBHtml.includes('Secret-SSID-A'));
      assert.ok(!cardBHtml.includes('999'));
      assert.ok(!cardBHtml.includes('TOP_SECRET_TOKEN'));
      assert.ok(!cardBHtml.includes('<script'));
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: < 16 ms (>= 60 FPS) Pan/Zoom Update at N = 30,000
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: Viewport Pan/Zoom Update at N = 30,000 in < 16 ms (>= 60 FPS)', () => {
    it('executes viewport pan and zoom updates at N = 30,000 in < 16 ms per frame', () => {
      NaxMapHost.init({ search: '?renderer=html&synthetic=30000' });
      const state = NaxMapHost.getState();
      NaxHtmlRenderer.render(state, container, NaxMapHost);

      // Warm up JIT with 2 pan steps
      NaxHtmlRenderer.panBy(-120, -80);
      NaxHtmlRenderer.panBy(120, 80);

      const frameTimes = [];
      for (let step = 0; step < 20; step++) {
        const t0 = performance.now();
        if (step % 4 === 0) {
          NaxHtmlRenderer.zoomIn();
        } else if (step % 4 === 2) {
          NaxHtmlRenderer.zoomOut();
        } else {
          NaxHtmlRenderer.panBy(-180, -140);
        }
        const elapsed = performance.now() - t0;
        frameTimes.push(elapsed);

        assert.ok(
          container.querySelectorAll('.nax-html-card').length <= 150,
          `Step ${step}: mounted cards exceeded 150`
        );
      }

      const avgMs = frameTimes.reduce((a, b) => a + b, 0) / frameTimes.length;
      const maxMs = Math.max(...frameTimes);

      assert.ok(
        avgMs < 16,
        `Expected average pan/zoom frame time < 16 ms at N = 30,000, got ${avgMs.toFixed(2)} ms (max ${maxMs.toFixed(2)} ms)`
      );
      assert.ok(
        maxMs < 16,
        `Expected max pan/zoom frame time < 16 ms at N = 30,000, got ${maxMs.toFixed(2)} ms`
      );

      // Also exercise mouse drag, wheel zoom, radial layout, search, highlight, and destroy lifecycle
      const stage = container.querySelector('.nax-html-stage');
      stage.dispatchEvent({ type: 'mousedown', button: 0, clientX: 100, clientY: 100, target: stage });
      stage.dispatchEvent({ type: 'mousemove', clientX: 220, clientY: 160 });
      stage.dispatchEvent({ type: 'mouseup' });
      stage.dispatchEvent({ type: 'wheel', deltaY: -100, offsetX: 400, offsetY: 300, preventDefault() {} });
      stage.dispatchEvent({ type: 'wheel', deltaY: 100, offsetX: 400, offsetY: 300, preventDefault() {} });

      NaxMapHost.setLayoutMode('radial');
      NaxHtmlRenderer.render(NaxMapHost.getState(), container, NaxMapHost);
      assert.ok(container.querySelectorAll('.nax-html-card').length <= 150);

      NaxMapHost.setSearchQuery('Router-1');
      NaxMapHost.highlightNode('internet');
      NaxHtmlRenderer.destroy(container);
      assert.equal(NaxHtmlRenderer.getPoolState().mountedCount, 0);
    });
  });
});

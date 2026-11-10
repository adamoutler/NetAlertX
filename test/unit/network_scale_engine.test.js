'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

const Engine = require('../../front/js/network-scale-engine.js');
const CacheModule = require('../../front/js/cache.js');
const UiComponents = require('../../front/js/ui_components.js');

const {
  NODE_WIDTH,
  NODE_HEIGHT,
  ROW_STEP,
  COL_STEP,
  MAX_TREE_DEPTH,
  iconCache,
  escapeHtml,
  sanitizeSvgIcon,
  decodeAndSanitizeIcon,
  normalizeTopologyNode,
  buildHierarchy,
  buildClusteredTree,
  expandCluster,
  setClusterPage,
  resetClusterState,
  computeTreeLayout,
  computeRadialLayout,
  Quadtree2D,
  generateSyntheticTopologyJS
} = Engine;

describe('NETALERTXN-3: NetworkScaleEngine, Cache Quota Guard & Hover XSS Sanitizer', () => {
  beforeEach(() => {
    resetClusterState();
    iconCache.clear();
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: 1, 100, 1,000, and 30,000 Nodes + Metadata + Quadtree2D
  // ---------------------------------------------------------------------------
  describe('Positive: Scale Pipeline (1, 100, 1,000, and 30,000 nodes), Metadata & Quadtree2D', () => {
    const scales = [1, 100, 1000, 30000];

    for (const count of scales) {
      it(`accurately processes ${count.toLocaleString()} nodes in < 100 ms with zero overlapping sibling coordinates`, () => {
        const devices = generateSyntheticTopologyJS(count, 42, false);
        assert.equal(devices.length, count);

        // Warm iconCache on first pass as in browser runtime
        for (let i = 0; i < Math.min(devices.length, 16); i++) {
          decodeAndSanitizeIcon(devices[i].devIcon);
        }

        const t0 = performance.now();
        const hierarchy = buildHierarchy(devices, {
          showOffline: true,
          showArchived: true,
          order: 'Port'
        });
        const clustered = buildClusteredTree(hierarchy, {
          clusterThreshold: 24,
          bucketSize: 25
        });
        const layout = computeTreeLayout(clustered);
        const elapsedMs = performance.now() - t0;

        assert.ok(
          elapsedMs < 100,
          `Expected pipeline for ${count} nodes to finish in < 100 ms, took ${elapsedMs.toFixed(2)} ms`
        );

        assert.equal(hierarchy.devMac, 'internet');
        assert.equal(hierarchy.totalNodes, count);
        assert.ok(layout.nodes.length >= 1);
        assert.equal(layout.quadtree.size, layout.nodes.length);

        // Verify fixed-pitch constants are respected
        assert.equal(layout.constants.NODE_WIDTH, NODE_WIDTH);
        assert.equal(layout.constants.NODE_HEIGHT, NODE_HEIGHT);
        assert.equal(layout.constants.ROW_STEP, ROW_STEP);
        assert.equal(layout.constants.COL_STEP, COL_STEP);

        // Verify zero overlapping coordinates among nodes at the same depth column
        const byDepth = new Map();
        for (const n of layout.nodes) {
          assert.equal(n.x, n.depth * COL_STEP);
          if (!byDepth.has(n.depth)) {
            byDepth.set(n.depth, []);
          }
          byDepth.get(n.depth).push(n);
        }

        for (const [depth, colNodes] of byDepth.entries()) {
          for (let i = 1; i < colNodes.length; i++) {
            const prev = colNodes[i - 1];
            const curr = colNodes[i];
            assert.ok(
              curr.y >= prev.y + NODE_HEIGHT,
              `Overlap detected at depth ${depth}: prev.y=${prev.y}, curr.y=${curr.y}`
            );
          }
        }

        // Verify Quadtree2D range query and hit-testing
        const rootLayoutNode = layout.nodeMap.get('internet');
        assert.ok(rootLayoutNode);
        const hit = layout.quadtree.findAt(rootLayoutNode.x + 10, rootLayoutNode.y + 10);
        assert.ok(hit);
        assert.equal(hit.id, 'internet');

        const viewportNodes = layout.quadtree.queryRange(
          rootLayoutNode.x,
          rootLayoutNode.y - 300,
          rootLayoutNode.x + 800,
          rootLayoutNode.y + 300
        );
        assert.ok(viewportNodes.length >= 1);
      });
    }

    it('normalizes port, WiFi/Ethernet medium, link dash style, linkColor, and status accurately', () => {
      const wifiNode = normalizeTopologyNode({
        devMac: 'AA:BB:CC:DD:EE:01',
        devParentMAC: 'internet',
        devName: 'Corp Laptop',
        devParentPort: 0,
        devSSID: 'Corp-WiFi',
        devVlan: '20',
        devParentRelType: 'child',
        devPresentLastScan: 1,
        devFlapping: 0
      });
      assert.equal(wifiNode.devMac, 'aa:bb:cc:dd:ee:01');
      assert.equal(wifiNode.portLabel, '');
      assert.equal(wifiNode.connectionMedium, 'wifi');
      assert.equal(wifiNode.mediumIcon, 'fa-wifi');
      assert.equal(wifiNode.devIsEthernet, false);
      assert.equal(wifiNode.linkStyle, 'dashed');
      assert.equal(wifiNode.linkLabel, '20/Corp-WiFi');
      assert.equal(wifiNode.linkColor, '#f39c12');
      assert.equal(wifiNode.status, 'online');
      assert.equal(wifiNode.statusColor, '#00a65a');
      assert.equal(wifiNode.statusCssText, 'text-green');

      const ethNode = normalizeTopologyNode({
        devMac: 'AA:BB:CC:DD:EE:02',
        devParentMAC: 'internet',
        devName: 'NAS Server',
        devParentPort: '12',
        devSSID: '',
        devVlan: '',
        devParentRelType: 'nic',
        devPresentLastScan: 0,
        devAlertDown: 1
      });
      assert.equal(ethNode.portLabel, '12');
      assert.equal(ethNode.connectionMedium, 'ethernet');
      assert.equal(ethNode.mediumIcon, 'fa-ethernet');
      assert.equal(ethNode.devIsEthernet, true);
      assert.equal(ethNode.linkStyle, 'solid');
      assert.equal(ethNode.linkLabel, '');
      assert.equal(ethNode.linkColor, '#dd4b39');
      assert.equal(ethNode.status, 'down');
      assert.equal(ethNode.statusColor, '#dd4b39');
      assert.equal(ethNode.statusCssText, 'text-red');

      const virtualNode = normalizeTopologyNode({
        devMac: 'AA:BB:CC:DD:EE:03',
        devParentMAC: 'internet',
        devName: 'VM Guest',
        devParentPort: 'None',
        devSSID: '',
        devVlan: '100',
        devParentRelType: 'virtual',
        devPresentLastScan: 0,
        devIsSleeping: 1,
        devIsNew: 1
      });
      assert.equal(virtualNode.portLabel, '');
      assert.equal(virtualNode.connectionMedium, 'unknown');
      assert.equal(virtualNode.mediumIcon, 'fa-circle-question');
      assert.equal(virtualNode.devIsEthernet, false);
      assert.equal(virtualNode.linkStyle, 'dotted');
      assert.equal(virtualNode.linkLabel, '100/');
      assert.equal(virtualNode.linkColor, '#0060df');
      assert.equal(virtualNode.status, 'sleeping');
      assert.equal(virtualNode.statusColor, '#00c0ef');
      assert.equal(virtualNode.statusCssText, 'text-aqua');
      assert.equal(virtualNode.isNew, true);

      const flappingLogicalNode = normalizeTopologyNode({
        devMac: 'AA:BB:CC:DD:EE:04',
        devParentMAC: 'internet',
        devParentRelType: 'logical',
        devPresentLastScan: 1,
        devFlapping: 1
      });
      assert.equal(flappingLogicalNode.linkColor, '#00a65a');
      assert.equal(flappingLogicalNode.status, 'flapping');
      assert.equal(flappingLogicalNode.statusColor, '#f39c12');
      assert.equal(flappingLogicalNode.statusCssText, 'text-yellow');

      const archivedDefaultNode = normalizeTopologyNode({
        devMac: 'AA:BB:CC:DD:EE:05',
        devParentMAC: 'internet',
        devParentRelType: '',
        devPresentLastScan: 0,
        devIsArchived: 1
      });
      assert.equal(archivedDefaultNode.linkColor, '#5B5B66');
      assert.equal(archivedDefaultNode.status, 'archived');
      assert.equal(archivedDefaultNode.statusColor, '#808080');
      assert.equal(archivedDefaultNode.statusCssText, 'text-gray50');
    });

    it('supports Super-Node leaf clustering, expandCluster(), setClusterPage(), and computeRadialLayout()', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'fa:ce:00:00:00:01', devParentMAC: 'internet', devName: 'Child-Switch', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      // Add 60 Ethernet leaves on ports 1..60 under internet
      for (let p = 1; p <= 60; p++) {
        devices.push({
          devMac: `fa:ce:00:00:01:${p.toString(16).padStart(2, '0')}`,
          devParentMAC: 'internet',
          devName: `Leaf-${p}`,
          devParentPort: p,
          devVlan: '10',
          devPresentLastScan: p % 2,
          devIsNetworkNodeDynamic: 0
        });
      }

      const hierarchy = buildHierarchy(devices, { showOffline: true, order: 'Port' });
      const clustered = buildClusteredTree(hierarchy, { clusterThreshold: 24, bucketSize: 25, pageSize: 25 });

      // Child-Switch must be preserved individually; 60 leaves grouped into 3 port-range clusters (1-25, 26-50, 51-75)
      const hwNodes = clustered.children.filter((c) => !c.isCluster);
      const clusterNodes = clustered.children.filter((c) => c.isCluster);
      assert.equal(hwNodes.length, 1);
      assert.equal(hwNodes[0].devName, 'Child-Switch');
      assert.equal(clusterNodes.length, 3);

      const firstCluster = clusterNodes[0];
      assert.equal(firstCluster.counts.total, 25);
      assert.equal(firstCluster.expanded, false);
      assert.equal(firstCluster.children.length, 0);

      // Expand firstCluster and verify inline pagination
      const expandedState = expandCluster(firstCluster.clusterId, true);
      assert.equal(expandedState.expanded, true);
      assert.equal(firstCluster.children.length, 25);

      // Test radial layout on clustered tree
      const radial = computeRadialLayout(clustered);
      assert.equal(radial.nodes.length, 1 + 1 + 3 + 25);
      assert.equal(radial.quadtree.size, radial.nodes.length);

      // Collapse cluster back
      expandCluster(firstCluster.clusterId, false);
      assert.equal(firstCluster.children.length, 0);

      // Test multi-page pagination within a single WiFi SSID cluster of 55 devices
      const wifiDevices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      for (let i = 1; i <= 55; i++) {
        wifiDevices.push({
          devMac: `fa:ce:00:02:00:${i.toString(16).padStart(2, '0')}`,
          devParentMAC: 'internet',
          devName: `WiFi-Client-${i.toString().padStart(2, '0')}`,
          devSSID: 'guest net wifi',
          devVlan: '20',
          devPresentLastScan: 1
        });
      }
      const wifiHierarchy = buildHierarchy(wifiDevices, { order: 'Name' });
      const wifiClustered = buildClusteredTree(wifiHierarchy, { clusterThreshold: 24, pageSize: 25 });
      assert.equal(wifiClustered.children.length, 1);
      const wifiCluster = wifiClustered.children[0];
      assert.equal(wifiCluster.label, 'WiFi: guest net wifi (VLAN 20)');
      assert.equal(wifiCluster.totalPages, 3);

      expandCluster(wifiCluster.clusterId, true);
      assert.equal(wifiCluster.children.length, 25);
      setClusterPage(wifiCluster.clusterId, 2);
      assert.equal(wifiCluster.currentPage, 2);
      assert.equal(wifiCluster.children.length, 5);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: SVG Sanitizer, HTML Escaper & Hover Tooltip
  // ---------------------------------------------------------------------------
  describe('Negative/Security: XSS Neutralization in Icons, Escaper & initHoverNodeInfo', () => {
    it('sanitizeSvgIcon strips <svg onload=alert(1)>, <script>, <img onerror=...>, <foreignObject>, <use>, and javascript: URIs', () => {
      const p1 = sanitizeSvgIcon('<svg onload=alert(1) viewBox="0 0 24 24"><path d="M0 0h24v24H0z"/></svg>');
      assert.ok(!p1.toLowerCase().includes('onload'));
      assert.ok(!p1.toLowerCase().includes('alert'));
      assert.ok(p1.includes('<svg viewBox="0 0 24 24"><path d="M0 0h24v24H0z" /></svg>'));

      const p2 = sanitizeSvgIcon('<script>alert("xss")</script><i class="fa-solid fa-wifi" onclick="evil()"></i>');
      assert.ok(!p2.toLowerCase().includes('<script'));
      assert.ok(!p2.toLowerCase().includes('alert'));
      assert.ok(!p2.toLowerCase().includes('onclick'));
      assert.equal(p2, '<i class="fa-solid fa-wifi"></i>');

      const p3 = sanitizeSvgIcon('<img src=x onerror=alert(1)><span class="icon"></span>');
      assert.ok(!p3.toLowerCase().includes('<img'));
      assert.ok(!p3.toLowerCase().includes('onerror'));
      assert.equal(p3, '<span class="icon"></span>');

      const p4 = sanitizeSvgIcon('<svg><foreignObject><iframe src="javascript:alert(1)"></iframe><body onload=alert(1)></body></foreignObject><circle cx="5" cy="5" r="4"/></svg>');
      assert.ok(!p4.toLowerCase().includes('foreignobject'));
      assert.ok(!p4.toLowerCase().includes('iframe'));
      assert.ok(!p4.toLowerCase().includes('javascript:'));
      assert.equal(p4, '<svg><circle cx="5" cy="5" r="4" /></svg>');

      const p5 = sanitizeSvgIcon('<svg><use href="javascript:alert(1)" xlink:href="data:text/html,<script>alert(1)</script>"/></svg>');
      assert.ok(!p5.toLowerCase().includes('<use'));
      assert.ok(!p5.toLowerCase().includes('javascript:'));
      assert.ok(!p5.toLowerCase().includes('data:text/html'));
      assert.equal(p5, '<svg></svg>');

      // Verify decodeAndSanitizeIcon caches by base64 key
      const b64Hostile = Buffer.from('<svg onload=alert(1)><rect width="10" height="10"/></svg>').toString('base64');
      const sanitized1 = decodeAndSanitizeIcon(b64Hostile);
      const sanitized2 = decodeAndSanitizeIcon(b64Hostile);
      assert.equal(sanitized1, sanitized2);
      assert.equal(sanitized1, '<svg><rect width="10" height="10" /></svg>');
      assert.equal(iconCache.has(b64Hostile), true);
    });

    it('escapeHtml and initHoverNodeInfo neutralize attribute/tag breakout strings across all device fields', () => {
      const hostilePayload = '"><script>alert(1)</script><img src=x onerror=alert(1) \' onload=\'alert(1)';
      const escaped = escapeHtml(hostilePayload);
      assert.ok(!escaped.includes('<'));
      assert.ok(!escaped.includes('>'));
      assert.ok(!escaped.includes('"'));
      assert.ok(!escaped.includes("'"));

      const hostileIconB64 = Buffer.from('<svg onload="alert(1)"><script>alert(2)</script><foreignObject><img src=x onerror=alert(3)></foreignObject><path d="M1 1"/></svg>').toString('base64');

      // Test via initHoverNodeInfo with a minimal jQuery stub capturing $('#hover-box').html(...)
      let capturedHoverBoxHtml = '';
      const eventHandlers = {};
      const hoverElementData = {
        icon: hostileIconB64,
        name: '"><script>alert("name")</script>',
        ip: '10.0.0.1"><img src=x onerror=alert("ip")>',
        mac: 'aa:bb:cc:dd:ee:ff" onmouseover="alert(1)',
        vendor: 'Vendor<svg onload=alert("vendor")>',
        type: 'Switch"><iframe src="javascript:alert(1)">',
        firstseen: '2026-01-01"><script>alert("first")</script>',
        lastseen: '2026-01-02"><script>alert("last")</script>',
        relationship: 'child" onclick="alert(1)',
        port: '1"><svg onload=alert("port")>',
        ssid: 'Guest"><img src=x onerror=alert("ssid")>',
        site: 'HQ"><script>alert("site")</script>',
        present: 1,
        alertdown: 0,
        flapping: 0
      };

      const prevJquery = global.$;
      try {
        global.$ = function (selector) {
          if (selector === '#hover-box') {
            return {
              length: 1,
              html(val) {
                if (val !== undefined) {
                  capturedHoverBoxHtml = val;
                  return this;
                }
                return capturedHoverBoxHtml;
              },
              fadeIn() {
                return this;
              },
              fadeOut() {
                return this;
              },
              css() {
                return this;
              }
            };
          }
          if (selector === global.document || selector === undefined || selector === 'document') {
            return {
              on(eventName, subSelector, fn) {
                eventHandlers[eventName] = fn;
                return this;
              }
            };
          }
          return {
            data(key) {
              return hoverElementData[key];
            },
            attr() {
              return this;
            }
          };
        };

        UiComponents.initHoverNodeInfo({ delayMs: 0, forceRebind: true });
        assert.equal(typeof eventHandlers.mouseenter, 'function');

        // Trigger mouseenter on a mock element
        const mockDomEl = { removeAttribute() {} };
        eventHandlers.mouseenter.call(mockDomEl, {});

        assert.ok(capturedHoverBoxHtml.length > 0, 'Expected #hover-box HTML to be populated');
        assert.ok(!capturedHoverBoxHtml.includes('<script>'), 'Must not contain unescaped <script>');
        assert.ok(!capturedHoverBoxHtml.includes('<iframe'), 'Must not contain <iframe');
        assert.ok(!capturedHoverBoxHtml.includes('<foreignObject'), 'Must not contain <foreignObject');
        assert.ok(!capturedHoverBoxHtml.includes('<img '), 'Must not contain unescaped <img tag');
        assert.ok(!capturedHoverBoxHtml.includes('<svg onload'), 'Must not contain <svg onload handler');
        assert.ok(capturedHoverBoxHtml.includes('&lt;script&gt;alert(&quot;name&quot;)&lt;/script&gt;'));
        assert.ok(capturedHoverBoxHtml.includes('&lt;img src=x onerror=alert(&quot;ssid&quot;)&gt;'));
        assert.ok(capturedHoverBoxHtml.includes('<svg><path d="M1 1" /></svg>'));
      } finally {
        global.$ = prevJquery;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: Cycles, Self-Loops, 500-Deep Chain & Quota Guard
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: Cyclic Graphs, Self-Loops, 500-Deep Chains & QuotaExceededError Guard', () => {
    it('handles cyclic graphs (A -> B -> C -> A) without infinite recursion or lost nodes', () => {
      const cyclicDevices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1 },
        { devMac: 'aa:00:00:00:00:01', devParentMAC: 'aa:00:00:00:00:03', devName: 'Node-A', devPresentLastScan: 1 },
        { devMac: 'aa:00:00:00:00:02', devParentMAC: 'aa:00:00:00:00:01', devName: 'Node-B', devPresentLastScan: 1 },
        { devMac: 'aa:00:00:00:00:03', devParentMAC: 'aa:00:00:00:00:02', devName: 'Node-C', devPresentLastScan: 1 }
      ];

      const hierarchy = buildHierarchy(cyclicDevices);
      assert.equal(hierarchy.totalNodes, 4);
      assert.ok(hierarchy.cyclesDetected.length >= 1);

      const layout = computeTreeLayout(hierarchy);
      assert.equal(layout.nodes.length, 4);
    });

    it('handles self-loops (A -> A) cleanly and attaches node under root', () => {
      const selfLoopDevices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1 },
        { devMac: 'bb:00:00:00:00:01', devParentMAC: 'bb:00:00:00:00:01', devName: 'Self-Loop-A', devPresentLastScan: 1 }
      ];

      const hierarchy = buildHierarchy(selfLoopDevices);
      assert.equal(hierarchy.totalNodes, 2);
      assert.equal(hierarchy.cyclesDetected.length, 1);
      assert.equal(hierarchy.cyclesDetected[0].type, 'self-loop');
      assert.equal(hierarchy.children.length, 1);
      assert.equal(hierarchy.children[0].devMac, 'bb:00:00:00:00:01');
    });

    it('caps 500-deep chains at MAX_TREE_DEPTH = 64 without throwing RangeError', () => {
      const deepChain = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1 }
      ];
      for (let i = 1; i <= 500; i++) {
        const mac = `cc:00:00:00:${((i >>> 8) & 0xff).toString(16).padStart(2, '0')}:${(i & 0xff).toString(16).padStart(2, '0')}`;
        const prevMac = i === 1
          ? 'internet'
          : `cc:00:00:00:${(((i - 1) >>> 8) & 0xff).toString(16).padStart(2, '0')}:${((i - 1) & 0xff).toString(16).padStart(2, '0')}`;
        deepChain.push({
          devMac: mac,
          devParentMAC: prevMac,
          devName: `Chain-${i}`,
          devPresentLastScan: 1
        });
      }

      const hierarchy = buildHierarchy(deepChain);
      assert.equal(hierarchy.maxDepthReached, true);
      assert.equal(hierarchy.maxDepth, MAX_TREE_DEPTH);
      assert.equal(hierarchy.totalNodes, 501);

      const layout = computeTreeLayout(hierarchy);
      assert.equal(layout.nodes.length, 501);
      for (const n of layout.nodes) {
        assert.ok(n.depth <= MAX_TREE_DEPTH, `Expected depth <= ${MAX_TREE_DEPTH}, got ${n.depth}`);
      }
    });

    it('30,000-node setCache() falls back to window.__naxMemoryCache without throwing QuotaExceededError', () => {
      const devices30k = generateSyntheticTopologyJS(30000, 99, false);
      const largeJson = JSON.stringify(devices30k);

      const prevLocalStorage = global.localStorage;
      try {
        // Simulate browser localStorage throwing QuotaExceededError on > 5 MB payload
        global.localStorage = {
          getItem() {
            return null;
          },
          setItem() {
            const err = new Error('The quota has been exceeded.');
            err.name = 'QuotaExceededError';
            throw err;
          }
        };

        assert.doesNotThrow(() => {
          CacheModule.setCache(CacheModule.CACHE_KEYS.DEVICES_TOPOLOGY, largeJson);
        });

        const memMap = CacheModule.getMemoryCacheMap();
        assert.equal(memMap.has(CacheModule.CACHE_KEYS.DEVICES_TOPOLOGY), true);

        const retrieved = CacheModule.getCache(CacheModule.CACHE_KEYS.DEVICES_TOPOLOGY);
        assert.equal(retrieved.length, largeJson.length);
      } finally {
        global.localStorage = prevLocalStorage;
      }
    });
  });
});

'use strict';

const { describe, it, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');

const Engine = require('../../front/js/network-scale-engine.js');
const CacheModule = require('../../front/js/cache.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxSvgRenderer = require('../../front/js/network-map-svg.js');
const NetworkTree = require('../../front/js/network-tree.js');

describe('NETALERTXN-6: [Plugin 1A / Revised SVG Core] Pure SVG Card Geometry (190x42px), <defs> Symbols & Semantic Zoom', () => {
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
  // 1. Positive Tests: Constant 190x42px Card Geometry (1 vs 500 Leaves),
  //    Port Numbers, WiFi/Ethernet <defs> Symbols, Link Dash Styles & VLAN/SSID
  // ---------------------------------------------------------------------------
  describe('Positive: Constant 190x42px Geometry, <defs> Symbols, Status Colors, Links & Labels', () => {
    it('renders nodes with constant width="190", height="28", rx="14" regardless of whether leaf count is 1 or 500', () => {
      // 1-leaf topology
      const oneLeafDevices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:01', devParentMAC: 'internet', devName: 'Single-Leaf', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 }
      ];

      NaxMapHost.init({ renderer: 'svg', devices: oneLeafDevices });
      const svg1 = container.querySelector('svg.nax-svg-canvas');
      assert.ok(svg1, 'Expected <svg class="nax-svg-canvas"> to be mounted');

      const nodes1 = svg1.querySelectorAll('g.svg-node');
      assert.equal(nodes1.length, 2);
      for (const nodeEl of nodes1) {
        assert.equal(nodeEl.getAttribute('width'), '190');
        assert.equal(nodeEl.getAttribute('height'), '28');
        const bgRect = nodeEl.querySelector('rect.nax-card-bg');
        assert.ok(bgRect);
        assert.equal(bgRect.getAttribute('width'), '190');
        assert.equal(bgRect.getAttribute('height'), '28');
        assert.equal(bgRect.getAttribute('rx'), '14');
      }

      // 500-leaf topology (tested both with autoCluster=false and autoCluster=true)
      const fiveHundredLeaves = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      for (let i = 1; i <= 500; i++) {
        const b3 = ((i >>> 8) & 0xff).toString(16).padStart(2, '0');
        const b4 = (i & 0xff).toString(16).padStart(2, '0');
        fiveHundredLeaves.push({
          devMac: `aa:bb:05:00:${b3}:${b4}`,
          devParentMAC: 'internet',
          devName: `Leaf-${i}`,
          devParentPort: i,
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 0
        });
      }

      NaxMapHost.setDevices(fiveHundredLeaves, true);
      NaxMapHost.applyFilters({ autoCluster: false });

      const svg500 = container.querySelector('svg.nax-svg-canvas');
      const nodes500 = svg500.querySelectorAll('g.svg-node');
      assert.ok(nodes500.length > 0);
      assert.ok(nodes500.length <= NaxSvgRenderer.MAX_DOM_SVG_NODES);

      for (const nodeEl of nodes500) {
        assert.equal(nodeEl.getAttribute('width'), '190');
        assert.equal(nodeEl.getAttribute('height'), '28');
        const bgRect = nodeEl.querySelector('rect.nax-card-bg');
        assert.ok(bgRect);
        assert.equal(bgRect.getAttribute('width'), '190');
        assert.equal(bgRect.getAttribute('height'), '28');
        assert.equal(bgRect.getAttribute('rx'), '14');
      }
    });

    it('outputs <defs> symbols, accurate port numbers, WiFi/Ethernet/Unknown symbols, status accent bars, link dash styles, and VLAN/SSID edge labels', () => {
      const customSvgIconB64 = Buffer.from(
        '<svg viewBox="0 0 24 24"><path d="M2 2h20v20H2z"/><circle cx="12" cy="12" r="5"/></svg>'
      ).toString('base64');

      const devices = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'WAN Gateway',
          devPresentLastScan: 1,
          devFlapping: 0,
          devIsNetworkNodeDynamic: 1,
          devIcon: customSvgIconB64
        },
        {
          devMac: 'aa:bb:cc:00:00:01',
          devParentMAC: 'internet',
          devName: 'Distribution-Switch',
          devParentPort: 24,
          devSSID: '',
          devVlan: '10',
          devParentRelType: 'nic',
          devPresentLastScan: 1,
          devFlapping: 1, // flapping (#f39c12)
          devIsNetworkNodeDynamic: 1,
          devIcon: customSvgIconB64
        },
        {
          devMac: 'aa:bb:cc:00:00:02',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Corp-WiFi-Laptop',
          devParentPort: 0,
          devSSID: 'Corp-5G',
          devVlan: '20',
          devParentRelType: 'child',
          devPresentLastScan: 0,
          devIsSleeping: 1, // sleeping (#00c0ef)
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:03',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Hypervisor-VM',
          devParentPort: 'None',
          devSSID: '',
          devVlan: '100',
          devParentRelType: 'virtual',
          devPresentLastScan: 0,
          devAlertDown: 1, // down (#dd4b39)
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:04',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Archived-NAS',
          devParentPort: 8,
          devSSID: '',
          devVlan: '',
          devParentRelType: 'logical',
          devPresentLastScan: 0,
          devIsArchived: 1, // archived (#808080)
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:05',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Offline-Sensor',
          devParentPort: '',
          devSSID: '',
          devVlan: '',
          devParentRelType: '',
          devPresentLastScan: 0,
          devIsArchived: 0,
          devAlertDown: 0, // offline (#808080)
          devIsNetworkNodeDynamic: 0
        }
      ];

      NaxMapHost.init({ renderer: 'svg', devices });
      NaxMapHost.applyFilters({ showOffline: true, showArchived: true, autoCluster: false });

      const svg = container.querySelector('svg.nax-svg-canvas');
      assert.ok(svg);

      // 1. Verify <defs> built-in and deduplicated device icon <symbol> definitions
      assert.ok(svg.querySelector('#nax-icon-wifi'), 'Missing #nax-icon-wifi symbol');
      assert.ok(svg.querySelector('#nax-icon-ethernet'), 'Missing #nax-icon-ethernet symbol');
      assert.ok(svg.querySelector('#nax-icon-unknown'), 'Missing #nax-icon-unknown symbol');
      assert.ok(svg.querySelector('#nax-icon-hw'), 'Missing #nax-icon-hw symbol');
      const devSymbols = svg.querySelectorAll('defs symbol');
      assert.ok(devSymbols.length >= 6);

      // 2. Verify status accent bar colors across all 6 status states
      const expectedStatusColors = {
        internet: '#00a65a',            // online
        'aa:bb:cc:00:00:01': '#f39c12', // flapping
        'aa:bb:cc:00:00:02': '#00c0ef', // sleeping
        'aa:bb:cc:00:00:03': '#dd4b39', // down
        'aa:bb:cc:00:00:04': '#808080', // archived
        'aa:bb:cc:00:00:05': '#808080'  // offline
      };
      for (const [mac, color] of Object.entries(expectedStatusColors)) {
        const nodeEl = svg.querySelector(`g.svg-node[data-mac="${mac}"]`);
        assert.ok(nodeEl, `Expected node ${mac} to be rendered`);
        const statusBar = nodeEl.querySelector('rect.nax-status-bar');
        assert.equal(statusBar.getAttribute('fill'), color, `Mismatch status color for ${mac}`);
      }

      // 3. Verify port numbers, medium symbols, hardware badge & collapse button
      const switchNode = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:00:00:01"]');
      assert.equal(switchNode.querySelector('.nax-port-label').textContent, '24');
      assert.equal(switchNode.querySelector('.nax-medium-icon').getAttribute('href'), '#nax-icon-ethernet');
      assert.ok(switchNode.querySelector('.nax-hw-badge use.fa-hard-drive'));
      assert.equal(switchNode.querySelector('.nax-collapse-label').textContent, '-4');

      const wifiNode = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:00:00:02"]');
      assert.equal(wifiNode.querySelector('.nax-port-label').textContent, '');
      assert.equal(wifiNode.querySelector('.nax-medium-icon').getAttribute('href'), '#nax-icon-wifi');
      assert.equal(wifiNode.querySelector('.nax-hw-badge'), null);

      const vmNode = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:00:00:03"]');
      assert.equal(vmNode.querySelector('.nax-medium-icon').getAttribute('href'), '#nax-icon-unknown');

      // 4. Verify cubic Bezier links, relationship colors, dash styles & VLAN/SSID labels
      const switchLink = svg.querySelector('path.nax-svg-link[data-target="aa:bb:cc:00:00:01"]');
      assert.ok(switchLink.getAttribute('d').includes('C '));
      assert.equal(switchLink.getAttribute('stroke'), '#dd4b39'); // nic
      assert.equal(switchLink.getAttribute('data-link-style'), 'solid');
      assert.equal(switchLink.getAttribute('stroke-dasharray'), null);

      const wifiLinkGroup = svg.querySelector('g.nax-svg-link-group[data-target="aa:bb:cc:00:00:02"]');
      const wifiLink = wifiLinkGroup.querySelector('path.nax-svg-link');
      assert.equal(wifiLink.getAttribute('stroke'), '#f39c12'); // child
      assert.equal(wifiLink.getAttribute('data-link-style'), 'dashed');
      assert.equal(wifiLink.getAttribute('stroke-dasharray'), '6,4');
      assert.equal(wifiLinkGroup.querySelector('text.nax-link-label').textContent, '20/Corp-5G');

      const vmLinkGroup = svg.querySelector('g.nax-svg-link-group[data-target="aa:bb:cc:00:00:03"]');
      const vmLink = vmLinkGroup.querySelector('path.nax-svg-link');
      assert.equal(vmLink.getAttribute('stroke'), '#0060df'); // virtual
      assert.equal(vmLink.getAttribute('data-link-style'), 'dotted');
      assert.equal(vmLink.getAttribute('stroke-dasharray'), '2,3');
      assert.equal(vmLinkGroup.querySelector('text.nax-link-label').textContent, '100/');

      const logicalLink = svg.querySelector('path.nax-svg-link[data-target="aa:bb:cc:00:00:04"]');
      assert.equal(logicalLink.getAttribute('stroke'), '#00a65a'); // logical
      assert.equal(logicalLink.getAttribute('data-link-style'), 'solid');
    });

    it('supports network-tree.js initTree() and toggleSubTree() delegation to NaxSvgRenderer', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:01', devParentMAC: 'internet', devName: 'Switch-A', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:02', devParentMAC: 'aa:bb:cc:00:00:01', devName: 'PC-1', devParentPort: 2, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 }
      ];
      NaxMapHost.init({ renderer: 'svg', devices });

      let spinnerHidden = false;
      global.hideSpinner = () => { spinnerHidden = true; };

      NetworkTree.initTree(NaxMapHost.getState().fullHierarchy);
      assert.equal(spinnerHidden, true);
      assert.equal(container.querySelectorAll('g.svg-node').length, 3);

      // Collapse Switch-A via toggleSubTree
      NetworkTree.toggleSubTree('aa:bb:cc:00:00:01', 'internet');
      assert.equal(container.querySelectorAll('g.svg-node').length, 2);

      // Expand Switch-A back via clicking collapse button on the SVG node
      const collapseBtn = container.querySelector('g.nax-collapse-btn[data-mytreemac="aa:bb:cc:00:00:01"]');
      assert.ok(collapseBtn);
      collapseBtn.click();
      assert.equal(container.querySelectorAll('g.svg-node').length, 3);

      // Direct renderHierarchy with raw device array and helper getters
      NaxMapHost.reset();
      NaxSvgRenderer.renderHierarchy(devices, container, { autoCluster: false });
      assert.ok(NaxSvgRenderer.getSvgElement());
      assert.equal(NaxSvgRenderer.getMountedNodeMap().size, 3);
      assert.equal(NaxSvgRenderer.getMountedLinkMap().size, 2);
      assert.equal(NaxSvgRenderer.getZoomTierClass(0.2), 'nax-zoom-macro');
      assert.equal(NaxSvgRenderer.getZoomTierClass(0.8), '');
      assert.equal(NaxSvgRenderer.getZoomTierClass(1.6), 'nax-zoom-detail');

      // Exercise legacy network-tree.js functions (getHierarchy, buildChildrenIndex, getChildren, pxToEm, emToPx, Treeviz fallback)
      const prevWindow = global.window;
      const prevJquery = global.$;
      const prevTreeviz = global.Treeviz;
      const prevEmptyArr = global.emptyArr;
      const prevBadge = global.badgeFromDevice;
      const prevEncode = global.encodeSpecialChars;
      const prevLocalize = global.localizeTimestamp;
      const prevRelConf = global.getRelationshipConf;
      const prevShowModalOk = global.showModalOk;
      const prevGetString = global.getString;
      const prevWriteNotif = global.write_notification;
      try {
        global.window = global;
        global.emptyArr = ['', null, undefined];
        global.badgeFromDevice = () => ({ cssText: 'text-green' });
        global.encodeSpecialChars = (s) => String(s || '');
        global.localizeTimestamp = (s) => String(s || '');
        global.getRelationshipConf = () => ({ color: '#00a65a' });
        global.showModalOk = () => {};
        global.getString = (k) => k;
        global.write_notification = () => {};
        global.$ = function () {
          return {
            css() { return '16px'; },
            height() { return 800; },
            width() { return 1000; },
            attr() { return 'internet'; },
            each(fn) {
              fn.call({});
            }
          };
        };
        global.Treeviz = {
          create(cfg) {
            for (const n of devices) {
              cfg.renderNode({
                data: {
                  ...n,
                  devIcon: Buffer.from('<svg><path d="M0 0"/></svg>').toString('base64'),
                  devSSID: n.devMac === 'aa:bb:cc:00:00:02' ? 'WiFi' : '',
                  devIsEthernet: n.devParentPort === 1,
                  hasChildren: true,
                  hiddenChildren: false
                }
              });
              cfg.linkStyle({ data: { devParentRelType: n.devMac === 'internet' ? 'virtual' : 'child', devIsEthernet: true } });
              cfg.linkLabel.render({}, { data: { devVlan: '10', devSSID: 'Corp' } });
              cfg.linkLabel.render({}, { data: { devVlan: '', devSSID: '' } });
              cfg.linkWidth({ data: n });
              cfg.linkColor({ data: n });
            }
            return { refresh() {} };
          }
        };

        global.deviceListGlobal = devices;
        const legacyHierarchy = NetworkTree.getHierarchy();
        assert.ok(legacyHierarchy);
        assert.equal(legacyHierarchy.devMac, 'internet');
        assert.equal(NetworkTree.pxToEm(32), 2);
        assert.equal(NetworkTree.emToPx(2), 32);
        NetworkTree.attachTreeEvents();
        NetworkTree.initTree(legacyHierarchy);
        NetworkTree.toggleSubTree('aa:bb:cc:00:00:01', 'internet');
        NetworkTree.toggleSubTree('aa:bb:cc:00:00:01', 'internet');

        // Cycle guard and missing Internet root guard in legacy getChildren / getHierarchy
        const idx = NetworkTree.buildChildrenIndex(devices);
        const cyc = NetworkTree.getChildren(devices[0], idx, '', ['internet']);
        assert.equal(cyc.error, 'Infinite recursion detected');
        global.deviceListGlobal = [];
        assert.equal(NetworkTree.getHierarchy(), null);
      } finally {
        global.window = prevWindow;
        global.$ = prevJquery;
        global.Treeviz = prevTreeviz;
        global.emptyArr = prevEmptyArr;
        global.badgeFromDevice = prevBadge;
        global.encodeSpecialChars = prevEncode;
        global.localizeTimestamp = prevLocalize;
        global.getRelationshipConf = prevRelConf;
        global.showModalOk = prevShowModalOk;
        global.getString = prevGetString;
        global.write_notification = prevWriteNotif;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Hostile devName, devParentPort & devIcon XSS
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Hostile Payloads Bound via .textContent Produce 0 <script> or <img> Elements', () => {
    it('hostile devName = "<script>alert(1)</script>" and devParentPort = "\"><img onerror=alert(1)>" produce 0 <script> or <img> elements in the SVG DOM', () => {
      const hostileIconB64 = Buffer.from(
        '<svg onload="alert(1)"><script>alert(2)</script><img src=x onerror=alert(3)><foreignObject><iframe src="javascript:alert(4)"></iframe></foreignObject><path d="M1 1h10v10H1z"/></svg>'
      ).toString('base64');

      const hostileDevices = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:bb:cc:99:99:01',
          devParentMAC: 'internet',
          devName: '<script>alert(1)</script>',
          devParentPort: '"><img onerror=alert(1)>',
          devSSID: '"><script>alert("ssid")</script>',
          devVlan: '<img src=x onerror=alert("vlan")>',
          devLastIP: '10.0.0.1"><script>alert("ip")</script>',
          devIcon: hostileIconB64,
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 0
        }
      ];

      NaxMapHost.init({ renderer: 'svg', devices: hostileDevices });
      const svg = container.querySelector('svg.nax-svg-canvas');
      assert.ok(svg);

      // Assert zero executable or dangerous tags exist anywhere in the SVG DOM
      assert.equal(svg.querySelectorAll('script').length, 0, 'Must contain 0 <script> elements');
      assert.equal(svg.querySelectorAll('img').length, 0, 'Must contain 0 <img> elements');
      assert.equal(svg.querySelectorAll('foreignObject').length, 0, 'Must contain 0 <foreignObject> elements');
      assert.equal(svg.querySelectorAll('iframe').length, 0, 'Must contain 0 <iframe> elements');

      // Verify hostile strings were preserved literally as safe textContent
      const hostileNode = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:99:99:01"]');
      assert.ok(hostileNode);
      assert.equal(hostileNode.querySelector('.nax-node-title').textContent, '<script>alert(1)</script>');
      assert.equal(hostileNode.querySelector('.nax-port-label').textContent, '"><img onerror=alert(1)>');

      // Verify serialized outerHTML properly escapes < and > in text nodes and attributes
      const serialized = svg.outerHTML;
      assert.ok(!serialized.includes('<script>alert(1)</script>'));
      assert.ok(!serialized.includes('<img onerror=alert(1)>'));
      assert.ok(serialized.includes('&lt;script&gt;alert(1)&lt;/script&gt;'));
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: Semantic Zoom Tiers & 1-Node Centered Transform
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: 3-Tier Semantic Zoom Transitions & 1-Node Centered Camera Transform', () => {
    it('zoom scale transitions (k = 0.2, k = 0.8, k = 1.6) toggle .nax-zoom-macro and .nax-zoom-detail classes accurately', () => {
      const devices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devLastIP: '1.1.1.1', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:bb:cc:00:00:01', devParentMAC: 'internet', devName: 'Edge-Router', devLastIP: '192.168.1.1', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      NaxMapHost.init({ renderer: 'svg', devices });
      const svg = container.querySelector('svg.nax-svg-canvas');

      // Macro zoom: k = 0.2 (< 0.45)
      NaxSvgRenderer.setZoom(0.2);
      assert.equal(svg.classList.contains('nax-zoom-macro'), true);
      assert.equal(svg.classList.contains('nax-zoom-detail'), false);
      assert.equal(container.classList.contains('nax-zoom-macro'), true);
      assert.equal(svg.getAttribute('data-zoom-tier'), 'macro');

      // Standard zoom: k = 0.8 (0.45 <= k <= 1.25)
      NaxSvgRenderer.setZoom(0.8);
      assert.equal(svg.classList.contains('nax-zoom-macro'), false);
      assert.equal(svg.classList.contains('nax-zoom-detail'), false);
      assert.equal(container.classList.contains('nax-zoom-macro'), false);
      assert.equal(container.classList.contains('nax-zoom-detail'), false);
      assert.equal(svg.getAttribute('data-zoom-tier'), 'standard');

      // Detail zoom: k = 1.6 (> 1.25) revealing devLastIP in .nax-node-meta
      NaxSvgRenderer.setZoom(1.6);
      assert.equal(svg.classList.contains('nax-zoom-macro'), false);
      assert.equal(svg.classList.contains('nax-zoom-detail'), true);
      assert.equal(container.classList.contains('nax-zoom-detail'), true);
      assert.equal(svg.getAttribute('data-zoom-tier'), 'detail');

      const routerMeta = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:00:00:01"] .nax-node-ip');
      assert.ok(routerMeta);
      assert.equal(routerMeta.textContent, '192.168.1.1');

      // Exercise zoomIn, zoomOut, fitView, panBy, radial layout, and search highlighting
      NaxSvgRenderer.zoomIn();
      NaxSvgRenderer.zoomOut();
      NaxSvgRenderer.panBy(50, -30);
      NaxSvgRenderer.fitView();
      NaxMapHost.setLayoutMode('radial');
      assert.ok(svg.querySelector('path.nax-svg-link').getAttribute('d').includes('C '));
      NaxMapHost.setSearchQuery('192.168.1.1');
      const routerNode = svg.querySelector('g.svg-node[data-mac="aa:bb:cc:00:00:01"]');
      assert.equal(routerNode.classList.contains('is-search-match'), true);
      assert.equal(routerNode.classList.contains('is-highlighted'), true);
    });

    it('1-node topology (Internet only) renders with 0 links and valid centered camera transform', () => {
      const singleNode = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];

      NaxMapHost.init({ renderer: 'svg', devices: singleNode });
      const svg = container.querySelector('svg.nax-svg-canvas');
      assert.ok(svg);

      const renderedNodes = svg.querySelectorAll('g.svg-node');
      const renderedLinks = svg.querySelectorAll('path.nax-svg-link');
      assert.equal(renderedNodes.length, 1);
      assert.equal(renderedLinks.length, 0);

      const cam = NaxSvgRenderer.getCamera();
      assert.equal(Number.isFinite(cam.tx), true);
      assert.equal(Number.isFinite(cam.ty), true);
      assert.equal(cam.k, 1.0);
      assert.equal(cam.tx, Math.round((1200 - 190) * 0.5));
      assert.equal(cam.ty, Math.round((700 - 28) * 0.5));

      const cameraGroup = svg.querySelector('g.nax-svg-camera');
      assert.equal(
        cameraGroup.getAttribute('transform'),
        `translate(${cam.tx}, ${cam.ty}) scale(1)`
      );
    });
  });
});

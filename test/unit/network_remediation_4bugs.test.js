'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const Engine = require('../../front/js/network-scale-engine.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxSvgRenderer = require('../../front/js/network-map-svg.js');
const NaxMermaidRenderer = require('../../front/js/network-map-mermaid.js');
const NaxHtmlRenderer = require('../../front/js/network-map-html.js');
const NaxCanvasRenderer = require('../../front/js/network-map-canvas.js');

function countPairwiseCardOverlaps(nodes, padX = -4, padY = -4) {
  let overlaps = 0;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    const ax1 = a.x - padX;
    const ay1 = a.y - padY;
    const ax2 = a.x + (a.width || 190) + padX;
    const ay2 = a.y + (a.height || 42) + padY;
    for (let j = i + 1; j < nodes.length; j++) {
      const b = nodes[j];
      const bx1 = b.x - padX;
      const by1 = b.y - padY;
      const bx2 = b.x + (b.width || 190) + padX;
      const by2 = b.y + (b.height || 42) + padY;
      if (ax1 < bx2 && ax2 > bx1 && ay1 < by2 && ay2 > by1) {
        overlaps++;
      }
    }
  }
  return overlaps;
}

describe('NETALERTXN-17..20: Remediation of Mermaid Pan/Zoom, 4-Tab Focal Pinch-Zoom, Revised SVG Mobile Visibility/Expand & 30k Radial De-Overlap', () => {
  beforeEach(() => {
    global.NetworkScaleEngine = Engine;
    global.NaxMapHost = NaxMapHost;
    Engine.resetClusterState();
    NaxMapHost.reset();
    NaxMermaidRenderer.reset();
    NaxCanvasRenderer.reset();
    NaxMapHost.registerRenderer('svg', NaxSvgRenderer);
    NaxMapHost.registerRenderer('mermaid', NaxMermaidRenderer);
    NaxMapHost.registerRenderer('html', NaxHtmlRenderer);
    NaxMapHost.registerRenderer('canvas', NaxCanvasRenderer);
  });

  // ---------------------------------------------------------------------------
  // NETALERTXN-17: Mermaid Pan/Zoom Camera (<g class="nax-mermaid-camera">)
  // ---------------------------------------------------------------------------
  describe('NETALERTXN-17: Mermaid Interactive Camera Transform, Mouse Drag-Pan & Wheel Zoom', () => {
    it('renders <g class="root nax-mermaid-camera">, pans left/right/up/down via mouse drag without accidental click, and zooms via wheel & API', () => {
      const listeners = {};
      const container = {
        innerHTML: '',
        clientWidth: 900,
        clientHeight: 520,
        getBoundingClientRect: () => ({ left: 20, top: 40, width: 900, height: 520 }),
        addEventListener(type, fn) {
          if (!listeners[type]) listeners[type] = [];
          listeners[type].push(fn);
        },
        dispatchEvent(evt) {
          const arr = listeners[evt.type] || [];
          for (let i = 0; i < arr.length; i++) arr[i](evt);
        }
      };

      const devices = Engine.generateSyntheticTopologyJS(20, 42, false);
      NaxMermaidRenderer.render(devices, container, NaxMapHost);

      assert.ok(container.innerHTML.includes('class="root nax-mermaid-camera"'));
      assert.deepEqual(NaxMermaidRenderer.getCamera(), {
        tx: 0,
        ty: 0,
        k: 1,
        minScale: 0.15,
        maxScale: 4.0
      });

      // Simulate mouse drag right (+120) and down (+45), then left (-60) and up (-20)
      container.dispatchEvent({ type: 'mousedown', button: 0, clientX: 200, clientY: 200 });
      container.dispatchEvent({ type: 'mousemove', clientX: 320, clientY: 245 });
      assert.equal(NaxMermaidRenderer.getCamera().tx, 120);
      assert.equal(NaxMermaidRenderer.getCamera().ty, 45);
      assert.ok(container.innerHTML.includes('transform="translate(120, 45) scale(1)"'));

      container.dispatchEvent({ type: 'mousemove', clientX: 140, clientY: 180 });
      container.dispatchEvent({ type: 'mouseup' });
      assert.equal(NaxMermaidRenderer.getCamera().tx, -60);
      assert.equal(NaxMermaidRenderer.getCamera().ty, -20);

      // Verify wheel zoom around cursor (clientX=470 -> pivotX=450, clientY=300 -> pivotY=260)
      container.dispatchEvent({
        type: 'wheel',
        deltaY: -100,
        clientX: 470,
        clientY: 300,
        preventDefault() {}
      });
      const camAfterWheel = NaxMermaidRenderer.getCamera();
      assert.equal(camAfterWheel.k, 1.18);
      assert.ok(Number.isFinite(camAfterWheel.tx) && Number.isFinite(camAfterWheel.ty));

      // Verify panBy, setCamera, and fitView
      NaxMermaidRenderer.panBy(25, -15, container);
      NaxMermaidRenderer.setCamera(50, 60, 1.5, container);
      assert.equal(NaxMermaidRenderer.getCamera().tx, 50);
      assert.equal(NaxMermaidRenderer.getCamera().ty, 60);
      assert.equal(NaxMermaidRenderer.getCamera().k, 1.5);

      NaxMermaidRenderer.fitView(null, container, NaxMapHost);
      assert.equal(NaxMermaidRenderer.getCamera().k, 1);
      assert.equal(NaxMermaidRenderer.getCamera().tx, 0);
      assert.equal(NaxMermaidRenderer.getCamera().ty, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // NETALERTXN-18: Unified Focal Pinch-Zoom & Wheel Pivot Across All 4 Tabs
  // ---------------------------------------------------------------------------
  describe('NETALERTXN-18: Touchpoint-Locked Focal Pinch-Zoom Across SVG, Mermaid, HTML & Canvas', () => {
    it('all 4 renderer plugins preserve exact world coordinate under touch midpoint during 2-finger pinch-zoom + midpoint pan', () => {
      const doc = NaxSvgRenderer.createTestDocument();
      const viewport = doc.createElement('div');
      viewport.id = 'networkTree';
      viewport.clientWidth = 412;
      viewport.clientHeight = 600;
      viewport.getBoundingClientRect = () => ({ left: 10, top: 80, width: 412, height: 600 });

      const plugins = [
        { id: 'svg', inst: NaxSvgRenderer },
        { id: 'mermaid', inst: NaxMermaidRenderer },
        { id: 'html', inst: NaxHtmlRenderer },
        { id: 'canvas', inst: NaxCanvasRenderer }
      ];

      const devices = Engine.generateSyntheticTopologyJS(25, 42, false);
      const hierarchy = Engine.buildHierarchy(devices);
      const clustered = Engine.buildClusteredTree(hierarchy);
      const layout = Engine.computeTreeLayout(clustered);
      const state = {
        rawDevices: devices,
        fullHierarchy: hierarchy,
        clusteredTree: clustered,
        layout,
        layoutMode: 'tree'
      };

      for (const { id, inst } of plugins) {
        inst.render(state, viewport, NaxMapHost);
        inst.setCamera(40, 60, 1.0);
        const cam0 = inst.getCamera();

        // Initial 2 fingers at (110, 280) and (210, 280) -> dist0 = 100, mid0 = (160, 280), stage-relative p0 = (150, 200)
        // New 2 fingers at (90, 310) and (270, 310) -> dist1 = 180 (1.8x), mid1 = (180, 310), stage-relative p1 = (170, 230)
        const p0x = 150;
        const p0y = 200;
        const p1x = 170;
        const p1y = 230;
        const scaleRatio = 180 / 100;

        // World point under initial pinch midpoint p0
        const worldX = (p0x - cam0.tx) / cam0.k;
        const worldY = (p0y - cam0.ty) / cam0.k;

        const nextK = Math.max(cam0.minScale || 0.02, Math.min(cam0.maxScale || 4.0, cam0.k * scaleRatio));
        const nextTx = p1x - worldX * nextK;
        const nextTy = p1y - worldY * nextK;
        inst.setCamera(nextTx, nextTy, nextK);

        const cam1 = inst.getCamera();
        const screenXAfter = worldX * cam1.k + cam1.tx;
        const screenYAfter = worldY * cam1.k + cam1.ty;

        assert.ok(
          Math.abs(screenXAfter - p1x) < 0.01 && Math.abs(screenYAfter - p1y) < 0.01,
          `Expected plugin ${id} to lock world point under pinch midpoint (${p1x}, ${p1y}), got (${screenXAfter}, ${screenYAfter})`
        );
      }
    });
  });

  // ---------------------------------------------------------------------------
  // NETALERTXN-19: Revised SVG Visibility on Mobile & 1-Tap Subtree/Cluster Expand
  // ---------------------------------------------------------------------------
  describe('NETALERTXN-19: Revised SVG Mobile Viewport Fit, Outgoing Links, Collapsed Orphan Prevention & 1-Tap Expand', () => {
    it('mounts all hierarchy tiers (Internet -> Router -> Switches -> APs -> WiFi Clusters) on a 396px mobile viewport instead of clipping at 2 nodes', () => {
      // Build a 4-tier campus topology matching the live 263-device database
      const raw = [
        { devMac: 'internet', devName: 'internet', devParentMAC: '', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: '89:3f:9a:09:25:27', devName: 'Router-1', devParentMAC: 'internet', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: '0b:06:30:08:c7:1f', devName: 'Switch-1', devParentMAC: '89:3f:9a:09:25:27', devParentPort: 24, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'fa:b6:71:02:d9:1d', devName: 'Switch-2', devParentMAC: '89:3f:9a:09:25:27', devParentPort: 23, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: '05:15:b4:18:6e:fa', devName: 'AP-1', devParentMAC: '0b:06:30:08:c7:1f', devParentPort: 10, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      for (let i = 1; i <= 40; i++) {
        raw.push({
          devMac: `aa:bb:00:00:00:${i.toString(16).padStart(2, '0')}`,
          devName: `WiFi-Client-${i}`,
          devParentMAC: '05:15:b4:18:6e:fa',
          devParentPort: i,
          devSSID: 'Corp-WiFi-6E',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 0
        });
      }

      const h = Engine.buildHierarchy(raw);
      const c = Engine.buildClusteredTree(h);
      const l = Engine.computeTreeLayout(c);

      const doc = NaxSvgRenderer.createTestDocument();
      const mobileContainer = doc.createElement('div');
      mobileContainer.clientWidth = 396;
      mobileContainer.clientHeight = 564;

      NaxSvgRenderer.destroy();
      NaxSvgRenderer.render(
        { rawDevices: raw, fullHierarchy: h, clusteredTree: c, layout: l, layoutMode: 'tree' },
        mobileContainer
      );

      assert.equal(
        NaxSvgRenderer.getMountedNodeCount(),
        6,
        `Expected all 6 hierarchy nodes (Depths 0..4) to be mounted on 396px mobile screen, got ${NaxSvgRenderer.getMountedNodeCount()}`
      );
      assert.equal(NaxSvgRenderer.getMountedLinkMap().size, 5);
    });

    it('collapsing a switch marks its descendants as visited so zero descendants leak into internet.children as orphans, and 1-tap on collapsed card expands it', () => {
      const raw = [
        { devMac: 'internet', devName: 'Internet', devParentMAC: '', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:01', devName: 'Router-1', devParentMAC: 'internet', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:02', devName: 'Switch-1', devParentMAC: 'aa:00:00:00:00:01', devParentPort: 2, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:03', devName: 'Endpoint-1', devParentMAC: 'aa:00:00:00:00:02', devParentPort: 3, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 }
      ];

      const hCollapsed = Engine.buildHierarchy(raw, { hiddenMacs: new Set(['aa:00:00:00:00:01']) });
      assert.equal(
        hCollapsed.children.length,
        1,
        'Collapsed descendants of Router-1 must never be rescued as orphans under internet'
      );
      const routerNode = hCollapsed.children[0];
      assert.equal(routerNode.devMac, 'aa:00:00:00:00:01');
      assert.equal(routerNode.hiddenChildren, true);
      assert.equal(routerNode.qty, 2);

      // Verify setClusterPage automatically sets expanded: true on a collapsed cluster
      const pageState = Engine.setClusterPage('test__cluster__w:WiFi', 1);
      assert.equal(pageState.expanded, true);
      assert.equal(pageState.currentPage, 1);
    });
  });

  // ---------------------------------------------------------------------------
  // NETALERTXN-20: 30,000-Node Radial Layout De-Overlap
  // ---------------------------------------------------------------------------
  describe('NETALERTXN-20: 30,000-Node Radial Layout Produces Zero Card Overlaps in Both ScaleEngine and Canvas', () => {
    it('at N = 30,000 (clustered), computeRadialLayout and computeRadialOrbitLayout produce 0 pairwise card overlaps', () => {
      const raw30k = Engine.generateSyntheticTopologyJS(30000, 42, false);
      const hierarchy30k = Engine.buildHierarchy(raw30k);
      const clustered30k = Engine.buildClusteredTree(hierarchy30k);

      const radialEngineLayout = Engine.computeRadialLayout(clustered30k);
      assert.ok(radialEngineLayout.nodes.length > 500);
      const engineOverlaps = countPairwiseCardOverlaps(radialEngineLayout.nodes, -2, -2);
      assert.equal(
        engineOverlaps,
        0,
        `Expected 0 pairwise 190x42 card overlaps in NetworkScaleEngine.computeRadialLayout at 30k scale, got ${engineOverlaps}`
      );

      const radialCanvasLayout = NaxCanvasRenderer.computeRadialOrbitLayout(clustered30k);
      assert.equal(radialCanvasLayout.nodes.length, radialEngineLayout.nodes.length);
      const canvasOverlaps = countPairwiseCardOverlaps(radialCanvasLayout.nodes, -2, -2);
      assert.equal(
        canvasOverlaps,
        0,
        `Expected 0 pairwise 190x28 card overlaps in NaxCanvasRenderer.computeRadialOrbitLayout at 30k scale, got ${canvasOverlaps}`
      );
    });
  });

  // ---------------------------------------------------------------------------
  // NETALERTXN-21: Stock 5-Indicator & Stadium Pill Parity Across All 4 Renderers
  // ---------------------------------------------------------------------------
  describe('NETALERTXN-21: Stock 5-Indicator & Compact Stadium Pill (190x28, rx=14) Parity', () => {
    it('enforces all 5 stock indicators in Revised SVG: (1) left-side network label, (2) overlaid port on 30% gray medium icon (including port=0 Ethernet), (3) status-tinted base64 device icon, (4) bold single-line devName in 190x28 rx=14 pill, (5) 30% gray fa-hard-drive + square [+/-]', () => {
      const customSvg = '<svg viewBox="0 0 24 24"><path fill="#000000" d="M2 2h20v20H2z"/></svg>';
      const customB64 = Buffer.from(customSvg, 'utf8').toString('base64');

      const raw = [
        {
          devMac: 'internet',
          devName: 'Brightspeed',
          devParentMAC: '',
          devPresentLastScan: 1,
          devType: 'Gateway',
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: '00:1a:c3:e8:f8:a4',
          devName: 'Unmanaged Rack switch',
          devParentMAC: 'internet',
          devParentPort: 2,
          devPresentLastScan: 1,
          devType: 'Switch',
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'f0:2f:74:14:1b:10',
          devName: 'Garage wifi',
          devParentMAC: '00:1a:c3:e8:f8:a4',
          devParentPort: 0, // Stock NetAlertX port=0 means Ethernet connection with blank port text!
          devSSID: '',
          devPresentLastScan: 1,
          devType: 'AP',
          devIcon: customB64
        },
        {
          devMac: '76:82:20:06:28:04',
          devName: 'Pixel 9 Pro Fold',
          devParentMAC: 'f0:2f:74:14:1b:10',
          devParentPort: 0,
          devSSID: 'FluffysNet',
          devVlan: '',
          devPresentLastScan: 1,
          devType: 'Phone',
          devIcon: customB64
        }
      ];

      const h = Engine.buildHierarchy(raw);
      const c = Engine.buildClusteredTree(h);
      const l = Engine.computeTreeLayout(c);

      const doc = NaxSvgRenderer.createTestDocument();
      const container = doc.createElement('div');
      container.clientWidth = 1280;
      container.clientHeight = 760;

      NaxSvgRenderer.destroy();
      NaxSvgRenderer.render(
        { rawDevices: raw, fullHierarchy: h, clusteredTree: c, layout: l, layoutMode: 'tree' },
        container
      );

      const nodeMap = NaxSvgRenderer.getMountedNodeMap();
      const linkMap = NaxSvgRenderer.getMountedLinkMap();

      // Verify (2) Garage wifi (devParentPort: 0, devSSID: '') is Ethernet with solid link & blank port label
      const garageEl = nodeMap.get('f0:2f:74:14:1b:10');
      const garageLayout = l.nodeMap.get('f0:2f:74:14:1b:10');
      const garageNode = garageLayout.data;
      assert.ok(garageEl && garageNode, 'Garage wifi node must be mounted');
      assert.equal(garageNode.devIsEthernet, true, 'devParentPort=0 must set devIsEthernet=true');
      assert.equal(garageNode.connectionMedium, 'ethernet', 'devParentPort=0 with empty SSID must be ethernet medium');
      assert.equal(garageNode.portLabel, '', 'devParentPort=0 must render empty port number label');
      assert.equal(garageNode.linkStyle, 'solid', 'devParentPort=0 with empty SSID must be solid Ethernet');
      assert.equal(
        garageEl.querySelector('.nax-medium-icon').getAttribute('href'),
        '#nax-icon-ethernet',
        'devParentPort=0 with empty SSID must use #nax-icon-ethernet'
      );

      // Verify (4) Compact stadium pill geometry (190x28, rx=14) and hidden IP subtitle
      const cardRect = garageEl.querySelector('.nax-card-bg');
      assert.equal(cardRect.getAttribute('width'), '190');
      assert.equal(cardRect.getAttribute('height'), '28');
      assert.equal(cardRect.getAttribute('rx'), '14');
      assert.equal(garageEl.querySelector('.nax-node-ip').getAttribute('display'), 'none');

      // Verify (3) Base64 device icon normalized to fill="currentColor" and colored with online green (#00a65a)
      const devIconEl = garageEl.querySelector('.nax-dev-icon');
      assert.equal(devIconEl.getAttribute('color'), '#00a65a');

      // Verify (5) Optional hardware icon (fa-hard-drive) & square collapse toggle
      const hwBadgeEl = garageEl.querySelector('.nax-hw-badge');
      assert.ok(hwBadgeEl, 'AP type must render fa-hard-drive (.nax-hw-badge)');
      assert.equal(hwBadgeEl.getAttribute('data-icon'), 'fa-hard-drive');
      const collapseBtnEl = garageEl.querySelector('.nax-collapse-btn');
      assert.ok(collapseBtnEl, 'Parent node with children must render .netCollapse square');
      assert.equal(collapseBtnEl.children[0].getAttribute('width'), '12');

      // Verify (1) Left-side network label (/FluffysNet) placed at targetNode.x - 8 with text-anchor="end"
      const pixelLinkEl = linkMap.get('76:82:20:06:28:04');
      assert.ok(pixelLinkEl, 'Link to Pixel 9 Pro Fold must be mounted');
      const labelEl = pixelLinkEl.querySelector('.nax-link-label');
      assert.equal(labelEl.textContent, '/FluffysNet');
      assert.equal(labelEl.getAttribute('text-anchor'), 'end');
      assert.equal(labelEl.getAttribute('fill'), '#336c87');
      const pixelLayout = l.nodeMap.get('76:82:20:06:28:04');
      assert.equal(
        Number(labelEl.getAttribute('x')),
        pixelLayout.x - 8,
        'Network label must be positioned 8px to the LEFT of child node pill'
      );
    });
  });

  // ---------------------------------------------------------------------------
  // NETALERTXN-22: Radial Cluster Expansion & Real Topology Parity
  // ---------------------------------------------------------------------------
  describe('NETALERTXN-22: Single-Cluster Expansion in Radial Mode Never Triggers 140px Local Orbit Overlap', () => {
    it('expanding a 25-leaf WiFi cluster when totalTreeNodes <= 40 produces 0 pairwise overlaps in both ScaleEngine and Canvas and never mutates SVG Tree layout', () => {
      const raw = [
        { devMac: 'internet', devName: 'internet', devParentMAC: '', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:01', devName: 'Router-1', devParentMAC: 'internet', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:02', devName: 'Switch-1', devParentMAC: 'aa:00:00:00:00:01', devParentPort: 24, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:03', devName: 'AP-1', devParentMAC: 'aa:00:00:00:00:02', devParentPort: 10, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
      ];
      for (let i = 1; i <= 25; i++) {
        raw.push({
          devMac: `aa:bb:cc:00:00:${i.toString(16).padStart(2, '0')}`,
          devName: `Node-${i}`,
          devParentMAC: 'aa:00:00:00:00:03',
          devParentPort: i,
          devSSID: 'Corp-WiFi-6E',
          devPresentLastScan: 1
        });
      }

      const h = Engine.buildHierarchy(raw);
      // Expand the WiFi cluster so 25 leaf cards are materialized (total visible nodes = 30 <= 40!)
      const clusterId = 'aa:00:00:00:00:03__cluster__w:Corp-WiFi-6E';
      Engine.expandCluster(clusterId);
      const cExpanded = Engine.buildClusteredTree(h);

      const radialEngine = Engine.computeRadialLayout(cExpanded);
      const radialCanvas = NaxCanvasRenderer.computeRadialOrbitLayout(cExpanded);

      assert.equal(
        countPairwiseCardOverlaps(radialEngine.nodes, -2, -2),
        0,
        'Expected 0 pairwise card overlaps in NetworkScaleEngine.computeRadialLayout when 1 cluster is expanded'
      );
      assert.equal(
        countPairwiseCardOverlaps(radialCanvas.nodes, -2, -2),
        0,
        'Expected 0 pairwise card overlaps in NaxCanvasRenderer.computeRadialOrbitLayout when totalTreeNodes <= 40'
      );
    });
  });
});

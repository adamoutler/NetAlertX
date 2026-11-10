'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const Engine = require('../../front/js/network-scale-engine.js');
const CacheModule = require('../../front/js/cache.js');
const UiComponents = require('../../front/js/ui_components.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxHtmlRenderer = require('../../front/js/network-map-html.js');

describe('NETALERTXN-12: Plugin 3A / HTML Card Component & Cubic Bezier Connector Layer', () => {
  let vDoc;
  let container;

  beforeEach(() => {
    CacheModule.getMemoryCacheMap().clear();
    Engine.resetClusterState();
    Engine.iconCache.clear();
    global.CACHE_KEYS = CacheModule.CACHE_KEYS;
    global.getCache = CacheModule.getCache;
    global.setCache = CacheModule.setCache;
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
  // 1. Positive Tests: Card Anatomy, Port Chips, Status Colors, VLAN/SSID & Bezier Connectors
  // ---------------------------------------------------------------------------
  describe('Positive: Crisp Native HTML Cards, Port Chips, WiFi Badges, Status Classes & Bezier Connectors', () => {
    it('renders .nax-html-card elements with accurate .nax-port-chip text, fa-wifi/fa-ethernet/fa-circle-question icon classes, status border/icon classes, VLAN/SSID pills, and cubic Bezier connectors', () => {
      const safeSvgB64 = Buffer.from('<svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="8"/></svg>').toString('base64');

      const devices = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devLastIP: '192.0.2.1',
          devVendor: 'ISP',
          devType: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1,
          devIcon: safeSvgB64
        },
        {
          devMac: 'aa:bb:cc:00:00:01',
          devParentMAC: 'internet',
          devName: 'Core-Switch',
          devLastIP: '10.0.0.2',
          devParentPort: '1',
          devVlan: '10',
          devSSID: '',
          devParentRelType: 'child',
          devPresentLastScan: 1,
          devFlapping: 0,
          devIsNetworkNodeDynamic: 1,
          devIcon: safeSvgB64
        },
        {
          devMac: 'aa:bb:cc:00:00:02',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Corp-Laptop-WiFi',
          devLastIP: '10.0.10.25',
          devParentPort: '',
          devVlan: '20',
          devSSID: 'Corp-Enterprise',
          devParentRelType: 'child',
          devPresentLastScan: 1,
          devFlapping: 1,
          devIsNetworkNodeDynamic: 0,
          devIcon: safeSvgB64
        },
        {
          devMac: 'aa:bb:cc:00:00:03',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'VM-Hypervisor',
          devLastIP: '10.0.20.50',
          devParentPort: 'None',
          devVlan: '100',
          devSSID: '',
          devParentRelType: 'virtual',
          devPresentLastScan: 0,
          devIsSleeping: 1,
          devIsNetworkNodeDynamic: 0,
          devIcon: safeSvgB64
        },
        {
          devMac: 'aa:bb:cc:00:00:04',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Down-NAS',
          devLastIP: '10.0.30.99',
          devParentPort: '24',
          devVlan: '',
          devSSID: '',
          devParentRelType: 'nic',
          devPresentLastScan: 0,
          devAlertDown: 1,
          devIsNetworkNodeDynamic: 0,
          devIcon: safeSvgB64
        },
        {
          devMac: 'aa:bb:cc:00:00:05',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Archived-Printer',
          devLastIP: '10.0.40.12',
          devParentPort: '12',
          devVlan: '',
          devSSID: '',
          devParentRelType: 'logical',
          devPresentLastScan: 0,
          devIsArchived: 1,
          devIsNetworkNodeDynamic: 0,
          devIcon: safeSvgB64
        }
      ];

      NaxMapHost.init({ search: '?renderer=html', devices });
      NaxMapHost.applyFilters({ showOffline: true, showArchived: true, autoCluster: false, order: 'Port' });
      const state = NaxMapHost.getState();

      NaxHtmlRenderer.render(state, container, NaxMapHost);

      const stage = container.querySelector('.nax-html-stage');
      assert.ok(stage, 'Expected .nax-html-stage to be mounted');

      const canvas = stage.querySelector('canvas.nax-html-links-canvas');
      const svg = stage.querySelector('svg.nax-html-links-svg');
      const cardsLayer = stage.querySelector('.nax-html-cards-layer');
      assert.ok(canvas, 'Expected background <canvas class="nax-html-links-canvas">');
      assert.ok(svg, 'Expected synchronized <svg class="nax-html-links-svg">');
      assert.ok(cardsLayer, 'Expected foreground <div class="nax-html-cards-layer">');

      const cards = cardsLayer.querySelectorAll('.nax-html-card');
      assert.equal(cards.length, 6, 'Expected all 6 topology nodes to be rendered as .nax-html-card');

      // 1. Verify Core-Switch (Ethernet port 1, online, network hardware fa-hard-drive, collapsible children)
      const switchCard = cardsLayer.querySelector('[data-mac="aa:bb:cc:00:00:01"]');
      assert.ok(switchCard);
      assert.ok(switchCard.classList.contains('hover-node-info'));
      assert.ok(switchCard.classList.contains('status-online'));
      assert.ok(switchCard.classList.contains('node-network-device'));
      assert.ok(switchCard.style.transform.startsWith('translate3d('));

      const switchPortChip = switchCard.querySelector('.nax-port-chip');
      assert.ok(switchPortChip);
      assert.equal(switchPortChip.textContent, '1');
      assert.ok(switchPortChip.querySelector('.fa-ethernet'), 'Expected fa-ethernet icon on Ethernet port chip');

      const switchIcon = switchCard.querySelector('.nax-card-icon');
      assert.ok(switchIcon.classList.contains('text-green'));
      assert.ok(switchIcon.innerHTML.includes('<svg'));

      const switchBody = switchCard.querySelector('.nax-card-body');
      assert.ok(switchBody.textContent.includes('Core-Switch'));
      assert.ok(switchBody.textContent.includes('10.0.0.2'));
      const hwIcon = switchBody.querySelector('.fa-hard-drive');
      assert.ok(hwIcon, 'Expected fa-hard-drive icon on devIsNetworkNodeDynamic == 1');
      assert.notEqual(hwIcon.style.display, 'none');

      const switchPill = switchBody.querySelector('.nax-vlan-ssid-pill');
      assert.equal(switchPill.textContent, '10/');

      const switchCollapse = switchCard.querySelector('.nax-card-collapse');
      assert.ok(switchCollapse.textContent.includes('[-]'));
      assert.ok(switchCollapse.textContent.includes('4'));

      // 2. Verify Corp-Laptop-WiFi (WiFi medium fa-wifi, flapping status-flapping / text-yellow, VLAN/SSID pill 20/Corp-Enterprise)
      const wifiCard = cardsLayer.querySelector('[data-mac="aa:bb:cc:00:00:02"]');
      assert.ok(wifiCard);
      assert.ok(wifiCard.classList.contains('status-flapping'));
      assert.ok(wifiCard.querySelector('.nax-port-chip .fa-wifi'), 'Expected fa-wifi icon on WiFi node');
      assert.ok(wifiCard.querySelector('.nax-card-icon').classList.contains('text-yellow'));
      assert.equal(wifiCard.querySelector('.nax-vlan-ssid-pill').textContent, '20/Corp-Enterprise');

      // 3. Verify VM-Hypervisor (Unknown medium fa-circle-question, sleeping status-sleeping / text-aqua, virtual dotted link)
      const vmCard = cardsLayer.querySelector('[data-mac="aa:bb:cc:00:00:03"]');
      assert.ok(vmCard);
      assert.ok(vmCard.classList.contains('status-sleeping'));
      assert.ok(vmCard.querySelector('.nax-port-chip .fa-circle-question'), 'Expected fa-circle-question on unknown medium');
      assert.ok(vmCard.querySelector('.nax-card-icon').classList.contains('text-aqua'));
      assert.equal(vmCard.querySelector('.nax-vlan-ssid-pill').textContent, '100/');

      // 4. Verify Down-NAS (Ethernet port 24, down status-down / text-red)
      const downCard = cardsLayer.querySelector('[data-mac="aa:bb:cc:00:00:04"]');
      assert.ok(downCard);
      assert.ok(downCard.classList.contains('status-down'));
      assert.equal(downCard.querySelector('.nax-port-chip').textContent, '24');
      assert.ok(downCard.querySelector('.nax-port-chip .fa-ethernet'));
      assert.ok(downCard.querySelector('.nax-card-icon').classList.contains('text-red'));

      // 5. Verify Archived-Printer (status-archived / text-gray50)
      const archivedCard = cardsLayer.querySelector('[data-mac="aa:bb:cc:00:00:05"]');
      assert.ok(archivedCard);
      assert.ok(archivedCard.classList.contains('status-archived'));
      assert.ok(archivedCard.querySelector('.nax-card-icon').classList.contains('text-gray50'));

      // 6. Verify Cubic Bezier Connector Layer (5 parent-child links)
      const visibleLinks = NaxHtmlRenderer.getVisibleLinks();
      assert.equal(visibleLinks.length, 5);
      assert.equal(canvas.getAttribute('data-connector-count'), '5');
      assert.equal(svg.getAttribute('data-connector-count'), '5');

      const svgPaths = svg.querySelectorAll('.nax-html-link-path');
      assert.equal(svgPaths.length, 5);

      const byTarget = new Map(visibleLinks.map((l) => [l.targetId, l]));
      // Ethernet child link -> #f39c12, solid
      assert.equal(byTarget.get('aa:bb:cc:00:00:01').color, '#f39c12');
      assert.equal(byTarget.get('aa:bb:cc:00:00:01').dashStyle, 'solid');
      // WiFi child link -> #f39c12, dashed
      assert.equal(byTarget.get('aa:bb:cc:00:00:02').color, '#f39c12');
      assert.equal(byTarget.get('aa:bb:cc:00:00:02').dashStyle, 'dashed');
      // Virtual link -> #0060df, dotted
      assert.equal(byTarget.get('aa:bb:cc:00:00:03').color, '#0060df');
      assert.equal(byTarget.get('aa:bb:cc:00:00:03').dashStyle, 'dotted');
      // NIC link -> #dd4b39, solid
      assert.equal(byTarget.get('aa:bb:cc:00:00:04').color, '#dd4b39');
      assert.equal(byTarget.get('aa:bb:cc:00:00:04').dashStyle, 'solid');
      // Logical link -> #00a65a, solid
      assert.equal(byTarget.get('aa:bb:cc:00:00:05').color, '#00a65a');
      assert.equal(byTarget.get('aa:bb:cc:00:00:05').dashStyle, 'solid');

      // Verify 2D canvas recorded cubic bezierCurveTo operations
      const ctx = canvas.getContext('2d');
      const bezierOps = ctx.ops.filter((op) => op.type === 'bezierCurveTo');
      assert.equal(bezierOps.length, 5);
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Hostile XSS Payloads in Device Fields & Icons
  // ---------------------------------------------------------------------------
  describe('Negative/Security: XSS Neutralization in HTML Cards Layer', () => {
    it('hostile devName, devVendor, devParentPort, devSSID, and devIcon payloads produce zero <script>, <iframe>, or inline on* attributes inside .nax-html-cards-layer', () => {
      const hostileSvgB64 = Buffer.from(
        '<svg onload="alert(1)" viewBox="0 0 16 16"><script>alert("xss")</script><foreignObject><iframe src="javascript:alert(2)"></iframe></foreignObject><img src="x" onerror="alert(3)"><circle cx="8" cy="8" r="6" onclick="alert(4)"/></svg>'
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
          devMac: 'aa:bb:cc:dd:ee:99',
          devParentMAC: 'internet',
          devName: '"><script>alert("name")</script><iframe src="javascript:alert(1)"></iframe>',
          devVendor: '" onmouseover="alert(\'vendor\')" onclick="evil()"',
          devLastIP: '10.0.0.99"><img src=x onerror=alert(1)>',
          devParentPort: '1"><script>alert("port")</script>',
          devSSID: 'EvilWiFi"><svg onload=alert("ssid")><iframe src="evil"></iframe>',
          devVlan: '99" onfocus="alert(1)',
          devParentRelType: 'child',
          devPresentLastScan: 1,
          devIcon: hostileSvgB64
        }
      ];

      NaxMapHost.init({ search: '?renderer=html', devices: hostileDevices });
      const state = NaxMapHost.getState();
      NaxHtmlRenderer.render(state, container, NaxMapHost);

      const cardsLayer = container.querySelector('.nax-html-cards-layer');
      assert.ok(cardsLayer);

      // 1. Verify zero <script>, <iframe>, <foreignObject>, or <img> elements exist in DOM tree
      assert.equal(cardsLayer.querySelectorAll('script').length, 0);
      assert.equal(cardsLayer.querySelectorAll('iframe').length, 0);
      assert.equal(cardsLayer.querySelectorAll('foreignobject').length, 0);
      assert.equal(cardsLayer.querySelectorAll('img').length, 0);

      // 2. Walk every element inside .nax-html-cards-layer and verify zero inline on* attributes
      const allElements = [];
      function collectAll(node) {
        for (const child of node.children || []) {
          allElements.push(child);
          collectAll(child);
        }
      }
      collectAll(cardsLayer);
      assert.ok(allElements.length > 0);

      for (const el of allElements) {
        for (const attr of el.attributes || []) {
          assert.ok(
            !attr.name.toLowerCase().startsWith('on'),
            `Forbidden inline event attribute ${attr.name} found on <${el.tagName}>`
          );
        }
      }

      // 3. Verify serialized HTML of .nax-html-cards-layer contains zero unescaped <script or <iframe tags
      const serializedHtml = cardsLayer.innerHTML;
      assert.ok(!serializedHtml.toLowerCase().includes('<script'));
      assert.ok(!serializedHtml.toLowerCase().includes('<iframe'));
      assert.ok(!serializedHtml.toLowerCase().includes('<foreignobject'));
      assert.ok(!serializedHtml.toLowerCase().includes('onload='));
      assert.ok(!serializedHtml.toLowerCase().includes('onerror='));
      assert.ok(!serializedHtml.toLowerCase().includes('onclick='));
      assert.ok(!serializedHtml.toLowerCase().includes('onmouseover='));
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: 1-Node Topology & Collapsed Subtrees (hiddenChildren)
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: 1-Node Topology (Internet Only) & Collapsed Subtrees (hiddenChildren = true)', () => {
    it('renders 1-node topology (Internet only) with 1 card and 0 connectors', () => {
      const singleDevice = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devLastIP: '192.0.2.1',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        }
      ];

      NaxMapHost.init({ search: '?renderer=html', devices: singleDevice });
      const state = NaxMapHost.getState();
      NaxHtmlRenderer.render(state, container, NaxMapHost);

      const cards = container.querySelectorAll('.nax-html-card');
      assert.equal(cards.length, 1);
      assert.equal(cards[0].getAttribute('data-mac'), 'internet');
      assert.ok(cards[0].classList.contains('status-online'));
      assert.ok(cards[0].classList.contains('node-network-device'));

      const visibleLinks = NaxHtmlRenderer.getVisibleLinks();
      assert.equal(visibleLinks.length, 0);
      assert.equal(container.querySelector('canvas.nax-html-links-canvas').getAttribute('data-connector-count'), '0');
      assert.equal(container.querySelectorAll('.nax-html-link-path').length, 0);
    });

    it('renders multi-hop topology with collapsed subtrees (hiddenChildren = true) with accurate card classes, [+] badge count, and connector counts', () => {
      const multiHopDevices = [
        { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:01', devParentMAC: 'internet', devName: 'Dist-Switch-1', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'aa:00:00:00:00:02', devParentMAC: 'internet', devName: 'Dist-Switch-2', devParentPort: 2, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
        { devMac: 'bb:00:00:00:00:01', devParentMAC: 'aa:00:00:00:00:01', devName: 'Leaf-1A', devParentPort: 3, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 },
        { devMac: 'bb:00:00:00:00:02', devParentMAC: 'aa:00:00:00:00:01', devName: 'Leaf-1B', devParentPort: 4, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 },
        { devMac: 'bb:00:00:00:00:03', devParentMAC: 'aa:00:00:00:00:02', devName: 'Leaf-2A', devParentPort: 5, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 }
      ];

      NaxMapHost.init({ search: '?renderer=html', devices: multiHopDevices });
      let state = NaxMapHost.getState();
      NaxHtmlRenderer.render(state, container, NaxMapHost);

      // Initially all 6 nodes and 5 links are visible
      assert.equal(container.querySelectorAll('.nax-html-card').length, 6);
      assert.equal(NaxHtmlRenderer.getVisibleLinks().length, 5);

      // Collapse Dist-Switch-1 (hiding Leaf-1A and Leaf-1B) via [+/-] button click
      const sw1Card = container.querySelector('[data-mac="aa:00:00:00:00:01"]');
      assert.ok(sw1Card);
      const collapseBtn = sw1Card.querySelector('.nax-card-collapse');
      assert.ok(collapseBtn);

      const stage = container.querySelector('.nax-html-stage');
      stage.dispatchEvent({ type: 'click', target: collapseBtn, stopPropagation() {} });

      state = NaxMapHost.getState();
      NaxHtmlRenderer.render(state, container, NaxMapHost);

      // Now 4 nodes (Internet, Dist-Switch-1, Dist-Switch-2, Leaf-2A) and 3 links are rendered
      const cardsAfterCollapse = container.querySelectorAll('.nax-html-card');
      assert.equal(cardsAfterCollapse.length, 4);
      assert.equal(NaxHtmlRenderer.getVisibleLinks().length, 3);
      assert.equal(container.querySelectorAll('.nax-html-link-path').length, 3);

      const collapsedSwitchCard = container.querySelector('[data-mac="aa:00:00:00:00:01"]');
      assert.ok(collapsedSwitchCard.classList.contains('is-collapsed'));
      assert.ok(collapsedSwitchCard.classList.contains('has-hidden-children'));
      assert.equal(collapsedSwitchCard.getAttribute('data-hidden-children'), 'true');
      assert.equal(collapsedSwitchCard.getAttribute('data-child-count'), '2');

      const collapsedBtn = collapsedSwitchCard.querySelector('.nax-card-collapse');
      assert.ok(collapsedBtn.textContent.includes('[+]'));
      assert.ok(collapsedBtn.textContent.includes('2'));
      assert.ok(collapsedBtn.querySelector('.fa-square-plus'));

      // Re-expand Dist-Switch-1 and verify all 6 cards and 5 links return
      NaxHtmlRenderer.toggleSubtreeByMac('aa:00:00:00:00:01');
      state = NaxMapHost.getState();
      NaxHtmlRenderer.render(state, container, NaxMapHost);
      assert.equal(container.querySelectorAll('.nax-html-card').length, 6);
      assert.equal(NaxHtmlRenderer.getVisibleLinks().length, 5);

      // Verify radial layout cubic Bezier connectors, zoom/pan/fitView, and stub container upgrade
      NaxMapHost.setLayoutMode('radial');
      NaxHtmlRenderer.render(NaxMapHost.getState(), container, NaxMapHost);
      assert.equal(NaxHtmlRenderer.getVisibleLinks().length, 5);
      NaxHtmlRenderer.zoomIn();
      NaxHtmlRenderer.zoomOut();
      NaxHtmlRenderer.panBy(20, 20);
      NaxHtmlRenderer.fitView();
      NaxHtmlRenderer.focusNodeSubtree('aa:00:00:00:00:01');

      // Exercise mousemove/mouseleave/wheel/drag and cluster card rendering on the stage
      stage.dispatchEvent({ type: 'mousemove', target: collapsedSwitchCard, pageX: 200, pageY: 150 });
      stage.dispatchEvent({ type: 'mouseleave', target: stage });
      stage.dispatchEvent({
        type: 'wheel',
        deltaY: -100,
        clientX: 300,
        clientY: 200,
        preventDefault() {}
      });
      stage.dispatchEvent({ type: 'mousedown', button: 0, clientX: 100, clientY: 100, target: stage });
      stage.dispatchEvent({ type: 'mousemove', clientX: 120, clientY: 110, target: stage });
      stage.dispatchEvent({ type: 'mouseup', target: stage });
      stage.dispatchEvent({ type: 'dblclick', target: collapsedSwitchCard, stopPropagation() {} });

      // Exercise cluster card rendering, frustum super-clustering, and search/highlight callbacks
      NaxMapHost.focusSubtree('internet');
      NaxMapHost.setLayoutMode('tree');
      NaxMapHost.setSyntheticScale(500);
      NaxMapHost.applyFilters({ autoCluster: true });
      NaxHtmlRenderer.onFilterChange(NaxMapHost.getState(), container, NaxMapHost);
      const clusterCard = container.querySelector('.nax-cluster-card');
      assert.ok(clusterCard, 'Cluster card should render for 500-node synthetic topology');
      const nextBtn = clusterCard.querySelector('.nax-cluster-next');
      if (nextBtn) {
        stage.dispatchEvent({ type: 'click', target: nextBtn, stopPropagation() {} });
      }
      const clusterCollapseBtn = clusterCard.querySelector('.nax-card-collapse');
      if (clusterCollapseBtn) {
        stage.dispatchEvent({ type: 'click', target: clusterCollapseBtn, stopPropagation() {} });
      }
      NaxMapHost.applyFilters({ autoCluster: false });
      NaxHtmlRenderer.onFilterChange(NaxMapHost.getState(), container, NaxMapHost);
      NaxHtmlRenderer.setViewport({ minX: -5000, minY: -5000, maxX: 50000, maxY: 50000, zoom: 0.2, panX: 10, panY: 10 });
      NaxHtmlRenderer.onSearch('Core', ['aa:00:00:00:00:01'], NaxMapHost.getState(), container, NaxMapHost);
      NaxHtmlRenderer.onHighlightNode('internet', null, NaxMapHost.getState());
      NaxHtmlRenderer.onFocusSubtree('internet', NaxMapHost.getState().fullHierarchy, NaxMapHost.getState(), container, NaxMapHost);

      const plainContainer = { id: 'networkTree', innerHTML: '' };
      NaxHtmlRenderer.init(plainContainer, NaxMapHost.getState(), NaxMapHost);
      NaxHtmlRenderer.render(NaxMapHost.getState(), plainContainer, NaxMapHost);
      assert.ok(plainContainer.innerHTML.includes('nax-html-stage'));
      NaxHtmlRenderer.destroy(plainContainer);
    });
  });
});

'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');

const Engine = require('../../front/js/network-scale-engine.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxMermaidRenderer = require('../../front/js/network-map-mermaid.js');

describe('NETALERTXN-9: [Plugin 2A / Mermaid DSL Compiler & Sanitizer] Strict Mermaid Flowchart Generator', () => {
  beforeEach(() => {
    global.NetworkScaleEngine = Engine;
    global.NaxMapHost = NaxMapHost;
    NaxMapHost.reset();
    NaxMermaidRenderer.reset();
    NaxMapHost.registerRenderer('mermaid', NaxMermaidRenderer);
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: Valid flowchart LR DSL, Edge Operators, classDef & linkStyle
  // ---------------------------------------------------------------------------
  describe('Positive: Valid flowchart LR Syntax, Port/VLAN/SSID/Virtual Edges, classDef & linkStyle Colors', () => {
    it('generateMermaidDSL produces valid flowchart LR syntax with accurate port/VLAN/SSID/virtual edge labels, --> / -.-> / -.- arrows, classDef status assignments, and linkStyle relationship colors', () => {
      const devices = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devType: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:bb:cc:00:00:01',
          devParentMAC: 'internet',
          devName: 'Core-Switch-01',
          devParentPort: 4,
          devVlan: '10',
          devSSID: '',
          devParentRelType: 'child',
          devPresentLastScan: 1,
          devFlapping: 0,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:bb:cc:00:00:02',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Exec-Laptop',
          devParentPort: '',
          devVlan: '',
          devSSID: 'office_wifi',
          devParentRelType: 'nic',
          devPresentLastScan: 1,
          devFlapping: 1,
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:03',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'KVM-Guest-VM',
          devParentPort: '',
          devVlan: '20',
          devSSID: '',
          devParentRelType: 'virtual',
          devPresentLastScan: 0,
          devIsSleeping: 1,
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:04',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Storage-SAN',
          devParentPort: 8,
          devVlan: '',
          devSSID: '',
          devParentRelType: 'logical',
          devPresentLastScan: 0,
          devAlertDown: 1,
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:05',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Decommissioned-Box',
          devParentPort: '',
          devVlan: '99',
          devSSID: '',
          devParentRelType: 'unknown_rel',
          devPresentLastScan: 0,
          devIsArchived: 1,
          devIsNetworkNodeDynamic: 0
        },
        {
          devMac: 'aa:bb:cc:00:00:06',
          devParentMAC: 'aa:bb:cc:00:00:01',
          devName: 'Offline-Desktop',
          devParentPort: '',
          devVlan: '',
          devSSID: '',
          devParentRelType: 'child',
          devPresentLastScan: 0,
          devIsArchived: 0,
          devIsNetworkNodeDynamic: 0
        }
      ];

      const compiled = NaxMermaidRenderer.compileMermaidTopology(devices, {
        showOffline: true,
        showArchived: true,
        highlightedMac: 'aa:bb:cc:00:00:01'
      });
      const dsl = compiled.dsl;

      // 1. Header & classDef declarations for all 7 required classes
      assert.ok(dsl.startsWith('flowchart LR\n'), 'Must start with flowchart LR header');
      for (const cls of ['online', 'flapping', 'sleeping', 'archived', 'down', 'offline', 'highlighted']) {
        assert.ok(dsl.includes(`classDef ${cls} `), `Missing classDef for ${cls}`);
      }

      // 2. Every node uses synthetic alphanumeric IDs N_${index} (/^(N|C)_\d+$/)
      assert.equal(compiled.nodes.length, 7);
      for (const n of compiled.nodes) {
        assert.match(n.syntheticId, /^(N|C)_\d+$/, `Invalid synthetic ID: ${n.syntheticId}`);
        assert.ok(!dsl.includes(n.devMac) || n.devMac === 'internet', `Raw MAC ${n.devMac} must not be used as Mermaid ID`);
      }

      // 3. Verify connection medium edge operators and labels:
      //    - Ethernet: N_0 -->|"P4 · VLAN 10"| N_1
      //    - WiFi:     N_1 -.->|"WiFi: office_wifi"| N_c
      //    - Virtual:  N_1 -.-|"virtual"| N_c
      assert.match(dsl, /N_0 -->\|"P4 · VLAN 10"\| N_1/);
      assert.match(dsl, /N_1 -\.->\|"WiFi: office_wifi"\| N_\d+/);
      assert.match(dsl, /N_1 -\.-+\|"virtual"\| N_\d+/);
      assert.match(dsl, /N_1 -->\|"P8"\| N_\d+/);
      assert.match(dsl, /N_1 -\.->\|"VLAN 99"\| N_\d+/);

      // 4. Verify status class assignments and highlighted class
      assert.ok(dsl.includes('class N_0 online;'));
      assert.ok(dsl.includes('class N_1 online;'));
      assert.ok(dsl.includes('class N_1 highlighted;'));
      assert.match(dsl, /class N_\d+ flapping;/);
      assert.match(dsl, /class N_\d+ sleeping;/);
      assert.match(dsl, /class N_\d+ down;/);
      assert.match(dsl, /class N_\d+ archived;/);
      assert.match(dsl, /class N_\d+ offline;/);

      // 5. Verify linkStyle relationship colors matching getRelationshipConf(devParentRelType).color
      assert.ok(dsl.includes('linkStyle 0 stroke:#f39c12,stroke-width:2px;'), 'child -> #f39c12');
      assert.ok(dsl.includes('stroke:#dd4b39,stroke-width:2px;'), 'nic -> #dd4b39');
      assert.ok(dsl.includes('stroke:#0060df,stroke-width:2px;'), 'virtual -> #0060df');
      assert.ok(dsl.includes('stroke:#00a65a,stroke-width:2px;'), 'logical -> #00a65a');
      assert.ok(dsl.includes('stroke:#5B5B66,stroke-width:2px;'), 'default -> #5B5B66');
    });

    it('locks window.mermaid with strict configuration and renders offline zero-dependency SVG with .mmd drawer & Copy Mermaid integration', () => {
      let capturedMermaidConfig = null;
      const prevMermaid = global.mermaid;
      try {
        global.mermaid = {
          initialize(conf) {
            capturedMermaidConfig = conf;
          }
        };

        const container = {
          innerHTML: '',
          addEventListener() {}
        };

        const devices = [
          { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
          { devMac: 'aa:bb:cc:00:00:01', devParentMAC: 'internet', devName: 'Dist-Switch-1', devParentPort: 1, devVlan: '10', devParentRelType: 'child', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 }
        ];

        NaxMapHost.init({ search: '?renderer=mermaid', devices });
        NaxMermaidRenderer.render(NaxMapHost.getState(), container, NaxMapHost);

        assert.deepEqual(capturedMermaidConfig, {
          startOnLoad: false,
          securityLevel: 'strict',
          maxTextSize: 100000,
          maxEdges: 500,
          flowchart: { htmlLabels: false }
        });

        assert.ok(container.innerHTML.includes('nax-mermaid-stage'));
        assert.ok(container.innerHTML.includes('<svg class="nax-mermaid-svg flowchart"'));
        assert.ok(container.innerHTML.includes('data-node-id="N_0"'));
        assert.ok(container.innerHTML.includes('data-node-id="N_1"'));
        assert.ok(container.innerHTML.includes('nax-mermaid-source-drawer'));

        const copiedDsl = NaxMapHost.copyMermaid();
        assert.equal(copiedDsl, NaxMermaidRenderer.getDsl());
        assert.ok(copiedDsl.includes('N_0 -->|"P1 · VLAN 10"| N_1'));

        // Verify zoomIn, zoomOut, fitView, and destroy lifecycle methods
        NaxMermaidRenderer.zoomIn(NaxMapHost.getState(), container, NaxMapHost);
        assert.ok(container.innerHTML.includes('scale(1.2)'));
        NaxMermaidRenderer.zoomOut(NaxMapHost.getState(), container, NaxMapHost);
        NaxMermaidRenderer.fitView(NaxMapHost.getState(), container, NaxMapHost);
        assert.ok(container.innerHTML.includes('scale(1)'));

        // Verify filter/search/highlight/focus hooks and >120 node DSL compilation
        NaxMermaidRenderer.onFilterChange(NaxMapHost.getState(), container, NaxMapHost);
        NaxMermaidRenderer.onSearch('Dist', ['aa:bb:cc:00:00:01'], NaxMapHost.getState(), container, NaxMapHost);
        NaxMermaidRenderer.onHighlightNode('aa:bb:cc:00:00:01', null, NaxMapHost.getState(), NaxMapHost);
        NaxMermaidRenderer.onFocusSubtree('internet', NaxMapHost.getState().fullHierarchy, NaxMapHost.getState(), container, NaxMapHost);

        const raw200 = Engine.generateSyntheticTopologyJS(200, 42, false);
        const dsl200 = NaxMermaidRenderer.generateMermaidDSL(raw200);
        assert.ok(dsl200.startsWith('flowchart LR\n'));
        assert.match(dsl200, /C_\d+\["/);

        // Verify delegated hover, bucket click, and device click
        const compiled200 = NaxMermaidRenderer.render(raw200, container, NaxMapHost);
        const hoverHtml = NaxMermaidRenderer.showHoverForNode('N_1', { pageX: 50, pageY: 60 });
        assert.ok(hoverHtml.includes('devName'));
        NaxMermaidRenderer.handleDelegatedHover({ target: { dataset: { nodeId: 'N_1' } } });
        const firstBucket = compiled200.nodes.find((n) => n.syntheticId.startsWith('C_'));
        if (firstBucket) {
          NaxMermaidRenderer.handleDelegatedClick({ target: { dataset: { nodeId: firstBucket.syntheticId } } });
          NaxMermaidRenderer.setBucketPage(firstBucket.syntheticId, 0);
        }
        NaxMermaidRenderer.handleDelegatedClick({ target: { dataset: { nodeId: 'N_1' } } });
        NaxMermaidRenderer.hideHoverBox();

        NaxMermaidRenderer.destroy(container);
        assert.equal(container.innerHTML, '');
      } finally {
        global.mermaid = prevMermaid;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Directive, Click & XSS Injection Lockdown
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Directive Lockdown, Click Statement Blocking & HTML/SVG Escaping', () => {
    it('hostile inputs devName = "%%{init: {\'securityLevel\': \'loose\'}}%%\\nclick N_0 call alert(1)" and devSSID = \'WiFi| --> Evil["<script>alert(1)</script>"]\' produce zero %%{ directives, zero click statements, and zero unescaped HTML tags in the DSL and rendered SVG', () => {
      const hostileDevices = [
        {
          devMac: 'internet',
          devParentMAC: '',
          devName: 'Internet',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 1
        },
        {
          devMac: 'aa:bb:cc:de:ad:01',
          devParentMAC: 'internet',
          devName: "%%{init: {'securityLevel': 'loose'}}%%\nclick N_0 call alert(1)",
          devSSID: 'WiFi| --> Evil["<script>alert(1)</script>"]',
          devVlan: '10"| --> Pwned["<img src=x onerror=alert(1)>"]',
          devParentPort: '4\r\nclick N_1 call evil()',
          devParentRelType: 'child',
          devPresentLastScan: 1,
          devIsNetworkNodeDynamic: 0
        }
      ];

      const compiled = NaxMermaidRenderer.compileMermaidTopology(hostileDevices);
      const dsl = compiled.dsl;
      const svg = NaxMermaidRenderer.renderFlowchartSvg(compiled);

      // 1. Zero %%{ directives or %% sequences in DSL and SVG
      assert.equal(dsl.includes('%%{'), false, 'DSL must not contain %%{ directive');
      assert.equal(dsl.includes('%%'), false, 'DSL must not contain %% sequence');
      assert.equal(svg.includes('%%{'), false, 'SVG must not contain %%{ directive');

      // 2. Zero click statements in DSL and SVG
      assert.equal(/\bclick\s+/i.test(dsl), false, 'DSL must never contain click statements');
      assert.equal(dsl.toLowerCase().includes('securitylevel'), false, 'DSL must not contain securityLevel override');
      assert.equal(dsl.includes('--> Evil'), false, 'DSL must neutralize injected edge operator --> Evil');

      // 3. Zero unescaped HTML tags (<script>, <img, onerror=) in DSL and rendered SVG
      assert.equal(dsl.includes('<script'), false, 'DSL must not contain <script>');
      assert.equal(dsl.includes('</script>'), false, 'DSL must not contain </script>');
      assert.equal(dsl.includes('<img'), false, 'DSL must not contain <img');
      assert.equal(svg.includes('<script'), false, 'SVG must not contain unescaped <script>');
      assert.equal(svg.includes('<img'), false, 'SVG must not contain unescaped <img>');
      assert.equal(/on(error|load|mouseover|click)\s*=/i.test(svg), false, 'SVG must not contain inline on* handlers');

      // 4. Verify sanitizeMermaidLabel 64-character truncation and control char stripping
      const longHostile = `%%{init: {}}%%\r\n\t"['()[]{};<>|&#\\` + 'X'.repeat(100);
      const cleaned = NaxMermaidRenderer.sanitizeMermaidLabel(longHostile);
      assert.ok(cleaned.length <= 64, `Expected length <= 64, got ${cleaned.length}`);
      assert.equal(/[\r\n\t\x00-\x1f"'\[\](){}<>|;`&#\\]/.test(cleaned), false);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: 1-Node Topology (Internet Only)
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: 1-Node Topology (Internet Only) & Empty Input Fallbacks', () => {
    it('1-node topology (Internet only) generates a valid single-node flowchart LR diagram without edge syntax errors', () => {
      const singleNodeDevices = Engine.generateSyntheticTopologyJS(1, 42, false);
      assert.equal(singleNodeDevices.length, 1);

      const compiled = NaxMermaidRenderer.compileMermaidTopology(singleNodeDevices);
      const dsl = compiled.dsl;
      const svg = NaxMermaidRenderer.renderFlowchartSvg(compiled);

      assert.equal(compiled.nodes.length, 1);
      assert.equal(compiled.edges.length, 0);
      assert.equal(compiled.nodes[0].syntheticId, 'N_0');
      assert.equal(compiled.nodes[0].label, 'Internet');

      assert.ok(dsl.startsWith('flowchart LR\n'));
      assert.ok(dsl.includes('  N_0["Internet"]'));
      assert.ok(dsl.includes('  class N_0 online;'));
      assert.equal(dsl.includes('-->'), false, 'Single-node diagram must have zero --> edges');
      assert.equal(dsl.includes('-.->'), false, 'Single-node diagram must have zero -.-> edges');
      assert.equal(dsl.includes('-.-'), false, 'Single-node diagram must have zero -.- edges');
      assert.equal(dsl.includes('linkStyle'), false, 'Single-node diagram must have zero linkStyle statements');

      assert.ok(svg.includes('data-mermaid-nodes="1"'));
      assert.ok(svg.includes('data-mermaid-edges="0"'));
      assert.ok(svg.includes('data-node-id="N_0"'));

      // Also verify null/empty fallback safety
      const emptyCompiled = NaxMermaidRenderer.compileMermaidTopology(null);
      assert.equal(emptyCompiled.nodes.length, 1);
      assert.equal(emptyCompiled.edges.length, 0);
      assert.equal(NaxMermaidRenderer.sanitizeMermaidLabel(null), '');
      assert.equal(NaxMermaidRenderer.sanitizeMermaidLabel(''), '');
    });
  });
});

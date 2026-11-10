'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const { performance } = require('node:perf_hooks');

const Engine = require('../../front/js/network-scale-engine.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NaxMermaidRenderer = require('../../front/js/network-map-mermaid.js');

describe('NETALERTXN-10: [Plugin 2B / Mermaid 30k Scale & Drill-Down] Backbone + Super-Node Bucket Summarization', () => {
  let domElements;
  let containerListeners;

  beforeEach(() => {
    global.NetworkScaleEngine = Engine;
    global.NaxMapHost = NaxMapHost;
    NaxMapHost.reset();
    NaxMermaidRenderer.reset();
    NaxMapHost.registerRenderer('mermaid', NaxMermaidRenderer);

    containerListeners = {};
    domElements = {
      networkTree: {
        id: 'networkTree',
        innerHTML: '',
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = String(v); },
        getAttribute(k) { return this.attributes[k] || ''; },
        addEventListener(evt, fn) {
          containerListeners[evt] = fn;
        }
      },
      naxMapBreadcrumb: {
        id: 'naxMapBreadcrumb',
        innerHTML: '',
        addEventListener() {}
      },
      naxMapStatsBadge: {
        id: 'naxMapStatsBadge',
        textContent: ''
      },
      'hover-box': {
        id: 'hover-box',
        innerHTML: '',
        style: { display: 'none', left: '0px', top: '0px' }
      }
    };
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: 30,000-Node Backbone + Bucket Summary & Drill-Down Paging
  // ---------------------------------------------------------------------------
  describe('Positive: 30k Scale Backbone + Summary Buckets, Switch Drill-Down, Bucket Pagination & Breadcrumbs', () => {
    it('at N = 30,000 nodes, NaxMermaidRenderer produces a Mermaid diagram with <= 120 nodes representing the network backbone and summary buckets, and drilling into a switch or bucket pages through its leaf devices accurately', () => {
      const prevDoc = global.document;
      try {
        global.document = {
          getElementById(id) {
            return domElements[id] || null;
          },
          querySelector() { return null; },
          querySelectorAll() { return []; }
        };

        NaxMapHost.init({ search: '?renderer=mermaid&synthetic=30000' });
        const state = NaxMapHost.getState();
        const compiled30k = NaxMermaidRenderer.getLastCompiled();

        assert.ok(compiled30k, 'Expected compiled 30k Mermaid model');
        assert.equal(compiled30k.totalVisibleNodes, 30000);
        assert.equal(compiled30k.isSummarized, true);
        assert.ok(
          compiled30k.nodes.length <= NaxMermaidRenderer.MAX_MERMAID_NODES,
          `Expected <= ${NaxMermaidRenderer.MAX_MERMAID_NODES} nodes, got ${compiled30k.nodes.length}`
        );
        assert.ok(
          compiled30k.edges.length <= NaxMermaidRenderer.MAX_MERMAID_EDGES,
          `Expected <= ${NaxMermaidRenderer.MAX_MERMAID_EDGES} edges, got ${compiled30k.edges.length}`
        );

        // Verify both backbone nodes (N_<idx>) and summary buckets (C_<idx>) are present
        const backboneNodes = compiled30k.nodes.filter((n) => n.syntheticId.startsWith('N_'));
        const bucketNodes = compiled30k.nodes.filter((n) => n.syntheticId.startsWith('C_'));
        assert.ok(backboneNodes.length > 10, 'Expected network backbone switches N_<idx>');
        assert.ok(bucketNodes.length >= 1, 'Expected summary bucket nodes C_<idx>');

        // Verify compact summary badges ("<count> connected devices") on unfocused switches/buckets
        assert.match(compiled30k.dsl, /\b\d+ connected devices\b/);
        assert.ok(domElements.networkTree.innerHTML.includes('nax-mermaid-banner'));

        // Find an access switch with leaf devices to drill down into
        const accessSwitch = state.rawDevices.find(
          (d) => +d.devIsNetworkNodeDynamic === 1 && (d.devType === 'Switch' || d.devType === 'AP') && d.devParentMAC !== 'internet'
        );
        assert.ok(accessSwitch, 'Expected an access switch in 30k synthetic topology');

        // Drill down into the switch
        const drilledSwitchCompiled = NaxMermaidRenderer.drillDownNode(
          accessSwitch.devMac,
          state,
          domElements.networkTree,
          NaxMapHost
        );

        assert.equal(NaxMapHost.getState().focusedSubtreeMac, accessSwitch.devMac.toLowerCase());
        assert.ok(
          drilledSwitchCompiled.nodes.length <= NaxMermaidRenderer.MAX_MERMAID_NODES,
          `Drilled switch view must stay <= 120 nodes, got ${drilledSwitchCompiled.nodes.length}`
        );

        const switchBuckets = drilledSwitchCompiled.nodes.filter((n) => n.syntheticId.startsWith('C_'));
        assert.ok(switchBuckets.length >= 1, 'Expected C_<idx> leaf summary buckets on focused switch');
        assert.ok(drilledSwitchCompiled.pagination, 'Expected active bucket pagination metadata');
        assert.equal(drilledSwitchCompiled.pagination.currentPage, 0);
        assert.ok(domElements.naxMapBreadcrumb.innerHTML.includes(accessSwitch.devName));
        assert.ok(domElements.naxMapBreadcrumb.innerHTML.includes('◀ Page 1/'));
        assert.ok(domElements.networkTree.innerHTML.includes('◀ Page 1/'));

        // Record page 1 leaf host names
        const page1LeafNames = drilledSwitchCompiled.nodes
          .filter((n) => n.syntheticId.startsWith('N_') && n.devMac !== accessSwitch.devMac)
          .map((n) => n.devName);
        assert.ok(page1LeafNames.length > 0, 'Expected page 1 leaf devices rendered under active bucket');

        // Advance to page 2 via delegated click on [data-mermaid-action="next-page"]
        if (drilledSwitchCompiled.pagination.totalPages > 1) {
          containerListeners.click({
            target: {
              dataset: { mermaidAction: 'next-page' },
              getAttribute(k) {
                return k === 'data-mermaid-action' ? 'next-page' : '';
              }
            }
          });

          const page2Compiled = NaxMermaidRenderer.getLastCompiled();
          assert.equal(page2Compiled.pagination.currentPage, 1);
          assert.ok(domElements.naxMapBreadcrumb.innerHTML.includes('◀ Page 2/'));
          assert.ok(domElements.networkTree.innerHTML.includes('◀ Page 2/'));

          const page2LeafNames = page2Compiled.nodes
            .filter((n) => n.syntheticId.startsWith('N_') && n.devMac !== accessSwitch.devMac)
            .map((n) => n.devName);
          assert.notDeepEqual(page2LeafNames, page1LeafNames, 'Page 2 leaf devices must differ from Page 1');

          // Navigate back to Page 1 via prev-page action
          containerListeners.click({
            target: {
              dataset: { mermaidAction: 'prev-page' },
              getAttribute(k) {
                return k === 'data-mermaid-action' ? 'prev-page' : '';
              }
            }
          });
          assert.equal(NaxMermaidRenderer.getLastCompiled().pagination.currentPage, 0);
        }

        // Reset focus back to full backbone via reset-focus action
        containerListeners.click({
          target: {
            dataset: { mermaidAction: 'reset-focus' },
            getAttribute(k) {
              return k === 'data-mermaid-action' ? 'reset-focus' : '';
            }
          }
        });
        assert.equal(NaxMapHost.getState().focusedSubtreeMac, 'internet');
      } finally {
        global.document = prevDoc;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Delegated Dataset Lookup Without Inline JS
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Delegated DOM dataset.nodeId Lookup & Zero Inline JS Execution', () => {
    it('clicking or hovering a Mermaid node maps N_<idx> back to the in-memory device model via dataset.nodeId without executing inline JS strings', () => {
      const prevDoc = global.document;
      const prevHandleNodeClick = global.handleNodeClick;
      let clickedMac = null;

      try {
        global.document = {
          getElementById(id) {
            return domElements[id] || null;
          },
          querySelector() { return null; },
          querySelectorAll() { return []; }
        };
        global.handleNodeClick = function (el) {
          clickedMac = el.mac || el.getAttribute('data-mac');
        };

        const hostileDevices = Engine.generateSyntheticTopologyJS(40, 42, true);
        NaxMapHost.init({ search: '?renderer=mermaid', devices: hostileDevices });

        const stageHtml = domElements.networkTree.innerHTML;
        // Verify zero inline event attributes in rendered stage HTML
        assert.equal(/\bon(click|mouseenter|mouseover|mouseleave|error|load)\s*=/i.test(stageHtml), false);

        // Hover over N_1 via delegated mouseenter event
        const hoveredDevice = NaxMermaidRenderer.handleDelegatedHover({
          pageX: 120,
          pageY: 160,
          target: {
            dataset: { nodeId: 'N_1' },
            getAttribute(k) {
              return k === 'data-node-id' ? 'N_1' : '';
            }
          }
        });

        assert.ok(hoveredDevice, 'Expected N_1 to resolve to in-memory device');
        assert.equal(domElements['hover-box'].style.display, 'block');
        assert.equal(domElements['hover-box'].innerHTML.includes('<script>'), false, 'Hover tooltip must escape hostile devName');
        assert.equal(/onerror\s*=/i.test(domElements['hover-box'].innerHTML), false, 'Hover tooltip must strip hostile handlers');

        // Click N_1 via delegated click handler
        const clickedDevice = NaxMermaidRenderer.handleDelegatedClick({
          target: {
            dataset: { nodeId: 'N_1' },
            getAttribute(k) {
              return k === 'data-node-id' ? 'N_1' : '';
            }
          }
        });
        assert.ok(clickedDevice);
        assert.equal(clickedMac, clickedDevice.devMac);

        // Hostile / invalid dataset.nodeId values must be rejected safely and return null
        for (const badId of ['alert(1)', '__proto__', 'constructor', 'N_999999', '../evil', '']) {
          assert.equal(NaxMermaidRenderer.getNodeBySyntheticId(badId), null);
          const badClick = NaxMermaidRenderer.handleDelegatedClick({
            target: {
              dataset: { nodeId: badId },
              getAttribute() { return badId; }
            }
          });
          assert.equal(badClick, null);
        }
      } finally {
        global.document = prevDoc;
        global.handleNodeClick = prevHandleNodeClick;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: N = 1, 80, 1,000, and 30,000 Compile & Render < 200 ms
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: Scale Benchmarks for N = 1, N = 80, N = 1,000, and N = 30,000 (< 200 ms)', () => {
    it('N = 1, N = 80, N = 1,000, and N = 30,000 all compile and render in < 200 ms while respecting MAX_MERMAID_NODES = 120 and MAX_MERMAID_EDGES = 250', () => {
      const scales = [1, 80, 1000, 30000];

      for (const n of scales) {
        const rawDevices = Engine.generateSyntheticTopologyJS(n, 42, false);
        const fullHierarchy = Engine.buildHierarchy(rawDevices, { showOffline: true, showArchived: false });
        const clusteredTree = Engine.buildClusteredTree(fullHierarchy);
        const mockState = {
          fullHierarchy,
          activeSubtreeRoot: fullHierarchy,
          clusteredTree,
          rawDevices,
          focusedSubtreeMac: 'internet',
          breadcrumbPath: [{ mac: 'internet', name: 'Internet' }],
          highlightedMac: null,
          searchMatchSet: new Set()
        };

        const container = {
          innerHTML: '',
          addEventListener() {}
        };

        const t0 = performance.now();
        const compiled = NaxMermaidRenderer.render(mockState, container, NaxMapHost);
        const elapsedMs = performance.now() - t0;

        assert.ok(
          elapsedMs < 200,
          `Scale N = ${n} compile + render took ${elapsedMs.toFixed(2)} ms (must be < 200 ms)`
        );
        assert.ok(
          compiled.nodes.length <= NaxMermaidRenderer.MAX_MERMAID_NODES,
          `Scale N = ${n} emitted ${compiled.nodes.length} nodes (must be <= 120)`
        );
        assert.ok(
          compiled.edges.length <= NaxMermaidRenderer.MAX_MERMAID_EDGES,
          `Scale N = ${n} emitted ${compiled.edges.length} edges (must be <= 250)`
        );

        if (n <= 120) {
          assert.equal(compiled.isSummarized, false, `Scale N = ${n} (<= 120) must render full subtree`);
          assert.equal(compiled.nodes.length, n, `Scale N = ${n} must render all ${n} nodes`);
        } else {
          assert.equal(compiled.isSummarized, true, `Scale N = ${n} (> 120) must activate backbone + bucket summary`);
          assert.ok(
            compiled.nodes.some((node) => node.syntheticId.startsWith('C_')),
            `Scale N = ${n} must include C_<idx> summary buckets`
          );
        }

        assert.ok(container.innerHTML.includes('<svg class="nax-mermaid-svg flowchart"'));
      }
    });
  });
});

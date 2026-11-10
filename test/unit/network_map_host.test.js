'use strict';

const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const Engine = require('../../front/js/network-scale-engine.js');
const CacheModule = require('../../front/js/cache.js');
const NaxMapHost = require('../../front/js/network-map-host.js');
const NetworkTabs = require('../../front/js/network-tabs.js');
const NetworkEvents = require('../../front/js/network-events.js');
const NetworkInit = require('../../front/js/network-init.js');

describe('NETALERTXN-4: Tabbed Host Shell (NaxMapHost), Reactive Filters & Lazy Bottom Tabs', () => {
  beforeEach(() => {
    CacheModule.getMemoryCacheMap().clear();
    global.CACHE_KEYS = CacheModule.CACHE_KEYS;
    global.getCache = CacheModule.getCache;
    global.setCache = CacheModule.setCache;
    global.NetworkScaleEngine = Engine;
    global.NaxMapHost = NaxMapHost;
    NaxMapHost.reset();
    NetworkTabs.loadedNetworkTabs.clear();
  });

  // ---------------------------------------------------------------------------
  // 1. Positive Tests: 4-Plugin Registry, Tab Switching, Persistence & Dispatch
  // ---------------------------------------------------------------------------
  describe('Positive: 4-Plugin Registration, Tab Persistence, Reactive Filters, Search & Breadcrumbs', () => {
    it('registers all 4 renderer plugins, activates the selected tab, persists active tab state, and dispatches filter/search/breadcrumb changes without reloading the page', () => {
      let reloadCalled = false;
      const prevLocation = global.location;
      global.location = {
        search: '?renderer=svg',
        reload() {
          reloadCalled = true;
        }
      };

      try {
        const calls = {
          svg: { render: 0, destroy: 0, filter: 0, search: 0, focus: 0, highlight: 0, zoomIn: 0, zoomOut: 0, fitView: 0, layout: 0 },
          mermaid: { render: 0, destroy: 0, filter: 0, search: 0, focus: 0, highlight: 0 },
          html: { render: 0, destroy: 0, filter: 0, search: 0, focus: 0, highlight: 0 },
          canvas: { render: 0, destroy: 0, filter: 0, search: 0, focus: 0, highlight: 0 }
        };

        const makePlugin = (id) => ({
          id,
          init() {
            this.inited = true;
          },
          render(state) {
            calls[id].render++;
            this.lastState = state;
          },
          destroy() {
            calls[id].destroy++;
          },
          onFilterChange(state) {
            calls[id].filter++;
            this.lastState = state;
          },
          onSearch(query, matches, state) {
            calls[id].search++;
            this.lastQuery = query;
            this.lastMatches = matches;
            this.lastState = state;
          },
          onFocusSubtree(mac, subtree, state) {
            calls[id].focus++;
            this.lastFocusedMac = mac;
            this.lastSubtree = subtree;
            this.lastState = state;
          },
          onHighlightNode(mac) {
            calls[id].highlight++;
            this.lastHighlight = mac;
          },
          zoomIn() {
            calls[id].zoomIn = (calls[id].zoomIn || 0) + 1;
          },
          zoomOut() {
            calls[id].zoomOut = (calls[id].zoomOut || 0) + 1;
          },
          fitView() {
            calls[id].fitView = (calls[id].fitView || 0) + 1;
          },
          setLayoutMode(mode) {
            calls[id].layout = (calls[id].layout || 0) + 1;
            this.lastLayoutMode = mode;
          }
        });

        const plugins = {
          svg: makePlugin('svg'),
          mermaid: makePlugin('mermaid'),
          html: makePlugin('html'),
          canvas: makePlugin('canvas')
        };

        assert.equal(NaxMapHost.registerRenderer('svg', plugins.svg), true);
        assert.equal(NaxMapHost.registerRenderer('mermaid', plugins.mermaid), true);
        assert.equal(NaxMapHost.registerRenderer('html', plugins.html), true);
        assert.equal(NaxMapHost.registerRenderer('canvas', plugins.canvas), true);
        assert.deepEqual(NaxMapHost.getRegisteredRenderers(), ['svg', 'mermaid', 'html', 'canvas']);
        assert.equal(NaxMapHost.getRenderer('svg'), plugins.svg);

        const sampleDevices = [
          { devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
          { devMac: 'aa:bb:cc:00:00:01', devParentMAC: 'internet', devName: 'Core-Switch-01', devLastIP: '10.0.0.2', devParentPort: 1, devPresentLastScan: 1, devIsNetworkNodeDynamic: 1 },
          { devMac: 'aa:bb:cc:00:00:02', devParentMAC: 'aa:bb:cc:00:00:01', devName: 'Lab-Workstation', devLastIP: '10.0.1.50', devParentPort: 5, devPresentLastScan: 1, devIsNetworkNodeDynamic: 0 },
          { devMac: 'aa:bb:cc:00:00:03', devParentMAC: 'aa:bb:cc:00:00:01', devName: 'Offline-Printer', devLastIP: '10.0.1.99', devParentPort: 6, devPresentLastScan: 0, devIsArchived: 0, devIsNetworkNodeDynamic: 0 },
          { devMac: 'aa:bb:cc:00:00:04', devParentMAC: 'aa:bb:cc:00:00:01', devName: 'Retired-NAS', devLastIP: '10.0.1.200', devParentPort: 7, devPresentLastScan: 0, devIsArchived: 1, devIsNetworkNodeDynamic: 0 }
        ];

        NaxMapHost.init({ search: '?renderer=svg', devices: sampleDevices });
        assert.equal(NaxMapHost.getActiveRenderer(), 'svg');
        assert.equal(CacheModule.getCache(CacheModule.CACHE_KEYS.ACTIVE_MAP_RENDERER), 'svg');
        assert.ok(calls.svg.render >= 1);

        // Switch across all 4 tabs and verify cache persistence + clean lifecycle handoff
        for (const tabId of ['mermaid', 'html', 'canvas', 'svg']) {
          const active = NaxMapHost.switchRenderer(tabId);
          assert.equal(active, tabId);
          assert.equal(NaxMapHost.getActiveRenderer(), tabId);
          assert.equal(CacheModule.getCache(CacheModule.CACHE_KEYS.ACTIVE_MAP_RENDERER), tabId);
          assert.ok(calls[tabId].render >= 1, `Expected ${tabId} renderer to be invoked`);
        }
        assert.ok(calls.mermaid.destroy >= 1);
        assert.ok(calls.html.destroy >= 1);
        assert.ok(calls.canvas.destroy >= 1);

        // Reactive filter changes in-memory (no page reload)
        NaxMapHost.applyFilters({ showOffline: false, showArchived: true, autoCluster: false, order: 'Port' });
        assert.equal(NaxMapHost.getState().filters.showOffline, false);
        assert.equal(NaxMapHost.getState().filters.showArchived, false, 'Archived must force-disable when showOffline is false');
        assert.equal(NaxMapHost.getState().fullHierarchy.totalNodes, 3);
        assert.ok(calls.svg.filter >= 1);

        NaxMapHost.applyFilters({ showOffline: true, showArchived: true, autoCluster: true });
        assert.equal(NaxMapHost.getState().fullHierarchy.totalNodes, 5);

        // Search query dispatch
        const matches = NaxMapHost.setSearchQuery('10.0.1.50');
        assert.deepEqual(matches, ['aa:bb:cc:00:00:02']);
        assert.equal(plugins.svg.lastQuery, '10.0.1.50');
        assert.equal(NaxMapHost.getState().highlightedMac, 'aa:bb:cc:00:00:02');
        assert.ok(calls.svg.search >= 1);
        assert.ok(calls.svg.highlight >= 1);

        // Subtree focus & breadcrumb path dispatch
        const crumbs = NaxMapHost.focusSubtree('aa:bb:cc:00:00:01');
        assert.equal(crumbs.length, 2);
        assert.equal(crumbs[0].mac, 'internet');
        assert.equal(crumbs[1].mac, 'aa:bb:cc:00:00:01');
        assert.equal(crumbs[1].name, 'Core-Switch-01');
        assert.equal(NaxMapHost.getState().activeSubtreeRoot.devMac, 'aa:bb:cc:00:00:01');
        assert.ok(calls.svg.focus >= 1);

        // Layout mode, zoom, fit, and Mermaid export
        assert.equal(NaxMapHost.setLayoutMode('radial'), 'radial');
        assert.equal(NaxMapHost.setLayoutMode('tree'), 'tree');
        NaxMapHost.zoomIn();
        NaxMapHost.zoomOut();
        NaxMapHost.fitView();
        assert.equal(calls.svg.zoomIn, 1);
        assert.equal(calls.svg.zoomOut, 1);
        assert.equal(calls.svg.fitView, 1);

        const mmd = NaxMapHost.copyMermaid();
        assert.ok(mmd.startsWith('flowchart LR'));
        assert.ok(mmd.includes('Core-Switch-01'));

        // Synthetic scale switching (100 -> cluster toggle/page -> back to Live 0)
        NaxMapHost.setSyntheticScale(100);
        assert.equal(NaxMapHost.getState().syntheticScale, 100);
        assert.equal(NaxMapHost.getState().rawDevices.length, 100);
        const clusters = NaxMapHost.getState().clusteredTree.clusters || [];
        if (clusters.length > 0) {
          NaxMapHost.toggleCluster(clusters[0].clusterId, true);
          NaxMapHost.setClusterPage(clusters[0].clusterId, 0);
        }

        NaxMapHost.setSyntheticScale(0);
        assert.equal(NaxMapHost.getState().syntheticScale, 0);
        assert.equal(NaxMapHost.getState().rawDevices.length, 5);

        assert.equal(reloadCalled, false, 'location.reload() must never be called');
      } finally {
        global.location = prevLocation;
      }
    });

    it('synchronizes toolbar DOM elements, event listeners, and fallback renderers cleanly', () => {
      const listeners = {};
      const makeEl = (id, attrs = {}) => ({
        id,
        value: '',
        checked: true,
        disabled: false,
        textContent: '',
        innerHTML: '',
        attributes: { ...attrs },
        classList: {
          classes: new Set(),
          toggle(cls, force) {
            if (force) this.classes.add(cls);
            else this.classes.delete(cls);
          },
          add(...cls) { cls.forEach((c) => this.classes.add(c)); },
          remove(...cls) { cls.forEach((c) => this.classes.delete(c)); }
        },
        getAttribute(k) { return this.attributes[k] || ''; },
        setAttribute(k, v) { this.attributes[k] = String(v); },
        querySelector() { return { textContent: '' }; },
        querySelectorAll() {
          return [
            makeEl('tab_svg', { 'data-renderer': 'svg', role: 'tab' }),
            makeEl('tab_mermaid', { 'data-renderer': 'mermaid', role: 'tab' })
          ];
        },
        addEventListener(evt, fn) {
          listeners[`${id}:${evt}`] = fn;
        }
      });

      const elements = {
        networkRendererTabs: makeEl('networkRendererTabs'),
        networkTree: makeEl('networkTree'),
        showOfflineNumber: makeEl('showOfflineNumber'),
        showArchivedNumber: makeEl('showArchivedNumber'),
        showOffline: makeEl('showOffline'),
        showArchived: makeEl('showArchived'),
        toggleAutoCluster: makeEl('toggleAutoCluster'),
        naxSyntheticScaleSelect: makeEl('naxSyntheticScaleSelect'),
        naxBtnLayoutMode: makeEl('naxBtnLayoutMode'),
        naxMapSearchInput: makeEl('naxMapSearchInput'),
        naxMapSearchCount: makeEl('naxMapSearchCount'),
        naxMapBreadcrumb: makeEl('naxMapBreadcrumb'),
        naxMapStatsBadge: makeEl('naxMapStatsBadge'),
        naxBtnZoomIn: makeEl('naxBtnZoomIn'),
        naxBtnZoomOut: makeEl('naxBtnZoomOut'),
        naxBtnFitView: makeEl('naxBtnFitView'),
        naxBtnCopyMermaid: makeEl('naxBtnCopyMermaid')
      };

      const prevDoc = global.document;
      try {
        global.document = {
          getElementById(id) {
            return elements[id] || null;
          },
          querySelector() {
            return null;
          },
          querySelectorAll() {
            return [makeEl('node1', { 'data-mac': 'internet' })];
          }
        };

        NaxMapHost.init({ synthetic: 10 });
        assert.ok(elements.networkTree.innerHTML.includes('nax-svg-canvas'));
        assert.ok(elements.naxMapBreadcrumb.innerHTML.includes('Internet'));
        assert.ok(elements.naxMapStatsBadge.textContent.includes('Synthetic (10)'));

        // Trigger bound toolbar events
        listeners['networkRendererTabs:click']({
          preventDefault() {},
          target: {
            closest() {
              return { getAttribute: () => 'html' };
            },
            getAttribute: () => 'html'
          }
        });
        assert.equal(NaxMapHost.getActiveRenderer(), 'html');
        assert.ok(elements.networkTree.innerHTML.includes('nax-html-stage'));

        listeners['naxMapSearchInput:input']({ target: { value: 'Internet' } });
        assert.equal(NaxMapHost.getState().searchQuery, 'Internet');

        listeners['toggleAutoCluster:change']({ target: { checked: false } });
        assert.equal(NaxMapHost.getState().filters.autoCluster, false);

        listeners['naxSyntheticScaleSelect:change']({ target: { value: '1' } });
        assert.equal(NaxMapHost.getState().syntheticScale, 1);

        listeners['naxMapBreadcrumb:click']({
          preventDefault() {},
          target: {
            closest() {
              return { getAttribute: () => 'internet' };
            },
            getAttribute: () => 'internet'
          }
        });
        listeners['naxBtnLayoutMode:click']();
        assert.equal(NaxMapHost.getState().layoutMode, 'radial');
      } finally {
        global.document = prevDoc;
      }
    });

    it('network-events.js and network-init.js integrate with NaxMapHost without page reloads', async () => {
      const eventsSource = fs.readFileSync(
        path.join(__dirname, '../../front/js/network-events.js'),
        'utf8'
      );
      assert.ok(!eventsSource.includes('location.reload()'), 'front/js/network-events.js must not call location.reload()');

      let applyFiltersArgs = null;
      let changeHandler = null;
      let offlineChecked = false;
      let archivedChecked = true;
      let clickedTab = false;

      const prevJquery = global.$;
      const prevHost = global.NaxMapHost;
      const prevGetSetting = global.getSetting;
      const prevGetAuthContext = global.getAuthContext;
      try {
        global.NaxMapHost = NaxMapHost;
        const origApply = NaxMapHost.applyFilters;
        NaxMapHost.applyFilters = function (opts) {
          applyFiltersArgs = opts;
          return origApply(opts);
        };

        const mockDataTable = {
          rows() {
            return {
              eq() {
                return {
                  filter(pred) {
                    pred(0);
                    return [0];
                  }
                };
              }
            };
          },
          row() {
            return {
              node() {
                return {
                  getAttribute(attr) {
                    return attr === 'data-mac' ? 'aa:bb:cc:dd:ee:02' : '';
                  }
                };
              }
            };
          },
          page: Object.assign(
            function () {
              return { draw() {} };
            },
            { len() { return 10; } }
          )
        };

        const jqFn = function (selector) {
          return {
            length: 1,
            first() { return this; },
            text() { return this; },
            removeClass() { return this; },
            addClass() { return this; },
            animate() { return this; },
            offset() { return { top: 100 }; },
            click() { clickedTab = true; },
            DataTable() { return mockDataTable; },
            is(pred) {
              if (pred === ':checked') {
                if (typeof selector === 'string' && selector.includes('showOffline')) {
                  return offlineChecked;
                }
                if (typeof selector === 'string' && selector.includes('showArchived')) {
                  return archivedChecked;
                }
              }
              return false;
            },
            prop(key, val) {
              if (key === 'checked' && typeof selector === 'string' && selector.includes('showArchived')) {
                archivedChecked = Boolean(val);
              }
              return this;
            },
            attr(name) {
              if (name === 'name') return 'showOffline';
              if (selector && typeof selector === 'object') return selector[name] || '';
              return '';
            },
            data(name) {
              if (selector && typeof selector === 'object') return selector[name];
              return undefined;
            },
            off() { return this; },
            on(evtName, fn) {
              if (String(evtName).startsWith('change')) {
                changeHandler = fn;
              }
              return this;
            }
          };
        };
        jqFn.fn = {
          DataTable: Object.assign(function () {}, {
            isDataTable() { return true; }
          })
        };
        jqFn.ajax = function (opts) {
          opts.success({
            results: [
              { rowid: 1, devMac: 'internet', devParentMAC: '', devName: 'Internet', devPresentLastScan: 1, devIsArchived: 0, devIsNetworkNodeDynamic: 1 },
              { rowid: 2, devMac: 'aa:bb:cc:dd:ee:01', devParentMAC: 'internet', devName: 'Switch-1', devParentPort: 1, devPresentLastScan: 0, devIsArchived: 0, devIsNetworkNodeDynamic: 1 },
              { rowid: 3, devMac: 'aa:bb:cc:dd:ee:02', devParentMAC: 'internet', devName: 'Old-AP', devParentPort: 2, devPresentLastScan: 0, devIsArchived: 1, devIsNetworkNodeDynamic: 0 }
            ]
          });
        };
        global.$ = jqFn;
        global.createArray = (v) => (v && v.includes('Port') ? ['Port'] : ['Name']);
        global.getSetting = (k) => (k === 'UI_TOPOLOGY_ORDER' ? '["Name"]' : '["Switch"]');
        global.getAuthContext = () => ({ token: 'test_token', apiBase: 'http://localhost', authHeader: {} });

        NetworkInit.initNetworkTopology();
        assert.equal(NaxMapHost.getState().liveDevices.length, 3);

        // Also test Port sorting in initNetworkTopology
        global.getSetting = (k) => (k === 'UI_TOPOLOGY_ORDER' ? '["Port"]' : '["Switch"]');
        NetworkInit.initNetworkTopology();

        // Also test empty results and 401 error branch in initNetworkTopology
        global.showModalOK = () => {};
        global.showMessage = () => {};
        global.getString = (k) => k;
        jqFn.ajax = function (opts) {
          opts.success({ results: [] });
          opts.error({ status: 401 }, 'error', 'Unauthorized');
        };
        NetworkInit.initNetworkTopology();

        NetworkEvents.bindNetworkFilterEvents();
        assert.equal(typeof changeHandler, 'function');

        offlineChecked = false;
        changeHandler.call({ name: 'showOffline' });
        assert.ok(applyFiltersArgs !== null);
        assert.equal(applyFiltersArgs.showOffline, false);
        assert.equal(applyFiltersArgs.showArchived, false);

        offlineChecked = true;
        changeHandler.call({ name: 'showOffline' });

        // Test handleNodeClick for network node and leaf node
        NetworkEvents.handleNodeClick({ devisnetworknodedynamic: 1, mac: 'aa:bb:cc:dd:ee:01' });
        assert.equal(clickedTab, true);
        assert.equal(NaxMapHost.getState().highlightedMac, 'aa:bb:cc:dd:ee:01');

        NetworkEvents.handleNodeClick({ devisnetworknodedynamic: 0, mac: 'aa:bb:cc:dd:ee:02', parentmac: 'aa:bb:cc:dd:ee:01' });
        assert.equal(NaxMapHost.getState().highlightedMac, 'aa:bb:cc:dd:ee:02');
        await new Promise((resolve) => setTimeout(resolve, 10));
      } finally {
        global.$ = prevJquery;
        global.NaxMapHost = prevHost;
        global.getSetting = prevGetSetting;
        global.getAuthContext = prevGetAuthContext;
      }
    });
  });

  // ---------------------------------------------------------------------------
  // 2. Negative / Security Tests: Hostile URL Params & Registration Guards
  // ---------------------------------------------------------------------------
  describe('Negative/Security: Hostile URL Parameters & XSS Prevention', () => {
    it('unknown ?renderer=evil or non-numeric ?synthetic=evil query parameters fall back safely to default "svg" and 0 without injection', () => {
      const p1 = NaxMapHost.parseUrlParams('?renderer=evil&synthetic=evil');
      assert.equal(p1.renderer, 'svg');
      assert.equal(p1.synthetic, 0);

      const p2 = NaxMapHost.parseUrlParams('?renderer=%3Cscript%3Ealert(1)%3C/script%3E&synthetic=100;alert(1)');
      assert.equal(p2.renderer, 'svg');
      assert.equal(p2.synthetic, 0);

      const p3 = NaxMapHost.parseUrlParams('?renderer=javascript:alert(1)&synthetic=-500');
      assert.equal(p3.renderer, 'svg');
      assert.equal(p3.synthetic, 0);

      // Initialize host with hostile query parameters
      const state = NaxMapHost.init({
        search: '?renderer=evil"><script>alert(1)</script>&synthetic=evil'
      });
      assert.equal(state.activeRenderer, 'svg');
      assert.equal(state.syntheticScale, 0);
      assert.equal(CacheModule.getCache(CacheModule.CACHE_KEYS.ACTIVE_MAP_RENDERER), 'svg');

      // Direct switchRenderer and setSyntheticScale with hostile inputs also fall back safely
      assert.equal(NaxMapHost.switchRenderer('evil_renderer'), 'svg');
      assert.equal(NaxMapHost.switchRenderer('<img src=x onerror=alert(1)>'), 'svg');
      assert.equal(NaxMapHost.registerRenderer('evil', {}), false);

      NaxMapHost.setSyntheticScale('evil');
      assert.equal(NaxMapHost.getState().syntheticScale, 0);
    });
  });

  // ---------------------------------------------------------------------------
  // 3. Edge / Boundary Tests: 200 Bottom Infrastructure Nodes Lazy Loading
  // ---------------------------------------------------------------------------
  describe('Edge/Boundary: Lazy Bottom Switch/AP Tab Loading at 200 Infrastructure Nodes', () => {
    it('with 200 bottom network infrastructure nodes (devIsNetworkNodeDynamic == 1), initial page load invokes loadConnectedDevices at most once (for the active tab) rather than 200 times', () => {
      const loadedMacs = [];
      const savedLeaves = [];
      let tabChangeCallback = null;
      const prevLoadConnectedDevices = global.loadConnectedDevices;
      const prevSaveData = global.saveData;
      const prevJquery = global.$;

      try {
        global.loadConnectedDevices = function (mac) {
          loadedMacs.push(mac);
        };
        global.saveData = function (fnName, leafMac, nodeMac) {
          savedLeaves.push({ fnName, leafMac, nodeMac });
        };

        const appendedPanes = [];
        global.$ = function (selector) {
          if (typeof selector === 'object' && selector !== null) {
            return {
              outerWidth() { return 80; },
              attr(name) {
                return selector[name] || '';
              },
              data(name) {
                return selector[name] || '';
              }
            };
          }
          return {
            length: 1,
            width() { return 500; },
            hasClass() { return false; },
            addClass() { return this; },
            removeClass() { return this; },
            find() {
              return {
                each(fn) {
                  fn.call({});
                }
              };
            },
            html() { return this; },
            empty() {
              appendedPanes.length = 0;
              return this;
            },
            append(content) {
              appendedPanes.push(content);
              return this;
            },
            first() { return this; },
            tab() { return this; },
            attr() { return ''; },
            data() { return 'fa:ce:00:00:00:01'; },
            on(evtName, fn) {
              if (String(evtName).includes('shown.bs.tab')) {
                tabChangeCallback = fn;
              }
              return this;
            }
          };
        };

        // Construct 200 network infrastructure nodes (devIsNetworkNodeDynamic == 1)
        const infraNodes = [];
        for (let i = 1; i <= 200; i++) {
          const b3 = ((i >>> 8) & 0xff).toString(16).padStart(2, '0');
          const b4 = (i & 0xff).toString(16).padStart(2, '0');
          infraNodes.push({
            devMac: `fa:ce:00:00:${b3}:${b4}`,
            devParentMAC: i === 1 ? '' : 'fa:ce:00:00:00:01',
            devName: `Infra-Switch-${i}`,
            devType: 'Switch',
            devPresentLastScan: 1,
            devIsNetworkNodeDynamic: 1,
            node_ports_count: 24
          });
        }

        // Render all 200 bottom tabs
        NetworkTabs.renderNetworkTabs(infraNodes);

        // Verify all 200 tab panes were created in DOM, but loadConnectedDevices ran ONLY ONCE!
        assert.equal(appendedPanes.length, 200);
        assert.equal(
          loadedMacs.length,
          1,
          `Expected loadConnectedDevices to be called at most once on startup, but was called ${loadedMacs.length} times`
        );
        assert.equal(loadedMacs[0], 'fa:ce:00:00:00:01');
        assert.equal(NetworkTabs.loadedNetworkTabs.size, 1);

        // Re-activating the already-loaded first tab does NOT re-fetch
        assert.equal(NetworkTabs.ensureNetworkTabLoaded('fa:ce:00:00:00:01'), false);
        assert.equal(loadedMacs.length, 1);

        // Clicking / showing the 50th tab lazy-loads ONLY that tab once
        if (tabChangeCallback) {
          tabChangeCallback({
            target: { 'data-mytabmac': 'fa:ce:00:00:00:32', id: 'fa_ce_00_00_00_32_id' },
            currentTarget: { 'data-mytabmac': 'fa:ce:00:00:00:32', id: 'fa_ce_00_00_00_32_id' }
          });
        } else {
          NetworkTabs.ensureNetworkTabLoaded('fa:ce:00:00:00:32');
        }
        assert.equal(loadedMacs.length, 2);
        assert.equal(loadedMacs[1], 'fa:ce:00:00:00:32');
        assert.equal(NetworkTabs.loadedNetworkTabs.size, 2);

        // Test updateLeaf assign/unassign and checkTabsOverflow
        NetworkTabs.updateLeaf('fa:ce:00:00:99:99', 'assign');
        NetworkTabs.updateLeaf('fa:ce:00:00:99:99', 'unassign');
        assert.equal(savedLeaves.length, 2);
        NetworkTabs.checkTabsOverflow();
      } finally {
        global.loadConnectedDevices = prevLoadConnectedDevices;
        global.saveData = prevSaveData;
        global.$ = prevJquery;
      }
    });
  });
});

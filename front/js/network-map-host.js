/* -----------------------------------------------------------------------------
 *  NetAlertX
 *  Open Source Network Guard / WIFI & LAN intrusion detector
 *
 *  network-map-host.js - 4-Plugin Network Map Host Shell & Controller
 *    - Plugin registry: registerRenderer(id, plugin), switchRenderer(id)
 *    - Reactive in-memory filtering: applyFilters() (zero page reloads)
 *    - Search, subtree focus & breadcrumbs: setSearchQuery(q), focusSubtree(mac)
 *    - Node selection highlighting: highlightNode(mac)
 *    - Instant client-side synthetic scale switching: setSyntheticScale(count)
 *    - URL query param & localStorage persistence (?renderer=...&synthetic=...)
 *-------------------------------------------------------------------------------
 *  support@netalertx.com                GNU GPLv3
 *----------------------------------------------------------------------------- */

(function (root, factory) {
  const host = factory(root);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = host;
  }
  const globalScope = (typeof window !== 'undefined') ? window : root;
  if (globalScope) {
    globalScope.NaxMapHost = host;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const globalScope = (typeof window !== 'undefined') ? window : (root || globalThis);

  // Resolve NetworkScaleEngine & Cache helpers in both Browser and Node.js test environments
  function getScaleEngine() {
    if (globalScope && globalScope.NetworkScaleEngine) {
      return globalScope.NetworkScaleEngine;
    }
    if (typeof require === 'function') {
      try {
        return require('./network-scale-engine.js');
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  function getCacheModule() {
    if (typeof require === 'function') {
      try {
        return require('./cache.js');
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  const cacheMod = getCacheModule();
  const resolvedCacheKeys = (globalScope && globalScope.CACHE_KEYS)
    ? globalScope.CACHE_KEYS
    : (cacheMod && cacheMod.CACHE_KEYS ? cacheMod.CACHE_KEYS : {});

  if (!resolvedCacheKeys.ACTIVE_MAP_RENDERER) {
    resolvedCacheKeys.ACTIVE_MAP_RENDERER = 'nax_active_map_renderer';
  }
  if (!resolvedCacheKeys.SHOW_OFFLINE) {
    resolvedCacheKeys.SHOW_OFFLINE = 'showOffline';
  }
  if (!resolvedCacheKeys.SHOW_ARCHIVED) {
    resolvedCacheKeys.SHOW_ARCHIVED = 'showArchived';
  }
  if (!resolvedCacheKeys.DEVICES_TOPOLOGY) {
    resolvedCacheKeys.DEVICES_TOPOLOGY = 'devicesListNew';
  }
  if (cacheMod && cacheMod.CACHE_KEYS && !cacheMod.CACHE_KEYS.ACTIVE_MAP_RENDERER) {
    cacheMod.CACHE_KEYS.ACTIVE_MAP_RENDERER = 'nax_active_map_renderer';
  }

  function readCache(key) {
    if (typeof globalScope.getCache === 'function') {
      return globalScope.getCache(key);
    }
    if (cacheMod && typeof cacheMod.getCache === 'function') {
      return cacheMod.getCache(key);
    }
    return '';
  }

  function writeCache(key, value) {
    if (typeof globalScope.setCache === 'function') {
      return globalScope.setCache(key, value);
    }
    if (cacheMod && typeof cacheMod.setCache === 'function') {
      return cacheMod.setCache(key, value);
    }
    return false;
  }

  // ---------------------------------------------------------------------------
  // Constants & Security Allowlists
  // ---------------------------------------------------------------------------
  const VALID_RENDERER_LIST = ['svg', 'mermaid', 'html', 'canvas'];
  const VALID_RENDERERS = new Set(VALID_RENDERER_LIST);
  const DEFAULT_RENDERER = 'svg';
  const VALID_SYNTHETIC_PRESETS = new Set([0, 1, 100, 1000, 30000]);
  const MAX_SYNTHETIC_SCALE = 100000;

  /**
   * Validate and normalize a renderer ID against the strict allowlist.
   * Falls back safely to "svg" on unknown or hostile values.
   *
   * @param {*} rawId
   * @returns {string}
   */
  function sanitizeRendererId(rawId) {
    if (typeof rawId !== 'string') {
      return DEFAULT_RENDERER;
    }
    const cleaned = rawId.trim().toLowerCase();
    return VALID_RENDERERS.has(cleaned) ? cleaned : DEFAULT_RENDERER;
  }

  /**
   * Validate and normalize a synthetic scale count.
   * Rejects negative numbers, floats, and injection strings, falling back to 0.
   *
   * @param {*} rawScale
   * @param {boolean} [strictPresetOnly=false]
   * @returns {number}
   */
  function sanitizeSyntheticScale(rawScale, strictPresetOnly = false) {
    if (rawScale === null || rawScale === undefined || rawScale === '') {
      return 0;
    }
    if (typeof rawScale === 'boolean' || typeof rawScale === 'object') {
      return 0;
    }
    const str = String(rawScale).trim();
    if (!/^\d+$/.test(str)) {
      return 0;
    }
    const num = Number(str);
    if (!Number.isSafeInteger(num) || num <= 0 || num > MAX_SYNTHETIC_SCALE) {
      return 0;
    }
    if (strictPresetOnly && !VALID_SYNTHETIC_PRESETS.has(num)) {
      return 0;
    }
    return num;
  }

  /**
   * Parse and sanitize URL query parameters (?renderer=svg|mermaid|html|canvas&synthetic=1|100|1000|30000).
   *
   * @param {string} [searchStr]
   * @returns {{renderer: string, synthetic: number, hasRendererParam: boolean, hasSyntheticParam: boolean}}
   */
  function parseUrlParams(searchStr) {
    let rawSearch = searchStr;
    if (rawSearch === undefined) {
      rawSearch = (globalScope && globalScope.location && typeof globalScope.location.search === 'string')
        ? globalScope.location.search
        : '';
    }

    let hasRendererParam = false;
    let hasSyntheticParam = false;
    let rawRenderer = null;
    let rawSynthetic = null;

    if (typeof rawSearch === 'string' && rawSearch.length > 0) {
      try {
        const params = new URLSearchParams(rawSearch.startsWith('?') ? rawSearch : `?${rawSearch}`);
        hasRendererParam = params.has('renderer');
        hasSyntheticParam = params.has('synthetic');
        rawRenderer = params.get('renderer');
        rawSynthetic = params.get('synthetic');
      } catch (e) {
        hasRendererParam = false;
        hasSyntheticParam = false;
      }
    }

    return {
      renderer: sanitizeRendererId(rawRenderer),
      synthetic: sanitizeSyntheticScale(rawSynthetic, false),
      hasRendererParam,
      hasSyntheticParam
    };
  }

  // ---------------------------------------------------------------------------
  // Internal State & Plugin Registry
  // ---------------------------------------------------------------------------
  const rendererRegistry = new Map();
  let mountedRendererId = null;
  let domBound = false;

  const state = {
    initialized: false,
    activeRenderer: DEFAULT_RENDERER,
    syntheticScale: 0,
    layoutMode: 'tree',
    searchQuery: '',
    searchMatches: [],
    searchMatchSet: new Set(),
    focusedSubtreeMac: 'internet',
    breadcrumbPath: [{ mac: 'internet', name: 'Internet' }],
    highlightedMac: null,
    filters: {
      showOffline: true,
      showArchived: false,
      autoCluster: true,
      order: 'Name',
      hiddenRelTypes: [],
      hiddenMacs: new Set()
    },
    liveDevices: [],
    rawDevices: [],
    fullHierarchy: null,
    activeSubtreeRoot: null,
    clusteredTree: null,
    layout: null,
    counts: {
      total: 0,
      online: 0,
      offline: 0,
      archived: 0,
      visible: 0
    }
  };

  // ---------------------------------------------------------------------------
  // Built-in Default Stage Renderers (Overridden when plugins call registerRenderer)
  // ---------------------------------------------------------------------------
  function createDefaultFallbackPlugin(rendererId) {
    return {
      id: rendererId,
      isFallback: true,
      render(currentState, container) {
        if (!container || typeof container.innerHTML === 'undefined') {
          return;
        }
        const engine = getScaleEngine();
        const escape = engine ? engine.escapeHtml : (s) => String(s || '');
        const layout = currentState.layout || { nodes: [], links: [] };

        if (rendererId === 'svg' && typeof globalScope.initTree === 'function' && typeof globalScope.Treeviz !== 'undefined' && layout.nodes.length <= 300) {
          globalScope.initTree(currentState.clusteredTree || currentState.fullHierarchy);
          return;
        }

        const stageClassMap = {
          svg: 'nax-svg-canvas',
          mermaid: 'nax-mermaid-stage',
          html: 'nax-html-stage',
          canvas: 'nax-canvas-stage'
        };
        const stageClass = stageClassMap[rendererId] || 'nax-svg-canvas';
        container.innerHTML = `<div class="${stageClass}" data-renderer-stage="${escape(rendererId)}" data-node-count="${layout.nodes.length}"></div>`;
      }
    };
  }

  function ensureDefaultRenderers() {
    for (let i = 0; i < VALID_RENDERER_LIST.length; i++) {
      const id = VALID_RENDERER_LIST[i];
      if (!rendererRegistry.has(id)) {
        rendererRegistry.set(id, createDefaultFallbackPlugin(id));
      }
    }
  }

  ensureDefaultRenderers();

  // ---------------------------------------------------------------------------
  // Hierarchy & Layout Pipeline Execution
  // ---------------------------------------------------------------------------
  function findNodeAndPathInTree(rootNode, targetMac) {
    if (!rootNode) {
      return { node: null, path: [] };
    }
    const normTarget = String(targetMac || 'internet').trim().toLowerCase();
    if (!normTarget || normTarget === 'internet' || (rootNode.devMac || '').toLowerCase() === normTarget) {
      return {
        node: rootNode,
        path: [{ mac: rootNode.devMac || 'internet', name: rootNode.devName || 'Internet' }]
      };
    }

    const stack = [{
      node: rootNode,
      path: [{ mac: rootNode.devMac || 'internet', name: rootNode.devName || 'Internet' }]
    }];

    while (stack.length > 0) {
      const curr = stack.pop();
      const kids = Array.isArray(curr.node.children) ? curr.node.children : [];
      for (let i = kids.length - 1; i >= 0; i--) {
        const child = kids[i];
        if (!child) continue;
        const childMac = (child.devMac || child.id || '').toLowerCase();
        const nextPath = curr.path.concat([{
          mac: childMac,
          name: child.devName || child.label || childMac
        }]);
        if (childMac === normTarget) {
          return { node: child, path: nextPath };
        }
        if (Array.isArray(child.children) && child.children.length > 0) {
          stack.push({ node: child, path: nextPath });
        }
      }
    }

    return {
      node: rootNode,
      path: [{ mac: rootNode.devMac || 'internet', name: rootNode.devName || 'Internet' }]
    };
  }

  function computeCounts(devices) {
    const list = Array.isArray(devices) ? devices : [];
    let offline = 0;
    let archived = 0;
    let online = 0;

    for (let i = 0; i < list.length; i++) {
      const d = list[i];
      if (!d) continue;
      const isArch = +d.devIsArchived === 1;
      const isPres = +d.devPresentLastScan === 1;
      if (isArch) {
        archived++;
      } else if (!isPres) {
        offline++;
      } else {
        online++;
      }
    }

    return {
      total: list.length,
      online,
      offline,
      archived
    };
  }

  function evaluateSearchMatches(query) {
    const q = typeof query === 'string' ? query.trim().toLowerCase() : '';
    state.searchQuery = typeof query === 'string' ? query.trim() : '';
    const matches = [];
    const matchSet = new Set();

    if (q !== '') {
      const sourceNodes = (state.layout && Array.isArray(state.layout.nodes) && state.layout.nodes.length > 0)
        ? state.layout.nodes.map((n) => n.data || n)
        : state.rawDevices;

      for (let i = 0; i < sourceNodes.length; i++) {
        const d = sourceNodes[i];
        if (!d) continue;
        const mac = String(d.devMac || d.id || '').toLowerCase();
        const name = String(d.devName || d.label || '').toLowerCase();
        const ip = String(d.devLastIP || '').toLowerCase();
        const vendor = String(d.devVendor || '').toLowerCase();
        const ssid = String(d.devSSID || '').toLowerCase();
        const vlan = String(d.devVlan || '').toLowerCase();
        const port = String(d.portLabel || d.devParentPort || '').toLowerCase();

        if (
          name.includes(q) ||
          mac.includes(q) ||
          ip.includes(q) ||
          vendor.includes(q) ||
          ssid.includes(q) ||
          vlan.includes(q) ||
          port === q
        ) {
          if (mac && !matchSet.has(mac)) {
            matchSet.add(mac);
            matches.push(mac);
          }
        }
      }
    }

    state.searchMatches = matches;
    state.searchMatchSet = matchSet;
    return matches;
  }

  function rebuildPipeline() {
    const engine = getScaleEngine();
    if (!engine) {
      return state;
    }

    const counts = computeCounts(state.rawDevices);
    const fullHierarchy = engine.buildHierarchy(state.rawDevices, {
      showOffline: state.filters.showOffline,
      showArchived: state.filters.showArchived,
      order: state.filters.order,
      hiddenRelTypes: state.filters.hiddenRelTypes,
      hiddenMacs: state.filters.hiddenMacs
    });

    const resolvedSubtree = findNodeAndPathInTree(fullHierarchy, state.focusedSubtreeMac);
    const activeSubtreeRoot = resolvedSubtree.node || fullHierarchy;
    state.focusedSubtreeMac = (activeSubtreeRoot && activeSubtreeRoot.devMac)
      ? activeSubtreeRoot.devMac.toLowerCase()
      : 'internet';
    state.breadcrumbPath = resolvedSubtree.path;

    const clusteredTree = state.filters.autoCluster
      ? engine.buildClusteredTree(activeSubtreeRoot, {
          clusterThreshold: 24,
          bucketSize: 25,
          pageSize: 25
        })
      : activeSubtreeRoot;

    const layout = state.layoutMode === 'radial'
      ? engine.computeRadialLayout(clusteredTree)
      : engine.computeTreeLayout(clusteredTree);

    state.fullHierarchy = fullHierarchy;
    state.activeSubtreeRoot = activeSubtreeRoot;
    state.clusteredTree = clusteredTree;
    state.layout = layout;
    state.counts = {
      ...counts,
      visible: fullHierarchy.totalNodes || layout.nodes.length
    };

    // Keep legacy globals synchronized for network-tree.js / network-tabs.js compatibility
    const filteredDevices = state.rawDevices.filter((d) => {
      if (!d || !d.devMac) return false;
      const mac = String(d.devMac).toLowerCase();
      if (mac === 'internet') return true;
      if (!state.filters.showArchived && +d.devIsArchived === 1) return false;
      if (!state.filters.showOffline && +d.devPresentLastScan === 0 && +d.devIsArchived === 0) return false;
      return true;
    });
    globalScope.deviceListGlobal = filteredDevices;
    globalScope.leafNodesCount = fullHierarchy.leafNodesCount || 0;
    globalScope.parentNodesCount = fullHierarchy.parentNodesCount || 0;
    globalScope.visibleNodesCount = fullHierarchy.visibleNodesCount || 0;

    if (state.searchQuery !== '') {
      evaluateSearchMatches(state.searchQuery);
    } else {
      state.searchMatches = [];
      state.searchMatchSet = new Set();
    }

    updateToolbarDom();
    return state;
  }

  // ---------------------------------------------------------------------------
  // DOM Synchronization Helpers
  // ---------------------------------------------------------------------------
  function getContainerElement() {
    if (globalScope && globalScope.document && typeof globalScope.document.getElementById === 'function') {
      return globalScope.document.getElementById('networkTree');
    }
    return null;
  }

  function updateToolbarDom() {
    const doc = globalScope && globalScope.document;
    if (!doc || typeof doc.getElementById !== 'function') {
      return;
    }

    const engine = getScaleEngine();
    const escapeHtml = engine ? engine.escapeHtml : (s) => String(s ?? '');

    // 1. Update renderer tabs active state
    const tabsRoot = doc.getElementById('networkRendererTabs');
    if (tabsRoot && typeof tabsRoot.querySelectorAll === 'function') {
      const items = tabsRoot.querySelectorAll('[data-renderer]');
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        const rId = el.getAttribute('data-renderer');
        const isActive = rId === state.activeRenderer;
        if (el.classList) {
          el.classList.toggle('active', isActive);
        }
        if (el.getAttribute('role') === 'tab') {
          el.setAttribute('aria-selected', isActive ? 'true' : 'false');
        }
      }
    }

    // 2. Update viewport active-renderer attribute
    const treeEl = doc.getElementById('networkTree');
    if (treeEl && typeof treeEl.setAttribute === 'function') {
      treeEl.setAttribute('data-active-renderer', state.activeRenderer);
    }

    // 3. Update offline / archived counts
    const offlineNumEl = doc.getElementById('showOfflineNumber');
    if (offlineNumEl) {
      offlineNumEl.textContent = state.counts.offline > 0 ? `(${state.counts.offline})` : '';
    }
    const archivedNumEl = doc.getElementById('showArchivedNumber');
    if (archivedNumEl) {
      archivedNumEl.textContent = state.counts.archived > 0 ? `(${state.counts.archived})` : '';
    }

    // 4. Update checkboxes & scale selector
    const offlineInput = doc.getElementById('showOffline') ||
      (doc.querySelector ? doc.querySelector('input[name="showOffline"]') : null);
    if (offlineInput) {
      offlineInput.checked = Boolean(state.filters.showOffline);
    }

    const archivedInput = doc.getElementById('showArchived') ||
      (doc.querySelector ? doc.querySelector('input[name="showArchived"]') : null);
    if (archivedInput) {
      archivedInput.checked = Boolean(state.filters.showArchived);
      archivedInput.disabled = !state.filters.showOffline;
    }

    const clusterInput = doc.getElementById('toggleAutoCluster');
    if (clusterInput) {
      clusterInput.checked = Boolean(state.filters.autoCluster);
    }

    const scaleSelect = doc.getElementById('naxSyntheticScaleSelect');
    if (scaleSelect) {
      scaleSelect.value = String(state.syntheticScale);
    }

    // 5. Update layout mode button
    const layoutBtn = doc.getElementById('naxBtnLayoutMode');
    if (layoutBtn) {
      layoutBtn.setAttribute('data-layout-mode', state.layoutMode);
      const labelSpan = layoutBtn.querySelector ? layoutBtn.querySelector('.nax-btn-text') : null;
      if (labelSpan) {
        labelSpan.textContent = state.layoutMode === 'radial' ? 'Radial' : 'Tree';
      }
    }

    // 6. Update search match badge
    const searchCountEl = doc.getElementById('naxMapSearchCount');
    if (searchCountEl) {
      searchCountEl.textContent = state.searchQuery !== ''
        ? `${state.searchMatches.length} match${state.searchMatches.length === 1 ? '' : 'es'}`
        : '';
    }

    // 7. Update breadcrumb bar
    const breadcrumbEl = doc.getElementById('naxMapBreadcrumb');
    if (breadcrumbEl) {
      let crumbHtml = '<span class="nax-breadcrumb-label"><i class="fa-solid fa-location-dot"></i> Focus:</span>';
      const path = state.breadcrumbPath || [{ mac: 'internet', name: 'Internet' }];
      for (let i = 0; i < path.length; i++) {
        const item = path[i];
        const isLast = i === path.length - 1;
        if (i > 0) {
          crumbHtml += '<span class="nax-breadcrumb-sep" aria-hidden="true">/</span>';
        }
        crumbHtml += `<button type="button" class="nax-breadcrumb-item${isLast ? ' active' : ''}" data-mac="${escapeHtml(item.mac)}">${escapeHtml(item.name)}</button>`;
      }
      breadcrumbEl.innerHTML = crumbHtml;
    }

    // 8. Update stats badge
    const statsEl = doc.getElementById('naxMapStatsBadge');
    if (statsEl) {
      const renderedCount = state.layout && Array.isArray(state.layout.nodes) ? state.layout.nodes.length : 0;
      const modeTag = state.syntheticScale > 0 ? `Synthetic (${state.syntheticScale.toLocaleString()})` : 'Live';
      statsEl.textContent = `${modeTag} | Total: ${state.counts.total.toLocaleString()} | Visible: ${state.counts.visible.toLocaleString()} | Rendered: ${renderedCount.toLocaleString()}`;
    }
  }

  function invokeActiveRenderer(methodName, args = [], fallbackRender = true) {
    const plugin = rendererRegistry.get(state.activeRenderer);
    if (!plugin) {
      return;
    }
    const container = getContainerElement();

    if (typeof plugin[methodName] === 'function') {
      plugin[methodName](...args, state, container, NaxMapHost);
      return;
    }
    if (fallbackRender && typeof plugin.render === 'function') {
      plugin.render(state, container, NaxMapHost);
    }
  }

  function mountAndRenderActivePlugin() {
    const nextId = state.activeRenderer;
    const container = getContainerElement();

    if (mountedRendererId && mountedRendererId !== nextId) {
      const prevPlugin = rendererRegistry.get(mountedRendererId);
      if (prevPlugin) {
        if (typeof prevPlugin.destroy === 'function') {
          prevPlugin.destroy(container, state, NaxMapHost);
        } else if (typeof prevPlugin.unmount === 'function') {
          prevPlugin.unmount(container, state, NaxMapHost);
        }
      }
    }

    mountedRendererId = nextId;
    const activePlugin = rendererRegistry.get(nextId);
    if (!activePlugin) {
      return;
    }

    if (typeof activePlugin.init === 'function' && !activePlugin._initialized) {
      activePlugin.init(container, state, NaxMapHost);
      activePlugin._initialized = true;
    } else if (typeof activePlugin.mount === 'function') {
      activePlugin.mount(container, state, NaxMapHost);
    }

    if (typeof activePlugin.render === 'function') {
      activePlugin.render(state, container, NaxMapHost);
    }
  }

  // ---------------------------------------------------------------------------
  // Public NaxMapHost API
  // ---------------------------------------------------------------------------

  /**
   * Register one of the 4 visualization plugins ("svg", "mermaid", "html", "canvas").
   *
   * @param {string} id
   * @param {Object} plugin
   * @returns {boolean}
   */
  function registerRenderer(id, plugin) {
    if (typeof id !== 'string' || !plugin || typeof plugin !== 'object') {
      return false;
    }
    const normId = id.trim().toLowerCase();
    if (!VALID_RENDERERS.has(normId)) {
      return false;
    }

    rendererRegistry.set(normId, plugin);

    // If this plugin is the currently selected renderer and host already has data, render it immediately
    if (state.initialized && state.activeRenderer === normId && state.layout) {
      mountAndRenderActivePlugin();
    }
    return true;
  }

  /**
   * Switch the active visualization engine tab without reloading the page.
   * Persists the selection in CACHE_KEYS.ACTIVE_MAP_RENDERER.
   *
   * @param {string} id
   * @returns {string} The validated active renderer ID
   */
  function switchRenderer(id) {
    const safeId = sanitizeRendererId(id);
    state.activeRenderer = safeId;
    writeCache(resolvedCacheKeys.ACTIVE_MAP_RENDERER, safeId);
    updateToolbarDom();

    const engine = getScaleEngine();
    if ((!state.layout && state.rawDevices.length > 0) || (engine && state.clusteredTree)) {
      if (engine && state.clusteredTree) {
        state.layout = state.layoutMode === 'radial'
          ? engine.computeRadialLayout(state.clusteredTree)
          : engine.computeTreeLayout(state.clusteredTree);
      } else {
        rebuildPipeline();
      }
    }
    mountAndRenderActivePlugin();
    return safeId;
  }

  /**
   * Re-filter the topology in-memory when #showOffline, #showArchived, or #toggleAutoCluster changes.
   * Eliminates page reloads (location.reload()).
   *
   * @param {Object} [filterOverrides={}]
   * @returns {Object} Updated state
   */
  function applyFilters(filterOverrides = {}) {
    const doc = globalScope && globalScope.document;

    if (typeof filterOverrides.showOffline === 'boolean') {
      state.filters.showOffline = filterOverrides.showOffline;
    } else if (doc && typeof doc.getElementById === 'function') {
      const el = doc.getElementById('showOffline') ||
        (doc.querySelector ? doc.querySelector('input[name="showOffline"]') : null);
      if (el && typeof el.checked === 'boolean') {
        state.filters.showOffline = el.checked;
      }
    }

    if (typeof filterOverrides.showArchived === 'boolean') {
      state.filters.showArchived = filterOverrides.showArchived;
    } else if (doc && typeof doc.getElementById === 'function') {
      const el = doc.getElementById('showArchived') ||
        (doc.querySelector ? doc.querySelector('input[name="showArchived"]') : null);
      if (el && typeof el.checked === 'boolean') {
        state.filters.showArchived = el.checked;
      }
    }

    if (typeof filterOverrides.autoCluster === 'boolean') {
      state.filters.autoCluster = filterOverrides.autoCluster;
    } else if (doc && typeof doc.getElementById === 'function') {
      const el = doc.getElementById('toggleAutoCluster');
      if (el && typeof el.checked === 'boolean') {
        state.filters.autoCluster = el.checked;
      }
    }

    if (typeof filterOverrides.order === 'string' && filterOverrides.order) {
      state.filters.order = filterOverrides.order;
    }

    // Archived devices cannot be shown when offline devices are hidden
    if (!state.filters.showOffline) {
      state.filters.showArchived = false;
    }

    writeCache(resolvedCacheKeys.SHOW_OFFLINE, state.filters.showOffline);
    writeCache(resolvedCacheKeys.SHOW_ARCHIVED, state.filters.showArchived);

    globalScope.showOffline = state.filters.showOffline;
    globalScope.showArchived = state.filters.showArchived;

    rebuildPipeline();
    invokeActiveRenderer('onFilterChange', [state], true);
    return state;
  }

  /**
   * Filter/highlight topology nodes matching search query q without reloading.
   *
   * @param {string} q
   * @returns {Array<string>} Array of matching MAC addresses
   */
  function setSearchQuery(q) {
    const matches = evaluateSearchMatches(q);
    updateToolbarDom();

    const plugin = rendererRegistry.get(state.activeRenderer);
    const container = getContainerElement();
    if (plugin) {
      if (typeof plugin.onSearch === 'function') {
        plugin.onSearch(state.searchQuery, matches, state, container, NaxMapHost);
      } else if (typeof plugin.setSearchQuery === 'function') {
        plugin.setSearchQuery(state.searchQuery, matches, state, container, NaxMapHost);
      } else if (typeof plugin.render === 'function') {
        plugin.render(state, container, NaxMapHost);
      }
    }

    if (matches.length > 0) {
      highlightNode(matches[0]);
    }
    return matches;
  }

  /**
   * Focus the visualization on a specific subtree rooted at `mac` and update the breadcrumb bar.
   *
   * @param {string} mac
   * @returns {Array<{mac: string, name: string}>} Breadcrumb path
   */
  function focusSubtree(mac) {
    const normMac = (typeof mac === 'string' && mac.trim() !== '')
      ? mac.trim().toLowerCase()
      : 'internet';
    state.focusedSubtreeMac = normMac;

    rebuildPipeline();

    const plugin = rendererRegistry.get(state.activeRenderer);
    const container = getContainerElement();
    if (plugin) {
      if (typeof plugin.onFocusSubtree === 'function') {
        plugin.onFocusSubtree(state.focusedSubtreeMac, state.activeSubtreeRoot, state, container, NaxMapHost);
      } else if (typeof plugin.focusSubtree === 'function') {
        plugin.focusSubtree(state.focusedSubtreeMac, state.activeSubtreeRoot, state, container, NaxMapHost);
      } else if (typeof plugin.render === 'function') {
        plugin.render(state, container, NaxMapHost);
      }
    }

    return state.breadcrumbPath;
  }

  /**
   * Highlight a specific node across the active renderer and DOM.
   *
   * @param {string|null} mac
   * @returns {string|null}
   */
  function highlightNode(mac) {
    const normMac = (typeof mac === 'string' && mac.trim() !== '')
      ? mac.trim().toLowerCase()
      : null;
    state.highlightedMac = normMac;

    const doc = globalScope && globalScope.document;
    if (doc && typeof doc.querySelectorAll === 'function') {
      const prevHighlighted = doc.querySelectorAll('#networkTree .highlightedNode, #networkTree .is-highlighted');
      for (let i = 0; i < prevHighlighted.length; i++) {
        if (prevHighlighted[i].classList) {
          prevHighlighted[i].classList.remove('highlightedNode', 'is-highlighted');
        }
      }
      if (normMac) {
        const candidates = doc.querySelectorAll('#networkTree [data-mac]');
        for (let i = 0; i < candidates.length; i++) {
          const elMac = (candidates[i].getAttribute('data-mac') || '').toLowerCase();
          if (elMac === normMac && candidates[i].classList) {
            candidates[i].classList.add('highlightedNode', 'is-highlighted');
          }
        }
      }
    }

    const layoutNode = (normMac && state.layout && state.layout.nodeMap)
      ? state.layout.nodeMap.get(normMac) || null
      : null;

    const plugin = rendererRegistry.get(state.activeRenderer);
    if (plugin) {
      if (typeof plugin.onHighlightNode === 'function') {
        plugin.onHighlightNode(normMac, layoutNode, state, NaxMapHost);
      } else if (typeof plugin.highlightNode === 'function') {
        plugin.highlightNode(normMac, layoutNode, state, NaxMapHost);
      }
    }

    return normMac;
  }

  /**
   * Switch between Live topology (0) and deterministic client-side synthetic scale (1..30,000).
   *
   * @param {number|string} count
   * @returns {Object} Updated state
   */
  function setSyntheticScale(count) {
    const safeCount = sanitizeSyntheticScale(count, false);
    state.syntheticScale = safeCount;
    state.focusedSubtreeMac = 'internet';

    const engine = getScaleEngine();
    if (engine && typeof engine.resetClusterState === 'function') {
      engine.resetClusterState();
    }

    if (safeCount > 0 && engine && typeof engine.generateSyntheticTopologyJS === 'function') {
      state.rawDevices = engine.generateSyntheticTopologyJS(safeCount, 42, false);
    } else {
      state.rawDevices = state.liveDevices.slice();
    }

    rebuildPipeline();
    mountAndRenderActivePlugin();

    // Update bottom tabs for network infrastructure nodes when in synthetic mode
    if (safeCount > 0 && typeof globalScope.renderNetworkTabs === 'function') {
      const infraNodes = state.rawDevices.filter((d) => +d.devIsNetworkNodeDynamic === 1 && +d.devIsArchived === 0);
      globalScope.renderNetworkTabs(infraNodes);
    }

    return state;
  }

  /**
   * Provide live or custom device list to NaxMapHost and execute the layout/render pipeline.
   *
   * @param {Array<Object>} devices
   * @param {boolean} [isLive=true]
   * @returns {Object}
   */
  function setDevices(devices, isLive = true) {
    const list = Array.isArray(devices) ? devices : [];
    if (isLive) {
      state.liveDevices = list.slice();
    }
    if (state.syntheticScale === 0 || !isLive) {
      state.rawDevices = list.slice();
    }
    rebuildPipeline();
    mountAndRenderActivePlugin();
    return state;
  }

  /**
   * Set or toggle the layout mode ("tree" or "radial").
   *
   * @param {string} [mode]
   * @returns {string}
   */
  function setLayoutMode(mode) {
    const nextMode = (mode === 'radial' || mode === 'tree')
      ? mode
      : (state.layoutMode === 'tree' ? 'radial' : 'tree');
    state.layoutMode = nextMode;
    rebuildPipeline();
    invokeActiveRenderer('setLayoutMode', [nextMode], true);
    return nextMode;
  }

  function zoomIn() {
    invokeActiveRenderer('zoomIn', [], false);
  }

  function zoomOut() {
    invokeActiveRenderer('zoomOut', [], false);
  }

  function fitView() {
    invokeActiveRenderer('fitView', [], false);
  }

  /**
   * Generate a safe Mermaid flowchart LR definition from the current clustered tree.
   *
   * @returns {string}
   */
  function generateMermaidDefinition() {
    const plugin = rendererRegistry.get('mermaid');
    if (plugin && typeof plugin.getMermaidSource === 'function') {
      const src = plugin.getMermaidSource(state);
      if (src) return src;
    }

    const rootNode = state.clusteredTree || state.fullHierarchy;
    if (!rootNode) {
      return 'flowchart LR\n  internet["Internet"]';
    }

    const lines = ['flowchart LR'];
    const idMap = new Map();
    let counter = 0;

    function safeMermaidId(mac) {
      if (!idMap.has(mac)) {
        counter++;
        idMap.set(mac, `N${counter}`);
      }
      return idMap.get(mac);
    }

    function safeMermaidLabel(str) {
      return String(str || '').replace(/["[\]{}()<>|#&;`]/g, ' ').replace(/\s+/g, ' ').trim();
    }

    const queue = [rootNode];
    while (queue.length > 0 && lines.length < 400) {
      const curr = queue.shift();
      const pId = safeMermaidId(curr.devMac || curr.id || 'internet');
      const pLabel = safeMermaidLabel(curr.devName || curr.label || 'Node');
      lines.push(`  ${pId}["${pLabel}"]`);

      const kids = (!curr.hiddenChildren && Array.isArray(curr.children)) ? curr.children : [];
      for (let i = 0; i < kids.length; i++) {
        const child = kids[i];
        const cId = safeMermaidId(child.devMac || child.id || `c_${i}`);
        const cLabel = safeMermaidLabel(child.devName || child.label || 'Device');
        const arrow = child.linkStyle === 'solid' ? '-->' : '-.->';
        lines.push(`  ${pId} ${arrow} ${cId}["${cLabel}"]`);
        if (Array.isArray(child.children) && child.children.length > 0) {
          queue.push(child);
        }
      }
    }

    return lines.join('\n');
  }

  function copyMermaid() {
    const mmd = generateMermaidDefinition();
    if (globalScope.navigator && globalScope.navigator.clipboard && typeof globalScope.navigator.clipboard.writeText === 'function') {
      globalScope.navigator.clipboard.writeText(mmd).catch(() => {});
    }
    if (typeof globalScope.showMessage === 'function') {
      globalScope.showMessage('Mermaid definition copied to clipboard', 1500);
    }
    return mmd;
  }

  /**
   * Expand/collapse a Super-Node cluster and re-render the active plugin.
   *
   * @param {string} clusterId
   * @param {boolean} [forceExpanded]
   */
  function toggleCluster(clusterId, forceExpanded) {
    const engine = getScaleEngine();
    if (!engine) return null;
    const res = engine.expandCluster(clusterId, forceExpanded);
    if (state.clusteredTree) {
      state.layout = state.layoutMode === 'radial'
        ? engine.computeRadialLayout(state.clusteredTree)
        : engine.computeTreeLayout(state.clusteredTree);
    }
    updateToolbarDom();
    invokeActiveRenderer('render', [state, getContainerElement(), NaxMapHost], true);
    return res;
  }

  /**
   * Change the active page of an expanded Super-Node cluster and re-render.
   *
   * @param {string} clusterId
   * @param {number} page
   */
  function changeClusterPage(clusterId, page) {
    const engine = getScaleEngine();
    if (!engine) return null;
    const res = engine.setClusterPage(clusterId, page);
    if (state.clusteredTree) {
      state.layout = state.layoutMode === 'radial'
        ? engine.computeRadialLayout(state.clusteredTree)
        : engine.computeTreeLayout(state.clusteredTree);
    }
    updateToolbarDom();
    invokeActiveRenderer('render', [state, getContainerElement(), NaxMapHost], true);
    return res;
  }

  /**
   * Bind DOM listeners on `.nax-netmap-toolbar` controls.
   */
  function bindToolbarEvents() {
    const doc = globalScope && globalScope.document;
    if (!doc || typeof doc.getElementById !== 'function' || domBound) {
      return;
    }

    const tabsEl = doc.getElementById('networkRendererTabs');
    if (tabsEl && typeof tabsEl.addEventListener === 'function') {
      tabsEl.addEventListener('click', function (e) {
        const target = e.target && typeof e.target.closest === 'function'
          ? e.target.closest('[data-renderer]')
          : e.target;
        if (target && target.getAttribute) {
          const rendererId = target.getAttribute('data-renderer');
          if (rendererId) {
            e.preventDefault();
            switchRenderer(rendererId);
          }
        }
      });
      domBound = true;
    }

    const searchInput = doc.getElementById('naxMapSearchInput');
    if (searchInput && typeof searchInput.addEventListener === 'function') {
      searchInput.addEventListener('input', function (e) {
        setSearchQuery(e.target ? e.target.value : '');
      });
    }

    const clusterInput = doc.getElementById('toggleAutoCluster');
    if (clusterInput && typeof clusterInput.addEventListener === 'function') {
      clusterInput.addEventListener('change', function (e) {
        applyFilters({ autoCluster: Boolean(e.target && e.target.checked) });
      });
    }

    const scaleSelect = doc.getElementById('naxSyntheticScaleSelect');
    if (scaleSelect && typeof scaleSelect.addEventListener === 'function') {
      scaleSelect.addEventListener('change', function (e) {
        setSyntheticScale(e.target ? e.target.value : 0);
      });
    }

    const breadcrumbEl = doc.getElementById('naxMapBreadcrumb');
    if (breadcrumbEl && typeof breadcrumbEl.addEventListener === 'function') {
      breadcrumbEl.addEventListener('click', function (e) {
        const btn = e.target && typeof e.target.closest === 'function'
          ? e.target.closest('[data-mac]')
          : e.target;
        if (btn && btn.getAttribute) {
          const mac = btn.getAttribute('data-mac');
          if (mac) {
            e.preventDefault();
            focusSubtree(mac);
          }
        }
      });
    }

    const layoutBtn = doc.getElementById('naxBtnLayoutMode');
    if (layoutBtn && typeof layoutBtn.addEventListener === 'function') {
      layoutBtn.addEventListener('click', function () {
        setLayoutMode();
      });
    }

    const zoomInBtn = doc.getElementById('naxBtnZoomIn');
    if (zoomInBtn && typeof zoomInBtn.addEventListener === 'function') {
      zoomInBtn.addEventListener('click', zoomIn);
    }

    const zoomOutBtn = doc.getElementById('naxBtnZoomOut');
    if (zoomOutBtn && typeof zoomOutBtn.addEventListener === 'function') {
      zoomOutBtn.addEventListener('click', zoomOut);
    }

    const fitBtn = doc.getElementById('naxBtnFitView');
    if (fitBtn && typeof fitBtn.addEventListener === 'function') {
      fitBtn.addEventListener('click', fitView);
    }

    const copyMmdBtn = doc.getElementById('naxBtnCopyMermaid');
    if (copyMmdBtn && typeof copyMmdBtn.addEventListener === 'function') {
      copyMmdBtn.addEventListener('click', copyMermaid);
    }

    // Bind unified mobile touch-pan (1-finger) and focal pinch-to-zoom (2-finger) on #networkTree
    const treeViewport = doc.getElementById('networkTree');
    if (treeViewport && typeof treeViewport.addEventListener === 'function' && !treeViewport._naxTouchBound) {
      treeViewport._naxTouchBound = true;
      let touchDragging = false;
      let touchMoved = false;
      let startX = 0;
      let startY = 0;
      let lastTouchX = 0;
      let lastTouchY = 0;
      let lastPinchDist = 0;
      let lastPinchMidX = 0;
      let lastPinchMidY = 0;

      function isInteractiveTouchTarget(el) {
        if (!el || typeof el.closest !== 'function') return false;
        return Boolean(
          el.closest('button, a, input, select, summary, .nax-mermaid-source-drawer, [data-action], [data-cluster-action], .nax-collapse-btn, .nax-card-collapse')
        );
      }

      function getActiveTouchStageEl(viewportEl) {
        if (!viewportEl || typeof viewportEl.querySelector !== 'function') return viewportEl;
        if (state.activeRenderer === 'mermaid') {
          return viewportEl.querySelector('.nax-mermaid-diagram-wrap') || viewportEl;
        }
        if (state.activeRenderer === 'html') {
          return viewportEl.querySelector('.nax-html-stage') || viewportEl;
        }
        if (state.activeRenderer === 'canvas') {
          return viewportEl.querySelector('.nax-canvas-main') || viewportEl.querySelector('canvas') || viewportEl;
        }
        return viewportEl.querySelector('.nax-svg-canvas') || viewportEl;
      }

      treeViewport.addEventListener('touchstart', function (e) {
        if (!e.touches || e.touches.length === 0) return;
        if (e.touches.length === 1) {
          if (isInteractiveTouchTarget(e.target)) {
            touchDragging = false;
            touchMoved = false;
            return;
          }
          const t = e.touches[0];
          startX = t.clientX;
          startY = t.clientY;
          lastTouchX = t.clientX;
          lastTouchY = t.clientY;
          touchDragging = true;
          touchMoved = false;
          lastPinchDist = 0;
        } else if (e.touches.length >= 2) {
          touchDragging = false;
          touchMoved = true;
          const t0 = e.touches[0];
          const t1 = e.touches[1];
          lastPinchDist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          lastPinchMidX = (t0.clientX + t1.clientX) * 0.5;
          lastPinchMidY = (t0.clientY + t1.clientY) * 0.5;
        }
      }, { passive: false });

      treeViewport.addEventListener('touchmove', function (e) {
        if (!e.touches || e.touches.length === 0) return;
        const plugin = rendererRegistry.get(state.activeRenderer);

        if (e.touches.length === 1 && touchDragging) {
          const t = e.touches[0];
          const totalDist = Math.hypot(t.clientX - startX, t.clientY - startY);
          if (!touchMoved && totalDist <= 5) {
            return;
          }
          touchMoved = true;
          if (typeof e.preventDefault === 'function') {
            e.preventDefault();
          }
          const stepDx = t.clientX - lastTouchX;
          const stepDy = t.clientY - lastTouchY;
          lastTouchX = t.clientX;
          lastTouchY = t.clientY;
          if (plugin && typeof plugin.panBy === 'function' && (stepDx !== 0 || stepDy !== 0)) {
            plugin.panBy(stepDx, stepDy);
          }
        } else if (e.touches.length >= 2) {
          if (typeof e.preventDefault === 'function') {
            e.preventDefault();
          }
          const t0 = e.touches[0];
          const t1 = e.touches[1];
          const dist = Math.hypot(t1.clientX - t0.clientX, t1.clientY - t0.clientY);
          const midX = (t0.clientX + t1.clientX) * 0.5;
          const midY = (t0.clientY + t1.clientY) * 0.5;

          const stageEl = getActiveTouchStageEl(treeViewport);
          const rect = (stageEl && typeof stageEl.getBoundingClientRect === 'function')
            ? stageEl.getBoundingClientRect()
            : { left: 0, top: 0 };
          const p0x = lastPinchMidX - rect.left;
          const p0y = lastPinchMidY - rect.top;
          const p1x = midX - rect.left;
          const p1y = midY - rect.top;

          if (plugin && typeof plugin.getCamera === 'function' && typeof plugin.setCamera === 'function' && lastPinchDist > 4 && dist > 4) {
            const cam = plugin.getCamera();
            const prevK = cam && cam.k > 0 ? cam.k : 1;
            const minScale = (cam && typeof cam.minScale === 'number') ? cam.minScale : 0.02;
            const maxScale = (cam && typeof cam.maxScale === 'number') ? cam.maxScale : 4.0;
            const scaleRatio = dist / lastPinchDist;
            const nextK = Math.max(minScale, Math.min(maxScale, prevK * scaleRatio));
            const worldX = (p0x - (cam.tx || 0)) / prevK;
            const worldY = (p0y - (cam.ty || 0)) / prevK;
            const nextTx = p1x - worldX * nextK;
            const nextTy = p1y - worldY * nextK;
            plugin.setCamera(nextTx, nextTy, nextK);
          } else if (plugin && typeof plugin.zoomAt === 'function' && lastPinchDist > 4 && dist > 4) {
            const cam = typeof plugin.getCamera === 'function' ? plugin.getCamera() : { k: 1 };
            plugin.zoomAt((cam.k || 1) * (dist / lastPinchDist), p1x, p1y);
          }

          lastPinchDist = dist;
          lastPinchMidX = midX;
          lastPinchMidY = midY;
        }
      }, { passive: false });

      treeViewport.addEventListener('touchend', function (e) {
        if (e.touches && e.touches.length === 1) {
          const t = e.touches[0];
          startX = t.clientX;
          startY = t.clientY;
          lastTouchX = t.clientX;
          lastTouchY = t.clientY;
          touchDragging = true;
          lastPinchDist = 0;
          return;
        }
        touchDragging = false;
        touchMoved = false;
        lastPinchDist = 0;
      }, { passive: true });
    }
  }

  /**
   * Initialize NaxMapHost from URL parameters, cached settings, and optional overrides.
   *
   * @param {Object} [options={}]
   * @returns {Object} Initialized host state
   */
  function init(options = {}) {
    const searchStr = options.search !== undefined
      ? options.search
      : ((globalScope && globalScope.location && typeof globalScope.location.search === 'string')
        ? globalScope.location.search
        : '');

    const parsedUrl = parseUrlParams(searchStr);

    // Resolve active renderer priority:
    // 1. Valid URL ?renderer=... parameter
    // 2. Cached CACHE_KEYS.ACTIVE_MAP_RENDERER
    // 3. UI_TOPOLOGY_RENDERER setting
    // 4. Default "svg"
    let resolvedRenderer = DEFAULT_RENDERER;
    const cachedRenderer = readCache(resolvedCacheKeys.ACTIVE_MAP_RENDERER);
    const settingRenderer = typeof globalScope.getSetting === 'function'
      ? globalScope.getSetting('UI_TOPOLOGY_RENDERER')
      : '';

    if (parsedUrl.hasRendererParam) {
      resolvedRenderer = parsedUrl.renderer;
    } else if (cachedRenderer && VALID_RENDERERS.has(String(cachedRenderer).trim().toLowerCase())) {
      resolvedRenderer = sanitizeRendererId(cachedRenderer);
    } else if (settingRenderer && VALID_RENDERERS.has(String(settingRenderer).trim().toLowerCase())) {
      resolvedRenderer = sanitizeRendererId(settingRenderer);
    }

    state.activeRenderer = resolvedRenderer;
    writeCache(resolvedCacheKeys.ACTIVE_MAP_RENDERER, resolvedRenderer);

    // Resolve filter state from cache
    const cachedOffline = readCache(resolvedCacheKeys.SHOW_OFFLINE);
    state.filters.showOffline = (cachedOffline === '' || cachedOffline === null)
      ? true
      : (cachedOffline === 'true');

    const cachedArchived = readCache(resolvedCacheKeys.SHOW_ARCHIVED);
    state.filters.showArchived = state.filters.showOffline && (cachedArchived === 'true');

    if (typeof globalScope.getSetting === 'function') {
      const rawOrder = globalScope.getSetting('UI_TOPOLOGY_ORDER');
      if (rawOrder && String(rawOrder).includes('Port')) {
        state.filters.order = 'Port';
      }
    }

    state.initialized = true;
    bindToolbarEvents();

    // Resolve synthetic scale from URL or options
    const targetSynthetic = options.synthetic !== undefined
      ? sanitizeSyntheticScale(options.synthetic, false)
      : (parsedUrl.hasSyntheticParam ? parsedUrl.synthetic : 0);

    if (Array.isArray(options.devices) && options.devices.length > 0) {
      state.liveDevices = options.devices.slice();
      state.rawDevices = options.devices.slice();
    }

    if (targetSynthetic > 0) {
      setSyntheticScale(targetSynthetic);
    } else {
      updateToolbarDom();
      if (state.rawDevices.length > 0) {
        rebuildPipeline();
        mountAndRenderActivePlugin();
      }
    }

    return state;
  }

  /**
   * Reset NaxMapHost state and registry for unit testing.
   */
  function reset() {
    rendererRegistry.clear();
    ensureDefaultRenderers();
    mountedRendererId = null;
    domBound = false;
    state.initialized = false;
    state.activeRenderer = DEFAULT_RENDERER;
    state.syntheticScale = 0;
    state.layoutMode = 'tree';
    state.searchQuery = '';
    state.searchMatches = [];
    state.searchMatchSet = new Set();
    state.focusedSubtreeMac = 'internet';
    state.breadcrumbPath = [{ mac: 'internet', name: 'Internet' }];
    state.highlightedMac = null;
    state.filters = {
      showOffline: true,
      showArchived: false,
      autoCluster: true,
      order: 'Name',
      hiddenRelTypes: [],
      hiddenMacs: new Set()
    };
    state.liveDevices = [];
    state.rawDevices = [];
    state.fullHierarchy = null;
    state.activeSubtreeRoot = null;
    state.clusteredTree = null;
    state.layout = null;
    state.counts = { total: 0, online: 0, offline: 0, archived: 0, visible: 0 };

    const engine = getScaleEngine();
    if (engine && typeof engine.resetClusterState === 'function') {
      engine.resetClusterState();
    }
  }

  const NaxMapHost = {
    VALID_RENDERERS: VALID_RENDERER_LIST,
    DEFAULT_RENDERER,
    CACHE_KEY_ACTIVE_RENDERER: resolvedCacheKeys.ACTIVE_MAP_RENDERER,
    sanitizeRendererId,
    sanitizeSyntheticScale,
    parseUrlParams,
    init,
    reset,
    registerRenderer,
    switchRenderer,
    applyFilters,
    setSearchQuery,
    focusSubtree,
    highlightNode,
    setSyntheticScale,
    setDevices,
    setLayoutMode,
    zoomIn,
    zoomOut,
    fitView,
    copyMermaid,
    generateMermaidDefinition,
    toggleCluster,
    setClusterPage: changeClusterPage,
    getState() {
      return state;
    },
    getActiveRenderer() {
      return state.activeRenderer;
    },
    getRenderer(id) {
      return rendererRegistry.get(sanitizeRendererId(id)) || null;
    },
    getRegisteredRenderers() {
      return Array.from(rendererRegistry.keys());
    }
  };

  return NaxMapHost;
});

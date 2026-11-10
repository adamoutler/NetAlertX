/* -----------------------------------------------------------------------------
 *  NetAlertX
 *  Open Source Network Guard / WIFI & LAN intrusion detector
 *
 *  network-map-mermaid.js - Plugin 2: Auto-Clustered Mermaid Flowchart Renderer
 *    - NETALERTXN-9 (Plugin 2A): Strict Mermaid Flowchart LR Compiler & Sanitizer
 *      * Synthetic alphanumeric node IDs: N_${idx} and C_${idx} (/^(N|C)_\d+$/)
 *      * sanitizeMermaidLabel(str): strips %% directives, control chars, HTML tags,
 *        neutralizes ["'\[\](){}<>|;`&#\\] and click/call tokens, truncates to 64 chars
 *      * Emits flowchart LR header, classDef status styles, port/VLAN/WiFi/virtual
 *        edges, and linkStyle relationship colors
 *      * Locks window.mermaid to securityLevel: 'strict', htmlLabels: false
 *      * Built-in zero-dependency Mermaid Flowchart SVG renderer for air-gapped installs
 *    - NETALERTXN-10 (Plugin 2B): 30k Scale Backbone + Super-Node Bucket Drill-Down
 *      * Enforces MAX_MERMAID_NODES = 120 and MAX_MERMAID_EDGES = 250
 *      * <= 120 visible nodes: renders complete subtree in flowchart LR
 *      * > 120 visible nodes (up to 30,000): renders backbone switches (N_<idx>),
 *        paginated leaf summary buckets (C_<idx>), and compact summary badges
 *        ("<count> connected devices") for unfocused switches
 *      * Delegated DOM click & mouseenter/mouseleave handlers on <g class="node" data-node-id="...">
 *-------------------------------------------------------------------------------
 *  support@netalertx.com                GNU GPLv3
 *----------------------------------------------------------------------------- */

(function (root, factory) {
  const mermaidPlugin = factory(root);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = mermaidPlugin;
  }
  const globalScope = (typeof window !== 'undefined') ? window : root;
  if (globalScope) {
    globalScope.NaxMermaidRenderer = mermaidPlugin;
    globalScope.sanitizeMermaidLabel = mermaidPlugin.sanitizeMermaidLabel;
    globalScope.generateMermaidDSL = mermaidPlugin.generateMermaidDSL;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const globalScope = (typeof window !== 'undefined') ? window : (root || globalThis);

  // ---------------------------------------------------------------------------
  // Constants & Strict Mermaid Lockdown Configuration
  // ---------------------------------------------------------------------------
  const MAX_MERMAID_NODES = 120;
  const MAX_MERMAID_EDGES = 250;
  const MAX_LABEL_LENGTH = 64;
  const DEFAULT_BUCKET_PAGE_SIZE = 25;
  const SYNTHETIC_ID_RE = /^(N|C)_\d+$/;

  const MERMAID_STRICT_CONFIG = Object.freeze({
    startOnLoad: false,
    securityLevel: 'strict',
    maxTextSize: 100000,
    maxEdges: 500,
    flowchart: Object.freeze({
      htmlLabels: false
    })
  });

  const CLASS_DEF_LINES = Object.freeze([
    '  classDef online fill:#e6f9f0,stroke:#00a65a,stroke-width:2px,color:#0c3b24;',
    '  classDef flapping fill:#fff8e6,stroke:#f39c12,stroke-width:2px,color:#663c00;',
    '  classDef sleeping fill:#e6f9fd,stroke:#00c0ef,stroke-width:2px,color:#004455;',
    '  classDef archived fill:#f1f5f9,stroke:#808080,stroke-width:1.5px,color:#475569,stroke-dasharray:3 3;',
    '  classDef down fill:#fdecea,stroke:#dd4b39,stroke-width:2.5px,color:#6e1409;',
    '  classDef offline fill:#f3f4f6,stroke:#808080,stroke-width:1.5px,color:#4b5563;',
    '  classDef highlighted fill:#e0f7fa,stroke:#00c0ef,stroke-width:3px,color:#00363a;'
  ]);

  const STATUS_STYLE_PALETTE = Object.freeze({
    online: { fill: '#e6f9f0', stroke: '#00a65a', strokeWidth: 2, textColor: '#0c3b24', dash: '' },
    flapping: { fill: '#fff8e6', stroke: '#f39c12', strokeWidth: 2, textColor: '#663c00', dash: '' },
    sleeping: { fill: '#e6f9fd', stroke: '#00c0ef', strokeWidth: 2, textColor: '#004455', dash: '' },
    archived: { fill: '#f1f5f9', stroke: '#808080', strokeWidth: 1.5, textColor: '#475569', dash: '3,3' },
    down: { fill: '#fdecea', stroke: '#dd4b39', strokeWidth: 2.5, textColor: '#6e1409', dash: '' },
    offline: { fill: '#f3f4f6', stroke: '#808080', strokeWidth: 1.5, textColor: '#4b5563', dash: '' },
    highlighted: { fill: '#e0f7fa', stroke: '#00c0ef', strokeWidth: 3, textColor: '#00363a', dash: '' }
  });

  const VALID_STATUS_CLASSES = new Set([
    'online', 'flapping', 'sleeping', 'archived', 'down', 'offline', 'highlighted'
  ]);

  // ---------------------------------------------------------------------------
  // Dependency Resolution Helpers (Browser & Node.js)
  // ---------------------------------------------------------------------------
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

  function getHostModule() {
    if (globalScope && globalScope.NaxMapHost) {
      return globalScope.NaxMapHost;
    }
    if (typeof require === 'function') {
      try {
        return require('./network-map-host.js');
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  function escapeHtml(str) {
    const engine = getScaleEngine();
    if (engine && typeof engine.escapeHtml === 'function') {
      return engine.escapeHtml(str);
    }
    if (str === null || str === undefined) {
      return '';
    }
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;')
      .replace(/`/g, '&#096;');
  }

  /**
   * Resolve relationship stroke color matching getRelationshipConf(devParentRelType).color.
   *
   * @param {string} relType
   * @returns {{color: string, cssClass: string}}
   */
  function resolveRelationshipColorConf(relType) {
    if (globalScope && typeof globalScope.getRelationshipConf === 'function') {
      try {
        const res = globalScope.getRelationshipConf(relType);
        if (res && typeof res.color === 'string' && /^#[0-9a-fA-F]{3,8}$/.test(res.color)) {
          return res;
        }
      } catch (e) { /* fallback below */ }
    }
    switch (String(relType || '').trim()) {
      case 'child':
        return { color: '#f39c12', cssClass: 'text-yellow' };
      case 'nic':
        return { color: '#dd4b39', cssClass: 'text-red' };
      case 'virtual':
        return { color: '#0060df', cssClass: 'text-blue' };
      case 'logical':
        return { color: '#00a65a', cssClass: 'text-green' };
      default:
        return { color: '#5B5B66', cssClass: 'text-light-grey' };
    }
  }

  /**
   * Resolve node status class name ('online', 'flapping', 'sleeping', 'archived', 'down', 'offline').
   *
   * @param {Object} node
   * @returns {string}
   */
  function resolveNodeStatusClass(node) {
    if (!node || typeof node !== 'object') {
      return 'offline';
    }
    if (typeof node.status === 'string') {
      const lower = node.status.trim().toLowerCase();
      if (VALID_STATUS_CLASSES.has(lower) && lower !== 'highlighted') {
        return lower;
      }
    }
    const present = +node.devPresentLastScan === 1 ? 1 : 0;
    const flapping = +node.devFlapping === 1 ? 1 : 0;
    const sleeping = +node.devIsSleeping === 1 ? 1 : 0;
    const archived = +node.devIsArchived === 1 ? 1 : 0;
    const alertDown = +node.devAlertDown === 1 ? 1 : 0;

    if (present === 1 && flapping === 0) return 'online';
    if (present === 1 && flapping === 1) return 'flapping';
    if (sleeping === 1) return 'sleeping';
    if (archived === 1) return 'archived';
    if (alertDown === 1) return 'down';
    return 'offline';
  }

  // ---------------------------------------------------------------------------
  // 1. Strict Mermaid Label Sanitizer (NETALERTXN-9)
  // ---------------------------------------------------------------------------
  /**
   * Sanitize an untrusted string for safe inclusion inside a Mermaid node or edge label.
   *   - Strips %%{init:...}%% directives and all %% sequences
   *   - Strips control characters ([\r\n\t\x00-\x1f\x7f])
   *   - Strips HTML/script tag blocks and angle brackets
   *   - Neutralizes ["'\[\](){}<>|;`&#\\] characters
   *   - Neutralizes Mermaid arrow tokens and interactive click/call directives
   *   - Collapses whitespace and truncates to 64 characters
   *
   * @param {*} str
   * @returns {string}
   */
  function sanitizeMermaidLabel(str) {
    if (str === null || str === undefined) {
      return '';
    }
    let s = typeof str === 'string' ? str : String(str);
    if (s === '') {
      return '';
    }

    // 1. Strip %%{...}%% directive blocks and any %% sequences iteratively
    s = s.replace(/%%\{[\s\S]*?\}%%/g, ' ');
    while (s.includes('%%')) {
      s = s.replace(/%{2,}/g, ' ');
    }

    // 2. Strip control characters [\r\n\t\x00-\x1f\x7f]
    s = s.replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ');

    // 3. Strip HTML/SVG script blocks, inline on*= handlers, and tags so <script> never survives
    s = s.replace(/\bon[a-z]+\s*=/gi, ' ');
    s = s.replace(/<\s*script\b[^>]*>[\s\S]*?<\s*\/\s*script\s*>/gi, ' ');
    s = s.replace(/<\/?[a-zA-Z][^>]*>/g, ' ');

    // 4. Neutralize Mermaid syntax-breaking and HTML-special characters: ["'\[\](){}<>|;`&#\\]
    s = s.replace(/["'[\](){}<>|;`&#\\]/g, ' ');

    // 5. Neutralize Mermaid edge operators and directive keywords (click, call, callback, init)
    s = s.replace(/--+>|-+\.->|-+\.-|==+>/g, ' ');
    s = s.replace(/\b(click|call|callback|href|javascript|vbscript|securitylevel)\b/gi, ' ');

    // 6. Final check to ensure no %% sequence was formed after character removal
    while (s.includes('%%')) {
      s = s.replace(/%{2,}/g, ' ');
    }

    // 7. Collapse whitespace and truncate to MAX_LABEL_LENGTH (64)
    s = s.replace(/\s+/g, ' ').trim();
    if (s.length > MAX_LABEL_LENGTH) {
      s = s.slice(0, MAX_LABEL_LENGTH).trim();
    }

    return s;
  }

  /**
   * Normalize a clean non-placeholder string field.
   *
   * @param {*} val
   * @returns {string}
   */
  function cleanField(val) {
    if (val === null || val === undefined || val === '') {
      return '';
    }
    const s = String(val).trim();
    if (
      s === '' ||
      s === '0' ||
      s === 'None' ||
      s === 'none' ||
      s === 'null' ||
      s === 'NULL' ||
      s === 'undefined'
    ) {
      return '';
    }
    return s;
  }

  /**
   * Format the edge operator and edge label between parentId and childId according to
   * connection medium rules:
   *   - Ethernet (devIsEthernet): N_p -->|"P4 · VLAN 10"| N_c
   *   - WiFi (devSSID !== ""):    N_p -.->|"WiFi: office_wifi"| N_c
   *   - Virtual (devParentRelType === "virtual"): N_p -.-|"virtual"| N_c
   *
   * @param {string} parentId
   * @param {string} childId
   * @param {Object} childNode
   * @returns {{dslLine: string, operator: string, label: string, color: string, style: string}}
   */
  function formatMermaidEdge(parentId, childId, childNode) {
    const relType = String(childNode.devParentRelType || '').trim().toLowerCase();
    const relConf = resolveRelationshipColorConf(relType);
    const rawSsid = cleanField(childNode.devSSID);
    const rawPort = cleanField(childNode.portLabel !== undefined && !childNode.isCluster ? childNode.portLabel : childNode.devParentPort);
    const rawParentPortStr = childNode.devParentPort !== undefined && childNode.devParentPort !== null ? String(childNode.devParentPort).trim() : '';
    const rawParentPortLower = rawParentPortStr.toLowerCase();
    const hasNumericZeroOrPositivePort = rawParentPortStr !== '' &&
      rawParentPortLower !== 'none' &&
      rawParentPortLower !== 'null' &&
      rawParentPortLower !== 'undefined' &&
      !Number.isNaN(Number(rawParentPortStr)) &&
      Number(rawParentPortStr) >= 0;
    const rawVlan = cleanField(childNode.devVlan);
    const hasNumericPort = (rawPort !== '' && !Number.isNaN(Number(rawPort)) && Number(rawPort) > 0) || hasNumericZeroOrPositivePort;
    const isEthernet = Boolean(childNode.devIsEthernet) || (rawSsid === '' && hasNumericPort);

    let operator = '-->';
    let edgeLabel = '';
    let style = 'solid';

    if (relType === 'virtual') {
      operator = '-.-';
      edgeLabel = 'virtual';
      style = 'dotted';
    } else if (rawSsid !== '') {
      operator = '-.->';
      const safeSsid = sanitizeMermaidLabel(rawSsid);
      edgeLabel = safeSsid !== ''
        ? (safeSsid.toLowerCase().startsWith('wifi:') ? safeSsid : `WiFi: ${safeSsid}`)
        : 'WiFi';
      style = 'dashed';
    } else if (isEthernet) {
      operator = '-->';
      style = 'solid';
      const safePort = rawPort !== '' ? sanitizeMermaidLabel(rawPort) : '';
      const safeVlan = rawVlan !== '' ? sanitizeMermaidLabel(rawVlan) : '';
      const portPart = safePort !== ''
        ? (/^p(ort)?\s*\d+/i.test(safePort) ? safePort : `P${safePort}`)
        : '';
      const vlanPart = safeVlan !== ''
        ? (/^vlan\b/i.test(safeVlan) ? safeVlan : `VLAN ${safeVlan}`)
        : '';

      if (portPart !== '' && vlanPart !== '') {
        edgeLabel = `${portPart} · ${vlanPart}`;
      } else if (portPart !== '') {
        edgeLabel = portPart;
      } else if (vlanPart !== '') {
        edgeLabel = vlanPart;
      }
    } else {
      operator = childNode.linkStyle === 'solid' ? '-->' : '-.->';
      style = operator === '-->' ? 'solid' : 'dashed';
      if (rawVlan !== '') {
        const safeVlan = sanitizeMermaidLabel(rawVlan);
        if (safeVlan !== '') {
          edgeLabel = /^vlan\b/i.test(safeVlan) ? safeVlan : `VLAN ${safeVlan}`;
        }
      }
    }

    const finalLabel = sanitizeMermaidLabel(edgeLabel);
    const dslLine = finalLabel !== ''
      ? `  ${parentId} ${operator}|"${finalLabel}"| ${childId}`
      : `  ${parentId} ${operator} ${childId}`;

    return {
      dslLine,
      operator,
      label: finalLabel,
      color: relConf.color,
      style
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Scale-Aware Backbone + Super-Node Bucket Summarizer (NETALERTXN-10)
  // ---------------------------------------------------------------------------
  /**
   * Count total nodes and leaf endpoints under a hierarchy node quickly.
   * Uses precomputed metadata when available to guarantee O(1) / O(backbone) speed.
   *
   * @param {Object} rootNode
   * @returns {number}
   */
  function countSubtreeNodesFast(rootNode) {
    if (!rootNode) return 0;
    if (typeof rootNode.totalNodes === 'number' && rootNode.totalNodes > 0) {
      return rootNode.totalNodes;
    }

    let count = 0;
    const stack = [rootNode];
    while (stack.length > 0) {
      const curr = stack.pop();
      if (!curr) continue;
      if (curr.isCluster && curr.counts && typeof curr.counts.total === 'number') {
        count += curr.counts.total;
        continue;
      }
      count++;
      const kids = (!curr.hiddenChildren && Array.isArray(curr.children)) ? curr.children : [];
      for (let i = 0; i < kids.length; i++) {
        stack.push(kids[i]);
      }
    }
    return count;
  }

  /**
   * Compute the number of connected leaf devices on a switch node without walking all 30k leaves.
   *
   * @param {Object} switchNode
   * @returns {number}
   */
  function countSwitchConnectedLeaves(switchNode) {
    if (!switchNode || !Array.isArray(switchNode.children) || switchNode.children.length === 0) {
      return 0;
    }
    let total = 0;
    const kids = switchNode.children;
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i];
      if (!child) continue;
      if (child.isCluster) {
        total += (child.counts && typeof child.counts.total === 'number')
          ? child.counts.total
          : (Array.isArray(child.members) ? child.members.length : 1);
      } else if (+child.devIsNetworkNodeDynamic === 1 || (Array.isArray(child.children) && child.children.length > 0)) {
        // Hardware child switch: count its direct leaves too
        const subKids = Array.isArray(child.children) ? child.children : [];
        for (let j = 0; j < subKids.length; j++) {
          const sk = subKids[j];
          if (!sk) continue;
          if (sk.isCluster) {
            total += (sk.counts && typeof sk.counts.total === 'number')
              ? sk.counts.total
              : (Array.isArray(sk.members) ? sk.members.length : 1);
          } else if (+sk.devIsNetworkNodeDynamic !== 1 && (!Array.isArray(sk.children) || sk.children.length === 0)) {
            total++;
          }
        }
      } else {
        total++;
      }
    }
    return total;
  }

  /**
   * Build summary buckets for a switch's leaf children if not already clustered.
   *
   * @param {Object} parentNode
   * @param {Array<Object>} leafChildren
   * @param {number} pageSize
   * @param {Map<string, {page: number, expanded: boolean}>} bucketStateMap
   * @returns {Array<Object>}
   */
  function buildLeafSummaryBuckets(parentNode, leafChildren, pageSize, bucketStateMap) {
    if (!Array.isArray(leafChildren) || leafChildren.length === 0) {
      return [];
    }

    // If leafChildren already contain cluster nodes from NetworkScaleEngine.buildClusteredTree, normalize them
    const existingClusters = [];
    const rawLeaves = [];
    for (let i = 0; i < leafChildren.length; i++) {
      const item = leafChildren[i];
      if (!item) continue;
      if (item.isCluster) {
        existingClusters.push(item);
      } else {
        rawLeaves.push(item);
      }
    }

    if (existingClusters.length > 0 && rawLeaves.length === 0) {
      return existingClusters.map((c) => {
        const members = Array.isArray(c.members) ? c.members : (Array.isArray(c.children) ? c.children : []);
        const pSize = c.pageSize || pageSize || DEFAULT_BUCKET_PAGE_SIZE;
        const totalPages = Math.max(1, Math.ceil(members.length / pSize));
        const saved = bucketStateMap ? bucketStateMap.get(c.clusterId) : null;
        const currentPage = saved && typeof saved.page === 'number'
          ? Math.max(0, Math.min(totalPages - 1, saved.page))
          : Math.max(0, Math.min(totalPages - 1, c.currentPage || 0));
        return {
          ...c,
          isCluster: true,
          members,
          pageSize: pSize,
          currentPage,
          totalPages
        };
      });
    }

    const bucketsMap = new Map();
    const pMac = (parentNode.devMac || parentNode.id || 'switch').toLowerCase();

    for (let i = 0; i < rawLeaves.length; i++) {
      const leaf = rawLeaves[i];
      const ssid = cleanField(leaf.devSSID);
      const vlan = cleanField(leaf.devVlan);
      const portStr = cleanField(leaf.portLabel || leaf.devParentPort);
      const portNum = portStr !== '' ? Number(portStr) : NaN;
      const hasPort = !Number.isNaN(portNum) && portNum > 0;

      let bucketKey;
      let label;
      let isEth = false;
      if (ssid !== '') {
        bucketKey = vlan !== '' ? `w:${ssid}:${vlan}` : `w:${ssid}`;
        label = vlan !== '' ? `WiFi: ${ssid} (VLAN ${vlan})` : `WiFi: ${ssid}`;
      } else if (hasPort) {
        const bIdx = ((portNum - 1) / pageSize) | 0;
        const startNum = bIdx * pageSize + 1;
        const endNum = (bIdx + 1) * pageSize;
        bucketKey = vlan !== '' ? `p:${startNum}:${vlan}` : `p:${startNum}`;
        label = vlan !== '' ? `Ports ${startNum}-${endNum} (VLAN ${vlan})` : `Ports ${startNum}-${endNum}`;
        isEth = true;
      } else if (vlan !== '') {
        bucketKey = `v:${vlan}`;
        label = `VLAN ${vlan}`;
      } else {
        const bIdx = (i / pageSize) | 0;
        const startNum = bIdx * pageSize + 1;
        const endNum = (bIdx + 1) * pageSize;
        bucketKey = `g:${startNum}`;
        label = `Endpoints ${startNum}-${endNum}`;
      }

      let bucket = bucketsMap.get(bucketKey);
      if (!bucket) {
        bucket = {
          bucketKey,
          label,
          ssid,
          vlan,
          isEth,
          members: [],
          online: 0,
          down: 0,
          flapping: 0
        };
        bucketsMap.set(bucketKey, bucket);
      }
      bucket.members.push(leaf);
      const st = resolveNodeStatusClass(leaf);
      if (st === 'online') bucket.online++;
      else if (st === 'down') bucket.down++;
      else if (st === 'flapping') bucket.flapping++;
    }

    const result = [];
    for (const [, b] of bucketsMap) {
      const clusterId = `${pMac}__cluster__${b.bucketKey}`;
      const totalPages = Math.max(1, Math.ceil(b.members.length / pageSize));
      const saved = bucketStateMap ? bucketStateMap.get(clusterId) : null;
      const currentPage = saved && typeof saved.page === 'number'
        ? Math.max(0, Math.min(totalPages - 1, saved.page))
        : 0;
      const status = b.down > 0 ? 'down' : (b.flapping > 0 ? 'flapping' : (b.online > 0 ? 'online' : 'offline'));

      result.push({
        isCluster: true,
        clusterId,
        id: clusterId,
        devMac: clusterId,
        devParentMAC: pMac,
        devName: `${b.label} (${b.members.length} connected devices)`,
        label: b.label,
        devType: 'Cluster',
        devVendor: 'NetAlertX Super-Node',
        devSSID: b.ssid,
        devVlan: b.vlan,
        devIsEthernet: b.isEth,
        devParentPort: b.isEth ? '1' : '',
        portLabel: String(b.members.length),
        devParentRelType: 'child',
        devPresentLastScan: b.online > 0 ? 1 : 0,
        devAlertDown: b.down > 0 ? 1 : 0,
        devFlapping: b.flapping > 0 ? 1 : 0,
        status,
        members: b.members,
        counts: { total: b.members.length, online: b.online, down: b.down, flapping: b.flapping },
        pageSize,
        currentPage,
        totalPages
      });
    }

    return existingClusters.concat(result);
  }

  /**
   * Resolve input (state, hierarchy node, or raw devices array) into a hierarchy root and metadata.
   *
   * @param {Object|Array} input
   * @param {Object} [options={}]
   * @returns {{unclusteredRoot: Object, clusteredRoot: Object|null, totalVisibleNodes: number, focusedMac: string, highlightedMac: string|null, searchMatchSet: Set<string>}}
   */
  function resolveTopologyInput(input, options = {}) {
    const engine = getScaleEngine();

    if (Array.isArray(input)) {
      const built = engine
        ? engine.buildHierarchy(input, options)
        : { devMac: 'internet', devName: 'Internet', devPresentLastScan: 1, devIsNetworkNodeDynamic: 1, children: [] };
      const totalVisible = countSubtreeNodesFast(built);
      return {
        unclusteredRoot: built,
        clusteredRoot: null,
        totalVisibleNodes: totalVisible,
        focusedMac: (built.devMac || 'internet').toLowerCase(),
        highlightedMac: options.highlightedMac ? String(options.highlightedMac).toLowerCase() : null,
        searchMatchSet: options.searchMatchSet instanceof Set ? options.searchMatchSet : new Set()
      };
    }

    if (input && typeof input === 'object' && (input.fullHierarchy || input.activeSubtreeRoot || input.clusteredTree || input.rawDevices)) {
      let fullHierarchy = input.fullHierarchy;
      if (!fullHierarchy && Array.isArray(input.rawDevices) && engine) {
        fullHierarchy = engine.buildHierarchy(input.rawDevices, input.filters || {});
      }
      const unclusteredRoot = input.activeSubtreeRoot || fullHierarchy || input.clusteredTree || {
        devMac: 'internet',
        devName: 'Internet',
        devPresentLastScan: 1,
        devIsNetworkNodeDynamic: 1,
        children: []
      };
      const clusteredRoot = input.clusteredTree || null;
      const totalVisible = countSubtreeNodesFast(unclusteredRoot);
      return {
        unclusteredRoot,
        clusteredRoot,
        totalVisibleNodes: totalVisible,
        focusedMac: String(input.focusedSubtreeMac || unclusteredRoot.devMac || 'internet').toLowerCase(),
        highlightedMac: input.highlightedMac ? String(input.highlightedMac).toLowerCase() : null,
        searchMatchSet: input.searchMatchSet instanceof Set ? input.searchMatchSet : new Set()
      };
    }

    if (input && typeof input === 'object' && (input.devMac !== undefined || input.id !== undefined || Array.isArray(input.children))) {
      const totalVisible = countSubtreeNodesFast(input);
      return {
        unclusteredRoot: input,
        clusteredRoot: null,
        totalVisibleNodes: totalVisible,
        focusedMac: String(input.devMac || input.id || 'internet').toLowerCase(),
        highlightedMac: options.highlightedMac ? String(options.highlightedMac).toLowerCase() : null,
        searchMatchSet: options.searchMatchSet instanceof Set ? options.searchMatchSet : new Set()
      };
    }

    const fallbackRoot = {
      devMac: 'internet',
      devName: 'Internet',
      devType: 'Internet',
      devPresentLastScan: 1,
      devIsNetworkNodeDynamic: 1,
      status: 'online',
      children: []
    };
    return {
      unclusteredRoot: fallbackRoot,
      clusteredRoot: null,
      totalVisibleNodes: 1,
      focusedMac: 'internet',
      highlightedMac: null,
      searchMatchSet: new Set()
    };
  }

  // ---------------------------------------------------------------------------
  // 3. Mermaid Flowchart LR Compiler (NETALERTXN-9 & NETALERTXN-10)
  // ---------------------------------------------------------------------------
  /**
   * Compile a topology into a strict Mermaid `flowchart LR` model and DSL string.
   * Enforces MAX_MERMAID_NODES = 120 and MAX_MERMAID_EDGES = 250.
   *
   * @param {Object|Array} input
   * @param {Object} [options={}]
   * @returns {Object} Compiled Mermaid model { dsl, nodes, edges, nodeIdToDeviceMap, macToNodeIdMap, isSummarized, totalVisibleNodes, activeBucket, pagination }
   */
  function compileMermaidTopology(input, options = {}) {
    const maxNodes = typeof options.maxNodes === 'number' && options.maxNodes > 0
      ? Math.min(MAX_MERMAID_NODES, options.maxNodes)
      : MAX_MERMAID_NODES;
    const maxEdges = typeof options.maxEdges === 'number' && options.maxEdges > 0
      ? Math.min(MAX_MERMAID_EDGES, options.maxEdges)
      : MAX_MERMAID_EDGES;
    const pageSize = typeof options.pageSize === 'number' && options.pageSize > 0
      ? options.pageSize
      : DEFAULT_BUCKET_PAGE_SIZE;
    const bucketStateMap = options.bucketStateMap || internalState.bucketStateMap;
    const activeClusterIdOption = options.activeClusterId !== undefined
      ? options.activeClusterId
      : internalState.activeClusterId;

    const resolved = resolveTopologyInput(input, options);
    const {
      unclusteredRoot,
      clusteredRoot,
      totalVisibleNodes,
      focusedMac,
      highlightedMac,
      searchMatchSet
    } = resolved;

    const nodes = [];
    const edges = [];
    const nodeIdToDeviceMap = new Map();
    const macToNodeIdMap = new Map();

    let nCounter = 0;
    let cCounter = 0;

    function allocateSyntheticId(isCluster) {
      if (isCluster) {
        const id = `C_${cCounter++}`;
        return id;
      }
      const id = `N_${nCounter++}`;
      return id;
    }

    function registerCompiledNode(rawNode, labelOverride, depthRank) {
      if (nodes.length >= maxNodes) {
        return null;
      }
      const rawKey = String(rawNode.clusterId || rawNode.devMac || rawNode.id || `anon_${nodes.length}`).toLowerCase();
      if (macToNodeIdMap.has(rawKey)) {
        return macToNodeIdMap.get(rawKey);
      }

      const isCluster = Boolean(rawNode.isCluster);
      const syntheticId = allocateSyntheticId(isCluster);
      const statusClass = resolveNodeStatusClass(rawNode);
      const isHighlighted = (highlightedMac && rawKey === highlightedMac) || searchMatchSet.has(rawKey);

      const baseName = labelOverride !== undefined && labelOverride !== null
        ? labelOverride
        : (rawNode.devName || rawNode.label || rawNode.devMac || 'Device');
      const safeLabel = sanitizeMermaidLabel(baseName) || (isCluster ? 'Summary Bucket' : 'Device');

      const compiledNode = {
        syntheticId,
        isCluster,
        clusterId: rawNode.clusterId || null,
        devMac: rawNode.devMac || rawKey,
        devParentMAC: rawNode.devParentMAC || '',
        devName: rawNode.devName || safeLabel,
        label: safeLabel,
        statusClass,
        isHighlighted,
        depth: depthRank || 0,
        devType: rawNode.devType || (isCluster ? 'Cluster' : ''),
        devVendor: rawNode.devVendor || '',
        devLastIP: rawNode.devLastIP || '',
        devParentPort: rawNode.devParentPort ?? '',
        portLabel: rawNode.portLabel ?? '',
        devSSID: rawNode.devSSID || '',
        devVlan: rawNode.devVlan || '',
        devSite: rawNode.devSite || '',
        devParentRelType: rawNode.devParentRelType || 'child',
        devIsEthernet: Boolean(rawNode.devIsEthernet),
        devIsNetworkNodeDynamic: +rawNode.devIsNetworkNodeDynamic === 1 ? 1 : 0,
        devPresentLastScan: rawNode.devPresentLastScan ?? 1,
        devAlertDown: rawNode.devAlertDown ?? 0,
        devFlapping: rawNode.devFlapping ?? 0,
        devIsSleeping: rawNode.devIsSleeping ?? 0,
        devIsArchived: rawNode.devIsArchived ?? 0,
        status: statusClass,
        raw: rawNode
      };

      nodes.push(compiledNode);
      nodeIdToDeviceMap.set(syntheticId, rawNode);
      macToNodeIdMap.set(rawKey, syntheticId);
      return syntheticId;
    }

    function addCompiledEdge(parentSyntheticId, childSyntheticId, childNode) {
      if (!parentSyntheticId || !childSyntheticId || edges.length >= maxEdges) {
        return null;
      }
      const edgeIdx = edges.length;
      const formatted = formatMermaidEdge(parentSyntheticId, childSyntheticId, childNode);
      const edgeObj = {
        index: edgeIdx,
        sourceId: parentSyntheticId,
        targetId: childSyntheticId,
        operator: formatted.operator,
        label: formatted.label,
        color: formatted.color,
        style: formatted.style,
        dslLine: formatted.dslLine,
        linkStyleLine: `  linkStyle ${edgeIdx} stroke:${formatted.color},stroke-width:2px;`
      };
      edges.push(edgeObj);
      return edgeObj;
    }

    const isSummarized = totalVisibleNodes > maxNodes;
    let activeBucketInfo = null;

    if (!isSummarized) {
      // -----------------------------------------------------------------------
      // Complete Subtree Mode (visible nodes <= 120)
      // -----------------------------------------------------------------------
      const rootId = registerCompiledNode(unclusteredRoot, unclusteredRoot.devName || 'Internet', 0);
      const queue = [{ node: unclusteredRoot, synId: rootId, depth: 0 }];

      while (queue.length > 0 && nodes.length < maxNodes && edges.length < maxEdges) {
        const curr = queue.shift();
        const kids = (!curr.node.hiddenChildren && Array.isArray(curr.node.children))
          ? curr.node.children
          : [];

        for (let i = 0; i < kids.length; i++) {
          if (nodes.length >= maxNodes || edges.length >= maxEdges) break;
          const child = kids[i];
          if (!child) continue;
          const childSynId = registerCompiledNode(child, child.devName || child.label || child.devMac, curr.depth + 1);
          if (childSynId) {
            addCompiledEdge(curr.synId, childSynId, child);
            if (!child.hiddenChildren && Array.isArray(child.children) && child.children.length > 0) {
              queue.push({ node: child, synId: childSynId, depth: curr.depth + 1 });
            }
          }
        }
      }
    } else {
      // -----------------------------------------------------------------------
      // 30k Scale Backbone + Super-Node Bucket Summarization Mode (> 120 nodes)
      // -----------------------------------------------------------------------
      const treeSource = clusteredRoot || unclusteredRoot;
      const rootMac = String(treeSource.devMac || treeSource.id || 'internet').toLowerCase();
      const rootSynId = registerCompiledNode(treeSource, treeSource.devName || 'Internet', 0);

      // Partition root's direct children into infrastructure switches vs leaf/cluster endpoints
      const rootKids = Array.isArray(treeSource.children) ? treeSource.children : [];
      const rootInfraKids = [];
      const rootLeafOrClusterKids = [];

      for (let i = 0; i < rootKids.length; i++) {
        const k = rootKids[i];
        if (!k) continue;
        if (!k.isCluster && (+k.devIsNetworkNodeDynamic === 1 || (Array.isArray(k.children) && k.children.length > 0))) {
          rootInfraKids.push(k);
        } else {
          rootLeafOrClusterKids.push(k);
        }
      }

      // Reserve node slots for C_<idx> summary buckets and paginated leaf drill-down
      const reservedForBucketsAndLeaves = rootLeafOrClusterKids.length > 0 ? 40 : 28;
      const maxBackboneNodes = Math.max(16, maxNodes - reservedForBucketsAndLeaves);

      // 1. Traverse infrastructure backbone in BFS order up to maxBackboneNodes
      const backboneQueue = [{ node: treeSource, synId: rootSynId, depth: 0 }];
      const switchesWithDeferredBuckets = [];
      const overflowInfraByParent = new Map();

      while (backboneQueue.length > 0 && nodes.length < maxBackboneNodes && edges.length < maxEdges) {
        const curr = backboneQueue.shift();
        const currMac = String(curr.node.devMac || curr.node.id || '').toLowerCase();
        const isFocusedSwitch = currMac === focusedMac || curr.depth === 0;
        const kids = Array.isArray(curr.node.children) ? curr.node.children : [];

        const hwChildren = [];
        const leafOrClusters = [];
        for (let i = 0; i < kids.length; i++) {
          const child = kids[i];
          if (!child) continue;
          if (!child.isCluster && (+child.devIsNetworkNodeDynamic === 1 || (Array.isArray(child.children) && child.children.length > 0))) {
            hwChildren.push(child);
          } else {
            leafOrClusters.push(child);
          }
        }

        if (leafOrClusters.length > 0) {
          switchesWithDeferredBuckets.push({
            switchNode: curr.node,
            switchSynId: curr.synId,
            depth: curr.depth,
            isFocusedSwitch,
            leafOrClusters
          });
        }

        for (let i = 0; i < hwChildren.length; i++) {
          const hw = hwChildren[i];
          if (nodes.length >= maxBackboneNodes || edges.length >= maxEdges) {
            let overflowList = overflowInfraByParent.get(curr.synId);
            if (!overflowList) {
              overflowList = { parentNode: curr.node, parentSynId: curr.synId, depth: curr.depth + 1, switches: [] };
              overflowInfraByParent.set(curr.synId, overflowList);
            }
            overflowList.switches.push(hw);
            continue;
          }

          const connectedLeaves = countSwitchConnectedLeaves(hw);
          const hwMac = String(hw.devMac || hw.id || '').toLowerCase();
          const isUnfocusedWithLeaves = hwMac !== focusedMac && connectedLeaves > 0;
          const hwLabel = isUnfocusedWithLeaves
            ? `${hw.devName || hw.devMac} · ${connectedLeaves} connected devices`
            : (hw.devName || hw.devMac);

          const hwSynId = registerCompiledNode(hw, hwLabel, curr.depth + 1);
          if (hwSynId) {
            addCompiledEdge(curr.synId, hwSynId, hw);
            backboneQueue.push({ node: hw, synId: hwSynId, depth: curr.depth + 1 });
          }
        }
      }

      // 2. Emit summary buckets (C_<idx>) for any overflow child switches on high-fanout distribution tiers
      for (const [, overflowGroup] of overflowInfraByParent) {
        if (nodes.length >= maxNodes - 4 || edges.length >= maxEdges - 4) break;
        const swList = overflowGroup.switches;
        let totalEndpoints = 0;
        const memberLeaves = [];
        for (let i = 0; i < swList.length; i++) {
          totalEndpoints += Math.max(1, countSwitchConnectedLeaves(swList[i]));
          memberLeaves.push(swList[i]);
        }
        const pMac = String(overflowGroup.parentNode.devMac || 'internet').toLowerCase();
        const clusterId = `${pMac}__cluster__switches_${swList.length}`;
        const saved = bucketStateMap ? bucketStateMap.get(clusterId) : null;
        const totalPages = Math.max(1, Math.ceil(memberLeaves.length / pageSize));
        const currentPage = saved && typeof saved.page === 'number'
          ? Math.max(0, Math.min(totalPages - 1, saved.page))
          : 0;

        const syntheticBucket = {
          isCluster: true,
          clusterId,
          id: clusterId,
          devMac: clusterId,
          devParentMAC: pMac,
          devName: `+${swList.length} switches (${totalEndpoints} connected devices)`,
          label: `+${swList.length} switches (${totalEndpoints} connected devices)`,
          devType: 'Cluster',
          devVendor: 'NetAlertX Backbone Summary',
          devParentRelType: 'child',
          devIsEthernet: true,
          devParentPort: '',
          status: 'online',
          members: memberLeaves,
          counts: { total: totalEndpoints, online: totalEndpoints, down: 0, flapping: 0 },
          pageSize,
          currentPage,
          totalPages
        };

        const cId = registerCompiledNode(syntheticBucket, syntheticBucket.devName, overflowGroup.depth);
        if (cId) {
          addCompiledEdge(overflowGroup.parentSynId, cId, syntheticBucket);
          if (!activeBucketInfo) {
            activeBucketInfo = { bucket: syntheticBucket, bucketSynId: cId, depth: overflowGroup.depth };
          }
        }
      }

      // 3. Emit leaf summary buckets (C_<idx>) for the focused switch and backbone switches
      for (let i = 0; i < switchesWithDeferredBuckets.length; i++) {
        if (nodes.length >= maxNodes || edges.length >= maxEdges) break;
        const entry = switchesWithDeferredBuckets[i];
        const buckets = buildLeafSummaryBuckets(entry.switchNode, entry.leafOrClusters, pageSize, bucketStateMap);

        for (let b = 0; b < buckets.length; b++) {
          if (nodes.length >= maxNodes || edges.length >= maxEdges) break;
          const bucket = buckets[b];
          const totalInBucket = (bucket.counts && typeof bucket.counts.total === 'number')
            ? bucket.counts.total
            : (Array.isArray(bucket.members) ? bucket.members.length : 0);
          const pageTag = bucket.totalPages > 1
            ? ` [Page ${bucket.currentPage + 1}/${bucket.totalPages}]`
            : '';
          const bucketLabel = `${bucket.label || bucket.devName} (${totalInBucket} connected devices)${pageTag}`;

          const cSynId = registerCompiledNode(bucket, bucketLabel, entry.depth + 1);
          if (cSynId) {
            addCompiledEdge(entry.switchSynId, cSynId, bucket);
            if (
              (activeClusterIdOption && bucket.clusterId === activeClusterIdOption) ||
              (!activeBucketInfo && (entry.isFocusedSwitch || rootMac === focusedMac))
            ) {
              activeBucketInfo = {
                bucket,
                bucketSynId: cSynId,
                depth: entry.depth + 1
              };
            }
          }
        }
      }

      // 4. If focused on a switch with leaf buckets OR a specific bucket is drilled into,
      //    emit the active page of leaf nodes (N_<idx>) under that bucket within remaining budget
      const shouldExpandBucketLeaves = Boolean(
        activeBucketInfo &&
        Array.isArray(activeBucketInfo.bucket.members) &&
        activeBucketInfo.bucket.members.length > 0 &&
        (
          Boolean(activeClusterIdOption) ||
          rootLeafOrClusterKids.length > 0 ||
          switchesWithDeferredBuckets.length <= 4
        )
      );

      if (shouldExpandBucketLeaves && nodes.length < maxNodes && edges.length < maxEdges) {
        const bObj = activeBucketInfo.bucket;
        const pSize = bObj.pageSize || pageSize;
        const startIdx = (bObj.currentPage || 0) * pSize;
        const pageMembers = bObj.members.slice(startIdx, startIdx + pSize);

        for (let m = 0; m < pageMembers.length; m++) {
          if (nodes.length >= maxNodes || edges.length >= maxEdges) break;
          const member = pageMembers[m];
          if (!member) continue;
          const leafSynId = registerCompiledNode(member, member.devName || member.devMac, activeBucketInfo.depth + 1);
          if (leafSynId) {
            addCompiledEdge(activeBucketInfo.bucketSynId, leafSynId, member);
          }
        }
      }
    }

    // Assemble strict Mermaid flowchart LR DSL
    const dslLines = ['flowchart LR'];
    for (let i = 0; i < CLASS_DEF_LINES.length; i++) {
      dslLines.push(CLASS_DEF_LINES[i]);
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      dslLines.push(`  ${n.syntheticId}["${n.label}"]`);
    }

    for (let i = 0; i < edges.length; i++) {
      dslLines.push(edges[i].dslLine);
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      dslLines.push(`  class ${n.syntheticId} ${n.statusClass};`);
      if (n.isHighlighted) {
        dslLines.push(`  class ${n.syntheticId} highlighted;`);
      }
    }

    for (let i = 0; i < edges.length; i++) {
      dslLines.push(edges[i].linkStyleLine);
    }

    const dsl = dslLines.join('\n');
    const pagination = activeBucketInfo && activeBucketInfo.bucket
      ? {
          clusterId: activeBucketInfo.bucket.clusterId,
          label: activeBucketInfo.bucket.label || activeBucketInfo.bucket.devName,
          currentPage: activeBucketInfo.bucket.currentPage || 0,
          totalPages: activeBucketInfo.bucket.totalPages || 1,
          pageSize: activeBucketInfo.bucket.pageSize || pageSize,
          totalMembers: Array.isArray(activeBucketInfo.bucket.members) ? activeBucketInfo.bucket.members.length : 0
        }
      : null;

    return {
      dsl,
      nodes,
      edges,
      nodeIdToDeviceMap,
      macToNodeIdMap,
      isSummarized,
      totalVisibleNodes,
      focusedMac,
      pagination
    };
  }

  /**
   * Generate a strict Mermaid `flowchart LR` DSL string from a topology tree, state, or device array.
   *
   * @param {Object|Array} input
   * @param {Object} [options={}]
   * @returns {string}
   */
  function generateMermaidDSL(input, options = {}) {
    return compileMermaidTopology(input, options).dsl;
  }

  // ---------------------------------------------------------------------------
  // 4. Built-in Zero-Dependency Mermaid Flowchart SVG Renderer (Offline/Air-Gapped)
  // ---------------------------------------------------------------------------
  /**
   * Lock `window.mermaid` configuration to strict security settings when present.
   *
   * @param {Object} [mermaidInstance]
   * @returns {Object|null} Applied configuration object
   */
  function initializeMermaidStrict(mermaidInstance) {
    const target = mermaidInstance || (globalScope && globalScope.mermaid ? globalScope.mermaid : null);
    if (!target || typeof target.initialize !== 'function') {
      return null;
    }
    const strictConf = {
      startOnLoad: false,
      securityLevel: 'strict',
      maxTextSize: 100000,
      maxEdges: 500,
      flowchart: { htmlLabels: false }
    };
    target.initialize(strictConf);
    return strictConf;
  }

  /**
   * Render a compiled Mermaid Flowchart LR model into a zero-dependency interactive SVG string.
   * Every node is emitted as `<g class="node ..." data-node-id="N_...">` (or `C_...`) with
   * zero inline JS handlers and strict HTML escaping.
   *
   * @param {Object} compiled - Output of compileMermaidTopology()
   * @param {Object} [options={}]
   * @returns {string} SVG markup
   */
  function renderFlowchartSvg(compiled, options = {}) {
    const model = (compiled && Array.isArray(compiled.nodes))
      ? compiled
      : compileMermaidTopology(compiled, options);

    const nodes = model.nodes;
    const edges = model.edges;
    const nodeHeight = 36;
    const rowGap = 48;
    const padX = 28;
    const padY = 24;
    const edgeGap = 130;

    // Group nodes by depth column to assign tidy left-to-right coordinates
    const columns = new Map();
    let maxDepth = 0;
    for (let i = 0; i < nodes.length; i++) {
      const d = nodes[i].depth || 0;
      if (d > maxDepth) maxDepth = d;
      let col = columns.get(d);
      if (!col) {
        col = [];
        columns.set(d, col);
      }
      col.push(nodes[i]);
    }

    let maxRowsInAnyCol = 1;
    const colWidths = new Map();
    for (const [d, col] of columns) {
      if (col.length > maxRowsInAnyCol) {
        maxRowsInAnyCol = col.length;
      }
      let maxW = 190;
      for (let i = 0; i < col.length; i++) {
        const w = Math.max(190, Math.min(350, Math.round((col[i].label || '').length * 6.8 + 26)));
        col[i].width = w;
        col[i].height = nodeHeight;
        if (w > maxW) maxW = w;
      }
      colWidths.set(d, maxW);
    }

    const colOffsets = new Map();
    let runningX = padX;
    for (let d = 0; d <= maxDepth; d++) {
      colOffsets.set(d, runningX);
      runningX += (colWidths.get(d) || 190) + edgeGap;
    }

    const totalHeight = Math.max(240, maxRowsInAnyCol * rowGap + padY * 2);
    const totalWidth = Math.max(520, runningX - edgeGap + padX);
    const coordById = new Map();

    const centerBandHeight = Math.min(totalHeight, 320);
    for (const [depth, col] of columns) {
      const colHeight = col.length * rowGap;
      const startY = colHeight < centerBandHeight
        ? Math.max(padY, Math.round((centerBandHeight - colHeight) * 0.5))
        : padY;
      const x = colOffsets.get(depth) || padX;
      for (let r = 0; r < col.length; r++) {
        const n = col[r];
        const y = startY + r * rowGap;
        n.x = x;
        n.y = y;
        coordById.set(n.syntheticId, n);
      }
    }

    const zoomScale = typeof options.zoom === 'number' && options.zoom > 0 ? options.zoom : 1;
    const tx = typeof options.tx === 'number' && Number.isFinite(options.tx) ? Math.round(options.tx) : 0;
    const ty = typeof options.ty === 'number' && Number.isFinite(options.ty) ? Math.round(options.ty) : 0;
    if (compiled && typeof compiled === 'object') {
      compiled.totalWidth = totalWidth;
      compiled.totalHeight = totalHeight;
    }

    const edgePathsHtml = [];
    const edgeLabelsHtml = [];

    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      const src = coordById.get(e.sourceId);
      const tgt = coordById.get(e.targetId);
      if (!src || !tgt) continue;

      const x1 = src.x + src.width;
      const y1 = Math.round(src.y + src.height * 0.5);
      const x2 = tgt.x;
      const y2 = Math.round(tgt.y + tgt.height * 0.5);
      const midX = Math.round((x1 + x2) * 0.5);

      const dashAttr = e.style === 'dotted'
        ? ' stroke-dasharray="3,4"'
        : (e.style === 'dashed' ? ' stroke-dasharray="6,4"' : '');
      const markerAttr = e.operator === '-.-' ? '' : ' marker-end="url(#nax-mermaid-arrow)"';

      edgePathsHtml.push(
        `<path class="flowchart-link" data-edge-index="${e.index}" d="M ${x1} ${y1} C ${midX} ${y1}, ${midX} ${y2}, ${x2} ${y2}" fill="none" stroke="${escapeHtml(e.color)}" stroke-width="2"${dashAttr}${markerAttr} />`
      );

      if (e.label) {
        const safeEdgeText = escapeHtml(e.label);
        const pillWidth = Math.max(46, Math.min(180, e.label.length * 6.5 + 12));
        const pillX = Math.max(x1 + 4, Math.round(x2 - pillWidth - 8));
        edgeLabelsHtml.push(
          `<g class="edgeLabel" data-edge-index="${e.index}" transform="translate(${pillX}, ${y2 - 9})">` +
          `<rect x="0" y="0" width="${Math.round(pillWidth)}" height="18" rx="9" ry="9" fill="#ffffff" fill-opacity="0.92" stroke="${escapeHtml(e.color)}" stroke-width="0.8" />` +
          `<text x="${Math.round(pillWidth * 0.5)}" y="13" text-anchor="middle" font-family="sans-serif" font-size="10" font-weight="600" fill="#336c87">${safeEdgeText}</text>` +
          `</g>`
        );
      }
    }

    const nodesHtml = [];
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const palette = n.isHighlighted
        ? STATUS_STYLE_PALETTE.highlighted
        : (STATUS_STYLE_PALETTE[n.statusClass] || STATUS_STYLE_PALETTE.offline);
      const dashAttr = palette.dash ? ` stroke-dasharray="${palette.dash}"` : '';
      const rx = Math.round(n.height * 0.5);
      const clsList = [
        'node',
        n.statusClass,
        n.isHighlighted ? 'highlighted is-highlighted highlightedNode' : '',
        n.isCluster ? 'mermaid-cluster-node' : '',
        'hover-node-info'
      ].filter(Boolean).join(' ');

      nodesHtml.push(
        `<g class="${clsList}" id="flowchart-${n.syntheticId}" ` +
        `data-node-id="${n.syntheticId}" ` +
        `data-mac="${escapeHtml(sanitizeMermaidLabel(n.devMac))}" ` +
        `data-parentmac="${escapeHtml(sanitizeMermaidLabel(n.devParentMAC))}" ` +
        `data-name="${escapeHtml(n.label)}" ` +
        `data-ip="${escapeHtml(sanitizeMermaidLabel(n.devLastIP))}" ` +
        `data-vendor="${escapeHtml(sanitizeMermaidLabel(n.devVendor))}" ` +
        `data-type="${escapeHtml(sanitizeMermaidLabel(n.devType))}" ` +
        `data-devisnetworknodedynamic="${n.devIsNetworkNodeDynamic}" ` +
        `data-relationship="${escapeHtml(sanitizeMermaidLabel(n.devParentRelType))}" ` +
        `data-port="${escapeHtml(sanitizeMermaidLabel(n.portLabel || n.devParentPort))}" ` +
        `data-ssid="${escapeHtml(sanitizeMermaidLabel(n.devSSID))}" ` +
        `data-vlan="${escapeHtml(sanitizeMermaidLabel(n.devVlan))}" ` +
        `data-site="${escapeHtml(sanitizeMermaidLabel(n.devSite))}" ` +
        `data-status="${escapeHtml(n.statusClass)}" ` +
        `data-present="${n.devPresentLastScan}" ` +
        `data-alertdown="${n.devAlertDown}" ` +
        `data-flapping="${n.devFlapping}" ` +
        `data-sleeping="${n.devIsSleeping}" ` +
        `data-archived="${n.devIsArchived}" ` +
        `transform="translate(${n.x}, ${n.y})">` +
        `<rect class="basic label-container" x="0" y="0" width="${n.width}" height="${n.height}" rx="${rx}" ry="${rx}" fill="#ffffff" stroke="${palette.stroke}" stroke-width="${palette.strokeWidth}"${dashAttr} />` +
        `<circle cx="14" cy="${Math.round(n.height * 0.5)}" r="4.5" fill="${palette.stroke}" />` +
        `<text class="nodeLabel" x="25" y="23" font-family="sans-serif" font-size="11.5" font-weight="700" fill="#1e293b">${escapeHtml(n.label)}</text>` +
        `</g>`
      );
    }

    return (
      `<svg class="nax-mermaid-svg flowchart" xmlns="http://www.w3.org/2000/svg" width="100%" height="100%" data-world-width="${totalWidth}" data-world-height="${totalHeight}" data-camera-tx="${tx}" data-camera-ty="${ty}" data-camera-k="${zoomScale}" data-mermaid-nodes="${nodes.length}" data-mermaid-edges="${edges.length}" style="display:block; width:100%; height:100%; max-width:none; overflow:visible;">` +
      `<defs>` +
      `<marker id="nax-mermaid-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">` +
      `<path d="M 0 0 L 10 5 L 0 10 z" fill="#475569" />` +
      `</marker>` +
      `</defs>` +
      `<g class="root nax-mermaid-camera" transform="translate(${tx}, ${ty}) scale(${zoomScale})">` +
      `<g class="edgePaths">${edgePathsHtml.join('')}</g>` +
      `<g class="edgeLabels">${edgeLabelsHtml.join('')}</g>` +
      `<g class="nodes">${nodesHtml.join('')}</g>` +
      `</g>` +
      `</svg>`
    );
  }

  // ---------------------------------------------------------------------------
  // 5. Interactive State, Delegated Hover/Click & Drill-Down Pagination
  // ---------------------------------------------------------------------------
  const internalState = {
    lastCompiled: null,
    lastDsl: '',
    activeClusterId: null,
    bucketStateMap: new Map(),
    zoom: 1,
    tx: 0,
    ty: 0,
    minScale: 0.15,
    maxScale: 4.0,
    hasUserCamera: false,
    isDragging: false,
    dragMoved: false,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginTx: 0,
    dragOriginTy: 0,
    drawerOpen: false,
    boundContainer: null,
    lastHostState: null,
    lastHost: null
  };

  function applyMermaidCameraTransform(containerOverride) {
    const container = containerOverride || internalState.boundContainer;
    if (!container) return;
    const tx = Math.round(internalState.tx || 0);
    const ty = Math.round(internalState.ty || 0);
    const k = internalState.zoom || 1;
    const transformStr = `translate(${tx}, ${ty}) scale(${k})`;

    if (typeof container.querySelector === 'function') {
      const camEl = container.querySelector('.nax-mermaid-camera');
      if (camEl && typeof camEl.setAttribute === 'function') {
        camEl.setAttribute('transform', transformStr);
      }
      const svgEl = container.querySelector('.nax-mermaid-svg');
      if (svgEl && typeof svgEl.setAttribute === 'function') {
        svgEl.setAttribute('data-camera-tx', String(tx));
        svgEl.setAttribute('data-camera-ty', String(ty));
        svgEl.setAttribute('data-camera-k', String(k));
      }
      if (camEl) {
        return;
      }
    }

    if (typeof container.innerHTML === 'string' && container.innerHTML.includes('nax-mermaid-camera')) {
      container.innerHTML = container.innerHTML
        .replace(
          /(<g class="root nax-mermaid-camera" transform=")[^"]*(")/,
          `$1${transformStr}$2`
        )
        .replace(
          /data-camera-tx="[^"]*" data-camera-ty="[^"]*" data-camera-k="[^"]*"/,
          `data-camera-tx="${tx}" data-camera-ty="${ty}" data-camera-k="${k}"`
        );
    }
  }

  function getCamera() {
    return {
      tx: internalState.tx,
      ty: internalState.ty,
      k: internalState.zoom,
      minScale: internalState.minScale,
      maxScale: internalState.maxScale
    };
  }

  function setCamera(tx, ty, k, containerOverride) {
    if (typeof tx === 'number' && Number.isFinite(tx)) {
      internalState.tx = tx;
    }
    if (typeof ty === 'number' && Number.isFinite(ty)) {
      internalState.ty = ty;
    }
    if (typeof k === 'number' && Number.isFinite(k) && k > 0) {
      internalState.zoom = Math.max(internalState.minScale, Math.min(internalState.maxScale, +k.toFixed(4)));
    }
    internalState.hasUserCamera = true;
    applyMermaidCameraTransform(containerOverride);
    return getCamera();
  }

  function panBy(dx, dy, containerOverride) {
    internalState.tx += Number(dx) || 0;
    internalState.ty += Number(dy) || 0;
    internalState.hasUserCamera = true;
    applyMermaidCameraTransform(containerOverride);
    return getCamera();
  }

  function zoomAt(nextScale, pivotX, pivotY, containerOverride) {
    const rawK = Number(nextScale);
    const nextK = Number.isFinite(rawK) && rawK > 0
      ? Math.max(internalState.minScale, Math.min(internalState.maxScale, +rawK.toFixed(4)))
      : internalState.zoom;
    const prevK = internalState.zoom > 0 ? internalState.zoom : 1;

    const container = containerOverride || internalState.boundContainer;
    const vw = (container && typeof container.clientWidth === 'number' && container.clientWidth > 0)
      ? container.clientWidth
      : 900;
    const vh = (container && typeof container.clientHeight === 'number' && container.clientHeight > 0)
      ? container.clientHeight
      : 520;
    const px = typeof pivotX === 'number' && Number.isFinite(pivotX) ? pivotX : vw * 0.5;
    const py = typeof pivotY === 'number' && Number.isFinite(pivotY) ? pivotY : vh * 0.5;

    const worldX = (px - internalState.tx) / prevK;
    const worldY = (py - internalState.ty) / prevK;

    internalState.zoom = nextK;
    internalState.tx = px - worldX * nextK;
    internalState.ty = py - worldY * nextK;
    internalState.hasUserCamera = true;
    applyMermaidCameraTransform(container);
    return getCamera();
  }

  /**
   * Look up the in-memory device or cluster model from a synthetic ID (`N_0`, `C_0`).
   * Rejects any non-matching ID to guarantee zero injection.
   *
   * @param {string} syntheticId
   * @returns {Object|null}
   */
  function getNodeBySyntheticId(syntheticId) {
    if (typeof syntheticId !== 'string' || !SYNTHETIC_ID_RE.test(syntheticId)) {
      return null;
    }
    if (!internalState.lastCompiled || !internalState.lastCompiled.nodeIdToDeviceMap) {
      return null;
    }
    return internalState.lastCompiled.nodeIdToDeviceMap.get(syntheticId) || null;
  }

  /**
   * Build and display `#hover-box` tooltip for a Mermaid node (`N_<idx>` or `C_<idx>`).
   *
   * @param {string|Object} nodeIdOrDevice
   * @param {Object} [event]
   * @returns {string} Rendered tooltip HTML
   */
  function showHoverForNode(nodeIdOrDevice, event) {
    const device = typeof nodeIdOrDevice === 'string'
      ? getNodeBySyntheticId(nodeIdOrDevice)
      : nodeIdOrDevice;
    if (!device || typeof device !== 'object') {
      return '';
    }

    const payload = {
      name: sanitizeMermaidLabel(device.devName || device.label || 'Unknown') || 'Unknown',
      ip: sanitizeMermaidLabel(device.devLastIP || (device.isCluster ? `${device.counts ? device.counts.total : 0} endpoints` : 'N/A')),
      mac: sanitizeMermaidLabel(device.devMac || device.id || 'N/A'),
      vendor: sanitizeMermaidLabel(device.devVendor || 'Unknown').replace(/\bon[a-z]+\s*=/gi, ''),
      type: sanitizeMermaidLabel(device.devType || (device.isCluster ? 'Cluster' : 'Unknown')),
      lastseen: sanitizeMermaidLabel(device.devLastConnection || 'Unknown'),
      firstseen: sanitizeMermaidLabel(device.devFirstConnection || 'Unknown'),
      relationship: sanitizeMermaidLabel(device.devParentRelType || 'child'),
      port: sanitizeMermaidLabel(device.portLabel || device.devParentPort || ''),
      ssid: sanitizeMermaidLabel(device.devSSID || ''),
      site: sanitizeMermaidLabel(device.devSite || ''),
      status: resolveNodeStatusClass(device),
      present: device.devPresentLastScan ?? 1,
      alertdown: device.devAlertDown ?? 0,
      flapping: device.devFlapping ?? 0,
      sleeping: device.devIsSleeping ?? 0,
      archived: device.devIsArchived ?? 0,
      isnew: device.devIsNew ?? 0,
      icon: device.sanitizedIcon || device.devIcon || ''
    };

    let html = '';
    if (
      globalScope &&
      typeof globalScope.initHoverNodeInfo === 'function' &&
      typeof globalScope.initHoverNodeInfo.buildHoverNodeHtml === 'function'
    ) {
      html = globalScope.initHoverNodeInfo.buildHoverNodeHtml(payload);
    } else {
      const relConf = resolveRelationshipColorConf(payload.relationship);
      html = (
        `<div><b class="devName">${escapeHtml(payload.name)}</b></div><hr/>` +
        `<div class="line"><b>Status:</b> <span>${escapeHtml(payload.status)}</span></div>` +
        `<div class="line"><b>IP:</b> <span>${escapeHtml(payload.ip)}</span></div>` +
        `<div class="line"><b>MAC:</b> <span>${escapeHtml(payload.mac)}</span></div>` +
        `<div class="line"><b>Vendor:</b> <span>${escapeHtml(payload.vendor)}</span></div>` +
        `<div class="line"><b>Type:</b> <span>${escapeHtml(payload.type)}</span></div>` +
        `<div class="line"><b>Relationship:</b> <span class="${escapeHtml(relConf.cssClass)}">${escapeHtml(payload.relationship)}</span></div>`
      );
    }

    const doc = globalScope && globalScope.document;
    if (doc && typeof doc.getElementById === 'function') {
      const hoverBoxEl = doc.getElementById('hover-box');
      if (hoverBoxEl) {
        hoverBoxEl.innerHTML = html;
        if (hoverBoxEl.style) {
          hoverBoxEl.style.display = 'block';
          if (event && typeof event.pageX === 'number' && typeof event.pageY === 'number') {
            hoverBoxEl.style.left = `${event.pageX + 15}px`;
            hoverBoxEl.style.top = `${event.pageY + 15}px`;
          }
        }
      }
    }
    if (globalScope && typeof globalScope.$ === 'function') {
      try {
        const $box = globalScope.$('#hover-box');
        if ($box && typeof $box.html === 'function') {
          $box.html(html);
          if (typeof $box.show === 'function') $box.show();
        }
      } catch (e) { /* ignore mock jQuery mismatch */ }
    }

    return html;
  }

  function hideHoverBox() {
    const doc = globalScope && globalScope.document;
    if (doc && typeof doc.getElementById === 'function') {
      const hoverBoxEl = doc.getElementById('hover-box');
      if (hoverBoxEl && hoverBoxEl.style) {
        hoverBoxEl.style.display = 'none';
      }
    }
    if (globalScope && typeof globalScope.$ === 'function') {
      try {
        const $box = globalScope.$('#hover-box');
        if ($box && typeof $box.hide === 'function') $box.hide();
      } catch (e) { /* ignore */ }
    }
  }

  /**
   * Update `#naxMapBreadcrumb` in the DOM when drilling into a switch or summary bucket page.
   *
   * @param {Array<{mac: string, name: string}>} crumbs
   * @param {Object|null} pagination
   */
  function syncBreadcrumbDom(crumbs, pagination) {
    const doc = globalScope && globalScope.document;
    if (!doc || typeof doc.getElementById !== 'function') {
      return;
    }
    const breadcrumbEl = doc.getElementById('naxMapBreadcrumb');
    if (!breadcrumbEl) {
      return;
    }

    const path = Array.isArray(crumbs) && crumbs.length > 0
      ? crumbs
      : [{ mac: 'internet', name: 'Internet' }];
    let html = '<span class="nax-breadcrumb-label"><i class="fa-solid fa-location-dot"></i> Focus:</span>';

    for (let i = 0; i < path.length; i++) {
      const item = path[i];
      const isLast = i === path.length - 1 && !pagination;
      if (i > 0) {
        html += '<span class="nax-breadcrumb-sep" aria-hidden="true">/</span>';
      }
      html += `<button type="button" class="nax-breadcrumb-item${isLast ? ' active' : ''}" data-mac="${escapeHtml(item.mac)}">${escapeHtml(item.name)}</button>`;
    }

    if (pagination) {
      html += '<span class="nax-breadcrumb-sep" aria-hidden="true">/</span>';
      html += `<span class="nax-breadcrumb-item active" data-cluster-id="${escapeHtml(pagination.clusterId)}">${escapeHtml(pagination.label)} (◀ Page ${pagination.currentPage + 1}/${pagination.totalPages} ▶)</span>`;
    }

    breadcrumbEl.innerHTML = html;
  }

  /**
   * Drill down into a switch or summary bucket by synthetic ID (`N_...` / `C_...`) or MAC/clusterId.
   *
   * @param {string} nodeIdOrMac
   * @param {Object} [state]
   * @param {HTMLElement} [container]
   * @param {Object} [host]
   * @returns {Object|null}
   */
  function drillDownNode(nodeIdOrMac, state, container, host) {
    const activeHost = host || internalState.lastHost || getHostModule();
    const activeState = state || internalState.lastHostState || (activeHost && typeof activeHost.getState === 'function' ? activeHost.getState() : null);
    const activeContainer = container || internalState.boundContainer;

    const targetObj = SYNTHETIC_ID_RE.test(String(nodeIdOrMac || ''))
      ? getNodeBySyntheticId(String(nodeIdOrMac))
      : null;

    if (targetObj && targetObj.isCluster) {
      return setBucketPage(targetObj.clusterId, targetObj.currentPage || 0, activeState, activeContainer, activeHost);
    }

    const targetMac = targetObj
      ? String(targetObj.devMac || targetObj.id || 'internet').toLowerCase()
      : String(nodeIdOrMac || 'internet').trim().toLowerCase();

    internalState.activeClusterId = null;

    if (activeHost && typeof activeHost.focusSubtree === 'function') {
      activeHost.focusSubtree(targetMac);
    } else if (activeState) {
      activeState.focusedSubtreeMac = targetMac;
      render(activeState, activeContainer, activeHost);
    }
    return internalState.lastCompiled;
  }

  /**
   * Drill into or change the page (`0`-indexed) of a Super-Node summary bucket (`C_<idx>`)
   * and re-render the Mermaid diagram and breadcrumb bar.
   *
   * @param {string} clusterIdOrSyntheticId
   * @param {number} page
   * @param {Object} [state]
   * @param {HTMLElement} [container]
   * @param {Object} [host]
   * @returns {Object|null}
   */
  function setBucketPage(clusterIdOrSyntheticId, page, state, container, host) {
    const activeHost = host || internalState.lastHost || getHostModule();
    const activeState = state || internalState.lastHostState || (activeHost && typeof activeHost.getState === 'function' ? activeHost.getState() : null);
    const activeContainer = container || internalState.boundContainer;

    let resolvedClusterId = String(clusterIdOrSyntheticId || '');
    if (SYNTHETIC_ID_RE.test(resolvedClusterId)) {
      const clusterObj = getNodeBySyntheticId(resolvedClusterId);
      if (clusterObj && clusterObj.clusterId) {
        resolvedClusterId = clusterObj.clusterId;
      }
    } else if (!resolvedClusterId && internalState.lastCompiled && internalState.lastCompiled.pagination) {
      resolvedClusterId = internalState.lastCompiled.pagination.clusterId;
    }

    const numericPage = Number.isFinite(Number(page)) ? Math.max(0, Math.floor(Number(page))) : 0;
    if (resolvedClusterId) {
      internalState.activeClusterId = resolvedClusterId;
      internalState.bucketStateMap.set(resolvedClusterId, {
        expanded: true,
        page: numericPage
      });
      const engine = getScaleEngine();
      if (engine && typeof engine.setClusterPage === 'function') {
        engine.expandCluster(resolvedClusterId, true);
        engine.setClusterPage(resolvedClusterId, numericPage);
      }
    }

    if (activeState) {
      render(activeState, activeContainer, activeHost);
    } else if (internalState.lastCompiled) {
      // Standalone mode without NaxMapHost state
      const recompiled = compileMermaidTopology(internalState.lastRawInput || [], {
        activeClusterId: resolvedClusterId,
        bucketStateMap: internalState.bucketStateMap
      });
      internalState.lastCompiled = recompiled;
      internalState.lastDsl = recompiled.dsl;
      if (activeContainer) {
        renderIntoContainer(activeContainer, recompiled, null);
      }
    }

    return internalState.lastCompiled ? internalState.lastCompiled.pagination : null;
  }

  function resolveNodeElementFromEvent(e) {
    if (!e || !e.target) return null;
    const t = e.target;
    if (typeof t.closest === 'function') {
      const found = t.closest('[data-node-id]');
      if (found) return found;
    }
    let curr = t;
    while (curr) {
      if (
        (curr.dataset && curr.dataset.nodeId) ||
        (typeof curr.getAttribute === 'function' && curr.getAttribute('data-node-id'))
      ) {
        return curr;
      }
      curr = curr.parentElement || curr.parentNode || null;
    }
    return null;
  }

  function resolveActionElementFromEvent(e) {
    if (!e || !e.target) return null;
    const t = e.target;
    if (typeof t.closest === 'function') {
      const found = t.closest('[data-mermaid-action]');
      if (found) return found;
    }
    let curr = t;
    while (curr) {
      if (
        (curr.dataset && curr.dataset.mermaidAction) ||
        (typeof curr.getAttribute === 'function' && curr.getAttribute('data-mermaid-action'))
      ) {
        return curr;
      }
      curr = curr.parentElement || curr.parentNode || null;
    }
    return null;
  }

  /**
   * Delegated click handler on the Mermaid stage container.
   * Maps `data-node-id="N_..."` / `"C_..."` back to the in-memory device model without inline JS.
   *
   * @param {Object} event
   * @param {Object} [state]
   * @param {HTMLElement} [container]
   * @param {Object} [host]
   * @returns {Object|null} Clicked device/cluster model
   */
  function handleDelegatedClick(event, state, container, host) {
    const activeHost = host || internalState.lastHost || getHostModule();
    const activeState = state || internalState.lastHostState || (activeHost && typeof activeHost.getState === 'function' ? activeHost.getState() : null);
    const activeContainer = container || internalState.boundContainer;

    // 1. Check toolbar/banner action buttons (pagination ◀ / ▶, copy DSL, reset focus)
    const actionEl = resolveActionElementFromEvent(event);
    if (actionEl) {
      const action = (actionEl.dataset && actionEl.dataset.mermaidAction) ||
        (typeof actionEl.getAttribute === 'function' ? actionEl.getAttribute('data-mermaid-action') : '');
      const pag = internalState.lastCompiled && internalState.lastCompiled.pagination;

      if (action === 'prev-page' && pag) {
        const prev = Math.max(0, pag.currentPage - 1);
        setBucketPage(pag.clusterId, prev, activeState, activeContainer, activeHost);
        return pag;
      }
      if (action === 'next-page' && pag) {
        const next = Math.min(pag.totalPages - 1, pag.currentPage + 1);
        setBucketPage(pag.clusterId, next, activeState, activeContainer, activeHost);
        return pag;
      }
      if (action === 'reset-focus') {
        internalState.activeClusterId = null;
        if (activeHost && typeof activeHost.focusSubtree === 'function') {
          activeHost.focusSubtree('internet');
        }
        return null;
      }
      if (action === 'copy-dsl') {
        if (activeHost && typeof activeHost.copyMermaid === 'function') {
          activeHost.copyMermaid();
        }
        return null;
      }
    }

    // 2. Check <g class="node" data-node-id="...">
    const nodeEl = resolveNodeElementFromEvent(event);
    if (!nodeEl) {
      return null;
    }

    const syntheticId = (nodeEl.dataset && nodeEl.dataset.nodeId) ||
      (typeof nodeEl.getAttribute === 'function' ? nodeEl.getAttribute('data-node-id') : '');
    const device = getNodeBySyntheticId(syntheticId);
    if (!device) {
      return null;
    }

    if (device.isCluster) {
      // Drill into summary bucket or advance page if already active
      const isAlreadyActive = internalState.activeClusterId === device.clusterId;
      const nextPage = isAlreadyActive
        ? ((device.currentPage || 0) + 1) % Math.max(1, device.totalPages || 1)
        : (device.currentPage || 0);
      setBucketPage(device.clusterId, nextPage, activeState, activeContainer, activeHost);
      return device;
    }

    // Standard device or switch node: invoke handleNodeClick & highlightNode
    if (typeof globalScope.handleNodeClick === 'function') {
      const adapterEl = {
        mac: device.devMac,
        parentmac: device.devParentMAC || '',
        devisnetworknodedynamic: +device.devIsNetworkNodeDynamic === 1 ? 1 : 0,
        'data-mac': device.devMac,
        'data-parentMac': device.devParentMAC || '',
        'data-devIsNetworkNodeDynamic': +device.devIsNetworkNodeDynamic === 1 ? '1' : '0',
        getAttribute(attr) {
          return this[attr] || '';
        }
      };
      globalScope.handleNodeClick(adapterEl);
    }

    if (activeHost && typeof activeHost.highlightNode === 'function' && device.devMac) {
      activeHost.highlightNode(device.devMac);
    }

    // If clicked node is a switch/router/AP with children and not already the root focus, drill down
    const devMacLower = String(device.devMac || '').toLowerCase();
    const isSwitchOrParent = +device.devIsNetworkNodeDynamic === 1 ||
      Boolean(device.hasChildren) ||
      (Array.isArray(device.children) && device.children.length > 0);
    const currentFocus = activeState ? String(activeState.focusedSubtreeMac || 'internet').toLowerCase() : 'internet';

    if (isSwitchOrParent && devMacLower && devMacLower !== currentFocus) {
      drillDownNode(devMacLower, activeState, activeContainer, activeHost);
    }

    return device;
  }

  /**
   * Delegated mouseenter/mouseover handler on the Mermaid stage container.
   *
   * @param {Object} event
   * @returns {Object|null}
   */
  function handleDelegatedHover(event) {
    const nodeEl = resolveNodeElementFromEvent(event);
    if (!nodeEl) {
      return null;
    }
    const syntheticId = (nodeEl.dataset && nodeEl.dataset.nodeId) ||
      (typeof nodeEl.getAttribute === 'function' ? nodeEl.getAttribute('data-node-id') : '');
    const device = getNodeBySyntheticId(syntheticId);
    if (!device) {
      return null;
    }
    showHoverForNode(device, event);
    return device;
  }

  function bindContainerEvents(container, state, host) {
    if (!container || typeof container.addEventListener !== 'function') {
      return;
    }
    if (internalState.boundContainer === container && container._naxMermaidBound) {
      return;
    }
    internalState.boundContainer = container;
    container._naxMermaidBound = true;

    container.addEventListener('click', function (e) {
      if (internalState.dragMoved) {
        internalState.dragMoved = false;
        return;
      }
      handleDelegatedClick(e, internalState.lastHostState || state, container, internalState.lastHost || host);
    });
    container.addEventListener('mousedown', function (e) {
      if (e && e.button !== undefined && e.button !== 0) return;
      const target = e && e.target;
      if (target && typeof target.closest === 'function') {
        if (target.closest('button') || target.closest('summary') || target.closest('.nax-mermaid-source-drawer')) {
          return;
        }
      }
      internalState.isDragging = true;
      internalState.dragMoved = false;
      internalState.dragStartX = typeof e.clientX === 'number' ? e.clientX : 0;
      internalState.dragStartY = typeof e.clientY === 'number' ? e.clientY : 0;
      internalState.dragOriginTx = internalState.tx || 0;
      internalState.dragOriginTy = internalState.ty || 0;
    });
    container.addEventListener('mousemove', function (e) {
      if (!internalState.isDragging) return;
      const cx = typeof e.clientX === 'number' ? e.clientX : 0;
      const cy = typeof e.clientY === 'number' ? e.clientY : 0;
      const dx = cx - internalState.dragStartX;
      const dy = cy - internalState.dragStartY;
      if (Math.hypot(dx, dy) > 3) {
        internalState.dragMoved = true;
      }
      internalState.tx = internalState.dragOriginTx + dx;
      internalState.ty = internalState.dragOriginTy + dy;
      internalState.hasUserCamera = true;
      applyMermaidCameraTransform(container);
    });
    container.addEventListener('mouseup', function () {
      internalState.isDragging = false;
    });
    container.addEventListener('wheel', function (e) {
      const target = e && e.target;
      if (target && typeof target.closest === 'function' && target.closest('.nax-mermaid-source-drawer')) {
        return;
      }
      if (typeof e.preventDefault === 'function') {
        e.preventDefault();
      }
      const deltaY = typeof e.deltaY === 'number' ? e.deltaY : 0;
      const factor = deltaY < 0 ? 1.18 : 0.85;
      const wrapEl = (typeof container.querySelector === 'function' && container.querySelector('.nax-mermaid-diagram-wrap')) || container;
      const rect = (wrapEl && typeof wrapEl.getBoundingClientRect === 'function')
        ? wrapEl.getBoundingClientRect()
        : { left: 0, top: 0, width: 900, height: 520 };
      const pivotX = typeof e.clientX === 'number'
        ? (e.clientX - rect.left)
        : (rect.width || 900) * 0.5;
      const pivotY = typeof e.clientY === 'number'
        ? (e.clientY - rect.top)
        : (rect.height || 520) * 0.5;
      zoomAt(internalState.zoom * factor, pivotX, pivotY, container);
    }, { passive: false });
    container.addEventListener('mouseenter', function (e) {
      handleDelegatedHover(e);
    }, true);
    container.addEventListener('mouseover', function (e) {
      handleDelegatedHover(e);
    });
    container.addEventListener('mouseleave', function () {
      internalState.isDragging = false;
      hideHoverBox();
    });
  }

  /**
   * Render the Mermaid stage HTML (summary/drill-down banner, pager controls, SVG diagram,
   * and collapsible `.mmd` source drawer) into `container`.
   *
   * @param {HTMLElement} container
   * @param {Object} compiled
   * @param {Object|null} hostState
   */
  function renderIntoContainer(container, compiled, hostState) {
    if (!container || typeof container.innerHTML === 'undefined') {
      return;
    }

    const svgHtml = renderFlowchartSvg(compiled, {
      zoom: internalState.zoom,
      tx: internalState.tx,
      ty: internalState.ty
    });
    const pag = compiled.pagination;

    let bannerHtml = '';
    if (compiled.isSummarized || pag) {
      const pagerControls = pag
        ? (
            `<div class="nax-mermaid-pager btn-group btn-group-xs" role="group" aria-label="Summary Bucket Pagination">` +
            `<button type="button" class="btn btn-default btn-xs" data-mermaid-action="prev-page" ${pag.currentPage <= 0 ? 'disabled' : ''}>◀</button>` +
            `<span class="btn btn-default btn-xs nax-mermaid-page-indicator" data-cluster-id="${escapeHtml(pag.clusterId)}">◀ Page ${pag.currentPage + 1}/${pag.totalPages} ▶</span>` +
            `<button type="button" class="btn btn-default btn-xs" data-mermaid-action="next-page" ${pag.currentPage >= pag.totalPages - 1 ? 'disabled' : ''}>▶</button>` +
            `</div>`
          )
        : '';

      const resetBtn = compiled.focusedMac && compiled.focusedMac !== 'internet'
        ? `<button type="button" class="btn btn-default btn-xs" data-mermaid-action="reset-focus"><i class="fa-solid fa-arrow-up"></i> Full Backbone</button>`
        : '';

      bannerHtml = (
        `<div class="nax-mermaid-banner" data-summarized="${compiled.isSummarized ? 'true' : 'false'}">` +
        `<div class="nax-mermaid-banner-info">` +
        `<i class="fa-solid fa-layer-group"></i> ` +
        `<strong>Backbone + Super-Node Summary:</strong> Showing <strong>${compiled.nodes.length}</strong> of <strong>${compiled.totalVisibleNodes.toLocaleString()}</strong> visible nodes ` +
        `(<code>MAX_MERMAID_NODES = ${MAX_MERMAID_NODES}</code>). Click any switch or summary bucket (<code>C_*</code>) to drill down.` +
        `</div>` +
        `<div class="nax-mermaid-banner-actions" style="display:inline-flex;align-items:center;gap:8px;">` +
        `${pagerControls}${resetBtn}` +
        `</div>` +
        `</div>`
      );
    }

    const drawerHtml = (
      `<details class="nax-mermaid-source-drawer"${internalState.drawerOpen ? ' open' : ''} style="margin-top:10px;">` +
      `<summary style="cursor:pointer;font-size:12px;font-weight:600;user-select:none;">` +
      `<i class="fa-solid fa-code"></i> Mermaid Flowchart DSL Source (<code>.mmd</code> · ${compiled.nodes.length} nodes, ${compiled.edges.length} edges)` +
      `</summary>` +
      `<pre class="nax-mermaid-dsl-code" style="margin-top:6px;max-height:220px;overflow:auto;font-size:11.5px;padding:8px;border-radius:4px;">${escapeHtml(compiled.dsl)}</pre>` +
      `</details>`
    );

    container.innerHTML = (
      `<div class="nax-mermaid-stage" data-renderer-stage="mermaid" data-node-count="${compiled.nodes.length}" data-edge-count="${compiled.edges.length}" data-summarized="${compiled.isSummarized ? 'true' : 'false'}">` +
      `${bannerHtml}` +
      `<div class="nax-mermaid-diagram-wrap">${svgHtml}</div>` +
      `${drawerHtml}` +
      `</div>`
    );

    const crumbs = hostState && Array.isArray(hostState.breadcrumbPath)
      ? hostState.breadcrumbPath
      : [{ mac: compiled.focusedMac || 'internet', name: compiled.focusedMac || 'Internet' }];
    syncBreadcrumbDom(crumbs, pag);
  }

  // ---------------------------------------------------------------------------
  // 6. NaxMapHost Plugin Lifecycle Contract
  // ---------------------------------------------------------------------------
  function init(container, state, host) {
    initializeMermaidStrict();
    if (typeof globalScope.initHoverNodeInfo === 'function') {
      globalScope.initHoverNodeInfo();
    }
    if (container) {
      bindContainerEvents(container, state, host);
    }
  }

  function render(stateOrInput, container, host) {
    initializeMermaidStrict();
    internalState.lastRawInput = stateOrInput;
    if (stateOrInput && typeof stateOrInput === 'object' && (stateOrInput.fullHierarchy || stateOrInput.rawDevices)) {
      internalState.lastHostState = stateOrInput;
    }
    if (host) {
      internalState.lastHost = host;
    }

    const targetContainer = container || internalState.boundContainer || (
      globalScope && globalScope.document && typeof globalScope.document.getElementById === 'function'
        ? globalScope.document.getElementById('networkTree')
        : null
    );

    if (targetContainer) {
      bindContainerEvents(targetContainer, internalState.lastHostState, internalState.lastHost);
    }

    const compiled = compileMermaidTopology(stateOrInput, {
      activeClusterId: internalState.activeClusterId,
      bucketStateMap: internalState.bucketStateMap
    });
    internalState.lastCompiled = compiled;
    internalState.lastDsl = compiled.dsl;

    if (targetContainer) {
      renderIntoContainer(targetContainer, compiled, internalState.lastHostState);
    }

    return compiled;
  }

  function destroy(container) {
    hideHoverBox();
    internalState.isDragging = false;
    internalState.dragMoved = false;
    if (container && typeof container.innerHTML !== 'undefined') {
      container.innerHTML = '';
    }
  }

  function getDsl(stateOverride) {
    if (stateOverride) {
      return generateMermaidDSL(stateOverride);
    }
    if (internalState.lastDsl) {
      return internalState.lastDsl;
    }
    const host = getHostModule();
    if (host && typeof host.getState === 'function') {
      return generateMermaidDSL(host.getState());
    }
    return 'flowchart LR\n  N_0["Internet"]\n  class N_0 online;';
  }

  function reset() {
    internalState.lastCompiled = null;
    internalState.lastDsl = '';
    internalState.activeClusterId = null;
    internalState.bucketStateMap.clear();
    internalState.zoom = 1;
    internalState.tx = 0;
    internalState.ty = 0;
    internalState.hasUserCamera = false;
    internalState.isDragging = false;
    internalState.dragMoved = false;
    internalState.drawerOpen = false;
    internalState.boundContainer = null;
    internalState.lastHostState = null;
    internalState.lastHost = null;
  }

  const NaxMermaidRenderer = {
    id: 'mermaid',
    MAX_MERMAID_NODES,
    MAX_MERMAID_EDGES,
    MAX_LABEL_LENGTH,
    MERMAID_STRICT_CONFIG,
    SYNTHETIC_ID_RE,
    sanitizeMermaidLabel,
    formatMermaidEdge,
    compileMermaidTopology,
    generateMermaidDSL,
    renderFlowchartSvg,
    initializeMermaidStrict,
    init,
    mount: init,
    render,
    destroy,
    unmount: destroy,
    reset,
    getCamera,
    setCamera,
    panBy,
    zoomAt,
    setZoom: zoomAt,
    applyMermaidCameraTransform,
    onFilterChange(state, container, host) {
      return render(state, container, host);
    },
    onSearch(query, matches, state, container, host) {
      return render(state, container, host);
    },
    onFocusSubtree(mac, subtree, state, container, host) {
      internalState.activeClusterId = null;
      internalState.tx = 0;
      internalState.ty = 0;
      return render(state, container, host);
    },
    onHighlightNode(mac, layoutNode, state, host) {
      const container = internalState.boundContainer;
      if (state && container) {
        render(state, container, host);
      }
    },
    zoomIn(state, container, host) {
      const nextK = Math.min(internalState.maxScale, +(internalState.zoom + 0.2).toFixed(2));
      zoomAt(nextK, undefined, undefined, container || internalState.boundContainer);
      return internalState.lastCompiled || render(state || internalState.lastHostState, container || internalState.boundContainer, host || internalState.lastHost);
    },
    zoomOut(state, container, host) {
      const nextK = Math.max(internalState.minScale, +(internalState.zoom - 0.2).toFixed(2));
      zoomAt(nextK, undefined, undefined, container || internalState.boundContainer);
      return internalState.lastCompiled || render(state || internalState.lastHostState, container || internalState.boundContainer, host || internalState.lastHost);
    },
    fitView(state, container, host) {
      internalState.zoom = 1;
      internalState.tx = 0;
      internalState.ty = 0;
      internalState.hasUserCamera = false;
      applyMermaidCameraTransform(container || internalState.boundContainer);
      return internalState.lastCompiled || render(state || internalState.lastHostState, container || internalState.boundContainer, host || internalState.lastHost);
    },
    getDsl,
    getMermaidSource: getDsl,
    getLastCompiled() {
      return internalState.lastCompiled;
    },
    getNodeBySyntheticId,
    showHoverForNode,
    hideHoverBox,
    drillDownNode,
    drillDownBucket: setBucketPage,
    setBucketPage,
    handleDelegatedClick,
    handleDelegatedHover
  };

  // Auto-register with NaxMapHost when loaded
  const hostMod = getHostModule();
  if (hostMod && typeof hostMod.registerRenderer === 'function') {
    hostMod.registerRenderer('mermaid', NaxMermaidRenderer);
  }

  return NaxMermaidRenderer;
});

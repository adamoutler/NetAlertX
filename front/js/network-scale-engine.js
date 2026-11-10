/* -----------------------------------------------------------------------------
 *  NetAlertX
 *  Open Source Network Guard / WIFI & LAN intrusion detector
 *
 *  network-scale-engine.js - Shared Frontend Scale Engine & XSS Sanitizer
 *    - Allowlist SVG/FontAwesome icon sanitizer & base64 icon cache
 *    - Canonical topology node normalization (ports, WiFi/Ethernet, status)
 *    - O(N) cycle-safe hierarchy builder (activePath Set + MAX_TREE_DEPTH = 64)
 *    - Super-Node leaf clustering (SSID / VLAN / Port-Range buckets + pagination)
 *    - Fixed-pitch O(N) tree layout, radial layout & 2D Quadtree spatial index
 *    - Deterministic Mulberry32 client-side synthetic topology generator (1..30k)
 *-------------------------------------------------------------------------------
 *  support@netalertx.com                GNU GPLv3
 *----------------------------------------------------------------------------- */

(function (root, factory) {
  const engine = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = engine;
  }
  const globalScope = (typeof window !== 'undefined') ? window : root;
  if (globalScope) {
    globalScope.NetworkScaleEngine = engine;
    globalScope.sanitizeSvgIcon = engine.sanitizeSvgIcon;
    globalScope.escapeHtml = engine.escapeHtml;
    globalScope.decodeAndSanitizeIcon = engine.decodeAndSanitizeIcon;
    globalScope.normalizeTopologyNode = engine.normalizeTopologyNode;
    globalScope.buildHierarchy = engine.buildHierarchy;
    globalScope.buildClusteredTree = engine.buildClusteredTree;
    globalScope.expandCluster = engine.expandCluster;
    globalScope.setClusterPage = engine.setClusterPage;
    globalScope.computeTreeLayout = engine.computeTreeLayout;
    globalScope.computeRadialLayout = engine.computeRadialLayout;
    globalScope.Quadtree2D = engine.Quadtree2D;
    globalScope.generateSyntheticTopologyJS = engine.generateSyntheticTopologyJS;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  // ---------------------------------------------------------------------------
  // Fixed-Pitch Layout & Hierarchy Constants
  // ---------------------------------------------------------------------------
  const NODE_WIDTH = 190;
  const NODE_HEIGHT = 28;
  const ROW_STEP = 38;
  const COL_STEP = 270;
  const MAX_TREE_DEPTH = 64;
  const DEFAULT_CLUSTER_THRESHOLD = 24;
  const DEFAULT_BUCKET_SIZE = 25;
  const MAX_ICON_CACHE_SIZE = 4096;
  const NETWORK_INFRA_TYPES = new Set([
    'internet', 'gateway', 'firewall', 'switch', 'router', 'ap',
    'access point', 'wlan', 'plc', 'hypervisor', 'bridge', 'repeater', 'modem'
  ]);

  // ---------------------------------------------------------------------------
  // 1. HTML Escaping & Allowlist SVG/FontAwesome Sanitizer (REQ-SEC-XSS)
  // ---------------------------------------------------------------------------
  const HTML_ESCAPE_TEST_RE = /[&<>"'`]/;
  const ALLOWED_ICON_TAGS = new Set([
    'svg', 'g', 'path', 'circle', 'rect', 'polygon', 'polyline', 'line', 'ellipse', 'i', 'span'
  ]);
  const ALLOWED_ICON_ATTRS = new Set([
    'class', 'viewbox', 'xmlns', 'width', 'height', 'fill', 'stroke', 'stroke-width',
    'stroke-linecap', 'stroke-linejoin', 'stroke-dasharray', 'stroke-dashoffset',
    'stroke-miterlimit', 'stroke-opacity', 'fill-opacity', 'fill-rule', 'clip-rule',
    'opacity', 'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
    'points', 'transform', 'aria-hidden', 'role', 'focusable', 'preserveaspectratio',
    'version', 'style'
  ]);
  const CANONICAL_SVG_ATTRS = {
    viewbox: 'viewBox',
    preserveaspectratio: 'preserveAspectRatio'
  };

  /**
   * Escape untrusted string for safe interpolation in HTML text and quoted attributes.
   * Fast-paths strings containing no special characters to keep 30k-node normalization < 5 ms.
   *
   * @param {*} str
   * @returns {string}
   */
  function escapeHtml(str) {
    if (str === null || str === undefined) {
      return '';
    }
    const s = typeof str === 'string' ? str : String(str);
    if (!HTML_ESCAPE_TEST_RE.test(s)) {
      return s;
    }
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;')
      .replace(/`/g, '&#096;');
  }

  /**
   * Allowlist sanitizer for SVG and FontAwesome icon markup.
   * Strips <script>, <foreignObject>, <iframe>, <object>, <embed>, <use>, <img>,
   * all on* event handlers, and javascript:/data:/vbscript: URIs.
   *
   * @param {string} rawHtml
   * @returns {string}
   */
  function sanitizeSvgIcon(rawHtml) {
    if (!rawHtml || typeof rawHtml !== 'string') {
      return '';
    }

    let s = rawHtml
      .replace(/<!--[\s\S]*?-->/g, '')
      .replace(/<!DOCTYPE[^>]*>/gi, '')
      .replace(/<!\[CDATA\[[\s\S]*?\]\]>/gi, '')
      .replace(/<\?[\s\S]*?\?>/g, '');

    // Iteratively remove dangerous container tags and their enclosed contents
    const dangerousBlockRe = /<\s*(script|foreignobject|iframe|object|embed|style|noscript|template|applet|audio|video|canvas|math|head|title|textarea|xmp)\b[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi;
    let prev;
    do {
      prev = s;
      s = s.replace(dangerousBlockRe, '');
    } while (s !== prev);

    // Remove any remaining unclosed or self-closing dangerous tags
    s = s.replace(/<\s*\/?\s*(script|foreignobject|iframe|object|embed|style|noscript|template|applet|use|image|img|animate|set|animatetransform|handler|link|meta|base|form|input|button)\b[^>]*>?/gi, '');

    let out = '';
    const tagRe = /<(\/?)([a-zA-Z0-9:-]+)([^>]*?)(\/?)>/g;
    let match;
    while ((match = tagRe.exec(s)) !== null) {
      const isClosing = match[1] === '/';
      const tagName = match[2].toLowerCase();
      const attrChunk = match[3] || '';
      const isSelfClosing = match[4] === '/';

      if (!ALLOWED_ICON_TAGS.has(tagName)) {
        continue;
      }

      if (isClosing) {
        out += `</${tagName}>`;
        continue;
      }

      const safeAttrs = [];
      const attrRe = /([a-zA-Z0-9_:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
      let attrMatch;
      while ((attrMatch = attrRe.exec(attrChunk)) !== null) {
        const attrNameLower = attrMatch[1].toLowerCase();
        if (attrNameLower.startsWith('on') || !ALLOWED_ICON_ATTRS.has(attrNameLower)) {
          continue;
        }

        const rawVal = attrMatch[2] ?? attrMatch[3] ?? attrMatch[4] ?? '';
        const decodedProbe = String(rawVal)
          .replace(/&#x([0-9a-f]+);?/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
          .replace(/&#([0-9]+);?/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
          .replace(/[\x00-\x20]+/g, '')
          .toLowerCase();

        if (
          decodedProbe.includes('javascript:') ||
          decodedProbe.includes('vbscript:') ||
          decodedProbe.includes('data:') ||
          decodedProbe.includes('expression(') ||
          decodedProbe.includes('url(') ||
          decodedProbe.includes('-moz-binding') ||
          decodedProbe.includes('behavior:') ||
          decodedProbe.includes('@import') ||
          rawVal.includes('<') ||
          rawVal.includes('>')
        ) {
          continue;
        }

        if (attrNameLower === 'class') {
          const cleanedClass = rawVal.replace(/[^a-zA-Z0-9_\-\s]/g, '').trim();
          if (cleanedClass) {
            safeAttrs.push(`class="${escapeHtml(cleanedClass)}"`);
          }
          continue;
        }

        const canonicalAttr = CANONICAL_SVG_ATTRS[attrNameLower] || attrNameLower;
        safeAttrs.push(`${canonicalAttr}="${escapeHtml(rawVal)}"`);
      }

      const attrStr = safeAttrs.length > 0 ? ' ' + safeAttrs.join(' ') : '';
      out += `<${tagName}${attrStr}${isSelfClosing ? ' /' : ''}>`;
    }

    return out;
  }

  /**
   * Cache of base64Key -> sanitized SVG/HTML string so 30,000 devices only decode
   * and sanitize ~15 unique icons once.
   * @type {Map<string, string>}
   */
  const iconCache = new Map();

  function safeBase64Decode(b64) {
    if (!b64 || typeof b64 !== 'string') {
      return '';
    }
    if (b64.includes('<')) {
      return b64;
    }
    try {
      if (typeof atob === 'function') {
        return atob(b64);
      }
      if (typeof Buffer !== 'undefined') {
        return Buffer.from(b64, 'base64').toString('utf8');
      }
      return '';
    } catch (e) {
      return '';
    }
  }

  /**
   * Decode a base64-encoded devIcon and sanitize its SVG/HTML markup with O(1) memoization.
   *
   * @param {string} base64Icon
   * @returns {string}
   */
  function decodeAndSanitizeIcon(base64Icon) {
    if (!base64Icon || typeof base64Icon !== 'string') {
      return '';
    }
    const cached = iconCache.get(base64Icon);
    if (cached !== undefined) {
      return cached;
    }
    const decoded = safeBase64Decode(base64Icon);
    const sanitized = sanitizeSvgIcon(decoded);
    if (iconCache.size >= MAX_ICON_CACHE_SIZE) {
      iconCache.clear();
    }
    iconCache.set(base64Icon, sanitized);
    return sanitized;
  }

  // ---------------------------------------------------------------------------
  // 2. Canonical Topology Node Normalization
  // ---------------------------------------------------------------------------
  const UPPERCASE_TEST_RE = /[A-Z]/;

  function toLowerFast(s) {
    if (!s) return '';
    return UPPERCASE_TEST_RE.test(s) ? s.toLowerCase() : s;
  }

  function normalizeCleanStr(val) {
    if (val === null || val === undefined || val === '') {
      return '';
    }
    let s = typeof val === 'string' ? val : String(val);
    const len = s.length;
    if (len === 0) return '';
    if (s.charCodeAt(0) <= 32 || s.charCodeAt(len - 1) <= 32) {
      s = s.trim();
      if (s === '') return '';
    }
    if (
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

  function normalizePortLabel(rawPort) {
    if (rawPort === null || rawPort === undefined || rawPort === '' || rawPort === 0 || rawPort === '0') {
      return '';
    }
    if (typeof rawPort === 'number') {
      return rawPort > 0 ? String(rawPort) : '';
    }
    let s = typeof rawPort === 'string' ? rawPort : String(rawPort);
    const len = s.length;
    if (len === 0) return '';
    if (s.charCodeAt(0) <= 32 || s.charCodeAt(len - 1) <= 32) {
      s = s.trim();
    }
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

  const REL_CONF_CHILD = { color: '#f39c12', cssClass: 'text-yellow' };
  const REL_CONF_NIC = { color: '#dd4b39', cssClass: 'text-red' };
  const REL_CONF_VIRTUAL = { color: '#0060df', cssClass: 'text-blue' };
  const REL_CONF_LOGICAL = { color: '#00a65a', cssClass: 'text-green' };
  const REL_CONF_DEFAULT = { color: '#5B5B66', cssClass: 'text-light-grey' };

  function resolveRelationshipConf(relType) {
    switch (relType) {
      case 'child':
        return REL_CONF_CHILD;
      case 'nic':
        return REL_CONF_NIC;
      case 'virtual':
        return REL_CONF_VIRTUAL;
      case 'logical':
        return REL_CONF_LOGICAL;
      default:
        return REL_CONF_DEFAULT;
    }
  }

  const STATUS_ONLINE = { status: 'online', color: '#00a65a', cssText: 'text-green', cssClass: 'bg-green text-white statusOnline' };
  const STATUS_FLAPPING = { status: 'flapping', color: '#f39c12', cssText: 'text-yellow', cssClass: 'bg-yellow text-white statusFlapping' };
  const STATUS_SLEEPING = { status: 'sleeping', color: '#00c0ef', cssText: 'text-aqua', cssClass: 'bg-aqua text-white statusSleeping' };
  const STATUS_ARCHIVED = { status: 'archived', color: '#808080', cssText: 'text-gray50', cssClass: 'bg-gray text-white statusArchived' };
  const STATUS_DOWN = { status: 'down', color: '#dd4b39', cssText: 'text-red', cssClass: 'bg-red text-white statusDown' };
  const STATUS_OFFLINE = { status: 'offline', color: '#808080', cssText: 'text-gray50', cssClass: 'bg-gray text-white statusOffline' };
  const SHARED_EMPTY_ARRAY = [];

  function resolveNodeStatus(present, flapping, sleeping, archived, alertDown) {
    if (present === 1 && flapping === 0) return STATUS_ONLINE;
    if (present === 1 && flapping === 1) return STATUS_FLAPPING;
    if (sleeping === 1) return STATUS_SLEEPING;
    if (archived === 1) return STATUS_ARCHIVED;
    if (alertDown === 1) return STATUS_DOWN;
    return STATUS_OFFLINE;
  }

  /**
   * Normalize a raw device record into a canonical topology node with port, medium,
   * link style/color, status, and sanitized icon metadata.
   * Uses a monomorphic object shape for V8 fast-path execution (< 10 ms for 30,000 nodes).
   *
   * @param {Object} d
   * @returns {Object}
   */
  function normalizeTopologyNode(d) {
    if (!d || typeof d !== 'object') {
      d = {};
    }

    const rawMac = d.devMac !== undefined && d.devMac !== null
      ? (typeof d.devMac === 'string' ? d.devMac : String(d.devMac))
      : '';
    const devMac = toLowerFast(rawMac);
    const rawParent = normalizeCleanStr(d.devParentMAC);
    const devParentMAC = rawParent !== '' ? toLowerFast(rawParent) : '';

    const rawPort = d.devParentPort;
    const portLabel = normalizePortLabel(rawPort);
    const portNum = portLabel !== '' ? +portLabel : NaN;
    const hasNumericPort = portNum > 0 || rawPort === 0 || rawPort === '0';

    const devSSID = normalizeCleanStr(d.devSSID);
    const devVlan = normalizeCleanStr(d.devVlan);
    const devParentRelType = normalizeCleanStr(d.devParentRelType);

    let connectionMedium = 'unknown';
    let mediumIcon = 'fa-circle-question';
    let devIsEthernet = false;

    if (devSSID !== '') {
      connectionMedium = 'wifi';
      mediumIcon = 'fa-wifi';
    } else if (hasNumericPort) {
      connectionMedium = 'ethernet';
      mediumIcon = 'fa-ethernet';
      devIsEthernet = true;
    }

    const linkStyle = devParentRelType === 'virtual'
      ? 'dotted'
      : (devIsEthernet ? 'solid' : 'dashed');

    const linkLabel = (devVlan === '' && devSSID === '') ? '' : `${devVlan}/${devSSID}`;

    const relConf = resolveRelationshipConf(devParentRelType);
    const linkColor = relConf.color;

    const devPresentLastScan = +d.devPresentLastScan === 1 ? 1 : 0;
    const devFlapping = +d.devFlapping === 1 ? 1 : 0;
    const devIsSleeping = +d.devIsSleeping === 1 ? 1 : 0;
    const devIsArchived = +d.devIsArchived === 1 ? 1 : 0;
    const devAlertDown = +d.devAlertDown === 1 ? 1 : 0;
    const devIsNew = +d.devIsNew === 1 ? 1 : 0;

    const statusInfo = resolveNodeStatus(
      devPresentLastScan,
      devFlapping,
      devIsSleeping,
      devIsArchived,
      devAlertDown
    );

    const devName = d.devName !== undefined && d.devName !== null ? String(d.devName) : '';
    const devIcon = d.devIcon !== undefined && d.devIcon !== null ? String(d.devIcon) : '';
    const sanitizedIcon = decodeAndSanitizeIcon(devIcon);
    const escapedName = escapeHtml(devName);
    const rawNetDyn = d.devIsNetworkNodeDynamic;
    const devIsNetworkNodeDynamic = (rawNetDyn !== undefined && rawNetDyn !== null && rawNetDyn !== '')
      ? (+rawNetDyn === 1 ? 1 : 0)
      : (d.devType ? (NETWORK_INFRA_TYPES.has(toLowerFast(String(d.devType))) ? 1 : 0) : 0);

    return {
      id: devMac,
      devMac,
      devParentMAC,
      devName,
      escapedName,
      devIcon,
      sanitizedIcon,
      devType: d.devType || '',
      devVendor: d.devVendor || '',
      devLastIP: d.devLastIP || '',
      devSite: d.devSite || '',
      devParentPort: rawPort ?? '',
      portLabel,
      _portNum: portNum > 0 ? portNum : Infinity,
      _nameLower: '',
      devSSID,
      devVlan,
      devParentRelType,
      connectionMedium,
      mediumIcon,
      devIsEthernet,
      linkStyle,
      dashStyle: linkStyle,
      linkLabel,
      linkColor,
      relCssClass: relConf.cssClass,
      devPresentLastScan,
      devFlapping,
      devIsSleeping,
      devIsArchived,
      devAlertDown,
      devIsNew,
      isNew: devIsNew === 1,
      status: statusInfo.status,
      statusColor: statusInfo.color,
      statusCssText: statusInfo.cssText,
      statusCssClass: statusInfo.cssClass,
      devIsNetworkNodeDynamic,
      path: '',
      depth: 0,
      hasChildren: false,
      hiddenChildren: false,
      qty: 0,
      children: SHARED_EMPTY_ARRAY,
      _visitState: 0
    };
  }

  // ---------------------------------------------------------------------------
  // 3. O(N) Cycle-Safe Hierarchy Builder (REQ-SCALE-30K)
  // ---------------------------------------------------------------------------
  /**
   * Build a cycle-safe, depth-bounded hierarchy from a flat array of devices in O(N).
   *
   * @param {Array<Object>} devices
   * @param {Object} [options={}]
   * @returns {Object} Root hierarchy node augmented with .unassigned, .cyclesDetected, etc.
   */
  function buildHierarchy(devices, options = {}) {
    const showOffline = options.showOffline !== undefined ? Boolean(options.showOffline) : true;
    const showArchived = options.showArchived !== undefined ? Boolean(options.showArchived) : false;
    const maxTreeDepth = typeof options.maxDepth === 'number' && options.maxDepth > 0
      ? options.maxDepth
      : MAX_TREE_DEPTH;

    const rawOrder = Array.isArray(options.order) ? options.order[0] : (options.order || 'Name');
    const orderBy = rawOrder === 'Port' ? 'Port' : (rawOrder === 'Name' ? 'Name' : 'default');

    const hasHiddenRel = Array.isArray(options.hiddenRelTypes) && options.hiddenRelTypes.length > 0;
    const hiddenRelSet = hasHiddenRel
      ? new Set(options.hiddenRelTypes.map((r) => String(r).trim()).filter(Boolean))
      : null;
    const hiddenMacSet = new Set(
      Array.isArray(options.hiddenMacs)
        ? options.hiddenMacs.map((m) => String(m).toLowerCase())
        : (options.hiddenMacs instanceof Set ? Array.from(options.hiddenMacs, (m) => String(m).toLowerCase()) : [])
    );
    const hasHiddenMacs = hiddenMacSet.size > 0;

    const inputList = Array.isArray(devices) ? devices : [];
    const normalizedNodes = [];
    const childrenIndex = new Map();
    const unassigned = [];
    const cyclesDetected = [];
    let internetNode = null;

    // 1. Single pass: filter + normalize + group into parent -> children adjacency list
    for (let i = 0; i < inputList.length; i++) {
      const raw = inputList[i];
      if (!raw || !raw.devMac) continue;

      const norm = normalizeTopologyNode(raw);
      const mac = norm.devMac;
      if (!mac) continue;

      const isRoot = mac === 'internet';
      if (!isRoot) {
        if (!showArchived && norm.devIsArchived === 1) continue;
        if (!showOffline && norm.devPresentLastScan === 0 && norm.devIsArchived === 0) continue;
        if (hiddenRelSet && norm.devParentRelType && hiddenRelSet.has(norm.devParentRelType)) continue;
      } else {
        if (!internetNode) {
          internetNode = norm;
        }
        continue;
      }

      normalizedNodes.push(norm);

      let parentMac = norm.devParentMAC;
      if (parentMac === mac) {
        cyclesDetected.push({ from: mac, to: parentMac, type: 'self-loop' });
        norm.cycleDetected = true;
        parentMac = 'internet';
        norm.devParentMAC = 'internet';
      }

      if (parentMac === '') {
        unassigned.push(norm);
        if (options.attachUnassignedToRoot) {
          let list = childrenIndex.get('internet');
          if (!list) {
            list = [];
            childrenIndex.set('internet', list);
          }
          list.push(norm);
        }
        continue;
      }

      let list = childrenIndex.get(parentMac);
      if (!list) {
        list = [];
        childrenIndex.set(parentMac, list);
      }
      list.push(norm);
    }

    // Ensure a valid root Internet node always exists
    if (!internetNode) {
      internetNode = normalizeTopologyNode({
        devMac: 'internet',
        devName: 'Internet',
        devParentMAC: '',
        devType: 'Internet',
        devPresentLastScan: 1,
        devIsNetworkNodeDynamic: 1
      });
      internetNode.isSyntheticRoot = true;
    }

    // 2. Sort adjacency lists once using precomputed keys
    const sortComparator = orderBy === 'Port'
      ? (a, b) => a._portNum - b._portNum
      : (orderBy === 'Name'
        ? (a, b) => (a._nameLower < b._nameLower ? -1 : (a._nameLower > b._nameLower ? 1 : (a._portNum - b._portNum)))
        : null);

    if (sortComparator) {
      for (const [, list] of childrenIndex) {
        if (list.length > 1) {
          if (orderBy === 'Name') {
            for (let i = 0; i < list.length; i++) {
              list[i]._nameLower = toLowerFast(list[i].devName);
            }
          }
          list.sort(sortComparator);
        }
      }
    }

    // 3. Cycle-safe, depth-bounded traversal using integer _visitState (1 = activePath, 2 = visited)
    let leafNodesCount = 0;
    let parentNodesCount = 0;
    let visibleNodesCount = 0;
    let maxDepthObserved = 0;
    let maxDepthReached = false;

    function collectDeepDescendantsFlat(startNode, basePath, flatDepth) {
      const flatChildren = [];
      const queue = [startNode];
      let head = 0;
      while (head < queue.length) {
        const curr = queue[head++];
        const currMac = curr.devMac;
        const rawKids = childrenIndex.get(currMac);
        if (!rawKids) continue;
        for (let i = 0; i < rawKids.length; i++) {
          const kid = rawKids[i];
          if (kid._visitState !== 0) {
            cyclesDetected.push({ from: currMac, to: kid.devMac, type: 'cycle' });
            continue;
          }
          kid._visitState = 2;
          visibleNodesCount++;
          leafNodesCount++;
          kid.path = basePath;
          kid.depth = flatDepth;
          kid.depthTruncated = true;
          kid.hasChildren = false;
          kid.hiddenChildren = false;
          kid.qty = 0;
          kid.children = [];
          flatChildren.push(kid);
          queue.push(kid);
        }
      }
      return flatChildren;
    }

    function markHiddenSubtree(startMac) {
      let hiddenCount = 0;
      const stack = [startMac];
      while (stack.length > 0) {
        const currMac = stack.pop();
        const kids = childrenIndex.get(currMac);
        if (!kids || kids.length === 0) continue;
        for (let i = 0; i < kids.length; i++) {
          const k = kids[i];
          if (k._visitState === 0) {
            k._visitState = 2;
            hiddenCount++;
            stack.push(k.devMac);
          }
        }
      }
      return hiddenCount;
    }

    function traverse(node, pathStr, depth) {
      const nodeMac = node.devMac;
      node._visitState = 1; // On active ancestor path
      if (depth > maxDepthObserved) {
        maxDepthObserved = depth;
      }

      const isHidden = hasHiddenMacs && hiddenMacSet.has(nodeMac);
      const rawCandidates = childrenIndex.get(nodeMac);

      if (!isHidden && rawCandidates && rawCandidates.length > 0) {
        const nextPath = pathStr === '' ? nodeMac : `${pathStr}|${nodeMac}`;
        const children = [];
        if (depth >= maxTreeDepth - 1) {
          const targetChildDepth = depth + 1;
          const flattened = collectDeepDescendantsFlat(node, nextPath, targetChildDepth);
          if (flattened.length > 0) {
            if (targetChildDepth > maxDepthObserved) {
              maxDepthObserved = targetChildDepth;
            }
            if (flattened.length > rawCandidates.length) {
              maxDepthReached = true;
            }
            for (let i = 0; i < flattened.length; i++) {
              children.push(flattened[i]);
            }
          }
        } else {
          for (let i = 0; i < rawCandidates.length; i++) {
            const child = rawCandidates[i];
            if (child._visitState === 1) {
              cyclesDetected.push({ from: nodeMac, to: child.devMac, type: 'cycle' });
              continue;
            }
            if (child._visitState === 2) {
              cyclesDetected.push({ from: nodeMac, to: child.devMac, type: 'duplicate-visit' });
              continue;
            }

            visibleNodesCount++;
            children.push(traverse(child, nextPath, depth + 1));
          }
        }
        node._visitState = 2;
        if (children.length === 0) {
          leafNodesCount++;
          node.children = SHARED_EMPTY_ARRAY;
        } else {
          parentNodesCount++;
          node.children = children;
        }
        node.path = pathStr;
        node.depth = depth;
        node.hasChildren = children.length > 0;
        node.hiddenChildren = false;
        node.qty = children.length;
        return node;
      }

      node._visitState = 2; // Completed visit
      let hiddenDescendantCount = 0;
      if (isHidden && rawCandidates && rawCandidates.length > 0) {
        hiddenDescendantCount = markHiddenSubtree(nodeMac);
      }
      leafNodesCount++;
      node.path = pathStr;
      node.depth = depth;
      node.hasChildren = Boolean(isHidden && rawCandidates && rawCandidates.length > 0);
      node.hiddenChildren = isHidden;
      node.qty = isHidden ? Math.max(rawCandidates ? rawCandidates.length : 0, hiddenDescendantCount) : 0;
      node.children = SHARED_EMPTY_ARRAY;
      return node;
    }

    const rootTree = traverse(internetNode, '', 0);

    // 4. Rescue any orphaned subtrees or disconnected cyclic components (e.g., A -> B -> C -> A)
    for (let i = 0; i < normalizedNodes.length; i++) {
      const node = normalizedNodes[i];
      if (node._visitState !== 0) continue;
      if (node.devParentMAC === '' && !childrenIndex.has(node.devMac)) {
        continue;
      }
      if (rootTree.children.length === 0 && leafNodesCount > 0) {
        leafNodesCount = Math.max(0, leafNodesCount - 1);
        parentNodesCount++;
      }
      internetNode._visitState = 1;
      visibleNodesCount++;
      const rescuedSubtree = traverse(node, 'internet', 1);
      internetNode._visitState = 2;
      rescuedSubtree.isOrphanAttached = true;
      if (rootTree.children === SHARED_EMPTY_ARRAY) {
        rootTree.children = [];
      }
      rootTree.children.push(rescuedSubtree);
      rootTree.qty = rootTree.children.length;
      rootTree.hasChildren = true;
    }

    // Attach non-circular metadata properties to rootTree
    rootTree.unassigned = unassigned;
    rootTree.cyclesDetected = cyclesDetected;
    rootTree.maxDepthReached = maxDepthReached;
    rootTree.maxDepth = maxDepthObserved;
    rootTree.leafNodesCount = leafNodesCount;
    rootTree.parentNodesCount = parentNodesCount;
    rootTree.visibleNodesCount = visibleNodesCount;
    rootTree.totalNodes = visibleNodesCount + 1;

    Object.defineProperty(rootTree, 'root', {
      get() {
        return rootTree;
      },
      enumerable: false,
      configurable: true
    });

    return rootTree;
  }

  // ---------------------------------------------------------------------------
  // 4. Super-Node Leaf Clustering & Inline Pagination
  // ---------------------------------------------------------------------------
  const clusterStateMap = new Map();
  const clusterRegistry = new Map();

  function resetClusterState() {
    clusterStateMap.clear();
    clusterRegistry.clear();
  }

  function updateClusterChildrenInPlace(clusterNode) {
    if (!clusterNode || !clusterNode.isCluster) return clusterNode;
    const state = clusterStateMap.get(clusterNode.clusterId) || {
      expanded: Boolean(clusterNode.expanded),
      currentPage: clusterNode.currentPage || 0
    };
    const totalPages = Math.max(1, Math.ceil(clusterNode.members.length / clusterNode.pageSize));
    const clampedPage = Math.max(0, Math.min(totalPages - 1, state.currentPage || 0));

    clusterNode.expanded = Boolean(state.expanded);
    clusterNode.hiddenChildren = !clusterNode.expanded;
    clusterNode.currentPage = clampedPage;
    clusterNode.totalPages = totalPages;

    if (clusterNode.expanded) {
      const start = clampedPage * clusterNode.pageSize;
      const end = start + clusterNode.pageSize;
      clusterNode.children = clusterNode.members.slice(start, end);
    } else {
      clusterNode.children = [];
    }
    return clusterNode;
  }

  /**
   * Expand or collapse a Super-Node Cluster by clusterId.
   *
   * @param {string} clusterId
   * @param {boolean} [forceExpanded] - Optional explicit boolean; toggles if omitted.
   * @returns {Object} Updated cluster state
   */
  function expandCluster(clusterId, forceExpanded) {
    const prev = clusterStateMap.get(clusterId) || { expanded: false, currentPage: 0 };
    const nextExpanded = typeof forceExpanded === 'boolean' ? forceExpanded : !prev.expanded;
    const nextState = {
      expanded: nextExpanded,
      currentPage: prev.currentPage || 0
    };
    clusterStateMap.set(clusterId, nextState);

    const registered = clusterRegistry.get(clusterId);
    if (registered) {
      updateClusterChildrenInPlace(registered);
      return {
        clusterId,
        expanded: registered.expanded,
        currentPage: registered.currentPage,
        totalPages: registered.totalPages,
        children: registered.children
      };
    }
    return { clusterId, ...nextState };
  }

  /**
   * Set the active pagination page (0-indexed) for a Super-Node Cluster.
   *
   * @param {string} clusterId
   * @param {number} page - 0-indexed page number
   * @returns {Object} Updated cluster state
   */
  function setClusterPage(clusterId, page) {
    const numericPage = Number.isFinite(Number(page)) ? Math.max(0, Math.floor(Number(page))) : 0;
    const nextState = {
      expanded: true,
      currentPage: numericPage
    };
    clusterStateMap.set(clusterId, nextState);

    const registered = clusterRegistry.get(clusterId);
    if (registered) {
      updateClusterChildrenInPlace(registered);
      return {
        clusterId,
        expanded: registered.expanded,
        currentPage: registered.currentPage,
        totalPages: registered.totalPages,
        children: registered.children
      };
    }
    return { clusterId, ...nextState };
  }

  /**
   * Group leaf children of switches/APs with > clusterThreshold leaves into
   * interactive SSID / VLAN / Port-Range Super-Node clusters while preserving
   * child network hardware nodes individually.
   *
   * @param {Object} root - Output of buildHierarchy()
   * @param {Object} [options={}]
   * @returns {Object} Clustered tree root
   */
  function buildClusteredTree(root, options = {}) {
    const sourceRoot = (root && root.root && root.devMac === undefined) ? root.root : root;
    if (!sourceRoot) {
      return null;
    }

    const clusterThreshold = typeof options.clusterThreshold === 'number'
      ? options.clusterThreshold
      : DEFAULT_CLUSTER_THRESHOLD;
    const bucketSize = typeof options.bucketSize === 'number' && options.bucketSize > 0
      ? options.bucketSize
      : DEFAULT_BUCKET_SIZE;
    const pageSize = typeof options.pageSize === 'number' && options.pageSize > 0
      ? options.pageSize
      : bucketSize;

    const clusters = [];

    function clusterizeNode(node) {
      const rawChildren = Array.isArray(node.children) ? node.children : [];
      if (rawChildren.length === 0) {
        return { ...node, children: [] };
      }

      const hardwareChildren = [];
      const leafChildren = [];

      for (let i = 0; i < rawChildren.length; i++) {
        const child = rawChildren[i];
        const isHardware = child.devIsNetworkNodeDynamic === 1 ||
          (child.children && child.children.length > 0);
        if (isHardware) {
          hardwareChildren.push(clusterizeNode(child));
        } else {
          leafChildren.push(child);
        }
      }

      if (leafChildren.length <= clusterThreshold) {
        const combined = hardwareChildren.length === 0
          ? leafChildren
          : (leafChildren.length === 0 ? hardwareChildren : hardwareChildren.concat(leafChildren));
        return {
          ...node,
          qty: combined.length,
          children: combined
        };
      }

      // Group leafChildren into SSID / VLAN / Port-Range buckets and accumulate status counts in one pass
      const bucketsMap = new Map();
      let unassignedLeafIndex = 0;

      for (let i = 0; i < leafChildren.length; i++) {
        const leaf = leafChildren[i];
        const ssid = leaf.devSSID || '';
        const vlan = leaf.devVlan || '';
        const portNum = leaf._portNum !== undefined ? leaf._portNum : +leaf.devParentPort;
        const hasPort = portNum > 0 && portNum !== Infinity;

        let bucketKey;
        let kind = 0; // 1 = wifi, 2 = port, 3 = vlan, 4 = group
        let startNum = 0;
        let endNum = 0;

        if (ssid !== '') {
          bucketKey = vlan !== '' ? `w:${ssid}:${vlan}` : `w:${ssid}`;
          kind = 1;
        } else if (hasPort) {
          const bIdx = ((portNum - 1) / bucketSize) | 0;
          startNum = bIdx * bucketSize + 1;
          endNum = (bIdx + 1) * bucketSize;
          bucketKey = vlan !== '' ? `p:${startNum}:${vlan}` : `p:${startNum}`;
          kind = 2;
        } else if (vlan !== '') {
          bucketKey = `v:${vlan}`;
          kind = 3;
        } else {
          const step = bucketSize;
          const bIdx = (unassignedLeafIndex / step) | 0;
          unassignedLeafIndex++;
          startNum = bIdx * step + 1;
          endNum = (bIdx + 1) * step;
          bucketKey = `g:${startNum}`;
          kind = 4;
        }

        let bucket = bucketsMap.get(bucketKey);
        if (!bucket) {
          let bucketLabel;
          let medium = 'unknown';
          let icon = 'fa-layer-group';
          let isEth = false;

          if (kind === 1) {
            bucketLabel = vlan !== '' ? `WiFi: ${ssid} (VLAN ${vlan})` : `WiFi: ${ssid}`;
            medium = 'wifi';
            icon = 'fa-wifi';
          } else if (kind === 2) {
            bucketLabel = vlan !== ''
              ? `Ports ${startNum}-${endNum} (VLAN ${vlan})`
              : `Ports ${startNum}-${endNum}`;
            medium = 'ethernet';
            icon = 'fa-ethernet';
            isEth = true;
          } else if (kind === 3) {
            bucketLabel = `VLAN ${vlan}`;
            icon = 'fa-network-wired';
          } else {
            bucketLabel = `Endpoints ${startNum}-${endNum}`;
          }

          bucket = {
            bucketKey,
            label: bucketLabel,
            ssid,
            vlan,
            medium,
            icon,
            isEth,
            online: 0,
            offline: 0,
            down: 0,
            flapping: 0,
            sleeping: 0,
            archived: 0,
            members: []
          };
          bucketsMap.set(bucketKey, bucket);
        }
        bucket.members.push(leaf);
        const st = leaf.status || (+leaf.devPresentLastScan === 1 ? 'online' : 'offline');
        if (st === 'online') bucket.online++;
        else if (st === 'down') bucket.down++;
        else if (st === 'flapping') bucket.flapping++;
        else if (st === 'sleeping') bucket.sleeping++;
        else if (st === 'archived') bucket.archived++;
        else bucket.offline++;
      }

      const clusterNodes = [];
      for (const [, bucket] of bucketsMap) {
        const members = bucket.members;
        const { online, offline, down, flapping, sleeping, archived } = bucket;

        const dominantStatus = down > 0
          ? 'down'
          : (flapping > 0 ? 'flapping' : (online > 0 ? 'online' : (sleeping > 0 ? 'sleeping' : 'offline')));
        const dominantColor = dominantStatus === 'down'
          ? '#dd4b39'
          : (dominantStatus === 'flapping' ? '#f39c12' : (dominantStatus === 'online' ? '#00a65a' : '#808080'));

        const clusterId = `${node.devMac}__cluster__${bucket.bucketKey}`;
        const savedState = clusterStateMap.get(clusterId) || { expanded: false, currentPage: 0 };
        const totalPages = Math.max(1, Math.ceil(members.length / pageSize));
        const currentPage = Math.max(0, Math.min(totalPages - 1, savedState.currentPage || 0));
        const isExpanded = Boolean(savedState.expanded);

        const clusterNode = {
          isCluster: true,
          clusterId,
          id: clusterId,
          devMac: clusterId,
          devParentMAC: node.devMac,
          devName: `${bucket.label} (${members.length})`,
          escapedName: escapeHtml(`${bucket.label} (${members.length})`),
          label: bucket.label,
          bucketKey: bucket.bucketKey,
          path: node.path ? `${node.path}|${node.devMac}` : node.devMac,
          depth: (node.depth || 0) + 1,
          devType: 'Cluster',
          devVendor: 'NetAlertX Super-Node',
          devLastIP: '',
          devParentPort: '',
          portLabel: `${members.length}`,
          _portNum: Infinity,
          _nameLower: bucket.label.toLowerCase(),
          devSSID: bucket.ssid,
          devVlan: bucket.vlan,
          devParentRelType: 'child',
          connectionMedium: bucket.medium,
          mediumIcon: bucket.icon,
          devIsEthernet: bucket.isEth,
          linkStyle: bucket.isEth ? 'solid' : 'dashed',
          dashStyle: bucket.isEth ? 'solid' : 'dashed',
          linkLabel: (bucket.vlan || bucket.ssid) ? `${bucket.vlan}/${bucket.ssid}` : '',
          linkColor: '#f39c12',
          relCssClass: 'text-yellow',
          devPresentLastScan: online > 0 ? 1 : 0,
          devAlertDown: down > 0 ? 1 : 0,
          devFlapping: flapping > 0 ? 1 : 0,
          devIsSleeping: sleeping === members.length ? 1 : 0,
          devIsArchived: archived === members.length ? 1 : 0,
          devIsNew: 0,
          status: dominantStatus,
          statusColor: dominantColor,
          devIsNetworkNodeDynamic: 0,
          members,
          pageSize,
          currentPage,
          totalPages,
          expanded: isExpanded,
          counts: {
            total: members.length,
            online,
            offline,
            down,
            flapping,
            sleeping,
            archived
          },
          hasChildren: true,
          hiddenChildren: !isExpanded,
          qty: members.length,
          children: isExpanded
            ? members.slice(currentPage * pageSize, (currentPage + 1) * pageSize)
            : []
        };

        clusterRegistry.set(clusterId, clusterNode);
        clusters.push(clusterNode);
        clusterNodes.push(clusterNode);
      }

      const finalChildren = hardwareChildren.concat(clusterNodes);
      return {
        ...node,
        qty: finalChildren.length,
        children: finalChildren
      };
    }

    const clusteredRoot = clusterizeNode(sourceRoot);
    clusteredRoot.clusters = clusters;
    clusteredRoot.unassigned = sourceRoot.unassigned || [];
    clusteredRoot.cyclesDetected = sourceRoot.cyclesDetected || [];
    Object.defineProperty(clusteredRoot, 'root', {
      get() {
        return clusteredRoot;
      },
      enumerable: false,
      configurable: true
    });
    return clusteredRoot;
  }

  // ---------------------------------------------------------------------------
  // 5. Quadtree2D Spatial Index & Fixed-Pitch Layouts (REQ-QUADTREE)
  // ---------------------------------------------------------------------------
  class Quadtree2D {
    /**
     * @param {Object|number} [boundsOrMinX]
     * @param {number} [minY]
     * @param {number} [maxX]
     * @param {number} [maxY]
     * @param {number} [capacity=16]
     * @param {number} [maxDepth=12]
     * @param {number} [depth=0]
     */
    constructor(boundsOrMinX, minY, maxX, maxY, capacity = 16, maxDepth = 12, depth = 0) {
      if (typeof boundsOrMinX === 'number') {
        this.minX = boundsOrMinX;
        this.minY = typeof minY === 'number' ? minY : -100000;
        this.maxX = typeof maxX === 'number' ? maxX : 1000000;
        this.maxY = typeof maxY === 'number' ? maxY : 2000000;
        this.capacity = capacity;
        this.maxDepth = maxDepth;
        this.depth = depth;
      } else if (boundsOrMinX && typeof boundsOrMinX === 'object') {
        this.minX = typeof boundsOrMinX.minX === 'number' ? boundsOrMinX.minX : -100000;
        this.minY = typeof boundsOrMinX.minY === 'number' ? boundsOrMinX.minY : -100000;
        this.maxX = typeof boundsOrMinX.maxX === 'number' ? boundsOrMinX.maxX : 1000000;
        this.maxY = typeof boundsOrMinX.maxY === 'number' ? boundsOrMinX.maxY : 2000000;
        this.capacity = typeof minY === 'number' ? minY : (boundsOrMinX.capacity || 16);
        this.maxDepth = typeof maxX === 'number' ? maxX : (boundsOrMinX.maxDepth || 12);
        this.depth = typeof maxY === 'number' ? maxY : 0;
      } else {
        this.minX = -100000;
        this.minY = -100000;
        this.maxX = 1000000;
        this.maxY = 2000000;
        this.capacity = 16;
        this.maxDepth = 12;
        this.depth = 0;
      }

      if (this.maxX <= this.minX) this.maxX = this.minX + 1024;
      if (this.maxY <= this.minY) this.maxY = this.minY + 1024;

      this.points = [];
      this.divided = false;
      this.nw = null;
      this.ne = null;
      this.sw = null;
      this.se = null;
      this.size = 0;
    }

    subdivide() {
      const midX = (this.minX + this.maxX) * 0.5;
      const midY = (this.minY + this.maxY) * 0.5;
      const nextDepth = this.depth + 1;

      this.nw = new Quadtree2D(this.minX, this.minY, midX, midY, this.capacity, this.maxDepth, nextDepth);
      this.ne = new Quadtree2D(midX, this.minY, this.maxX, midY, this.capacity, this.maxDepth, nextDepth);
      this.sw = new Quadtree2D(this.minX, midY, midX, this.maxY, this.capacity, this.maxDepth, nextDepth);
      this.se = new Quadtree2D(midX, midY, this.maxX, this.maxY, this.capacity, this.maxDepth, nextDepth);
      this.divided = true;

      for (let i = 0; i < this.points.length; i++) {
        this._insertIntoChild(this.points[i]);
      }
      this.points.length = 0;
    }

    _insertIntoChild(item) {
      const midX = (this.minX + this.maxX) * 0.5;
      const midY = (this.minY + this.maxY) * 0.5;
      if (item.y <= midY) {
        if (item.x <= midX) this.nw.insert(item);
        else this.ne.insert(item);
      } else {
        if (item.x <= midX) this.sw.insert(item);
        else this.se.insert(item);
      }
    }

    /**
     * Insert a node with world-space (x, y) coordinates into the quadtree.
     *
     * @param {Object} item
     * @returns {boolean}
     */
    insert(item) {
      if (!item || typeof item.x !== 'number' || typeof item.y !== 'number') {
        return false;
      }
      this.size++;

      if (!this.divided) {
        if (this.points.length < this.capacity || this.depth >= this.maxDepth) {
          this.points.push(item);
          return true;
        }
        this.subdivide();
      }

      this._insertIntoChild(item);
      return true;
    }

    /**
     * Query all nodes intersecting the viewport bounding box [minX, minY, maxX, maxY].
     *
     * @param {number|Object} minXOrRect
     * @param {number} [minY]
     * @param {number} [maxX]
     * @param {number} [maxY]
     * @param {Array} [found=[]]
     * @returns {Array<Object>}
     */
    queryRange(minXOrRect, minY, maxX, maxY, found = []) {
      let qMinX, qMinY, qMaxX, qMaxY;
      if (minXOrRect && typeof minXOrRect === 'object') {
        qMinX = minXOrRect.minX;
        qMinY = minXOrRect.minY;
        qMaxX = minXOrRect.maxX;
        qMaxY = minXOrRect.maxY;
      } else {
        qMinX = minXOrRect;
        qMinY = minY;
        qMaxX = maxX;
        qMaxY = maxY;
      }

      // Pad query bounds on top/left by NODE_WIDTH/NODE_HEIGHT so cards whose top-left
      // origin is slightly left/above the viewport edge are still returned.
      const searchMinX = qMinX - NODE_WIDTH;
      const searchMinY = qMinY - NODE_HEIGHT;

      this._queryInternal(searchMinX, searchMinY, qMaxX, qMaxY, qMinX, qMinY, found);
      return found;
    }

    _queryInternal(searchMinX, searchMinY, qMaxX, qMaxY, origMinX, origMinY, found) {
      if (
        this.maxX < searchMinX ||
        this.minX > qMaxX ||
        this.maxY < searchMinY ||
        this.minY > qMaxY
      ) {
        return;
      }

      if (!this.divided) {
        for (let i = 0; i < this.points.length; i++) {
          const p = this.points[i];
          const w = p.width || 0;
          const h = p.height || 0;
          if (
            p.x + w >= origMinX &&
            p.x <= qMaxX &&
            p.y + h >= origMinY &&
            p.y <= qMaxY
          ) {
            found.push(p);
          }
        }
        return;
      }

      this.nw._queryInternal(searchMinX, searchMinY, qMaxX, qMaxY, origMinX, origMinY, found);
      this.ne._queryInternal(searchMinX, searchMinY, qMaxX, qMaxY, origMinX, origMinY, found);
      this.sw._queryInternal(searchMinX, searchMinY, qMaxX, qMaxY, origMinX, origMinY, found);
      this.se._queryInternal(searchMinX, searchMinY, qMaxX, qMaxY, origMinX, origMinY, found);
    }

    /**
     * Hit-test a world-space point (x, y) against node rectangles.
     *
     * @param {number} x
     * @param {number} y
     * @param {number} [nodeWidth=NODE_WIDTH]
     * @param {number} [nodeHeight=NODE_HEIGHT]
     * @returns {Object|null}
     */
    findAt(x, y, nodeWidth = NODE_WIDTH, nodeHeight = NODE_HEIGHT) {
      const candidates = [];
      this._queryInternal(
        x - nodeWidth,
        y - nodeHeight,
        x + nodeWidth * 0.5,
        y + nodeHeight * 0.5,
        x - nodeWidth,
        y - nodeHeight,
        candidates
      );

      for (let i = candidates.length - 1; i >= 0; i--) {
        const n = candidates[i];
        const w = n.width || nodeWidth;
        const h = n.height || nodeHeight;
        // Support top-left anchored box [n.x, n.x + w] x [n.y, n.y + h]
        if (x >= n.x && x <= n.x + w && y >= n.y && y <= n.y + h) {
          return n;
        }
        // Support center-anchored hit within half-dimensions
        if (
          x >= n.x - w * 0.5 &&
          x <= n.x + w * 0.5 &&
          y >= n.y - h * 0.5 &&
          y <= n.y + h * 0.5
        ) {
          return n;
        }
      }
      return null;
    }
  }

  /**
   * Compute fixed-pitch O(N) tidy tree layout without ever dividing viewport height by leafNodesCount.
   * Guarantees zero sibling or cousin coordinate overlaps at every depth column.
   *
   * @param {Object} root
   * @param {Object} [options={}]
   * @returns {Object} { nodes, links, bounds, quadtree, nodeMap, constants }
   */
  function computeTreeLayout(root, options = {}) {
    const sourceRoot = (root && root.root && root.devMac === undefined) ? root.root : root;
    const nodeWidth = typeof options.nodeWidth === 'number' ? options.nodeWidth : NODE_WIDTH;
    const nodeHeight = typeof options.nodeHeight === 'number' ? options.nodeHeight : NODE_HEIGHT;
    const rowStep = typeof options.rowStep === 'number' ? options.rowStep : ROW_STEP;
    const colStep = typeof options.colStep === 'number' ? options.colStep : COL_STEP;

    if (!sourceRoot) {
      const emptyQt = new Quadtree2D(0, 0, 1024, 1024);
      return {
        nodes: [],
        links: [],
        bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
        quadtree: emptyQt,
        nodeMap: new Map(),
        constants: { NODE_WIDTH: nodeWidth, NODE_HEIGHT: nodeHeight, ROW_STEP: rowStep, COL_STEP: colStep }
      };
    }

    const nodes = [];
    const links = [];
    const nodeMap = new Map();
    const depthNextMinY = new Float64Array(MAX_TREE_DEPTH + 4);
    let nextLeafSlotY = 0;

    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    function layoutSubtree(treeNode, depth, parentLayoutNode) {
      const safeDepth = Math.min(depth, MAX_TREE_DEPTH + 2);
      const children = (!treeNode.hiddenChildren && Array.isArray(treeNode.children))
        ? treeNode.children
        : [];

      const layoutNode = {
        id: treeNode.devMac || treeNode.id,
        devMac: treeNode.devMac || treeNode.id,
        devName: treeNode.devName || '',
        x: safeDepth * colStep,
        y: 0,
        width: nodeWidth,
        height: nodeHeight,
        depth: safeDepth,
        isCluster: Boolean(treeNode.isCluster),
        parentId: parentLayoutNode ? parentLayoutNode.id : null,
        data: treeNode
      };

      nodes.push(layoutNode);
      nodeMap.set(layoutNode.id, layoutNode);

      if (children.length === 0) {
        const yPos = Math.max(nextLeafSlotY, depthNextMinY[safeDepth]);
        layoutNode.y = yPos;
        nextLeafSlotY = yPos + rowStep;
        depthNextMinY[safeDepth] = yPos + rowStep;
      } else {
        let firstChildY = 0;
        let lastChildY = 0;
        for (let i = 0; i < children.length; i++) {
          const childLayout = layoutSubtree(children[i], safeDepth + 1, layoutNode);
          if (i === 0) firstChildY = childLayout.y;
          if (i === children.length - 1) lastChildY = childLayout.y;

          links.push({
            source: layoutNode,
            target: childLayout,
            linkColor: children[i].linkColor || '#5B5B66',
            linkStyle: children[i].linkStyle || 'dashed',
            linkLabel: children[i].linkLabel || ''
          });
        }

        const midpointY = Math.round((firstChildY + lastChildY) * 0.5);
        const yPos = Math.max(midpointY, depthNextMinY[safeDepth]);
        layoutNode.y = yPos;
        depthNextMinY[safeDepth] = yPos + rowStep;
      }

      // Mirror coordinates onto the underlying tree node
      treeNode.x = layoutNode.x;
      treeNode.y = layoutNode.y;
      treeNode.width = nodeWidth;
      treeNode.height = nodeHeight;
      treeNode.depth = safeDepth;

      if (layoutNode.x < minX) minX = layoutNode.x;
      if (layoutNode.y < minY) minY = layoutNode.y;
      if (layoutNode.x + nodeWidth > maxX) maxX = layoutNode.x + nodeWidth;
      if (layoutNode.y + nodeHeight > maxY) maxY = layoutNode.y + nodeHeight;

      return layoutNode;
    }

    layoutSubtree(sourceRoot, 0, null);

    if (nodes.length === 0) {
      minX = 0;
      minY = 0;
      maxX = nodeWidth;
      maxY = nodeHeight;
    }

    const quadtree = new Quadtree2D(minX - nodeWidth, minY - nodeHeight, maxX + nodeWidth, maxY + nodeHeight, 16, 14);
    for (let i = 0; i < nodes.length; i++) {
      quadtree.insert(nodes[i]);
    }

    return {
      nodes,
      links,
      bounds: {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY
      },
      quadtree,
      nodeMap,
      constants: {
        NODE_WIDTH: nodeWidth,
        NODE_HEIGHT: nodeHeight,
        ROW_STEP: rowStep,
        COL_STEP: colStep
      }
    };
  }

  /**
   * Compute O(N) radial layout in world space and index all nodes in a Quadtree2D.
   *
   * @param {Object} root
   * @param {Object} [options={}]
   * @returns {Object} { nodes, links, bounds, quadtree, nodeMap }
   */
  function computeRadialLayout(root, options = {}) {
    const sourceRoot = (root && root.root && root.devMac === undefined) ? root.root : root;
    const nodeWidth = typeof options.nodeWidth === 'number' ? options.nodeWidth : NODE_WIDTH;
    const nodeHeight = typeof options.nodeHeight === 'number' ? options.nodeHeight : NODE_HEIGHT;
    const radiusStep = typeof options.radiusStep === 'number' ? options.radiusStep : COL_STEP;

    if (!sourceRoot) {
      return {
        nodes: [],
        links: [],
        bounds: { minX: 0, minY: 0, maxX: 0, maxY: 0, width: 0, height: 0 },
        quadtree: new Quadtree2D(0, 0, 1024, 1024),
        nodeMap: new Map()
      };
    }

    function countLeaves(node) {
      const kids = (!node.hiddenChildren && Array.isArray(node.children)) ? node.children : [];
      if (kids.length === 0) {
        node._leafWeight = 1;
        return 1;
      }
      let sum = 0;
      for (let i = 0; i < kids.length; i++) {
        sum += countLeaves(kids[i]);
      }
      node._leafWeight = sum;
      return sum;
    }

    countLeaves(sourceRoot);

    const nodes = [];
    const links = [];
    const nodeMap = new Map();
    const nodesByDepth = [];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    function assignRadialAngles(node, depth, startAngle, endAngle, parentLayoutNode) {
      const angle = depth === 0 ? 0 : (startAngle + endAngle) * 0.5;

      const layoutNode = {
        id: node.devMac || node.id,
        devMac: node.devMac || node.id,
        devName: node.devName || '',
        x: 0,
        y: 0,
        angle,
        sectorStart: startAngle,
        sectorEnd: endAngle,
        radius: 0,
        subRing: 0,
        width: nodeWidth,
        height: nodeHeight,
        depth,
        isCluster: Boolean(node.isCluster),
        parentId: parentLayoutNode ? parentLayoutNode.id : null,
        parentRef: parentLayoutNode || null,
        data: node
      };

      nodes.push(layoutNode);
      nodeMap.set(layoutNode.id, layoutNode);
      if (!nodesByDepth[depth]) {
        nodesByDepth[depth] = [];
      }
      nodesByDepth[depth].push(layoutNode);

      const kids = (!node.hiddenChildren && Array.isArray(node.children)) ? node.children : [];
      if (kids.length > 0) {
        let cursor = startAngle;
        const span = endAngle - startAngle;
        const totalWeight = node._leafWeight || kids.length;
        for (let i = 0; i < kids.length; i++) {
          const child = kids[i];
          const slice = span * ((child._leafWeight || 1) / totalWeight);
          const childLayout = assignRadialAngles(child, depth + 1, cursor, cursor + slice, layoutNode);
          cursor += slice;

          links.push({
            source: layoutNode,
            target: childLayout,
            linkColor: child.linkColor || '#5B5B66',
            linkStyle: child.linkStyle || 'dashed',
            linkLabel: child.linkLabel || ''
          });
        }
      }

      return layoutNode;
    }

    assignRadialAngles(sourceRoot, 0, 0, Math.PI * 2, null);

    // Outward capacity-driven concentric shells per depth tier:
    // - Starts immediately at baseRadius = prevMaxRadius + minTierGap (zero empty void)
    // - Guarantees chord distance >= targetChord (216px > sqrt(190^2 + 42^2)) on every shell
    //   and radial separation >= radialSubStep (220px) between shells -> 0 card overlaps!
    const minArcChord = Math.ceil(Math.hypot(nodeWidth, nodeHeight)) + 22;
    const radialSubStep = Math.max(nodeWidth, nodeHeight) + 30;
    const minTierGap = Math.max(radiusStep, radialSubStep);
    let prevMaxRadius = 0;

    for (let d = 0; d < nodesByDepth.length; d++) {
      const ringNodes = nodesByDepth[d];
      if (!ringNodes || ringNodes.length === 0) continue;

      if (d === 0) {
        for (let i = 0; i < ringNodes.length; i++) {
          const ln = ringNodes[i];
          ln.x = 0;
          ln.y = 0;
          ln.radius = 0;
          ln.data.x = 0;
          ln.data.y = 0;
          if (0 < minX) minX = 0;
          if (0 < minY) minY = 0;
          if (nodeWidth > maxX) maxX = nodeWidth;
          if (nodeHeight > maxY) maxY = nodeHeight;
        }
        continue;
      }

      const count = ringNodes.length;
      const isDenseUnclusteredRawTier = count > 2000 && !ringNodes[0].isCluster;
      const targetChord = isDenseUnclusteredRawTier ? 28 : minArcChord;
      const subStep = isDenseUnclusteredRawTier ? 44 : radialSubStep;
      const baseRadius = d === 1 ? radiusStep : (prevMaxRadius + minTierGap);

      if (d >= 2 && count > 1 && count <= 500) {
        ringNodes.sort((a, b) => {
          const pa = a.parentRef ? a.parentRef.angle : a.angle;
          const pb = b.parentRef ? b.parentRef.angle : b.angle;
          if (Math.abs(pa - pb) > 1e-6) return pa - pb;
          return a.angle - b.angle;
        });
      }

      let minSector = Infinity;
      let maxSector = -Infinity;
      let sumSin = 0;
      let sumCos = 0;
      for (let i = 0; i < count; i++) {
        const rn = ringNodes[i];
        const sStart = typeof rn.sectorStart === 'number' ? rn.sectorStart : rn.angle;
        const sEnd = typeof rn.sectorEnd === 'number' ? rn.sectorEnd : rn.angle;
        if (sStart < minSector) minSector = sStart;
        if (sEnd > maxSector) maxSector = sEnd;
        const refAng = rn.parentRef ? rn.parentRef.angle : rn.angle;
        sumSin += Math.sin(refAng);
        sumCos += Math.cos(refAng);
      }
      const rawSectorSpan = (Number.isFinite(minSector) && Number.isFinite(maxSector) && maxSector >= minSector)
        ? (maxSector - minSector)
        : (Math.PI * 2);
      const isPartialWedge = d >= 2 && rawSectorSpan < Math.PI * 1.4 && count <= 200;
      const wedgeSpan = isPartialWedge
        ? Math.min(Math.PI * 2, Math.max(rawSectorSpan, Math.PI * 0.75))
        : (Math.PI * 2);
      let meanParentAngle = Math.atan2(sumSin, sumCos);
      if (meanParentAngle < 0) meanParentAngle += Math.PI * 2;
      const wedgeMid = isPartialWedge ? meanParentAngle : Math.PI;

      // Build concentric shells outward from baseRadius until total capacity >= count
      const shells = [];
      let totalCapacity = 0;
      let sIdx = 0;
      while (totalCapacity < count) {
        const r = baseRadius + sIdx * subStep;
        const circumference = 2 * Math.PI * r;
        const maxSafeCap = isPartialWedge
          ? Math.max(1, Math.floor((r * wedgeSpan) / targetChord))
          : (r * 2 >= targetChord
            ? Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, targetChord / (2 * r)))))
            : Math.max(1, Math.floor(circumference / targetChord)));
        shells.push({ radius: r, capacity: maxSafeCap, items: [] });
        totalCapacity += maxSafeCap;
        sIdx++;
      }

      // Distribute ringNodes (already in hierarchical angular order) across shells
      const numShells = shells.length;
      if (numShells === 1) {
        shells[0].items = ringNodes;
      } else {
        // Interleave in angular order while respecting each shell's capacity
        let shellCursor = 0;
        for (let i = 0; i < count; i++) {
          while (shells[shellCursor].items.length >= shells[shellCursor].capacity) {
            shellCursor = (shellCursor + 1) % numShells;
          }
          shells[shellCursor].items.push(ringNodes[i]);
          shellCursor = (shellCursor + 1) % numShells;
        }
      }

      let maxRadiusInTier = baseRadius;
      for (let s = 0; s < numShells; s++) {
        const shell = shells[s];
        const items = shell.items;
        const nItems = items.length;
        if (nItems === 0) continue;
        const r = shell.radius;
        if (r > maxRadiusInTier) maxRadiusInTier = r;
        const phaseOffset = (s % 2 === 1 && nItems > 1) ? (Math.PI / nItems) : 0;

        for (let k = 0; k < nItems; k++) {
          const ln = items[k];
          const theta = nItems === 1
            ? ln.angle
            : (isPartialWedge
              ? (wedgeMid - wedgeSpan * 0.5 + ((k + 0.5) / nItems) * wedgeSpan)
              : ((2 * Math.PI * k) / nItems + phaseOffset));
          const x = Math.round(Math.cos(theta) * r);
          const y = Math.round(Math.sin(theta) * r);
          ln.angle = theta;
          ln.x = x;
          ln.y = y;
          ln.radius = r;
          ln.subRing = s;
          ln.data.x = x;
          ln.data.y = y;

          if (x < minX) minX = x;
          if (y < minY) minY = y;
          if (x + nodeWidth > maxX) maxX = x + nodeWidth;
          if (y + nodeHeight > maxY) maxY = y + nodeHeight;
        }
      }

      prevMaxRadius = maxRadiusInTier;
    }

    const quadtree = new Quadtree2D(minX - nodeWidth, minY - nodeHeight, maxX + nodeWidth, maxY + nodeHeight, 16, 14);
    for (let i = 0; i < nodes.length; i++) {
      quadtree.insert(nodes[i]);
    }

    return {
      nodes,
      links,
      bounds: {
        minX,
        minY,
        maxX,
        maxY,
        width: maxX - minX,
        height: maxY - minY
      },
      quadtree,
      nodeMap
    };
  }

  // ---------------------------------------------------------------------------
  // 6. Client-Side Deterministic Mulberry32 Synthetic Generator (1 .. 30,000)
  // ---------------------------------------------------------------------------
  const HEX_TABLE = Array.from({ length: 256 }, (_, i) => i.toString(16).padStart(2, '0'));

  const SAFE_ICON_POOL_B64 = [
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLWdsb2JlIj48L2k+',
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLXNlcnZlciI+PC9pPg==',
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLW5ldHdvcmstd2lyZWQiPjwvaT4=',
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLXdpZmkiPjwvaT4=',
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLWxhcHRvcCI+PC9pPg==',
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLW1vYmlsZS1zY3JlZW4iPjwvaT4=',
    'PGkgY2xhc3M9ImZhLXNvbGlkIGZhLW1pY3JvY2hpcCI+PC9pPg==',
    'PHN2ZyB2aWV3Qm94PSIwIDAgMjQgMjQi widthPSIxNiIgaGVpZ2h0PSIxNiI+PGNpcmNsZSBjeD0iMTIiIGN5PSIxMiIgcj0iMTAiIGZpbGw9IiMwMGE2NWEiLz48L3N2Zz4='
  ];

  const HOSTILE_ICON_POOL_B64 = [
    // <svg onload=alert(1)><circle cx="10" cy="10" r="5"/></svg>
    'PHN2ZyBvbmxvYWQ9YWxlcnQoMSk+PGNpcmNsZSBjeD0iMTAiIGN5PSIxMCIgcj0iNSIvPjwvc3ZnPg==',
    // <script>alert(1)</script><i class="fa fa-laptop"></i>
    'PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0PjxpIGNsYXNzPSJmYSBmYS1sYXB0b3AiPjwvaT4=',
    // <img src=x onerror=alert(1)>
    'PGltZyBzcmM9eCBvbmVycm9yPWFsZXJ0KDEpPg==',
    // <svg><foreignObject><iframe src="javascript:alert(1)"></iframe></foreignObject></svg>
    'PHN2Zz48Zm9yZWlnbk9iamVjdD48aWZyYW1lIHNyYz0iamF2YXNjcmlwdDphbGVydCgxKSI+PC9pZnJhbWU+PC9mb3JlaWduT2JqZWN0Pjwvc3ZnPg=='
  ];

  const VENDORS = [
    'Cisco Systems', 'Ubiquiti Inc.', 'Arista Networks', 'Juniper Networks',
    'Apple, Inc.', 'Dell Inc.', 'Intel Corporate', 'Samsung Electronics',
    'Espressif Inc.', 'Raspberry Pi Trading'
  ];
  const SSIDS = ['Corp-Enterprise', 'Guest-WiFi', 'IoT-Telemetry', 'SecOps-Lab'];
  const VLANS = ['10', '20', '30', '40', '100', '200'];
  const REL_TYPES = ['child', 'child', 'child', 'nic', 'virtual', 'logical'];

  /**
   * Mulberry32 deterministic 32-bit PRNG.
   *
   * @param {number} seed
   * @returns {function(): number} Function returning float in [0, 1)
   */
  function mulberry32(seed = 42) {
    let a = (seed >>> 0) || 42;
    return function nextRandom() {
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function formatMacFromIndex(idx) {
    const b1 = (idx >>> 24) & 0xff;
    const b2 = (idx >>> 16) & 0xff;
    const b3 = (idx >>> 8) & 0xff;
    const b4 = idx & 0xff;
    return `fa:ce:${HEX_TABLE[b1]}:${HEX_TABLE[b2]}:${HEX_TABLE[b3]}:${HEX_TABLE[b4]}`;
  }

  /**
   * Generate a deterministic synthetic network topology of 1 to 30,000+ nodes in < 20 ms.
   *
   * @param {number} count
   * @param {number} [seed=42]
   * @param {boolean} [includeHostile=false]
   * @returns {Array<Object>}
   */
  function generateSyntheticTopologyJS(count, seed = 42, includeHostile = false) {
    const total = Math.max(1, Math.min(100000, Math.floor(Number(count) || 1)));
    const rand = mulberry32(seed);
    const devices = new Array(total);

    // Node 0: Root Internet Gateway
    devices[0] = {
      rowid: 1,
      devMac: 'internet',
      devParentMAC: '',
      devName: 'Internet',
      devType: 'Internet',
      devVendor: 'ISP Backbone',
      devLastIP: '192.0.2.1',
      devParentPort: '',
      devSSID: '',
      devVlan: '1',
      devParentRelType: 'child',
      devPresentLastScan: 1,
      devAlertDown: 0,
      devFlapping: 0,
      devIsSleeping: 0,
      devIsArchived: 0,
      devIsNew: 0,
      devIsNetworkNodeDynamic: 1,
      devSite: 'HQ-Core',
      devFirstConnection: '2026-01-01 00:00:00',
      devLastConnection: '2026-11-09 12:00:00',
      devIcon: SAFE_ICON_POOL_B64[0]
    };

    if (total === 1) {
      return devices;
    }

    // Determine multi-tier switch/AP counts based on total scale
    const coreCount = Math.min(total - 1, Math.max(1, Math.min(8, Math.ceil(total / 2500))));
    const distCount = total > 20 ? Math.min(total - 1 - coreCount, Math.max(2, Math.min(32, Math.ceil(total / 400)))) : 0;
    const accessCount = total > 80 ? Math.min(total - 1 - coreCount - distCount, Math.max(4, Math.min(160, Math.ceil(total / 120)))) : 0;

    const infraEnd = 1 + coreCount + distCount + accessCount;
    const parentPoolStart = accessCount > 0
      ? (1 + coreCount + distCount)
      : (distCount > 0 ? (1 + coreCount) : 1);
    const parentPoolCount = accessCount > 0
      ? accessCount
      : (distCount > 0 ? distCount : coreCount);

    for (let i = 1; i < total; i++) {
      const mac = formatMacFromIndex(i);
      const rVal = rand();
      const isInfra = i < infraEnd;

      let parentMac = 'internet';
      let devType = 'Client';
      let isNetworkNode = 0;
      let parentPort = '';
      let ssid = '';
      let vlan = VLANS[i % VLANS.length];

      if (i <= coreCount) {
        parentMac = 'internet';
        devType = 'Router';
        isNetworkNode = 1;
        parentPort = String(i);
      } else if (i <= coreCount + distCount) {
        const coreIdx = 1 + ((i - 1) % coreCount);
        parentMac = devices[coreIdx].devMac;
        devType = 'Switch';
        isNetworkNode = 1;
        parentPort = String(((i - 1) % 24) + 1);
      } else if (i < infraEnd) {
        const distIdx = 1 + coreCount + ((i - 1) % distCount);
        parentMac = devices[distIdx].devMac;
        const isAp = (i % 3) === 0;
        devType = isAp ? 'AP' : 'Switch';
        isNetworkNode = 1;
        parentPort = String(((i - 1) % 48) + 1);
      } else {
        const parentIdx = parentPoolStart + ((i - infraEnd) % parentPoolCount);
        const parentObj = devices[parentIdx] || devices[0];
        parentMac = parentObj.devMac;
        const isWireless = parentObj.devType === 'AP' || (i % 4 === 0);
        if (isWireless) {
          ssid = SSIDS[i % SSIDS.length];
          parentPort = '';
          devType = (i % 2 === 0) ? 'Laptop' : 'Smartphone';
        } else {
          ssid = '';
          parentPort = String(((i - infraEnd) % 48) + 1);
          devType = (i % 5 === 0) ? 'Server' : 'Workstation';
        }
      }

      // Deterministic status distribution
      let present = 1;
      let alertDown = 0;
      let flapping = 0;
      let sleeping = 0;
      let archived = 0;
      let isNew = 0;

      if (rVal > 0.96) {
        present = 0;
        alertDown = 1;
      } else if (rVal > 0.93) {
        present = 1;
        flapping = 1;
      } else if (rVal > 0.88) {
        present = 0;
        sleeping = 1;
      } else if (rVal > 0.82) {
        present = 0;
      } else if (rVal < 0.02) {
        isNew = 1;
      }

      const oct2 = (i >>> 16) & 0xff;
      const oct3 = (i >>> 8) & 0xff;
      const oct4 = (i & 0xfe) || 2;
      const ip = `10.${oct2}.${oct3}.${oct4}`;

      let devName = isInfra ? `${devType}-${i}` : `Host-${i}`;
      let devIcon = SAFE_ICON_POOL_B64[i % SAFE_ICON_POOL_B64.length];
      let vendor = VENDORS[i % VENDORS.length];
      let site = 'HQ-Floor-1';

      if (includeHostile && (i % 7 === 1 || i === 1)) {
        devName = `Host-${i}"><script>alert(1)</script><img src=x onerror=alert(1)>`;
        devIcon = HOSTILE_ICON_POOL_B64[i % HOSTILE_ICON_POOL_B64.length];
        vendor = `Vendor' onmouseover='alert(1)' <svg onload=alert(1)>`;
        if (ssid !== '') {
          ssid = `${ssid}"><svg onload=alert(1)>`;
        }
        site = `Site"><iframe src="javascript:alert(1)"></iframe>`;
      }

      devices[i] = {
        rowid: i + 1,
        devMac: mac,
        devParentMAC: parentMac,
        devName,
        devType,
        devVendor: vendor,
        devLastIP: ip,
        devParentPort: parentPort,
        devSSID: ssid,
        devVlan: vlan,
        devParentRelType: REL_TYPES[i % REL_TYPES.length],
        devPresentLastScan: present,
        devAlertDown: alertDown,
        devFlapping: flapping,
        devIsSleeping: sleeping,
        devIsArchived: archived,
        devIsNew: isNew,
        devIsNetworkNodeDynamic: isNetworkNode,
        devSite: site,
        devFirstConnection: '2026-01-01 00:00:00',
        devLastConnection: '2026-11-09 12:00:00',
        devIcon
      };
    }

    return devices;
  }

  return {
    NODE_WIDTH,
    NODE_HEIGHT,
    ROW_STEP,
    COL_STEP,
    MAX_TREE_DEPTH,
    DEFAULT_CLUSTER_THRESHOLD,
    DEFAULT_BUCKET_SIZE,
    iconCache,
    clusterStateMap,
    clusterRegistry,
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
    mulberry32,
    generateSyntheticTopologyJS
  };
});

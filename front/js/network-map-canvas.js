/* -----------------------------------------------------------------------------
 *  NetAlertX
 *  Open Source Network Guard / WIFI & LAN intrusion detector
 *
 *  network-map-canvas.js - Plugin 4: Canvas 2D 30k Turbo Renderer
 *    - Dual Layout Engine: 'horizontal' (fixed-pitch tree) & 'radial' (concentric orbit)
 *    - 4-Tier Semantic LOD Pipeline:
 *        * LOD 0 (k < 0.22): 5-color batched links + 6-status batched leaf dots + infra badges
 *        * LOD 1 (0.22 <= k < 0.55): Quadtree frustum culling + 110x22px status pills
 *        * LOD 2 (0.55 <= k < 1.2): 190x42px cards, port badge, medium glyph, LRU sprite icon, VLAN/SSID
 *        * LOD 3 (k >= 1.2): Full 190x42px cards + devLastIP & hardware telemetry
 *    - Bounded LRU Sprite Icon Atlas (max 128 sanitized SVG/FA bitmaps, zero external URL fetches)
 *    - Backing store clamping: DPR <= 2 and max 4096x4096 pixels
 *    - O(log N) Quadtree2D hit-testing (hover #hover-box, [+/-] collapse/expand, handleNodeClick)
 *    - Interactive 180x120px Minimap Radar (#naxCanvasMinimap) with draggable viewport box
 *    - Search Spotlight Dimming (non-matching globalAlpha = 0.12, upstream path to Internet = 1.0)
 *-------------------------------------------------------------------------------
 *  support@netalertx.com                GNU GPLv3
 *----------------------------------------------------------------------------- */

(function (root, factory) {
  const plugin = factory(root);
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = plugin;
  }
  const globalScope = (typeof window !== 'undefined') ? window : root;
  if (globalScope) {
    globalScope.NaxCanvasRenderer = plugin;
    if (
      globalScope.NaxMapHost &&
      typeof globalScope.NaxMapHost.registerRenderer === 'function'
    ) {
      globalScope.NaxMapHost.registerRenderer('canvas', plugin);
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const globalScope = (typeof window !== 'undefined') ? window : (root || globalThis);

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

  function getUiComponents() {
    if (globalScope && typeof globalScope.buildHoverNodeHtml === 'function') {
      return {
        buildHoverNodeHtml: globalScope.buildHoverNodeHtml,
        getRelationshipConf: globalScope.getRelationshipConf
      };
    }
    if (typeof require === 'function') {
      try {
        return require('./ui_components.js');
      } catch (e) { /* ignore */ }
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Constants & Configuration
  // ---------------------------------------------------------------------------
  const NODE_WIDTH = 190;
  const NODE_HEIGHT = 42;
  const PILL_WIDTH = 110;
  const PILL_HEIGHT = 22;
  const MINIMAP_WIDTH = 180;
  const MINIMAP_HEIGHT = 120;
  const MAX_CANVAS_DIMENSION = 4096;
  const MAX_DPR = 2;
  const MAX_SPRITE_ATLAS_SIZE = 128;
  const SPOTLIGHT_DIM_ALPHA = 0.12;

  const LOD_THRESHOLDS = Object.freeze({
    LOD0_MAX: 0.22,
    LOD1_MAX: 0.55,
    LOD2_MAX: 1.2
  });

  // 5 relationship link colors matching getRelationshipConf()
  const LINK_REL_COLORS = Object.freeze([
    '#f39c12', // child
    '#dd4b39', // nic
    '#0060df', // virtual
    '#00a65a', // logical
    '#5B5B66'  // default
  ]);

  const LINK_COLOR_TO_INDEX = new Map([
    ['#f39c12', 0],
    ['#dd4b39', 1],
    ['#0060df', 2],
    ['#00a65a', 3],
    ['#5b5b66', 4],
    ['#5B5B66', 4]
  ]);

  // 6 leaf status batch descriptors for LOD 0
  const NODE_STATUS_BUCKETS = Object.freeze([
    { key: 'online', color: '#00a65a' },
    { key: 'flapping', color: '#f39c12' },
    { key: 'sleeping', color: '#00c0ef' },
    { key: 'archived', color: '#808080' },
    { key: 'down', color: '#dd4b39' },
    { key: 'offline', color: '#808080' }
  ]);

  const STATUS_KEY_TO_BUCKET = new Map([
    ['online', 0],
    ['flapping', 1],
    ['sleeping', 2],
    ['archived', 3],
    ['down', 4],
    ['offline', 5]
  ]);

  // Radial Concentric Orbit Constants
  const RADIAL_RING1_RADIUS = 360;
  const RADIAL_RING2_RADIUS = 780;
  const RADIAL_OUTER_STEP = 340;
  const RADIAL_LEAF_BASE_ORBIT = 165;
  const RADIAL_LEAF_RING_STEP = 68;
  const RADIAL_LEAVES_PER_ORBIT = 32;

  // ---------------------------------------------------------------------------
  // 1. Backing Store Dimension Clamping & LOD Tier Resolution
  // ---------------------------------------------------------------------------

  /**
   * Resolve the 4-tier semantic LOD index from zoom scale `k`.
   *   - LOD 0: k < 0.22
   *   - LOD 1: 0.22 <= k < 0.55
   *   - LOD 2: 0.55 <= k < 1.2
   *   - LOD 3: k >= 1.2
   *
   * @param {number} k
   * @returns {0|1|2|3}
   */
  function resolveLodTier(k) {
    const scale = Number.isFinite(k) && k > 0 ? k : 1;
    if (scale < LOD_THRESHOLDS.LOD0_MAX) {
      return 0;
    }
    if (scale < LOD_THRESHOLDS.LOD1_MAX) {
      return 1;
    }
    if (scale < LOD_THRESHOLDS.LOD2_MAX) {
      return 2;
    }
    return 3;
  }

  /**
   * Clamp canvas backing dimensions to Math.min(window.devicePixelRatio || 1, 2)
   * and a hard maximum of 4096 x 4096 physical pixels.
   *
   * @param {number} cssWidth
   * @param {number} cssHeight
   * @param {number} [rawDpr]
   * @returns {{width: number, height: number, cssWidth: number, cssHeight: number, dpr: number, scaleX: number, scaleY: number, clamped: boolean}}
   */
  function clampCanvasDimensions(cssWidth, cssHeight, rawDpr) {
    const defaultDpr = (globalScope && Number.isFinite(globalScope.devicePixelRatio) && globalScope.devicePixelRatio > 0)
      ? globalScope.devicePixelRatio
      : 1;
    const inputDpr = rawDpr !== undefined ? Number(rawDpr) : defaultDpr;
    const dpr = Math.min(MAX_DPR, Math.max(1, Number.isFinite(inputDpr) && inputDpr > 0 ? inputDpr : 1));

    const safeCssW = Math.max(1, Number.isFinite(Number(cssWidth)) && Number(cssWidth) > 0 ? Math.round(Number(cssWidth)) : 1200);
    const safeCssH = Math.max(1, Number.isFinite(Number(cssHeight)) && Number(cssHeight) > 0 ? Math.round(Number(cssHeight)) : 640);

    const unclampedW = Math.max(1, Math.round(safeCssW * dpr));
    const unclampedH = Math.max(1, Math.round(safeCssH * dpr));

    const width = Math.min(MAX_CANVAS_DIMENSION, unclampedW);
    const height = Math.min(MAX_CANVAS_DIMENSION, unclampedH);

    return {
      width,
      height,
      cssWidth: safeCssW,
      cssHeight: safeCssH,
      dpr,
      scaleX: width / safeCssW,
      scaleY: height / safeCssH,
      clamped: unclampedW > MAX_CANVAS_DIMENSION || unclampedH > MAX_CANVAS_DIMENSION
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Bounded LRU Sprite Icon Atlas (max 128 entries, zero external URLs)
  // ---------------------------------------------------------------------------

  const FORBIDDEN_ICON_URL_RE = /(?:^\s*(?:https?:|javascript:|vbscript:|data:|ftp:|file:|blob:|\/\/))|(?:(?:https?:\/\/|javascript:|vbscript:|data:text\/html|data:image\/svg)[^\s"'<>]*)/i;

  function safeDecodeBase64(input) {
    if (!input || typeof input !== 'string') {
      return '';
    }
    const trimmed = input.trim();
    if (trimmed === '') {
      return '';
    }
    if (FORBIDDEN_ICON_URL_RE.test(trimmed)) {
      return '';
    }
    if (trimmed.includes('<')) {
      return trimmed;
    }
    try {
      let decoded = '';
      if (typeof atob === 'function') {
        decoded = atob(trimmed);
      } else if (typeof Buffer !== 'undefined') {
        decoded = Buffer.from(trimmed, 'base64').toString('utf8');
      }
      if (!decoded || FORBIDDEN_ICON_URL_RE.test(decoded)) {
        return '';
      }
      return decoded;
    } catch (e) {
      return '';
    }
  }

  /**
   * Check whether a raw or decoded icon string attempts to reference an external
   * or executable URL (http://, https://, javascript:, vbscript:, data:, //).
   *
   * @param {*} rawInput
   * @returns {boolean}
   */
  function isRejectedIconUrl(rawInput) {
    if (!rawInput || typeof rawInput !== 'string') {
      return true;
    }
    const trimmed = rawInput.trim();
    if (trimmed === '') {
      return true;
    }
    if (FORBIDDEN_ICON_URL_RE.test(trimmed)) {
      return true;
    }
    if (!trimmed.includes('<')) {
      try {
        const decoded = (typeof atob === 'function')
          ? atob(trimmed)
          : (typeof Buffer !== 'undefined' ? Buffer.from(trimmed, 'base64').toString('utf8') : '');
        if (!decoded || FORBIDDEN_ICON_URL_RE.test(decoded)) {
          return true;
        }
      } catch (e) {
        return true;
      }
    }
    return false;
  }

  function classifySanitizedIcon(sanitizedMarkup) {
    const lower = sanitizedMarkup.toLowerCase();
    if (lower.includes('fa-globe')) return { kind: 'fa', glyph: 'G', label: 'globe', color: '#00c0ef' };
    if (lower.includes('fa-server')) return { kind: 'fa', glyph: 'S', label: 'server', color: '#00a65a' };
    if (lower.includes('fa-network-wired') || lower.includes('fa-ethernet')) {
      return { kind: 'fa', glyph: 'E', label: 'wired', color: '#3b82f6' };
    }
    if (lower.includes('fa-wifi')) return { kind: 'fa', glyph: 'W', label: 'wifi', color: '#00c0ef' };
    if (lower.includes('fa-laptop')) return { kind: 'fa', glyph: 'L', label: 'laptop', color: '#10b981' };
    if (lower.includes('fa-mobile')) return { kind: 'fa', glyph: 'M', label: 'mobile', color: '#8b5cf6' };
    if (lower.includes('fa-microchip')) return { kind: 'fa', glyph: 'C', label: 'chip', color: '#f59e0b' };
    if (lower.includes('fa-hard-drive')) return { kind: 'fa', glyph: 'H', label: 'drive', color: '#64748b' };
    if (lower.includes('<svg')) {
      const fillMatch = sanitizedMarkup.match(/fill="([^"]+)"/i);
      return {
        kind: 'svg',
        glyph: 'V',
        label: 'svg',
        color: fillMatch && fillMatch[1] ? fillMatch[1] : '#00a65a'
      };
    }
    return { kind: 'generic', glyph: 'D', label: 'device', color: '#64748b' };
  }

  function createOffscreenSpriteCanvas(meta, size = 24) {
    const doc = globalScope && globalScope.document;
    if (!doc || typeof doc.createElement !== 'function') {
      return null;
    }
    const offscreen = doc.createElement('canvas');
    if (!offscreen || typeof offscreen.getContext !== 'function') {
      return null;
    }
    offscreen.width = size;
    offscreen.height = size;
    const ctx = offscreen.getContext('2d');
    if (ctx) {
      ctx.clearRect(0, 0, size, size);
      ctx.fillStyle = meta.color;
      ctx.beginPath();
      ctx.arc(size * 0.5, size * 0.5, size * 0.42, 0, Math.PI * 2);
      ctx.fill();

      ctx.fillStyle = '#ffffff';
      ctx.font = 'bold 11px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(meta.glyph, size * 0.5, size * 0.52);
    }
    return offscreen;
  }

  class SpriteIconAtlas {
    constructor(maxEntries = MAX_SPRITE_ATLAS_SIZE) {
      this.maxEntries = Math.max(1, Math.min(MAX_SPRITE_ATLAS_SIZE, Number(maxEntries) || MAX_SPRITE_ATLAS_SIZE));
      this.cache = new Map();
      this.rejectedCount = 0;
      this.hitCount = 0;
      this.missCount = 0;
      this.evictionCount = 0;
      this.externalFetchCount = 0; // Invariant: always 0
    }

    get size() {
      return this.cache.size;
    }

    clear() {
      this.cache.clear();
      this.rejectedCount = 0;
      this.hitCount = 0;
      this.missCount = 0;
      this.evictionCount = 0;
    }

    /**
     * Resolve or rasterize an icon from base64 or raw SVG/FontAwesome markup.
     * Strictly rejects http://, https://, javascript:, data:, and unsanitary payloads.
     *
     * @param {string} rawIcon
     * @returns {Object|null}
     */
    getSprite(rawIcon) {
      if (isRejectedIconUrl(rawIcon)) {
        this.rejectedCount++;
        return null;
      }

      const decoded = safeDecodeBase64(rawIcon);
      if (!decoded) {
        this.rejectedCount++;
        return null;
      }

      const engine = getScaleEngine();
      const sanitize = engine && typeof engine.sanitizeSvgIcon === 'function'
        ? engine.sanitizeSvgIcon
        : null;
      if (!sanitize) {
        this.rejectedCount++;
        return null;
      }

      const sanitized = sanitize(decoded).trim();
      if (!sanitized || FORBIDDEN_ICON_URL_RE.test(sanitized)) {
        this.rejectedCount++;
        return null;
      }

      // Check LRU cache by sanitized markup key
      if (this.cache.has(sanitized)) {
        const existing = this.cache.get(sanitized);
        this.cache.delete(sanitized);
        this.cache.set(sanitized, existing);
        this.hitCount++;
        return existing;
      }

      this.missCount++;
      if (this.cache.size >= this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) {
          this.cache.delete(oldestKey);
          this.evictionCount++;
        }
      }

      const meta = classifySanitizedIcon(sanitized);
      const bitmapCanvas = createOffscreenSpriteCanvas(meta, 24);
      const entry = {
        key: sanitized,
        sanitized,
        kind: meta.kind,
        glyph: meta.glyph,
        label: meta.label,
        color: meta.color,
        width: 24,
        height: 24,
        canvas: bitmapCanvas,
        rasterized: true
      };

      this.cache.set(sanitized, entry);
      return entry;
    }
  }

  // ---------------------------------------------------------------------------
  // 3. Dual Layout Engine ('horizontal' & 'radial' Concentric Orbit)
  // ---------------------------------------------------------------------------

  function normalizeLayoutMode(mode) {
    if (typeof mode === 'string' && mode.trim().toLowerCase() === 'radial') {
      return 'radial';
    }
    return 'horizontal';
  }

  function resolveLinkColorIndex(color) {
    if (!color) return 4;
    const idx = LINK_COLOR_TO_INDEX.get(color);
    return idx !== undefined ? idx : 4;
  }

  function resolveStatusBucketIndex(nodeData) {
    if (!nodeData) return 5;
    const st = nodeData.status || (+nodeData.devPresentLastScan === 1 ? 'online' : 'offline');
    const idx = STATUS_KEY_TO_BUCKET.get(st);
    return idx !== undefined ? idx : 5;
  }

  /**
   * Compute the Concentric Orbit Radial Layout:
   *   - Places `Internet` at `(0, 0)` (Ring 0)
   *   - Places Hop 1 gateways on Inner Ring 1 (`radius = 360`)
   *   - Places Switches/APs on Ring 2 (`radius = 780`, or outer rings for deeper hops)
   *   - Distributes leaf nodes across 360-degree sector arcs around their parent switch/AP
   *
   * @param {Object} root
   * @param {Object} [options={}]
   * @returns {Object} { nodes, links, bounds, quadtree, nodeMap, layoutMode: 'radial' }
   */
  function computeRadialOrbitLayout(root, options = {}) {
    const engine = getScaleEngine();
    const Quadtree2D = engine ? engine.Quadtree2D : null;
    const sourceRoot = (root && root.root && root.devMac === undefined) ? root.root : root;
    const nodeWidth = typeof options.nodeWidth === 'number' ? options.nodeWidth : NODE_WIDTH;
    const nodeHeight = typeof options.nodeHeight === 'number' ? options.nodeHeight : NODE_HEIGHT;
    const ring1Radius = typeof options.ring1Radius === 'number' ? options.ring1Radius : RADIAL_RING1_RADIUS;
    const ring2Radius = typeof options.ring2Radius === 'number' ? options.ring2Radius : RADIAL_RING2_RADIUS;

    if (!sourceRoot) {
      const emptyQt = Quadtree2D ? new Quadtree2D(0, 0, 1024, 1024) : null;
      return {
        layoutMode: 'radial',
        nodes: [],
        links: [],
        bounds: { minX: 0, minY: 0, maxX: nodeWidth, maxY: nodeHeight, width: nodeWidth, height: nodeHeight },
        quadtree: emptyQt,
        nodeMap: new Map()
      };
    }

    const nodes = [];
    const links = [];
    const nodeMap = new Map();
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;

    function recordNodeBounds(layoutNode) {
      const x = layoutNode.x;
      const y = layoutNode.y;
      if (x < minX) minX = x;
      if (y < minY) minY = y;
      if (x + nodeWidth > maxX) maxX = x + nodeWidth;
      if (y + nodeHeight > maxY) maxY = y + nodeHeight;
    }

    let totalTreeNodes = 0;
    function countSubtreeWeight(treeNode) {
      totalTreeNodes++;
      const kids = (!treeNode.hiddenChildren && Array.isArray(treeNode.children))
        ? treeNode.children
        : [];
      if (kids.length === 0) {
        treeNode._radialWeight = 1;
        return 1;
      }
      let sum = 0;
      for (let i = 0; i < kids.length; i++) {
        sum += countSubtreeWeight(kids[i]);
      }
      treeNode._radialWeight = sum;
      return sum;
    }

    countSubtreeWeight(sourceRoot);

    if (totalTreeNodes > 40) {
      const nodesByDepth = [];

      function collectRadialHierarchy(treeNode, depth, sectorStart, sectorEnd, parentLayoutNode) {
        const isRoot = depth === 0;
        const angle = isRoot ? 0 : (sectorStart + sectorEnd) * 0.5;
        const nodeId = treeNode.devMac || treeNode.id;

        const layoutNode = {
          id: nodeId,
          devMac: nodeId,
          devName: treeNode.devName || '',
          x: 0,
          y: 0,
          angle,
          sectorAngle: angle,
          sectorStart,
          sectorEnd,
          radius: 0,
          ring: depth,
          subRing: 0,
          orbitCenterX: parentLayoutNode ? parentLayoutNode.x : 0,
          orbitCenterY: parentLayoutNode ? parentLayoutNode.y : 0,
          width: nodeWidth,
          height: nodeHeight,
          depth,
          isCluster: Boolean(treeNode.isCluster),
          parentId: parentLayoutNode ? parentLayoutNode.id : null,
          parentLayoutNode: parentLayoutNode || null,
          data: treeNode
        };

        treeNode.width = nodeWidth;
        treeNode.height = nodeHeight;
        treeNode.depth = depth;

        nodes.push(layoutNode);
        nodeMap.set(layoutNode.id, layoutNode);
        if (!nodesByDepth[depth]) {
          nodesByDepth[depth] = [];
        }
        nodesByDepth[depth].push(layoutNode);

        const kids = (!treeNode.hiddenChildren && Array.isArray(treeNode.children))
          ? treeNode.children
          : [];
        if (kids.length > 0) {
          let cursor = sectorStart;
          const span = sectorEnd - sectorStart;
          const totalW = treeNode._radialWeight || kids.length;
          for (let i = 0; i < kids.length; i++) {
            const child = kids[i];
            const slice = span * ((child._radialWeight || 1) / totalW);
            const childLayout = collectRadialHierarchy(child, depth + 1, cursor, cursor + slice, layoutNode);
            cursor += slice;

            const linkObj = {
              source: layoutNode,
              target: childLayout,
              linkColor: child.linkColor || '#5B5B66',
              linkStyle: child.linkStyle || 'dashed',
              linkLabel: child.linkLabel || ''
            };
            childLayout.incomingLink = linkObj;
            links.push(linkObj);
          }
        }

        return layoutNode;
      }

      collectRadialHierarchy(sourceRoot, 0, 0, Math.PI * 2, null);

      const minCardChord = Math.ceil(Math.hypot(nodeWidth, nodeHeight)) + 22;
      const radialSubStep = Math.max(nodeWidth, nodeHeight) + 30;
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
            recordNodeBounds(ln);
          }
          continue;
        }

        const count = ringNodes.length;
        const isDenseRawLeafRing = count > 2000 && !ringNodes[0].isCluster;
        const targetChord = isDenseRawLeafRing ? 28 : minCardChord;
        const subStep = isDenseRawLeafRing ? 44 : radialSubStep;
        const baseRadius = d === 1
          ? ring1Radius
          : Math.max(ring2Radius, prevMaxRadius + Math.max(RADIAL_OUTER_STEP, radialSubStep));

        const shells = [];
        let totalCapacity = 0;
        let sIdx = 0;
        while (totalCapacity < count) {
          const r = baseRadius + sIdx * subStep;
          const circumference = 2 * Math.PI * r;
          const maxSafeCap = r * 2 >= targetChord
            ? Math.max(1, Math.floor(Math.PI / Math.asin(Math.min(1, targetChord / (2 * r)))))
            : Math.max(1, Math.floor(circumference / targetChord));
          shells.push({ radius: r, capacity: maxSafeCap, items: [] });
          totalCapacity += maxSafeCap;
          sIdx++;
        }

        const numShells = shells.length;
        if (numShells === 1) {
          shells[0].items = ringNodes;
        } else {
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
            const theta = nItems === 1 ? ln.angle : ((2 * Math.PI * k) / nItems + phaseOffset);
            const x = Math.round(Math.cos(theta) * r);
            const y = Math.round(Math.sin(theta) * r);
            ln.angle = theta;
            ln.sectorAngle = theta;
            ln.x = x;
            ln.y = y;
            ln.radius = r;
            ln.subRing = s;
            if (ln.parentLayoutNode) {
              ln.orbitCenterX = ln.parentLayoutNode.x;
              ln.orbitCenterY = ln.parentLayoutNode.y;
            }
            ln.data.x = x;
            ln.data.y = y;
            recordNodeBounds(ln);
          }
        }

        prevMaxRadius = maxRadiusInTier;
      }
    } else {
      function placeNodeRecursive(treeNode, depth, sectorStart, sectorEnd, parentLayoutNode) {
        const isRoot = depth === 0;
        const kids = (!treeNode.hiddenChildren && Array.isArray(treeNode.children))
          ? treeNode.children
          : [];

        let ring = 0;
        let radius = 0;
        const angle = isRoot ? 0 : (sectorStart + sectorEnd) * 0.5;
        let x = 0;
        let y = 0;

        if (depth === 1) {
          ring = 1;
          radius = ring1Radius;
          x = Math.round(Math.cos(angle) * radius);
          y = Math.round(Math.sin(angle) * radius);
        } else if (depth >= 2) {
          ring = depth;
          radius = ring2Radius + (depth - 2) * RADIAL_OUTER_STEP;
          x = Math.round(Math.cos(angle) * radius);
          y = Math.round(Math.sin(angle) * radius);
        }

        const nodeId = treeNode.devMac || treeNode.id;
        const layoutNode = {
          id: nodeId,
          devMac: nodeId,
          devName: treeNode.devName || '',
          x,
          y,
          angle,
          radius,
          ring,
          orbitCenterX: parentLayoutNode ? parentLayoutNode.x : 0,
          orbitCenterY: parentLayoutNode ? parentLayoutNode.y : 0,
          width: nodeWidth,
          height: nodeHeight,
          depth,
          isCluster: Boolean(treeNode.isCluster),
          parentId: parentLayoutNode ? parentLayoutNode.id : null,
          parentLayoutNode: parentLayoutNode || null,
          data: treeNode
        };

        treeNode.x = x;
        treeNode.y = y;
        treeNode.width = nodeWidth;
        treeNode.height = nodeHeight;
        treeNode.depth = depth;

        nodes.push(layoutNode);
        nodeMap.set(layoutNode.id, layoutNode);
        recordNodeBounds(layoutNode);

        if (kids.length === 0) {
          return layoutNode;
        }

        const infraKids = [];
        const leafKids = [];
        for (let i = 0; i < kids.length; i++) {
          const c = kids[i];
          const cKids = (!c.hiddenChildren && Array.isArray(c.children)) ? c.children : [];
          const isInfra = c.devIsNetworkNodeDynamic === 1 || cKids.length > 0;
          if (isInfra) {
            infraKids.push(c);
          } else {
            leafKids.push(c);
          }
        }

        if (infraKids.length > 0) {
          let totalInfraWeight = 0;
          for (let i = 0; i < infraKids.length; i++) {
            totalInfraWeight += infraKids[i]._radialWeight;
          }
          let cursor = sectorStart;
          const span = sectorEnd - sectorStart;
          for (let i = 0; i < infraKids.length; i++) {
            const child = infraKids[i];
            const slice = span * (child._radialWeight / totalInfraWeight);
            const childLayout = placeNodeRecursive(child, depth + 1, cursor, cursor + slice, layoutNode);
            cursor += slice;

            const linkObj = {
              source: layoutNode,
              target: childLayout,
              linkColor: child.linkColor || '#5B5B66',
              linkStyle: child.linkStyle || 'dashed',
              linkLabel: child.linkLabel || ''
            };
            childLayout.incomingLink = linkObj;
            links.push(linkObj);
          }
        }

        if (leafKids.length > 0) {
          const leafCount = leafKids.length;
          const centerX = layoutNode.x;
          const centerY = layoutNode.y;
          const baseOrbitRadius = isRoot ? ring1Radius : RADIAL_LEAF_BASE_ORBIT;

          for (let i = 0; i < leafCount; i++) {
            const leaf = leafKids[i];
            const orbitTier = (i / RADIAL_LEAVES_PER_ORBIT) | 0;
            const slotInTier = i % RADIAL_LEAVES_PER_ORBIT;
            const countInThisTier = Math.min(
              RADIAL_LEAVES_PER_ORBIT,
              leafCount - orbitTier * RADIAL_LEAVES_PER_ORBIT
            );
            const sectorAngle = (slotInTier / countInThisTier) * Math.PI * 2;
            const localOrbitR = baseOrbitRadius + orbitTier * RADIAL_LEAF_RING_STEP;

            const lx = Math.round(centerX + Math.cos(sectorAngle) * localOrbitR);
            const ly = Math.round(centerY + Math.sin(sectorAngle) * localOrbitR);

            const leafId = leaf.devMac || leaf.id;
            const leafLayout = {
              id: leafId,
              devMac: leafId,
              devName: leaf.devName || '',
              x: lx,
              y: ly,
              angle: sectorAngle,
              sectorAngle,
              radius: localOrbitR,
              ring: depth + 1,
              orbitCenterX: centerX,
              orbitCenterY: centerY,
              width: nodeWidth,
              height: nodeHeight,
              depth: depth + 1,
              isCluster: Boolean(leaf.isCluster),
              parentId: layoutNode.id,
              parentLayoutNode: layoutNode,
              data: leaf
            };

            leaf.x = lx;
            leaf.y = ly;
            leaf.width = nodeWidth;
            leaf.height = nodeHeight;
            leaf.depth = depth + 1;

            nodes.push(leafLayout);
            nodeMap.set(leafLayout.id, leafLayout);
            recordNodeBounds(leafLayout);

            const linkObj = {
              source: layoutNode,
              target: leafLayout,
              linkColor: leaf.linkColor || '#5B5B66',
              linkStyle: leaf.linkStyle || 'dashed',
              linkLabel: leaf.linkLabel || ''
            };
            leafLayout.incomingLink = linkObj;
            links.push(linkObj);
          }
        }

        return layoutNode;
      }

      placeNodeRecursive(sourceRoot, 0, 0, Math.PI * 2, null);
    }

    const quadtree = new Quadtree2D(minX - nodeWidth, minY - nodeHeight, maxX + nodeWidth, maxY + nodeHeight, 16, 14);
    for (let i = 0; i < nodes.length; i++) {
      quadtree.insert(nodes[i]);
    }

    const layout = {
      layoutMode: 'radial',
      nodes,
      links,
      bounds: {
        minX,
        minY,
        maxX,
        maxY,
        width: Math.max(nodeWidth, maxX - minX),
        height: Math.max(nodeHeight, maxY - minY)
      },
      quadtree,
      nodeMap
    };

    prepareLayoutBatches(layout);
    return layout;
  }

  /**
   * Pre-bucket links by the 5 relationship colors and leaf/infra nodes by the 6 status colors
   * so LOD 0 renders 30,000 nodes + links in O(N) with 5 link strokes + 6 leaf fills.
   *
   * @param {Object} layout
   * @returns {Object}
   */
  function prepareLayoutBatches(layout) {
    if (!layout || !Array.isArray(layout.nodes)) {
      return layout;
    }
    if (layout._canvasPrepared && layout._canvasPreparedCount === layout.nodes.length) {
      return layout;
    }

    const linkBuckets = [[], [], [], [], []];
    const leafStatusBuckets = [[], [], [], [], [], []];
    const infraNodes = [];

    const nodes = layout.nodes;
    const links = layout.links || [];

    for (let i = 0; i < links.length; i++) {
      const link = links[i];
      const colorIdx = resolveLinkColorIndex(link.linkColor);
      link._colorIdx = colorIdx;
      linkBuckets[colorIdx].push(link);
      link.target.incomingLink = link;
    }

    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const d = n.data || n;
      const bucketIdx = resolveStatusBucketIndex(d);
      n._statusBucketIdx = bucketIdx;
      n._statusColor = NODE_STATUS_BUCKETS[bucketIdx].color;

      const isInfra = n.id === 'internet' ||
        +d.devIsNetworkNodeDynamic === 1 ||
        Boolean(n.isCluster);
      n._isInfra = isInfra;

      if (isInfra) {
        infraNodes.push(n);
      } else {
        leafStatusBuckets[bucketIdx].push(n);
      }
    }

    layout._linkBuckets = linkBuckets;
    layout._leafStatusBuckets = leafStatusBuckets;
    layout._infraNodes = infraNodes;
    layout._canvasPrepared = true;
    layout._canvasPreparedCount = nodes.length;
    return layout;
  }

  /**
   * Compute either the 'horizontal' (fixed-pitch tree) or 'radial' (concentric orbit)
   * layout for a hierarchy root or raw device array.
   *
   * @param {Object|Array} rootOrDevices
   * @param {'horizontal'|'radial'|'tree'} [layoutMode='horizontal']
   * @param {Object} [options={}]
   * @returns {Object}
   */
  function computeLayout(rootOrDevices, layoutMode = 'horizontal', options = {}) {
    const engine = getScaleEngine();
    const normMode = normalizeLayoutMode(layoutMode);

    let hierarchyRoot = rootOrDevices;
    if (Array.isArray(rootOrDevices)) {
      hierarchyRoot = engine.buildHierarchy(rootOrDevices, options);
      if (options.autoCluster) {
        hierarchyRoot = engine.buildClusteredTree(hierarchyRoot, options);
      }
    } else if (
      rootOrDevices &&
      Array.isArray(rootOrDevices.nodes) &&
      rootOrDevices.quadtree &&
      rootOrDevices.layoutMode === normMode
    ) {
      return prepareLayoutBatches(rootOrDevices);
    }

    if (normMode === 'radial') {
      return computeRadialOrbitLayout(hierarchyRoot, options);
    }

    const treeLayout = engine.computeTreeLayout(hierarchyRoot, options);
    treeLayout.layoutMode = 'horizontal';
    return prepareLayoutBatches(treeLayout);
  }

  // ---------------------------------------------------------------------------
  // 4. Search Spotlight & Upstream Ancestor Path Resolver
  // ---------------------------------------------------------------------------

  /**
   * Build the Search Spotlight Set containing all matching nodes PLUS their
   * upstream ancestor path back to `Internet`.
   *
   * @param {Object} layout
   * @param {string} searchQuery
   * @param {Set<string>|Array<string>} [externalMatches]
   * @returns {{active: boolean, query: string, directMatchSet: Set<string>, spotlightSet: Set<string>}}
   */
  function computeSearchSpotlight(layout, searchQuery, externalMatches) {
    const q = typeof searchQuery === 'string' ? searchQuery.trim().toLowerCase() : '';
    const directMatchSet = new Set();
    const spotlightSet = new Set();

    if (q === '' || !layout || !Array.isArray(layout.nodes)) {
      return {
        active: false,
        query: '',
        directMatchSet,
        spotlightSet
      };
    }

    if (externalMatches instanceof Set && externalMatches.size > 0) {
      for (const m of externalMatches) {
        directMatchSet.add(String(m).toLowerCase());
      }
    } else if (Array.isArray(externalMatches) && externalMatches.length > 0) {
      for (let i = 0; i < externalMatches.length; i++) {
        directMatchSet.add(String(externalMatches[i]).toLowerCase());
      }
    } else {
      for (let i = 0; i < layout.nodes.length; i++) {
        const n = layout.nodes[i];
        const d = n.data;
        const mac = String(n.id).toLowerCase();
        const haystack = `${d.devName || ''} ${mac} ${d.devLastIP || ''} ${d.devVendor || ''} ${d.devSSID || ''} ${d.devVlan || ''}`.toLowerCase();
        const port = String(d.portLabel || d.devParentPort || '').toLowerCase();

        if (haystack.includes(q) || port === q) {
          directMatchSet.add(mac);
        }
      }
    }

    // Walk upstream ancestors from every matched node back to 'internet'
    const nodeMap = layout.nodeMap;
    for (const matchId of directMatchSet) {
      spotlightSet.add(matchId);
      let curr = nodeMap.get(matchId);
      let guard = 0;
      while (curr && guard < 128) {
        guard++;
        const currId = String(curr.id).toLowerCase();
        spotlightSet.add(currId);
        const d = curr.data;
        if (d.path) {
          const parts = d.path.split('|');
          for (let p = 0; p < parts.length; p++) {
            const ancestorMac = parts[p].trim().toLowerCase();
            if (ancestorMac) {
              spotlightSet.add(ancestorMac);
            }
          }
        }
        const nextParentId = curr.parentId;
        if (!nextParentId || nextParentId === currId) {
          break;
        }
        spotlightSet.add(nextParentId);
        curr = nodeMap.get(nextParentId);
      }
      spotlightSet.add('internet');
    }

    return {
      active: true,
      query: q,
      directMatchSet,
      spotlightSet
    };
  }

  // ---------------------------------------------------------------------------
  // 5. Canvas 2D Drawing Primitives
  // ---------------------------------------------------------------------------

  function drawRoundedRectPath(ctx, x, y, w, h, r) {
    const radius = Math.max(0, Math.min(r, w * 0.5, h * 0.5));
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(x, y, w, h, radius);
      return;
    }
    ctx.moveTo(x + radius, y);
    ctx.lineTo(x + w - radius, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
    ctx.lineTo(x + w, y + h - radius);
    ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
    ctx.lineTo(x + radius, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
    ctx.lineTo(x, y + radius);
    ctx.quadraticCurveTo(x, y, x + radius, y);
  }

  function truncateLabel(str, maxChars) {
    if (!str) return '';
    const s = String(str);
    if (s.length <= maxChars) return s;
    return s.slice(0, Math.max(1, maxChars - 1)) + '…';
  }

  function resolveMediumGlyph(d) {
    if (!d) return '?';
    if (d.connectionMedium === 'wifi' || (d.devSSID && d.devSSID !== '')) {
      return 'WiFi';
    }
    if (d.connectionMedium === 'ethernet' || d.devIsEthernet) {
      return 'Eth';
    }
    return '?';
  }

  function hasCollapsibleChildren(node, collapsedMacs) {
    if (!node) return false;
    const d = node.data || node;
    if (node.isCluster || d.isCluster) return true;
    if (d.hasChildren) return true;
    if (Array.isArray(d.children) && d.children.length > 0) return true;
    if (collapsedMacs && collapsedMacs.has(String(node.id || '').toLowerCase())) return true;
    return false;
  }

  // ---------------------------------------------------------------------------
  // 6. NaxCanvasRenderer State & Controller
  // ---------------------------------------------------------------------------

  const spriteAtlas = new SpriteIconAtlas(MAX_SPRITE_ATLAS_SIZE);

  const NaxCanvasRenderer = {
    id: 'canvas',
    LOD_THRESHOLDS,
    MAX_CANVAS_DIMENSION,
    MAX_DPR,
    MAX_SPRITE_ATLAS_SIZE,
    LINK_REL_COLORS,
    NODE_STATUS_BUCKETS,
    SPOTLIGHT_DIM_ALPHA,

    // Active runtime state
    container: null,
    stageEl: null,
    canvas: null,
    ctx: null,
    minimapCanvas: null,
    minimapCtx: null,
    host: null,
    lastState: null,
    layout: null,
    layoutMode: 'horizontal',
    camera: {
      tx: 40,
      ty: 40,
      k: 0.85
    },
    viewport: {
      width: 1200,
      height: 640,
      dpr: 1,
      scaleX: 1,
      scaleY: 1
    },
    searchQuery: '',
    searchMatches: [],
    highlightedMac: null,
    hoveredNode: null,
    collapsedMacs: new Set(),
    lastFrameStats: null,
    _isPanning: false,
    _panStartX: 0,
    _panStartY: 0,
    _panMoved: false,
    _isMinimapDragging: false,

    // Expose pure utility functions for direct unit testing
    resolveLodTier,
    clampCanvasDimensions,
    isRejectedIconUrl,
    SpriteIconAtlas,
    computeLayout,
    computeRadialOrbitLayout,
    prepareLayoutBatches,
    computeSearchSpotlight,

    getSpriteAtlas() {
      return spriteAtlas;
    },

    getSprite(rawIcon) {
      return spriteAtlas.getSprite(rawIcon);
    },

    getAtlasSize() {
      return spriteAtlas.size;
    },

    clearAtlas() {
      spriteAtlas.clear();
    },

    /**
     * Initialize plugin state and stage container.
     */
    init(container, state, host) {
      this.container = container || this.container;
      this.host = host || this.host;
      if (state) {
        this.lastState = state;
        if (state.layoutMode) {
          this.layoutMode = normalizeLayoutMode(state.layoutMode);
        }
      }
      this._initialized = true;
      return this;
    },

    /**
     * Mount DOM elements (<div class="nax-canvas-stage">, main <canvas>, and <canvas id="naxCanvasMinimap">).
     */
    mount(container, state, host) {
      this.container = container || this.container;
      this.host = host || this.host;
      if (state) {
        this.lastState = state;
      }
      this._ensureStageDom(this.container);
      return this;
    },

    /**
     * Cleanly tear down DOM listeners and stage elements when switching tabs.
     */
    destroy(container) {
      this._isPanning = false;
      this._isMinimapDragging = false;
      this.hoveredNode = null;
      this._hideHoverBox();
      const target = container || this.container;
      if (target && typeof target.innerHTML !== 'undefined') {
        target.innerHTML = '';
      }
      this.stageEl = null;
      this.canvas = null;
      this.ctx = null;
      this.minimapCanvas = null;
      this.minimapCtx = null;
    },

    unmount(container) {
      this.destroy(container);
    },

    /**
     * Ensure the Canvas 2D stage and Minimap Radar elements exist inside `container`.
     */
    _ensureStageDom(container) {
      const target = container || this.container;
      if (!target) {
        return;
      }

      const doc = globalScope.document;
      if (doc && typeof doc.createElement === 'function' && typeof target.appendChild === 'function') {
        if (!this.stageEl || !this.canvas || this.stageEl.parentNode !== target) {
          target.innerHTML = '';

          const stageEl = doc.createElement('div');
          stageEl.className = 'nax-canvas-stage';
          stageEl.setAttribute('data-renderer-stage', 'canvas');
          stageEl.setAttribute('data-layout-mode', this.layoutMode);

          const mainCanvas = doc.createElement('canvas');
          mainCanvas.id = 'naxNetworkCanvas';
          mainCanvas.className = 'nax-network-canvas';
          mainCanvas.setAttribute('aria-label', 'Network Topology Canvas 2D');

          const minimap = doc.createElement('canvas');
          minimap.id = 'naxCanvasMinimap';
          minimap.width = MINIMAP_WIDTH;
          minimap.height = MINIMAP_HEIGHT;
          minimap.setAttribute('aria-label', 'Network Topology Minimap Radar');

          stageEl.appendChild(mainCanvas);
          stageEl.appendChild(minimap);
          target.appendChild(stageEl);

          this.stageEl = stageEl;
          this.canvas = mainCanvas;
          this.ctx = mainCanvas.getContext('2d');
          this.minimapCanvas = minimap;
          this.minimapCtx = minimap.getContext('2d');

          this._bindCanvasEvents();
        }
      } else if (typeof target.innerHTML !== 'undefined') {
        const nodeCount = this.layout ? this.layout.nodes.length : 0;
        target.innerHTML =
          `<div class="nax-canvas-stage" data-renderer-stage="canvas" data-layout-mode="${this.layoutMode}" data-node-count="${nodeCount}">` +
          `<canvas id="naxNetworkCanvas" class="nax-network-canvas" width="1200" height="640"></canvas>` +
          `<canvas id="naxCanvasMinimap" width="${MINIMAP_WIDTH}" height="${MINIMAP_HEIGHT}"></canvas>` +
          `</div>`;
      }

      this._syncCanvasBackingStore();
    },

    /**
     * Synchronize the main canvas backing store with viewport dimensions and clamped DPR / 4096 cap.
     */
    _syncCanvasBackingStore(explicitCssW, explicitCssH, explicitDpr) {
      let cssW = explicitCssW;
      let cssH = explicitCssH;

      if (!cssW || !cssH) {
        if (this.container && this.container.clientWidth && this.container.clientHeight) {
          cssW = this.container.clientWidth;
          cssH = this.container.clientHeight;
        } else if (this.canvas) {
          const rect = this.canvas.getBoundingClientRect();
          cssW = rect.width || 1200;
          cssH = rect.height || 640;
        } else {
          cssW = 1200;
          cssH = 640;
        }
      }

      const clamped = clampCanvasDimensions(cssW, cssH, explicitDpr);
      this.viewport = clamped;

      if (this.canvas) {
        this.canvas.width = clamped.width;
        this.canvas.height = clamped.height;
      }
      if (this.minimapCanvas) {
        this.minimapCanvas.width = MINIMAP_WIDTH;
        this.minimapCanvas.height = MINIMAP_HEIGHT;
      }

      return clamped;
    },

    /**
     * Bind pointer, wheel, hover, and minimap radar interaction events.
     */
    _bindCanvasEvents() {
      this.canvas.addEventListener('mousedown', (e) => {
        this._isPanning = true;
        this._panMoved = false;
        this._panStartX = e.clientX - this.camera.tx;
        this._panStartY = e.clientY - this.camera.ty;
      });

      this.canvas.addEventListener('mousemove', (e) => {
        if (this._isPanning) {
          const nextTx = e.clientX - this._panStartX;
          const nextTy = e.clientY - this._panStartY;
          if (Math.abs(nextTx - this.camera.tx) > 2 || Math.abs(nextTy - this.camera.ty) > 2) {
            this._panMoved = true;
          }
          this.camera.tx = nextTx;
          this.camera.ty = nextTy;
          this.renderFrame();
          return;
        }
        this.handlePointerHover(e);
      });

      this.canvas.addEventListener('mouseup', () => {
        this._isPanning = false;
      });

      this.canvas.addEventListener('mouseleave', () => {
        this._isPanning = false;
        this.hoveredNode = null;
        this._hideHoverBox();
      });

      this.canvas.addEventListener('click', (e) => {
        if (this._panMoved) {
          this._panMoved = false;
          return;
        }
        this.handlePointerClick(e);
      });

      this.canvas.addEventListener('wheel', (e) => {
        e.preventDefault();
        const factor = e.deltaY < 0 ? 1.18 : (1 / 1.18);
        const rect = this.canvas.getBoundingClientRect();
        const pivotX = e.clientX - rect.left;
        const pivotY = e.clientY - rect.top;
        this.zoomBy(factor, pivotX, pivotY);
      }, { passive: false });

      this.minimapCanvas.addEventListener('mousedown', (e) => {
        this._isMinimapDragging = true;
        this.handleMinimapPointer(e);
      });
      this.minimapCanvas.addEventListener('mousemove', (e) => {
        if (this._isMinimapDragging) {
          this.handleMinimapPointer(e);
        }
      });
      this.minimapCanvas.addEventListener('mouseup', () => {
        this._isMinimapDragging = false;
      });
      this.minimapCanvas.addEventListener('mouseleave', () => {
        this._isMinimapDragging = false;
      });
      this.minimapCanvas.addEventListener('click', (e) => {
        this.handleMinimapPointer(e);
      });
    },

    /**
     * Render entry point invoked by NaxMapHost.
     */
    render(state, container, host) {
      if (container) {
        this.container = container;
      }
      if (host) {
        this.host = host;
      }
      if (state) {
        this.lastState = state;
        this.searchQuery = state.searchQuery || '';
        this.searchMatches = state.searchMatches || [];
        this.highlightedMac = state.highlightedMac || null;

        if (state.layoutMode) {
          this.layoutMode = normalizeLayoutMode(state.layoutMode);
        }

        const rootTree = state.clusteredTree || state.activeSubtreeRoot || state.fullHierarchy;
        if (rootTree && this.collapsedMacs.size > 0) {
          this._applyCollapsedMacsToTree(rootTree);
        }
        if (this.layoutMode === 'radial' && rootTree) {
          this.layout = computeRadialOrbitLayout(rootTree);
          state.layout = this.layout;
        } else if (rootTree && this.collapsedMacs.size > 0) {
          this.layout = computeLayout(rootTree, this.layoutMode);
          state.layout = this.layout;
        } else if (state.layout && Array.isArray(state.layout.nodes)) {
          this.layout = prepareLayoutBatches(state.layout);
        } else if (rootTree) {
          this.layout = computeLayout(rootTree, this.layoutMode);
          state.layout = this.layout;
        }
      }

      this._ensureStageDom(this.container);
      if (this.stageEl) {
        const count = this.layout ? this.layout.nodes.length : 0;
        this.stageEl.setAttribute('data-node-count', String(count));
        this.stageEl.setAttribute('data-layout-mode', this.layoutMode);
      }

      if (this.layout && this.layout.nodes.length > 0 && !this._hasFittedOnce) {
        this.fitView(state, this.container, this.host, false);
        this._hasFittedOnce = true;
      }

      return this.renderFrame();
    },

    onFilterChange(state, currentState, container, host) {
      return this.render(state || currentState, container, host);
    },

    onSearch(query, matches, state) {
      this.searchQuery = query || '';
      this.searchMatches = matches || [];
      if (state) {
        this.lastState = state;
      }
      return this.renderFrame();
    },

    setSearchQuery(query, matches, state) {
      return this.onSearch(query, matches, state);
    },

    onFocusSubtree(mac, subtreeRoot, state, container, host) {
      this._hasFittedOnce = false;
      return this.render(state, container, host);
    },

    focusSubtree(mac, subtreeRoot, state, container, host) {
      return this.onFocusSubtree(mac, subtreeRoot, state, container, host);
    },

    onHighlightNode(mac, layoutNode, state) {
      this.highlightedMac = mac ? String(mac).toLowerCase() : null;
      if (state) {
        this.lastState = state;
      }
      return this.renderFrame();
    },

    highlightNode(mac, layoutNode, state) {
      return this.onHighlightNode(mac, layoutNode, state);
    },

    /**
     * Switch between 'horizontal' (or 'tree') and 'radial' layout modes.
     */
    setLayoutMode(mode, state, container, host) {
      this.layoutMode = normalizeLayoutMode(mode);
      if (state) {
        this.lastState = state;
      }
      const activeState = state || this.lastState;
      const rootTree = activeState
        ? (activeState.clusteredTree || activeState.activeSubtreeRoot || activeState.fullHierarchy)
        : null;
      if (rootTree) {
        this.layout = computeLayout(rootTree, this.layoutMode);
        activeState.layout = this.layout;
      }
      this.fitView(activeState, container || this.container, host || this.host, false);
      return this.renderFrame();
    },

    getCamera() {
      return {
        tx: this.camera.tx,
        ty: this.camera.ty,
        k: this.camera.k,
        minScale: 0.02,
        maxScale: 4.0
      };
    },

    setCamera(tx, ty, k) {
      if (typeof tx === 'number' && Number.isFinite(tx)) this.camera.tx = tx;
      if (typeof ty === 'number' && Number.isFinite(ty)) this.camera.ty = ty;
      if (typeof k === 'number' && Number.isFinite(k) && k > 0) {
        this.camera.k = Math.max(0.02, Math.min(4.0, k));
      }
      this.renderFrame();
      return this.getCamera();
    },

    panBy(dx, dy) {
      this.camera.tx += Number(dx) || 0;
      this.camera.ty += Number(dy) || 0;
      this.renderFrame();
      return this.getCamera();
    },

    zoomAt(nextScale, pivotX, pivotY) {
      const rawK = Number(nextScale);
      const prevK = this.camera.k > 0 ? this.camera.k : 1;
      const nextK = Number.isFinite(rawK) && rawK > 0
        ? Math.max(0.02, Math.min(4.0, rawK))
        : prevK;

      const px = Number.isFinite(pivotX) ? pivotX : this.viewport.cssWidth * 0.5;
      const py = Number.isFinite(pivotY) ? pivotY : this.viewport.cssHeight * 0.5;

      const worldX = (px - this.camera.tx) / prevK;
      const worldY = (py - this.camera.ty) / prevK;

      this.camera.k = nextK;
      this.camera.tx = px - worldX * nextK;
      this.camera.ty = py - worldY * nextK;

      this.renderFrame();
      return this.getCamera();
    },

    setZoom(nextScale, pivotX, pivotY) {
      return this.zoomAt(nextScale, pivotX, pivotY);
    },

    zoomBy(factor, pivotX, pivotY) {
      const safeFactor = Number.isFinite(factor) && factor > 0 ? factor : 1;
      const prevK = this.camera.k;
      const nextK = Math.max(0.02, Math.min(4.0, prevK * safeFactor));

      const px = Number.isFinite(pivotX) ? pivotX : this.viewport.cssWidth * 0.5;
      const py = Number.isFinite(pivotY) ? pivotY : this.viewport.cssHeight * 0.5;

      const worldX = (px - this.camera.tx) / prevK;
      const worldY = (py - this.camera.ty) / prevK;

      this.camera.k = nextK;
      this.camera.tx = px - worldX * nextK;
      this.camera.ty = py - worldY * nextK;

      return this.renderFrame();
    },

    zoomIn() {
      return this.zoomBy(1.25);
    },

    zoomOut() {
      return this.zoomBy(0.8);
    },

    /**
     * Fit the entire topology bounding box cleanly within the current viewport with finite transforms.
     */
    fitView(state, container, host, triggerRender = true) {
      const layout = (state && state.layout) || this.layout;
      const viewW = Math.max(100, this.viewport.cssWidth || 1200);
      const viewH = Math.max(100, this.viewport.cssHeight || 640);

      if (!layout || !Array.isArray(layout.nodes) || layout.nodes.length === 0) {
        this.camera.k = 1;
        this.camera.tx = 40;
        this.camera.ty = 40;
        return triggerRender ? this.renderFrame() : this.camera;
      }

      const b = layout.bounds;
      const minX = b.minX;
      const minY = b.minY;
      const maxX = b.maxX;
      const maxY = b.maxY;

      const worldW = Math.max(NODE_WIDTH, maxX - minX);
      const worldH = Math.max(NODE_HEIGHT, maxY - minY);
      const pad = 48;

      const scaleX = (viewW - pad * 2) / worldW;
      const scaleY = (viewH - pad * 2) / worldH;
      const k = Math.max(0.02, Math.min(1.8, Math.min(scaleX, scaleY)));

      const worldCenterX = minX + worldW * 0.5;
      const worldCenterY = minY + worldH * 0.5;
      this.camera.k = k;
      this.camera.tx = Math.round(viewW * 0.5 - worldCenterX * k);
      this.camera.ty = Math.round(viewH * 0.5 - worldCenterY * k);

      return triggerRender ? this.renderFrame() : this.camera;
    },

    // -------------------------------------------------------------------------
    // 7. 4-Tier Semantic LOD Render Pass
    // -------------------------------------------------------------------------

    /**
     * Execute a complete hardware-accelerated 2D Canvas frame across LOD 0, 1, 2, or 3,
     * plus the Minimap Radar and Search Spotlight Dimming.
     *
     * @param {Object} [options={}]
     * @returns {Object} Frame telemetry stats
     */
    renderFrame(options = {}) {
      const t0 = performance.now();

      const rawLayout = options.layout || this.layout;
      const layout = rawLayout ? prepareLayoutBatches(rawLayout) : null;
      const ctx = options.ctx || this.ctx;
      const k = Number.isFinite(options.k) ? options.k : this.camera.k;
      const tx = Number.isFinite(options.tx) ? options.tx : this.camera.tx;
      const ty = Number.isFinite(options.ty) ? options.ty : this.camera.ty;

      this.camera.k = k;
      this.camera.tx = tx;
      this.camera.ty = ty;
      if (layout) {
        this.layout = layout;
      }

      const lodTier = resolveLodTier(k);
      const cssW = Math.max(1, options.width || this.viewport.cssWidth || 1200);
      const cssH = Math.max(1, options.height || this.viewport.cssHeight || 640);
      const scaleX = this.viewport.scaleX || 1;
      const scaleY = this.viewport.scaleY || 1;

      const viewMinX = (0 - tx) / k;
      const viewMinY = (0 - ty) / k;
      const viewMaxX = (cssW - tx) / k;
      const viewMaxY = (cssH - ty) / k;

      const queryStr = options.searchQuery !== undefined ? options.searchQuery : this.searchQuery;
      const spotlight = computeSearchSpotlight(
        layout,
        queryStr,
        options.searchMatches || this.searchMatches
      );

      const stats = {
        lodTier,
        scale: k,
        tx,
        ty,
        layoutMode: (layout && layout.layoutMode) || this.layoutMode,
        totalNodes: layout ? layout.nodes.length : 0,
        visibleNodes: 0,
        linkBatchCalls: 0,
        leafBatchCalls: 0,
        infraBadgesDrawn: 0,
        pillsDrawn: 0,
        cardsDrawn: 0,
        ipsDrawn: 0,
        spritesBlitted: 0,
        spotlightActive: spotlight.active,
        spotlightCount: spotlight.spotlightSet.size,
        dimmedCount: 0,
        canvasWidth: this.canvas ? this.canvas.width : cssW,
        canvasHeight: this.canvas ? this.canvas.height : cssH,
        dpr: this.viewport.dpr || 1,
        elapsedMs: 0
      };

      if (!ctx || !layout) {
        this.renderMinimap(options.minimapCtx || this.minimapCtx, layout);
        stats.elapsedMs = performance.now() - t0;
        this.lastFrameStats = stats;
        return stats;
      }

      ctx.save();
      ctx.setTransform(scaleX, 0, 0, scaleY, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      // Apply world-space camera transform: screen = world * k + (tx, ty)
      ctx.setTransform(k * scaleX, 0, 0, k * scaleY, tx * scaleX, ty * scaleY);

      // Optional radial concentric orbit guide rings
      if (stats.layoutMode === 'radial') {
        this._drawRadialOrbitGuides(ctx, k);
      }

      if (lodTier === 0) {
        this._renderLod0Macro(ctx, layout, spotlight, stats);
      } else {
        const culledNodes = layout.quadtree
          ? layout.quadtree.queryRange(viewMinX, viewMinY, viewMaxX, viewMaxY)
          : layout.nodes;

        stats.visibleNodes = culledNodes.length;
        this._renderCulledLinks(ctx, layout, culledNodes, viewMinX, viewMinY, viewMaxX, viewMaxY, spotlight, stats);

        if (lodTier === 1) {
          this._renderLod1Pills(ctx, culledNodes, spotlight, stats);
        } else {
          this._renderLod2And3Cards(ctx, culledNodes, lodTier, spotlight, stats);
        }
      }

      ctx.globalAlpha = 1.0;
      ctx.restore();

      // Update the 180x120px Minimap Radar
      this.renderMinimap(options.minimapCtx || this.minimapCtx, layout);

      stats.elapsedMs = performance.now() - t0;
      this.lastFrameStats = stats;
      return stats;
    },

    _drawRadialOrbitGuides(ctx, k) {
      ctx.save();
      ctx.strokeStyle = 'rgba(0, 192, 239, 0.16)';
      ctx.lineWidth = Math.max(1, 1 / k);
      ctx.setLineDash([6 / k, 6 / k]);
      const rings = [RADIAL_RING1_RADIUS, RADIAL_RING2_RADIUS];
      for (let i = 0; i < rings.length; i++) {
        ctx.beginPath();
        ctx.arc(0, 0, rings[i], 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.setLineDash([]);
      ctx.restore();
    },

    /**
     * LOD 0 (k < 0.22):
     *   - Batches all visible links into 5 beginPath()/stroke() calls by relationship color
     *   - Batches all leaf nodes into 6 beginPath()/fill() calls by status color
     *   - Draws prominent labeled badges for infrastructure switches/APs (devIsNetworkNodeDynamic == 1)
     */
    _renderLod0Macro(ctx, layout, spotlight, stats) {
      const linkBuckets = layout._linkBuckets;
      const leafBuckets = layout._leafStatusBuckets;
      const infraNodes = layout._infraNodes;
      const isRadial = layout.layoutMode === 'radial';

      stats.visibleNodes = layout.nodes.length;
      ctx.lineWidth = Math.max(1, 1.2 / Math.max(0.05, stats.scale));

      // 1. 5 batched beginPath()/stroke() calls for links by relationship color
      ctx.globalAlpha = spotlight.active ? SPOTLIGHT_DIM_ALPHA : 0.72;
      for (let c = 0; c < LINK_REL_COLORS.length; c++) {
        const bucket = linkBuckets[c];
        ctx.beginPath();
        ctx.strokeStyle = LINK_REL_COLORS[c];
        for (let i = 0; i < bucket.length; i++) {
          const link = bucket[i];
          const s = link.source;
          const t = link.target;
          const sx = isRadial ? s.x : s.x + s.width;
          const sy = isRadial ? s.y : s.y + s.height * 0.5;
          const tx = t.x;
          const ty = isRadial ? t.y : t.y + t.height * 0.5;
          ctx.moveTo(sx, sy);
          ctx.lineTo(tx, ty);
        }
        ctx.stroke();
        stats.linkBatchCalls++;
      }

      // Highlighted spotlight ancestor links when search is active
      if (spotlight.active && spotlight.spotlightSet.size > 0) {
        ctx.globalAlpha = 1.0;
        ctx.beginPath();
        ctx.strokeStyle = '#00c0ef';
        ctx.lineWidth = Math.max(2, 2.5 / Math.max(0.05, stats.scale));
        for (let c = 0; c < linkBuckets.length; c++) {
          const bucket = linkBuckets[c];
          for (let i = 0; i < bucket.length; i++) {
            const link = bucket[i];
            const sid = String(link.source.id).toLowerCase();
            const tid = String(link.target.id).toLowerCase();
            if (spotlight.spotlightSet.has(sid) && spotlight.spotlightSet.has(tid)) {
              ctx.moveTo(link.source.x, link.source.y);
              ctx.lineTo(link.target.x, link.target.y);
            }
          }
        }
        ctx.stroke();
      }

      // 2. 6 batched beginPath()/fill() calls for all leaf nodes by status color
      const dotW = Math.max(8, Math.round(12 / Math.max(0.08, stats.scale)));
      const dotH = Math.max(6, Math.round(8 / Math.max(0.08, stats.scale)));
      ctx.globalAlpha = spotlight.active ? SPOTLIGHT_DIM_ALPHA : 0.92;

      for (let b = 0; b < NODE_STATUS_BUCKETS.length; b++) {
        const bucketDesc = NODE_STATUS_BUCKETS[b];
        const nodesInBucket = leafBuckets[b];
        ctx.beginPath();
        ctx.fillStyle = bucketDesc.color;
        for (let i = 0; i < nodesInBucket.length; i++) {
          const n = nodesInBucket[i];
          ctx.rect(n.x, n.y, dotW, dotH);
        }
        ctx.fill();
        stats.leafBatchCalls++;
      }

      // If spotlight is active, overdraw matching leaf nodes at globalAlpha = 1.0
      if (spotlight.active) {
        stats.dimmedCount = Math.max(0, layout.nodes.length - spotlight.spotlightSet.size);
        ctx.globalAlpha = 1.0;
        ctx.beginPath();
        ctx.fillStyle = '#00c0ef';
        for (let b = 0; b < leafBuckets.length; b++) {
          const nodesInBucket = leafBuckets[b];
          for (let i = 0; i < nodesInBucket.length; i++) {
            const n = nodesInBucket[i];
            if (spotlight.spotlightSet.has(String(n.id).toLowerCase())) {
              ctx.rect(n.x - 4, n.y - 4, dotW + 8, dotH + 8);
            }
          }
        }
        ctx.fill();
      }

      // 3. Prominent labeled badges for infrastructure switches/APs (devIsNetworkNodeDynamic == 1)
      ctx.font = 'bold 28px sans-serif';
      ctx.textBaseline = 'middle';
      for (let i = 0; i < infraNodes.length; i++) {
        const n = infraNodes[i];
        const nodeId = String(n.id).toLowerCase();
        const inSpotlight = !spotlight.active || spotlight.spotlightSet.has(nodeId);
        ctx.globalAlpha = inSpotlight ? 1.0 : SPOTLIGHT_DIM_ALPHA;

        const badgeW = 210;
        const badgeH = 52;
        ctx.beginPath();
        ctx.fillStyle = n.isCluster ? '#2d271a' : '#1e293b';
        ctx.strokeStyle = (inSpotlight && spotlight.active) ? '#00c0ef' : n._statusColor;
        ctx.lineWidth = 4;
        drawRoundedRectPath(ctx, n.x, n.y, badgeW, badgeH, 10);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = '#ffffff';
        ctx.fillText(truncateLabel(n.devName || n.id, 18), n.x + 12, n.y + badgeH * 0.5);
        stats.infraBadgesDrawn++;
      }
    },

    /**
     * Batch-render visible links for LOD 1, LOD 2, and LOD 3 grouped by the 5 relationship colors.
     */
    _renderCulledLinks(ctx, layout, culledNodes, viewMinX, viewMinY, viewMaxX, viewMaxY, spotlight, stats) {
      const isRadial = layout.layoutMode === 'radial';
      const colorBuckets = [[], [], [], [], []];
      const seenLinks = new Set();

      // Collect incoming links for all frustum-culled nodes
      for (let i = 0; i < culledNodes.length; i++) {
        const n = culledNodes[i];
        const link = n.incomingLink;
        if (link && !seenLinks.has(link)) {
          seenLinks.add(link);
          colorBuckets[link._colorIdx].push(link);
        }
      }

      // If total links is small (<= 2500), also include any spanning links crossing the frustum
      if (layout.links.length <= 2500) {
        for (let i = 0; i < layout.links.length; i++) {
          const link = layout.links[i];
          if (seenLinks.has(link)) continue;
          const s = link.source;
          const t = link.target;
          const lMinX = Math.min(s.x, t.x);
          const lMaxX = Math.max(s.x + s.width, t.x + t.width);
          const lMinY = Math.min(s.y, t.y);
          const lMaxY = Math.max(s.y + s.height, t.y + t.height);
          if (lMaxX >= viewMinX && lMinX <= viewMaxX && lMaxY >= viewMinY && lMinY <= viewMaxY) {
            seenLinks.add(link);
            colorBuckets[link._colorIdx].push(link);
          }
        }
      }

      ctx.lineWidth = 1.6;
      for (let c = 0; c < LINK_REL_COLORS.length; c++) {
        const bucket = colorBuckets[c];
        if (bucket.length === 0) continue;

        ctx.beginPath();
        ctx.strokeStyle = LINK_REL_COLORS[c];
        ctx.globalAlpha = spotlight.active ? SPOTLIGHT_DIM_ALPHA : 0.85;

        for (let i = 0; i < bucket.length; i++) {
          const link = bucket[i];
          const s = link.source;
          const t = link.target;
          if (isRadial) {
            ctx.moveTo(s.x + s.width * 0.5, s.y + s.height * 0.5);
            ctx.lineTo(t.x + t.width * 0.5, t.y + t.height * 0.5);
          } else {
            const sx = s.x + s.width;
            const sy = s.y + s.height * 0.5;
            const tx = t.x;
            const ty = t.y + t.height * 0.5;
            const midX = (sx + tx) * 0.5;
            ctx.moveTo(sx, sy);
            ctx.bezierCurveTo(midX, sy, midX, ty, tx, ty);
          }
        }
        ctx.stroke();
        stats.linkBatchCalls++;
      }

      // Overdraw spotlight ancestor links at full opacity
      if (spotlight.active && spotlight.spotlightSet.size > 0) {
        ctx.globalAlpha = 1.0;
        ctx.lineWidth = 2.4;
        ctx.strokeStyle = '#00c0ef';
        ctx.beginPath();
        for (let c = 0; c < colorBuckets.length; c++) {
          const bucket = colorBuckets[c];
          for (let i = 0; i < bucket.length; i++) {
            const link = bucket[i];
            const sid = String(link.source.id).toLowerCase();
            const tid = String(link.target.id).toLowerCase();
            if (spotlight.spotlightSet.has(sid) && spotlight.spotlightSet.has(tid)) {
              const s = link.source;
              const t = link.target;
              ctx.moveTo(s.x + s.width * 0.5, s.y + s.height * 0.5);
              ctx.lineTo(t.x + t.width * 0.5, t.y + t.height * 0.5);
            }
          }
        }
        ctx.stroke();
      }
    },

    /**
     * LOD 1 (0.22 <= k < 0.55):
     *   - Uses Quadtree2D.queryRange frustum culling
     *   - Draws compact status-bordered pills (110x22px) with truncated devName
     */
    _renderLod1Pills(ctx, culledNodes, spotlight, stats) {
      ctx.font = '600 11px sans-serif';
      ctx.textBaseline = 'middle';

      const maxDetailedPills = 1200;
      const count = culledNodes.length;

      for (let i = 0; i < count; i++) {
        const n = culledNodes[i];
        const d = n.data;
        const nodeId = String(n.id).toLowerCase();
        const inSpotlight = !spotlight.active || spotlight.spotlightSet.has(nodeId);

        if (!inSpotlight) {
          stats.dimmedCount++;
        }
        ctx.globalAlpha = inSpotlight ? 1.0 : SPOTLIGHT_DIM_ALPHA;

        const statusColor = n._statusColor;
        const isHighlighted = this.highlightedMac === nodeId ||
          (spotlight.active && spotlight.directMatchSet.has(nodeId));

        if (i < maxDetailedPills || inSpotlight || n._isInfra) {
          ctx.beginPath();
          ctx.fillStyle = n._isInfra ? '#1e293b' : '#ffffff';
          ctx.strokeStyle = isHighlighted ? '#00c0ef' : statusColor;
          ctx.lineWidth = isHighlighted ? 2.5 : 1.5;
          drawRoundedRectPath(ctx, n.x, n.y, PILL_WIDTH, PILL_HEIGHT, 11);
          ctx.fill();
          ctx.stroke();

          // Left status indicator bar
          ctx.fillStyle = statusColor;
          ctx.fillRect(n.x + 3, n.y + 4, 4, PILL_HEIGHT - 8);

          // Truncated devName
          ctx.fillStyle = n._isInfra ? '#ffffff' : '#1e293b';
          ctx.fillText(truncateLabel(d.devName || n.id, 14), n.x + 11, n.y + PILL_HEIGHT * 0.5);
          stats.pillsDrawn++;
        } else {
          ctx.fillStyle = statusColor;
          ctx.fillRect(n.x, n.y, PILL_WIDTH, PILL_HEIGHT);
          stats.pillsDrawn++;
        }
      }
    },

    /**
     * LOD 2 (0.55 <= k < 1.2) & LOD 3 (k >= 1.2):
     *   - Draws full 190x42px rounded cards on Canvas including:
     *     * port badge (devParentPort / portLabel)
     *     * medium glyph (WiFi / Eth / ?)
     *     * pre-rasterized devIcon from bounded LRU sprite atlas (max 128)
     *     * devName
     *     * VLAN/SSID chip
     *     * devLastIP (at LOD 3)
     *     * [+/-] collapse/expand badge for parent/cluster nodes
     */
    _renderLod2And3Cards(ctx, culledNodes, lodTier, spotlight, stats) {
      const maxDetailedCards = 600;
      const count = culledNodes.length;

      for (let i = 0; i < count; i++) {
        const n = culledNodes[i];
        const d = n.data;
        const nodeId = String(n.id).toLowerCase();
        const inSpotlight = !spotlight.active || spotlight.spotlightSet.has(nodeId);

        if (!inSpotlight) {
          stats.dimmedCount++;
        }
        ctx.globalAlpha = inSpotlight ? 1.0 : SPOTLIGHT_DIM_ALPHA;

        const w = n.width;
        const h = n.height;
        const statusColor = n._statusColor;
        const isHighlighted = this.highlightedMac === nodeId ||
          (spotlight.active && spotlight.directMatchSet.has(nodeId));

        if (i >= maxDetailedCards && !inSpotlight && !n._isInfra) {
          ctx.fillStyle = statusColor;
          ctx.fillRect(n.x, n.y, w, h);
          stats.cardsDrawn++;
          continue;
        }

        // 1. Card background & border
        ctx.beginPath();
        ctx.fillStyle = n.isCluster ? '#fffbeb' : (n._isInfra ? '#f8fafc' : '#ffffff');
        ctx.strokeStyle = isHighlighted ? '#00c0ef' : (n.isCluster ? '#f39c12' : '#cbd5e1');
        ctx.lineWidth = isHighlighted ? 2.5 : 1.2;
        drawRoundedRectPath(ctx, n.x, n.y, w, h, 6);
        ctx.fill();
        ctx.stroke();

        // 2. Left status stripe
        ctx.fillStyle = statusColor;
        ctx.fillRect(n.x, n.y + 2, 4, h - 4);

        // 3. Port badge & medium glyph (WiFi / Eth / ?)
        const portStr = d.portLabel || (d.devParentPort ? String(d.devParentPort) : '');
        const mediumGlyph = resolveMediumGlyph(d);
        const badgeText = portStr !== '' ? `${portStr} ${mediumGlyph}` : mediumGlyph;
        ctx.fillStyle = '#e2e8f0';
        ctx.fillRect(n.x + 8, n.y + 5, 34, 14);
        ctx.fillStyle = '#334155';
        ctx.font = 'bold 9.5px sans-serif';
        ctx.textBaseline = 'middle';
        ctx.fillText(truncateLabel(badgeText, 7), n.x + 10, n.y + 12);

        // 4. Pre-rasterized devIcon from bounded LRU sprite atlas
        const sprite = spriteAtlas.getSprite(d.sanitizedIcon || d.devIcon);
        let textStartX = n.x + 46;
        if (sprite) {
          if (sprite.canvas) {
            ctx.drawImage(sprite.canvas, n.x + 45, n.y + 4, 16, 16);
          } else {
            ctx.fillStyle = sprite.color;
            ctx.fillRect(n.x + 45, n.y + 4, 16, 16);
          }
          textStartX = n.x + 65;
          stats.spritesBlitted++;
        }

        // 5. Device Name
        ctx.fillStyle = '#0f172a';
        ctx.font = 'bold 11.5px sans-serif';
        ctx.fillText(truncateLabel(d.devName || n.id, 16), textStartX, n.y + 13);

        // 6. VLAN / SSID chip on bottom row
        const vlanSsid = (d.devVlan || d.devSSID)
          ? `${d.devVlan ? 'V' + d.devVlan : ''}${d.devVlan && d.devSSID ? '/' : ''}${d.devSSID || ''}`
          : (d.devType || 'Device');
        ctx.fillStyle = '#475569';
        ctx.font = '10px sans-serif';
        ctx.fillText(truncateLabel(vlanSsid, 15), n.x + 8, n.y + 31);

        // 7. LOD 3 (k >= 1.2): Draw devLastIP on bottom-right of card
        if (lodTier >= 3) {
          const ipLabel = d.devLastIP || d.devMac;
          if (ipLabel) {
            ctx.fillStyle = '#0284c7';
            ctx.font = '10px monospace';
            ctx.fillText(truncateLabel(ipLabel, 15), n.x + 92, n.y + 31);
            stats.ipsDrawn++;
          }
        }

        // 8. [+/-] Collapse / Expand badge for nodes with children or clusters
        if (hasCollapsibleChildren(n, this.collapsedMacs)) {
          const isCollapsed = Boolean(d.hiddenChildren) ||
            (n.isCluster && !d.expanded) ||
            this.collapsedMacs.has(nodeId);
          const bx = n.x + w - 20;
          const by = n.y + 5;
          ctx.fillStyle = '#e2e8f0';
          ctx.fillRect(bx, by, 15, 14);
          ctx.fillStyle = '#0f172a';
          ctx.font = 'bold 11px monospace';
          ctx.fillText(isCollapsed ? '+' : '-', bx + 4, by + 7);
        }

        stats.cardsDrawn++;
      }
    },

    // -------------------------------------------------------------------------
    // 8. Interactive Minimap Radar (#naxCanvasMinimap, 180x120px)
    // -------------------------------------------------------------------------

    /**
     * Compute the coordinate mapping between world bounds and the 180x120px Minimap Radar.
     */
    _computeMinimapTransform(layout) {
      const b = layout.bounds;
      const minX = b.minX;
      const minY = b.minY;
      const maxX = b.maxX;
      const maxY = b.maxY;
      const worldW = Math.max(NODE_WIDTH, maxX - minX);
      const worldH = Math.max(NODE_HEIGHT, maxY - minY);
      const pad = 10;

      const scaleX = (MINIMAP_WIDTH - pad * 2) / worldW;
      const scaleY = (MINIMAP_HEIGHT - pad * 2) / worldH;
      const scale = Math.max(0.00001, Math.min(scaleX, scaleY));

      const offsetX = pad + ((MINIMAP_WIDTH - pad * 2) - worldW * scale) * 0.5;
      const offsetY = pad + ((MINIMAP_HEIGHT - pad * 2) - worldH * scale) * 0.5;

      return {
        minX,
        minY,
        worldW,
        worldH,
        scale,
        offsetX,
        offsetY
      };
    },

    /**
     * Render the 180x120px overview radar canvas (#naxCanvasMinimap) showing the full
     * 30,000-node footprint and draggable camera viewport box.
     */
    renderMinimap(explicitCtx, explicitLayout) {
      const mCtx = explicitCtx || this.minimapCtx;
      const layout = explicitLayout || this.layout;
      if (!mCtx || !layout) {
        return null;
      }

      const tf = this._computeMinimapTransform(layout);
      mCtx.clearRect(0, 0, MINIMAP_WIDTH, MINIMAP_HEIGHT);

      // Radar background
      mCtx.fillStyle = 'rgba(15, 23, 42, 0.88)';
      mCtx.fillRect(0, 0, MINIMAP_WIDTH, MINIMAP_HEIGHT);

      // Sample up to 2,000 leaf points + all infra nodes so 30,000-node radar draws in < 0.5 ms
      const nodes = layout.nodes;
      const stride = nodes.length > 2000 ? Math.ceil(nodes.length / 2000) : 1;

      mCtx.beginPath();
      mCtx.fillStyle = '#00a65a';
      for (let i = 0; i < nodes.length; i += stride) {
        const n = nodes[i];
        const mx = tf.offsetX + (n.x - tf.minX) * tf.scale;
        const my = tf.offsetY + (n.y - tf.minY) * tf.scale;
        mCtx.rect(mx, my, 2, 2);
      }
      mCtx.fill();

      // Draw infrastructure nodes prominently on radar
      const infra = layout._infraNodes;
      if (infra.length > 0) {
        mCtx.beginPath();
        mCtx.fillStyle = '#00c0ef';
        for (let i = 0; i < infra.length; i++) {
          const n = infra[i];
          const mx = tf.offsetX + (n.x - tf.minX) * tf.scale;
          const my = tf.offsetY + (n.y - tf.minY) * tf.scale;
          mCtx.rect(mx - 1, my - 1, 3.5, 3.5);
        }
        mCtx.fill();
      }

      // Draw draggable camera viewport box
      const k = Math.max(0.01, this.camera.k);
      const cssW = this.viewport.cssWidth;
      const cssH = this.viewport.cssHeight;

      const viewWorldX = (0 - this.camera.tx) / k;
      const viewWorldY = (0 - this.camera.ty) / k;
      const viewWorldW = cssW / k;
      const viewWorldH = cssH / k;

      const vx = Math.max(1, Math.min(MINIMAP_WIDTH - 6, tf.offsetX + (viewWorldX - tf.minX) * tf.scale));
      const vy = Math.max(1, Math.min(MINIMAP_HEIGHT - 6, tf.offsetY + (viewWorldY - tf.minY) * tf.scale));
      const vw = Math.max(8, Math.min(MINIMAP_WIDTH - vx - 1, viewWorldW * tf.scale));
      const vh = Math.max(8, Math.min(MINIMAP_HEIGHT - vy - 1, viewWorldH * tf.scale));

      mCtx.strokeStyle = '#00c0ef';
      mCtx.lineWidth = 1.5;
      mCtx.strokeRect(vx, vy, vw, vh);
      mCtx.fillStyle = 'rgba(0, 192, 239, 0.15)';
      mCtx.fillRect(vx, vy, vw, vh);

      return {
        minimapWidth: MINIMAP_WIDTH,
        minimapHeight: MINIMAP_HEIGHT,
        viewportBox: { x: vx, y: vy, width: vw, height: vh }
      };
    },

    /**
     * Pan the main camera when the user clicks or drags on `#naxCanvasMinimap`.
     */
    handleMinimapPointer(event) {
      if (!this.layout || !event) {
        return null;
      }
      const rect = this.minimapCanvas
        ? this.minimapCanvas.getBoundingClientRect()
        : { left: 0, top: 0 };
      const localX = event.clientX - rect.left;
      const localY = event.clientY - rect.top;

      const tf = this._computeMinimapTransform(this.layout);
      const worldX = tf.minX + (localX - tf.offsetX) / tf.scale;
      const worldY = tf.minY + (localY - tf.offsetY) / tf.scale;

      const cssW = this.viewport.cssWidth;
      const cssH = this.viewport.cssHeight;
      const k = Math.max(0.01, this.camera.k);

      this.camera.tx = Math.round(cssW * 0.5 - worldX * k);
      this.camera.ty = Math.round(cssH * 0.5 - worldY * k);
      this.renderFrame();

      return { worldX, worldY, tx: this.camera.tx, ty: this.camera.ty };
    },

    // -------------------------------------------------------------------------
    // 9. O(log N) Quadtree Hit-Testing (Hover #hover-box & Click Dispatch)
    // -------------------------------------------------------------------------

    /**
     * Convert pointer (clientX, clientY) to world coordinates ((x - tx)/k, (y - ty)/k).
     */
    screenToWorld(clientX, clientY) {
      const rect = this.canvas
        ? this.canvas.getBoundingClientRect()
        : { left: 0, top: 0 };
      const localX = clientX - rect.left;
      const localY = clientY - rect.top;
      const k = Math.max(0.0001, this.camera.k);
      const worldX = (localX - this.camera.tx) / k;
      const worldY = (localY - this.camera.ty) / k;
      return { localX, localY, worldX, worldY };
    },

    /**
     * Query Quadtree2D in O(log N) and classify hit region ('collapse-badge' vs 'body').
     */
    hitTestWorld(worldX, worldY) {
      if (!this.layout || !this.layout.quadtree) {
        return null;
      }

      let hitNode = null;
      const candidates = this.layout.quadtree.queryRange(worldX - 4, worldY - 4, worldX + 4, worldY + 4);
      for (let i = candidates.length - 1; i >= 0; i--) {
        const c = candidates[i];
        const cw = c.width;
        const ch = c.height;
        if (worldX >= c.x && worldX <= c.x + cw && worldY >= c.y && worldY <= c.y + ch) {
          hitNode = c;
          break;
        }
      }

      if (!hitNode) {
        hitNode = this.layout.quadtree.findAt(worldX, worldY, NODE_WIDTH, NODE_HEIGHT);
      }

      if (!hitNode) {
        return null;
      }

      const w = hitNode.width;
      const h = hitNode.height;
      const collapsible = hasCollapsibleChildren(hitNode, this.collapsedMacs);
      const inCollapseBadge = collapsible &&
        worldX >= hitNode.x + w - 26 &&
        worldX <= hitNode.x + w + 4 &&
        worldY >= hitNode.y &&
        worldY <= hitNode.y + h;

      return {
        node: hitNode,
        region: inCollapseBadge ? 'collapse-badge' : 'body',
        worldX,
        worldY
      };
    },

    hitTestScreen(clientX, clientY) {
      const coords = this.screenToWorld(clientX, clientY);
      return this.hitTestWorld(coords.worldX, coords.worldY);
    },

    /**
     * Handle mousemove over the canvas: query Quadtree2D and show/hide #hover-box.
     */
    handlePointerHover(event) {
      if (!event) return null;
      const hit = this.hitTestScreen(event.clientX || 0, event.clientY || 0);
      if (!hit || !hit.node) {
        this.hoveredNode = null;
        this._hideHoverBox();
        return null;
      }

      this.hoveredNode = hit.node;
      this._showHoverBox(hit.node, event);
      return hit;
    },

    _applyCollapsedMacsToTree(rootNode) {
      if (!rootNode) return;
      const stack = [rootNode];
      while (stack.length > 0) {
        const curr = stack.pop();
        if (!curr) continue;
        const mac = String(curr.devMac || curr.id || '').toLowerCase();
        if (!curr.isCluster) {
          curr.hiddenChildren = this.collapsedMacs.has(mac);
        }
        if (Array.isArray(curr.children)) {
          for (let i = 0; i < curr.children.length; i++) {
            stack.push(curr.children[i]);
          }
        }
      }
    },

    /**
     * Handle click on the canvas:
     *   - Clicking [+/-] badge toggles cluster or subtree collapse
     *   - Clicking node body highlights node and invokes handleNodeClick
     */
    handlePointerClick(event) {
      if (!event) return null;
      const hit = this.hitTestScreen(event.clientX || 0, event.clientY || 0);
      if (!hit || !hit.node) {
        return null;
      }

      const node = hit.node;
      const d = node.data || node;
      const mac = String(d.devMac || node.id || '').toLowerCase();

      if (hit.region === 'collapse-badge') {
        if (node.isCluster || d.isCluster) {
          const clusterId = d.clusterId || node.id;
          if (this.host && typeof this.host.toggleCluster === 'function') {
            this.host.toggleCluster(clusterId);
          } else {
            const engine = getScaleEngine();
            if (engine && typeof engine.expandCluster === 'function') {
              engine.expandCluster(clusterId);
            }
          }
          this.renderFrame();
          return { action: 'toggle-cluster', clusterId, node };
        }

        if (this.collapsedMacs.has(mac)) {
          this.collapsedMacs.delete(mac);
        } else {
          this.collapsedMacs.add(mac);
        }

        d.hiddenChildren = this.collapsedMacs.has(mac);
        const rootTree = this.lastState
          ? (this.lastState.clusteredTree || this.lastState.activeSubtreeRoot || this.lastState.fullHierarchy)
          : null;
        if (rootTree) {
          this._applyCollapsedMacsToTree(rootTree);
          this.layout = computeLayout(rootTree, this.layoutMode);
          if (this.lastState) {
            this.lastState.layout = this.layout;
          }
        }
        this.renderFrame();

        return {
          action: 'toggle-subtree',
          mac,
          collapsed: this.collapsedMacs.has(mac),
          node
        };
      }

      // Node body clicked: highlight & invoke handleNodeClick
      this.highlightedMac = mac;
      if (this.host && typeof this.host.highlightNode === 'function') {
        this.host.highlightNode(mac);
      }

      const parentMac = String(d.devParentMAC || node.parentId || '').toLowerCase();
      const isNetNode = +d.devIsNetworkNodeDynamic === 1 ? 1 : 0;
      const attrs = {
        'data-mac': mac,
        'data-parentMac': parentMac,
        'data-parentmac': parentMac,
        'data-devIsNetworkNodeDynamic': String(isNetNode),
        'data-devisnetworknodedynamic': String(isNetNode)
      };

      const proxyEl = {
        mac,
        parentmac: parentMac,
        devisnetworknodedynamic: isNetNode,
        getAttribute(name) {
          return attrs[name] ?? '';
        }
      };

      if (typeof globalScope.handleNodeClick === 'function') {
        globalScope.handleNodeClick(proxyEl);
      }

      this.renderFrame();
      return { action: 'node-click', mac, node };
    },

    _showHoverBox(layoutNode, event) {
      const d = layoutNode.data;
      const ui = getUiComponents();
      const engine = getScaleEngine();
      const escapeHtml = engine.escapeHtml;

      const hoverSource = {
        icon: d.sanitizedIcon || d.devIcon || '',
        name: d.devName || layoutNode.id,
        ip: d.devLastIP || 'N/A',
        mac: d.devMac || layoutNode.id,
        vendor: d.devVendor || 'Unknown',
        type: d.devType || 'Unknown',
        firstseen: d.devFirstConnection || 'Unknown',
        lastseen: d.devLastConnection || 'Unknown',
        relationship: d.devParentRelType || 'child',
        port: d.portLabel || d.devParentPort || '',
        ssid: d.devSSID || '',
        site: d.devSite || '',
        status: d.status || 'online',
        present: d.devPresentLastScan ?? 1,
        alertdown: d.devAlertDown ?? 0,
        flapping: d.devFlapping ?? 0,
        sleeping: d.devIsSleeping ?? 0,
        archived: d.devIsArchived ?? 0,
        isnew: d.devIsNew ?? 0
      };

      const html = (ui && typeof ui.buildHoverNodeHtml === 'function')
        ? ui.buildHoverNodeHtml(hoverSource)
        : `<div><b class="devName">${escapeHtml(hoverSource.name)}</b></div><hr/>` +
          `<div class="line"><b>IP:</b> <span>${escapeHtml(hoverSource.ip)}</span></div>` +
          `<div class="line"><b>MAC:</b> <span>${escapeHtml(hoverSource.mac)}</span></div>`;

      const pageX = event.pageX !== undefined ? event.pageX : event.clientX;
      const pageY = event.pageY !== undefined ? event.pageY : event.clientY;

      const doc = globalScope.document;
      if (doc && typeof doc.getElementById === 'function') {
        let hoverEl = doc.getElementById('hover-box');
        if (!hoverEl && doc.body) {
          hoverEl = doc.createElement('div');
          hoverEl.id = 'hover-box';
          doc.body.appendChild(hoverEl);
        }
        if (hoverEl) {
          hoverEl.innerHTML = html;
          hoverEl.style.display = 'block';
          hoverEl.style.left = `${pageX + 15}px`;
          hoverEl.style.top = `${pageY + 15}px`;
        }
      }
      return html;
    },

    _hideHoverBox() {
      const doc = globalScope && globalScope.document;
      if (doc && typeof doc.getElementById === 'function') {
        const hoverEl = doc.getElementById('hover-box');
        if (hoverEl && hoverEl.style) {
          hoverEl.style.display = 'none';
        }
      }
    },

    /**
     * Reset internal renderer state for deterministic unit testing.
     */
    reset() {
      this.destroy();
      spriteAtlas.clear();
      this.layout = null;
      this.layoutMode = 'horizontal';
      this.camera = { tx: 40, ty: 40, k: 0.85 };
      this.viewport = { width: 1200, height: 640, cssWidth: 1200, cssHeight: 640, dpr: 1, scaleX: 1, scaleY: 1, clamped: false };
      this.searchQuery = '';
      this.searchMatches = [];
      this.highlightedMac = null;
      this.hoveredNode = null;
      this.collapsedMacs.clear();
      this.lastFrameStats = null;
      this._hasFittedOnce = false;
      this._initialized = false;
    }
  };

  return NaxCanvasRenderer;
});

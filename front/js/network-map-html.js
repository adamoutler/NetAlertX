/* -----------------------------------------------------------------------------
 *  NetAlertX
 *  Open Source Network Guard / WIFI & LAN intrusion detector
 *
 *  network-map-html.js - Plugin 3: Quadtree-Virtualized HTML Node Cards
 *    - NETALERTXN-12 (Plugin 3A): Crisp native HTML device cards (.nax-html-card)
 *      with RJ45/WiFi port chips (.nax-port-chip), status-colored sanitized SVG/FA
 *      icons (.nax-card-icon), primary/secondary metadata (.nax-card-body) with
 *      VLAN/SSID pills, subtree collapse badges (.nax-card-collapse), and
 *      cubic Bezier link underlay (<canvas class="nax-html-links-canvas"> + SVG).
 *    - NETALERTXN-13 (Plugin 3B): Fixed-size recycled DOM pool (POOL_SIZE = 150)
 *      positioned via transform: translate3d(x, y, 0), Quadtree2D frustum
 *      windowing, >150 frustum Super-Node clustering + macro canvas summary points,
 *      inline cluster pagination (1-25 of N), and 1-click subtree focus.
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
    globalScope.NaxHtmlRenderer = plugin;
    if (globalScope.NaxMapHost && typeof globalScope.NaxMapHost.registerRenderer === 'function') {
      globalScope.NaxMapHost.registerRenderer('html', plugin);
    }
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const globalScope = (typeof window !== 'undefined') ? window : (root || globalThis);

  // ---------------------------------------------------------------------------
  // Constants & Pool Limits
  // ---------------------------------------------------------------------------
  const POOL_SIZE = 150;
  const MAX_PRIORITY_INFRA_WHEN_LEAVES_PRESENT = 110;
  const DEFAULT_VIEWPORT_WIDTH = 1280;
  const DEFAULT_VIEWPORT_HEIGHT = 600;
  const MIN_ZOOM = 0.015;
  const MAX_ZOOM = 2.5;
  const MACRO_ZOOM_THRESHOLD = 0.45;
  const DEFAULT_NODE_WIDTH = 190;
  const DEFAULT_NODE_HEIGHT = 28;
  const NETWORK_DEVICE_TYPES = new Set([
    'internet', 'gateway', 'firewall', 'switch', 'router', 'ap',
    'access point', 'wlan', 'plc', 'hypervisor', 'bridge', 'repeater', 'modem'
  ]);

  const ALL_CARD_DATA_ATTRS = [
    'data-node-id',
    'data-mac',
    'data-parentmac',
    'data-parentMac',
    'data-name',
    'data-ip',
    'data-vendor',
    'data-type',
    'data-devisnetworknodedynamic',
    'data-devIsNetworkNodeDynamic',
    'data-lastseen',
    'data-firstseen',
    'data-relationship',
    'data-port',
    'data-ssid',
    'data-vlan',
    'data-site',
    'data-flapping',
    'data-sleeping',
    'data-archived',
    'data-isnew',
    'data-status',
    'data-present',
    'data-alertdown',
    'data-icon',
    'data-cluster-id',
    'data-hidden-children',
    'data-child-count'
  ];

  // ---------------------------------------------------------------------------
  // Scale Engine & Sanitizer Resolution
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

  function escapeHtml(str) {
    const engine = getScaleEngine();
    if (engine && typeof engine.escapeHtml === 'function') {
      return engine.escapeHtml(str);
    }
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;')
      .replace(/`/g, '&#096;');
  }

  /**
   * Scrub dangerous HTML tags and inline on*= handler tokens from untrusted text strings
   * so neither DOM attributes nor serialized innerHTML contain executable or handler patterns.
   */
  function sanitizeUntrustedText(val) {
    if (val === null || val === undefined || val === '') return '';
    const s = typeof val === 'string' ? val : String(val);
    if (!/[<>"'=]/.test(s)) return s;
    return s
      .replace(/<\s*\/?\s*(script|iframe|foreignobject|object|embed|svg|img|style|link|meta)\b[^>]*>/gi, '')
      .replace(/\bon[a-z]+\s*=/gi, '')
      .replace(/javascript\s*:/gi, '');
  }

  function sanitizeSvgIcon(rawHtml) {
    const engine = getScaleEngine();
    if (engine && typeof engine.sanitizeSvgIcon === 'function') {
      return engine.sanitizeSvgIcon(rawHtml);
    }
    if (typeof globalScope.sanitizeSvgIcon === 'function') {
      return globalScope.sanitizeSvgIcon(rawHtml);
    }
    return '';
  }

  function decodeAndSanitizeIcon(rawOrBase64Icon) {
    if (!rawOrBase64Icon || typeof rawOrBase64Icon !== 'string') {
      return '';
    }
    if (rawOrBase64Icon.includes('<')) {
      return sanitizeSvgIcon(rawOrBase64Icon);
    }
    const engine = getScaleEngine();
    if (engine && typeof engine.decodeAndSanitizeIcon === 'function') {
      return engine.decodeAndSanitizeIcon(rawOrBase64Icon);
    }
    return sanitizeSvgIcon(rawOrBase64Icon);
  }

  function resolveRelConf(relType) {
    if (typeof globalScope.getRelationshipConf === 'function') {
      try {
        const conf = globalScope.getRelationshipConf(relType);
        if (conf && conf.color) return conf;
      } catch (e) { /* fallback below */ }
    }
    switch (relType) {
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

  function resolveDashPattern(dashStyle) {
    if (dashStyle === 'dotted') return [2, 4];
    if (dashStyle === 'solid') return [];
    return [6, 4];
  }

  function resolveStatusMeta(nodeData) {
    const st = nodeData.status || '';
    if (st === 'online' || (+nodeData.devPresentLastScan === 1 && +nodeData.devFlapping === 0)) {
      return { status: 'online', borderClass: 'status-online', iconTextClass: 'text-green', color: '#00a65a' };
    }
    if (st === 'flapping' || (+nodeData.devPresentLastScan === 1 && +nodeData.devFlapping === 1)) {
      return { status: 'flapping', borderClass: 'status-flapping', iconTextClass: 'text-yellow', color: '#f39c12' };
    }
    if (st === 'sleeping' || +nodeData.devIsSleeping === 1) {
      return { status: 'sleeping', borderClass: 'status-sleeping', iconTextClass: 'text-aqua', color: '#00c0ef' };
    }
    if (st === 'archived' || +nodeData.devIsArchived === 1) {
      return { status: 'archived', borderClass: 'status-archived', iconTextClass: 'text-gray50', color: '#808080' };
    }
    if (st === 'down' || +nodeData.devAlertDown === 1) {
      return { status: 'down', borderClass: 'status-down', iconTextClass: 'text-red', color: '#dd4b39' };
    }
    return { status: 'offline', borderClass: 'status-offline', iconTextClass: 'text-gray50', color: '#808080' };
  }

  function resolveMediumMeta(nodeData) {
    const ssid = sanitizeUntrustedText(nodeData.devSSID ?? '').trim();
    const rawParentPortStr = sanitizeUntrustedText(nodeData.devParentPort ?? '').trim();
    const rawPort = nodeData.portLabel !== undefined && nodeData.portLabel !== ''
      ? sanitizeUntrustedText(nodeData.portLabel).trim()
      : rawParentPortStr;
    const cleanPort = (rawPort === '0' || rawPort === 'None' || rawPort === 'none' || rawPort === 'null')
      ? ''
      : rawPort;
    const rawParentLower = rawParentPortStr.toLowerCase();
    const hasNumericParentPort = rawParentPortStr !== '' &&
      rawParentLower !== 'none' &&
      rawParentLower !== 'null' &&
      rawParentLower !== 'undefined' &&
      !Number.isNaN(Number(rawParentPortStr)) &&
      Number(rawParentPortStr) >= 0;
    const portNum = cleanPort !== '' ? Number(cleanPort) : NaN;
    const isEth = Boolean(nodeData.devIsEthernet) ||
      (ssid === '' && ((Number.isFinite(portNum) && portNum > 0) || hasNumericParentPort));

    if (nodeData.isCluster) {
      const cIcon = nodeData.mediumIcon || (ssid !== '' ? 'fa-wifi' : (isEth ? 'fa-ethernet' : 'fa-layer-group'));
      return {
        medium: nodeData.connectionMedium || (ssid !== '' ? 'wifi' : (isEth ? 'ethernet' : 'cluster')),
        iconClass: cIcon,
        portLabel: cleanPort || String(nodeData.qty || (nodeData.members ? nodeData.members.length : 0)),
        isEthernet: isEth
      };
    }

    if (ssid !== '' && ssid !== 'None' && ssid !== 'null') {
      return {
        medium: 'wifi',
        iconClass: 'fa-wifi',
        portLabel: cleanPort,
        isEthernet: false
      };
    }
    if (isEth) {
      return {
        medium: 'ethernet',
        iconClass: 'fa-ethernet',
        portLabel: cleanPort,
        isEthernet: true
      };
    }
    return {
      medium: 'unknown',
      iconClass: 'fa-circle-question',
      portLabel: cleanPort,
      isEthernet: false
    };
  }

  // ---------------------------------------------------------------------------
  // Lightweight Virtual DOM Fallback (for Node.js unit test environments)
  // ---------------------------------------------------------------------------
  function matchesSimpleSelector(el, sel) {
    if (!el || !sel) return false;
    const s = sel.trim();
    if (!s) return false;

    const attrRegex = /\[([a-zA-Z0-9_:-]+)(?:="([^"]*)")?\]/g;
    let attrMatch;
    while ((attrMatch = attrRegex.exec(s)) !== null) {
      const attrName = attrMatch[1];
      const attrVal = attrMatch[2];
      if (!el.hasAttribute(attrName)) return false;
      if (attrVal !== undefined && el.getAttribute(attrName) !== attrVal) return false;
    }

    const withoutAttrs = s.replace(/\[[^\]]+\]/g, '');
    if (!withoutAttrs) return true;

    const idMatch = withoutAttrs.match(/#([a-zA-Z0-9_-]+)/);
    if (idMatch && el.id !== idMatch[1]) {
      return false;
    }

    const tagMatch = withoutAttrs.match(/^([a-zA-Z0-9-]+)/);
    if (tagMatch) {
      const expectedTag = tagMatch[1].toLowerCase();
      if ((el.tagName || '').toLowerCase() !== expectedTag) {
        return false;
      }
    }

    const classMatches = withoutAttrs.match(/\.([a-zA-Z0-9_-]+)/g);
    if (classMatches) {
      for (let i = 0; i < classMatches.length; i++) {
        const cls = classMatches[i].slice(1);
        if (!el.classList.contains(cls)) {
          return false;
        }
      }
    }

    return true;
  }

  function matchesSelectorChain(el, chainStr) {
    const parts = chainStr.trim().split(/\s+/);
    if (parts.length === 0) return false;
    if (!matchesSimpleSelector(el, parts[parts.length - 1])) {
      return false;
    }
    let curr = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      while (curr && !matchesSimpleSelector(curr, parts[i])) {
        curr = curr.parentNode;
      }
      if (!curr) return false;
      curr = curr.parentNode;
    }
    return true;
  }

  function matchesAnySelector(el, selectorGroup) {
    if (!selectorGroup || typeof selectorGroup !== 'string') return false;
    const groups = selectorGroup.split(',');
    for (let i = 0; i < groups.length; i++) {
      if (matchesSelectorChain(el, groups[i])) {
        return true;
      }
    }
    return false;
  }

  function createVirtualCanvasContext(canvasEl) {
    const ops = [];
    return {
      canvas: canvasEl,
      ops,
      strokeStyle: '#000',
      fillStyle: '#000',
      lineWidth: 1,
      font: '11px sans-serif',
      textAlign: 'left',
      textBaseline: 'middle',
      save() { ops.push({ type: 'save' }); },
      restore() { ops.push({ type: 'restore' }); },
      setTransform(a, b, c, d, e, f) { ops.push({ type: 'setTransform', args: [a, b, c, d, e, f] }); },
      clearRect(x, y, w, h) { ops.length = 0; ops.push({ type: 'clearRect', args: [x, y, w, h] }); },
      beginPath() { ops.push({ type: 'beginPath' }); },
      moveTo(x, y) { ops.push({ type: 'moveTo', x, y }); },
      lineTo(x, y) { ops.push({ type: 'lineTo', x, y }); },
      bezierCurveTo(cx1, cy1, cx2, cy2, x2, y2) {
        ops.push({
          type: 'bezierCurveTo',
          cx1,
          cy1,
          cx2,
          cy2,
          x2,
          y2,
          strokeStyle: this.strokeStyle,
          lineDash: this._lineDash ? this._lineDash.slice() : []
        });
      },
      arc(x, y, r) {
        ops.push({ type: 'arc', x, y, r, fillStyle: this.fillStyle });
      },
      stroke() { ops.push({ type: 'stroke', strokeStyle: this.strokeStyle }); },
      fill() { ops.push({ type: 'fill', fillStyle: this.fillStyle }); },
      fillText(text, x, y) { ops.push({ type: 'fillText', text, x, y }); },
      setLineDash(dash) {
        this._lineDash = Array.isArray(dash) ? dash.slice() : [];
        ops.push({ type: 'setLineDash', dash: this._lineDash });
      }
    };
  }

  function createVirtualElement(tagName, ownerDoc) {
    const tag = String(tagName || 'div').toLowerCase();
    const attrMap = new Map();
    const classSet = new Set();
    const listeners = new Map();
    let rawInnerHtml = null;
    let rawTextContent = '';

    const el = {
      nodeType: 1,
      tagName: tag.toUpperCase(),
      ownerDocument: ownerDoc || null,
      parentNode: null,
      children: [],
      style: {
        transform: '',
        display: '',
        width: '',
        height: ''
      },
      dataset: {},
      _attrMap: attrMap,
      _listeners: listeners,

      get id() {
        return attrMap.get('id') || '';
      },
      set id(val) {
        if (val === null || val === undefined || val === '') {
          attrMap.delete('id');
        } else {
          attrMap.set('id', String(val));
        }
      },

      get className() {
        return Array.from(classSet).join(' ');
      },
      set className(val) {
        classSet.clear();
        const parts = String(val || '').trim().split(/\s+/).filter(Boolean);
        for (let i = 0; i < parts.length; i++) {
          classSet.add(parts[i]);
        }
        if (classSet.size > 0) {
          attrMap.set('class', Array.from(classSet).join(' '));
        } else {
          attrMap.delete('class');
        }
      },

      classList: {
        add(...names) {
          for (let i = 0; i < names.length; i++) {
            const n = String(names[i] || '').trim();
            if (n) classSet.add(n);
          }
          attrMap.set('class', Array.from(classSet).join(' '));
        },
        remove(...names) {
          for (let i = 0; i < names.length; i++) {
            classSet.delete(names[i]);
          }
          if (classSet.size > 0) {
            attrMap.set('class', Array.from(classSet).join(' '));
          } else {
            attrMap.delete('class');
          }
        },
        toggle(name, force) {
          const shouldAdd = force !== undefined ? Boolean(force) : !classSet.has(name);
          if (shouldAdd) classSet.add(name);
          else classSet.delete(name);
          attrMap.set('class', Array.from(classSet).join(' '));
          return shouldAdd;
        },
        contains(name) {
          return classSet.has(name);
        }
      },

      get attributes() {
        const list = [];
        for (const [name, value] of attrMap.entries()) {
          list.push({ name, value });
        }
        return list;
      },

      setAttribute(name, value) {
        const k = String(name);
        const v = String(value ?? '');
        if (k === 'class') {
          this.className = v;
          return;
        }
        attrMap.set(k, v);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          this.dataset[camel] = v;
        }
      },

      getAttribute(name) {
        const k = String(name);
        if (k === 'class') return this.className;
        return attrMap.has(k) ? attrMap.get(k) : null;
      },

      hasAttribute(name) {
        const k = String(name);
        if (k === 'class') return classSet.size > 0;
        return attrMap.has(k);
      },

      removeAttribute(name) {
        const k = String(name);
        if (k === 'class') {
          this.className = '';
          return;
        }
        attrMap.delete(k);
        if (k.startsWith('data-')) {
          const camel = k.slice(5).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
          delete this.dataset[camel];
        }
      },

      appendChild(child) {
        if (!child) return child;
        if (child.parentNode && child.parentNode !== this && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        const idx = this.children.indexOf(child);
        if (idx !== -1) {
          this.children.splice(idx, 1);
        }
        child.parentNode = this;
        this.children.push(child);
        rawInnerHtml = null;
        return child;
      },

      removeChild(child) {
        const idx = this.children.indexOf(child);
        if (idx !== -1) {
          this.children.splice(idx, 1);
          child.parentNode = null;
        }
        return child;
      },

      get textContent() {
        if (this.children.length === 0) {
          return rawTextContent;
        }
        let out = '';
        for (let i = 0; i < this.children.length; i++) {
          out += this.children[i].textContent || '';
        }
        return out;
      },
      set textContent(val) {
        for (let i = 0; i < this.children.length; i++) {
          this.children[i].parentNode = null;
        }
        this.children.length = 0;
        rawInnerHtml = null;
        rawTextContent = val === null || val === undefined ? '' : String(val);
      },

      get outerHTML() {
        let attrStr = '';
        for (const [k, v] of attrMap.entries()) {
          attrStr += ` ${k}="${escapeHtml(v)}"`;
        }
        if (this.style && this.style.transform) {
          const styleVal = `transform: ${this.style.transform};${this.style.display ? ` display: ${this.style.display};` : ''}`;
          attrStr += ` style="${escapeHtml(styleVal)}"`;
        }
        return `<${tag}${attrStr}>${this.innerHTML}</${tag}>`;
      },

      get innerHTML() {
        if (this.children.length > 0) {
          let html = '';
          for (let i = 0; i < this.children.length; i++) {
            html += this.children[i].outerHTML;
          }
          return html;
        }
        if (rawInnerHtml !== null) {
          return rawInnerHtml;
        }
        return escapeHtml(rawTextContent);
      },
      set innerHTML(val) {
        for (let i = 0; i < this.children.length; i++) {
          this.children[i].parentNode = null;
        }
        this.children.length = 0;
        rawTextContent = '';
        rawInnerHtml = val === null || val === undefined ? '' : String(val);

        if (rawInnerHtml.includes('<')) {
          const parsed = parseSimpleSanitizedMarkup(rawInnerHtml, ownerDoc);
          for (let i = 0; i < parsed.length; i++) {
            parsed[i].parentNode = this;
            this.children.push(parsed[i]);
          }
          if (parsed.length > 0) {
            rawInnerHtml = null;
          }
        }
      },

      querySelector(selector) {
        const res = this.querySelectorAll(selector);
        return res.length > 0 ? res[0] : null;
      },

      querySelectorAll(selector) {
        const found = [];
        function walk(node) {
          const kids = node.children || [];
          for (let i = 0; i < kids.length; i++) {
            const child = kids[i];
            if (matchesAnySelector(child, selector)) {
              found.push(child);
            }
            if (child.children && child.children.length > 0) {
              walk(child);
            }
          }
        }
        walk(this);
        return found;
      },

      closest(selector) {
        let curr = this;
        while (curr) {
          if (matchesAnySelector(curr, selector)) return curr;
          curr = curr.parentNode;
        }
        return null;
      },

      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },

      removeEventListener(type, fn) {
        const list = listeners.get(type);
        if (!list) return;
        const idx = list.indexOf(fn);
        if (idx !== -1) list.splice(idx, 1);
      },

      dispatchEvent(evt) {
        const type = evt && evt.type;
        if (!type) return false;
        if (!evt.target) evt.target = this;
        let curr = this;
        while (curr) {
          const list = curr._listeners && curr._listeners.get(type);
          if (list) {
            for (let i = 0; i < list.length; i++) {
              list[i].call(curr, evt);
            }
          }
          if (evt.cancelBubble) break;
          curr = curr.parentNode;
        }
        return true;
      },

      getBoundingClientRect() {
        return {
          left: 0,
          top: 0,
          width: this.clientWidth || DEFAULT_VIEWPORT_WIDTH,
          height: this.clientHeight || DEFAULT_VIEWPORT_HEIGHT
        };
      }
    };

    if (tag === 'canvas') {
      el.width = DEFAULT_VIEWPORT_WIDTH;
      el.height = DEFAULT_VIEWPORT_HEIGHT;
      el._ctx2d = createVirtualCanvasContext(el);
      el.getContext = function (contextType) {
        if (contextType === '2d') return this._ctx2d;
        return null;
      };
    }

    return el;
  }

  function parseSimpleSanitizedMarkup(markup, ownerDoc) {
    const result = [];
    const stack = [];
    const tagRe = /<(\/?)([a-zA-Z0-9:-]+)([^>]*?)(\/?)>/g;
    let match;
    while ((match = tagRe.exec(markup)) !== null) {
      const isClosing = match[1] === '/';
      const tagName = match[2].toLowerCase();
      const attrChunk = match[3] || '';
      const isSelfClosing = match[4] === '/' || tagName === 'path' || tagName === 'circle' || tagName === 'rect' || tagName === 'line';

      if (isClosing) {
        if (stack.length > 0) stack.pop();
        continue;
      }

      const childEl = createVirtualElement(tagName, ownerDoc);
      const attrRe = /([a-zA-Z0-9_:-]+)\s*=\s*"([^"]*)"/g;
      let aMatch;
      while ((aMatch = attrRe.exec(attrChunk)) !== null) {
        childEl.setAttribute(aMatch[1], aMatch[2]);
      }

      if (stack.length > 0) {
        stack[stack.length - 1].appendChild(childEl);
      } else {
        result.push(childEl);
      }

      if (!isSelfClosing) {
        stack.push(childEl);
      }
    }
    return result;
  }

  function createVirtualDocument() {
    const doc = {
      isVirtualDocument: true,
      createElement(tag) {
        return createVirtualElement(tag, doc);
      },
      createElementNS(ns, tag) {
        return createVirtualElement(tag, doc);
      }
    };
    return doc;
  }

  const fallbackVirtualDoc = createVirtualDocument();

  function resolveDocument(container) {
    if (container && container.ownerDocument && typeof container.ownerDocument.createElement === 'function') {
      return container.ownerDocument;
    }
    if (globalScope && globalScope.document && typeof globalScope.document.createElement === 'function') {
      return globalScope.document;
    }
    return fallbackVirtualDoc;
  }

  function upgradeContainerIfNeeded(container) {
    if (!container) {
      return createVirtualElement('div', fallbackVirtualDoc);
    }
    if (typeof container.appendChild !== 'function' || typeof container.querySelectorAll !== 'function') {
      const vContainer = createVirtualElement('div', fallbackVirtualDoc);
      vContainer.id = container.id || 'networkTree';
      container.children = vContainer.children;
      container.appendChild = function (child) {
        const res = vContainer.appendChild(child);
        container.innerHTML = vContainer.innerHTML;
        return res;
      };
      container.removeChild = function (child) {
        const res = vContainer.removeChild(child);
        container.innerHTML = vContainer.innerHTML;
        return res;
      };
      container.querySelector = function (sel) {
        return vContainer.querySelector(sel);
      };
      container.querySelectorAll = function (sel) {
        return vContainer.querySelectorAll(sel);
      };
      container.ownerDocument = fallbackVirtualDoc;
      container._virtualRoot = vContainer;
    }
    return container;
  }

  // ---------------------------------------------------------------------------
  // Internal Renderer State & Recycled Pool Management
  // ---------------------------------------------------------------------------
  const runtime = {
    container: null,
    doc: null,
    stageEl: null,
    canvasEl: null,
    worldEl: null,
    svgEl: null,
    cardsLayerEl: null,
    hudEl: null,
    cardPool: [],
    freePool: [],
    activeCardMap: new Map(),
    collapsedMacs: new Set(),
    visibleLinks: [],
    macroSummaryNodes: [],
    frustumNodesCount: 0,
    lastRenderDurationMs: 0,
    viewportWidth: DEFAULT_VIEWPORT_WIDTH,
    viewportHeight: DEFAULT_VIEWPORT_HEIGHT,
    panX: 30,
    panY: 30,
    zoom: 1,
    hasUserCamera: false,
    lastLayoutRef: null,
    lastState: null,
    lastHost: null,
    isDragging: false,
    dragStartX: 0,
    dragStartY: 0,
    dragOriginPanX: 0,
    dragOriginPanY: 0
  };

  /**
   * Build a single reusable `.nax-html-card.hover-node-info` element for the pool.
   */
  function createPooledCardElement(doc, poolIndex) {
    const card = doc.createElement('div');
    card.className = 'nax-html-card hover-node-info';
    card.setAttribute('data-pool-index', String(poolIndex));

    // 1. Port Chip (.nax-port-chip)
    const portChip = doc.createElement('span');
    portChip.className = 'nax-port-chip';
    const portIcon = doc.createElement('i');
    portIcon.className = 'nax-port-icon fa fa-solid fa-circle-question';
    portIcon.setAttribute('aria-hidden', 'true');
    const portText = doc.createElement('span');
    portText.className = 'nax-port-text';
    portChip.appendChild(portIcon);
    portChip.appendChild(portText);

    // 2. Sanitized Status Icon (.nax-card-icon)
    const cardIcon = doc.createElement('span');
    cardIcon.className = 'nax-card-icon text-gray50';

    // 3. Card Body (.nax-card-body)
    const cardBody = doc.createElement('div');
    cardBody.className = 'nax-card-body';

    const primaryLine = doc.createElement('div');
    primaryLine.className = 'nax-card-primary';
    const nameSpan = doc.createElement('span');
    nameSpan.className = 'nax-card-name';
    const hwIcon = doc.createElement('i');
    hwIcon.className = 'nax-card-hw-icon fa fa-solid fa-hard-drive';
    hwIcon.setAttribute('aria-hidden', 'true');
    primaryLine.appendChild(nameSpan);
    primaryLine.appendChild(hwIcon);

    const secondaryLine = doc.createElement('div');
    secondaryLine.className = 'nax-card-secondary nax-node-meta';
    const ipSpan = doc.createElement('span');
    ipSpan.className = 'nax-card-ip';
    const vlanSsidPill = doc.createElement('span');
    vlanSsidPill.className = 'nax-vlan-ssid-pill';
    secondaryLine.appendChild(ipSpan);
    secondaryLine.appendChild(vlanSsidPill);

    // Inline Super-Node Cluster Pager (.nax-cluster-pager)
    const clusterPager = doc.createElement('div');
    clusterPager.className = 'nax-cluster-pager';
    const prevBtn = doc.createElement('button');
    prevBtn.setAttribute('type', 'button');
    prevBtn.className = 'nax-cluster-prev';
    prevBtn.setAttribute('data-cluster-action', 'prev');
    prevBtn.textContent = '◀';
    const rangeSpan = doc.createElement('span');
    rangeSpan.className = 'nax-cluster-range';
    const nextBtn = doc.createElement('button');
    nextBtn.setAttribute('type', 'button');
    nextBtn.className = 'nax-cluster-next';
    nextBtn.setAttribute('data-cluster-action', 'next');
    nextBtn.textContent = '▶';
    clusterPager.appendChild(prevBtn);
    clusterPager.appendChild(rangeSpan);
    clusterPager.appendChild(nextBtn);

    cardBody.appendChild(primaryLine);
    cardBody.appendChild(secondaryLine);
    cardBody.appendChild(clusterPager);

    // 4. Subtree Collapse Button (.nax-card-collapse)
    const collapseBtn = doc.createElement('button');
    collapseBtn.setAttribute('type', 'button');
    collapseBtn.className = 'nax-card-collapse';
    collapseBtn.setAttribute('data-card-action', 'collapse');
    const collapseSymbol = doc.createElement('span');
    collapseSymbol.className = 'nax-collapse-symbol';
    const collapseIcon = doc.createElement('i');
    collapseIcon.className = 'nax-collapse-icon fa fa-solid fa-square-minus';
    collapseIcon.setAttribute('aria-hidden', 'true');
    const collapseBadge = doc.createElement('span');
    collapseBadge.className = 'nax-collapse-count';
    collapseBtn.appendChild(collapseSymbol);
    collapseBtn.appendChild(collapseIcon);
    collapseBtn.appendChild(collapseBadge);

    card.appendChild(portChip);
    card.appendChild(cardIcon);
    card.appendChild(cardBody);
    card.appendChild(collapseBtn);

    card._refs = {
      portChip,
      portIcon,
      portText,
      cardIcon,
      cardBody,
      primaryLine,
      nameSpan,
      hwIcon,
      secondaryLine,
      ipSpan,
      vlanSsidPill,
      clusterPager,
      prevBtn,
      rangeSpan,
      nextBtn,
      collapseBtn,
      collapseSymbol,
      collapseIcon,
      collapseBadge
    };
    card._lastIcon = '';
    card._boundNodeId = null;
    card._boundNode = null;

    return card;
  }

  function ensureCardPool(doc) {
    if (runtime.cardPool.length === POOL_SIZE && runtime.doc === doc) {
      return;
    }
    runtime.doc = doc;
    runtime.cardPool = new Array(POOL_SIZE);
    runtime.freePool = new Array(POOL_SIZE);
    runtime.activeCardMap.clear();

    for (let i = 0; i < POOL_SIZE; i++) {
      const card = createPooledCardElement(doc, i);
      runtime.cardPool[i] = card;
      runtime.freePool[POOL_SIZE - 1 - i] = card;
    }
  }

  /**
   * Completely scrub a pooled card before recycling or returning to freePool.
   */
  function resetPooledCard(card) {
    if (!card) return;

    for (let i = 0; i < ALL_CARD_DATA_ATTRS.length; i++) {
      card.removeAttribute(ALL_CARD_DATA_ATTRS[i]);
    }

    if (card.attributes && card.attributes.length > 0) {
      const toRemove = [];
      for (let i = 0; i < card.attributes.length; i++) {
        const attr = card.attributes[i];
        const attrName = attr && attr.name ? attr.name : '';
        if (
          attrName &&
          attrName !== 'class' &&
          attrName !== 'style' &&
          attrName !== 'data-pool-index' &&
          (attrName.startsWith('data-') || attrName.toLowerCase().startsWith('on'))
        ) {
          toRemove.push(attrName);
        }
      }
      for (let i = 0; i < toRemove.length; i++) {
        card.removeAttribute(toRemove[i]);
      }
    }

    if (card.dataset) {
      const keys = Object.keys(card.dataset);
      for (let i = 0; i < keys.length; i++) {
        if (keys[i] !== 'poolIndex') {
          delete card.dataset[keys[i]];
        }
      }
    }

    card.className = 'nax-html-card hover-node-info';
    card.style.transform = 'translate3d(0px, 0px, 0)';
    card._boundNodeId = null;
    card._boundNode = null;
    card._lastIcon = '';

    const refs = card._refs;
    if (refs) {
      refs.portChip.setAttribute('data-medium', 'unknown');
      refs.portIcon.className = 'nax-port-icon fa fa-solid fa-circle-question';
      refs.portText.textContent = '';
      refs.cardIcon.className = 'nax-card-icon text-gray50';
      refs.cardIcon.innerHTML = '';
      refs.nameSpan.textContent = '';
      refs.hwIcon.style.display = 'none';
      refs.secondaryLine.style.display = 'flex';
      refs.ipSpan.textContent = '';
      refs.vlanSsidPill.textContent = '';
      refs.vlanSsidPill.style.display = 'none';
      refs.clusterPager.style.display = 'none';
      refs.rangeSpan.textContent = '';
      refs.collapseBtn.style.display = 'none';
      refs.collapseSymbol.textContent = '';
      refs.collapseBadge.textContent = '';
    }
  }

  function resolveChildCount(nodeData, state) {
    if (!nodeData) return 0;
    if (nodeData.isCluster && Array.isArray(nodeData.members)) {
      return nodeData.members.length;
    }
    if (typeof nodeData.hiddenChildCount === 'number' && nodeData.hiddenChildCount > 0) {
      return nodeData.hiddenChildCount;
    }
    if (typeof nodeData.qty === 'number' && nodeData.qty > 0) {
      return nodeData.qty;
    }
    if (Array.isArray(nodeData.children) && nodeData.children.length > 0) {
      return nodeData.children.length;
    }
    if (nodeData.hiddenChildren && state && Array.isArray(state.rawDevices)) {
      const mac = String(nodeData.devMac || '').toLowerCase();
      let count = 0;
      for (let i = 0; i < state.rawDevices.length; i++) {
        const d = state.rawDevices[i];
        if (d && String(d.devParentMAC || '').toLowerCase() === mac) {
          count++;
        }
      }
      return count;
    }
    return 0;
  }

  /**
   * Bind a pooled `.nax-html-card` element to a layout node, overwriting all fields safely.
   */
  function bindCardToNode(card, layoutNode, state) {
    if (!card || !layoutNode) return;
    const nodeData = layoutNode.data || layoutNode;
    const nodeId = String(layoutNode.id || nodeData.devMac || '');

    // Always scrub when binding to a node to prevent any stale attribute bleed
    resetPooledCard(card);

    card._boundNodeId = nodeId;
    card._boundNode = layoutNode;

    const statusMeta = resolveStatusMeta(nodeData);
    const mediumMeta = resolveMediumMeta(nodeData);
    const isCluster = Boolean(layoutNode.isCluster || nodeData.isCluster);
    const hasExplicitNetDyn = nodeData.devIsNetworkNodeDynamic !== undefined &&
      nodeData.devIsNetworkNodeDynamic !== null &&
      nodeData.devIsNetworkNodeDynamic !== '';
    const isNetworkHw = hasExplicitNetDyn
      ? (+nodeData.devIsNetworkNodeDynamic === 1)
      : NETWORK_DEVICE_TYPES.has(String(nodeData.devType || '').trim().toLowerCase());
    const childCount = resolveChildCount(nodeData, state);
    const isCollapsed = Boolean(nodeData.hiddenChildren || runtime.collapsedMacs.has(nodeId.toLowerCase()));
    const hasCollapsible = Boolean(nodeData.hasChildren || isCollapsed || childCount > 0 || isCluster);

    const mac = String(nodeData.devMac || nodeId).toLowerCase();
    const isHighlighted = Boolean(state && state.highlightedMac && state.highlightedMac.toLowerCase() === mac);
    const isSearchMatch = Boolean(state && state.searchMatchSet && state.searchMatchSet.has(mac));
    const isDimmed = Boolean(state && state.searchQuery && !isSearchMatch);

    const classes = [
      'nax-html-card',
      'hover-node-info',
      statusMeta.borderClass,
      isNetworkHw ? 'node-network-device' : 'node-standard-device'
    ];
    if (isCluster) classes.push('nax-cluster-card');
    if (hasCollapsible) classes.push('has-children');
    if (isCollapsed) classes.push('is-collapsed', 'has-hidden-children');
    if (isHighlighted) classes.push('is-highlighted', 'highlightedNode');
    if (isSearchMatch) classes.push('is-search-match');
    if (isDimmed) classes.push('is-dimmed');

    card.className = classes.join(' ');
    const x = Math.round(Number(layoutNode.x) || 0);
    const y = Math.round(Number(layoutNode.y) || 0);
    card.style.transform = `translate3d(${x}px, ${y}px, 0)`;

    const sanitizedIcon = nodeData.sanitizedIcon !== undefined
      ? sanitizeSvgIcon(nodeData.sanitizedIcon)
      : decodeAndSanitizeIcon(nodeData.devIcon || '');

    const cleanName = sanitizeUntrustedText(nodeData.devName ?? '');
    const cleanIp = sanitizeUntrustedText(nodeData.devLastIP ?? '');
    const cleanVendor = sanitizeUntrustedText(nodeData.devVendor ?? '');
    const cleanType = sanitizeUntrustedText(nodeData.devType ?? '');
    const cleanParentMac = sanitizeUntrustedText(nodeData.devParentMAC ?? '').toLowerCase();
    const cleanRel = sanitizeUntrustedText(nodeData.devParentRelType ?? '');
    const rawVlan = sanitizeUntrustedText(nodeData.devVlan ?? '').trim();
    const cleanVlan = (rawVlan !== 'None' && rawVlan !== 'null') ? rawVlan : '';
    const rawSsid = sanitizeUntrustedText(nodeData.devSSID ?? '').trim();
    const cleanSsid = (rawSsid !== 'None' && rawSsid !== 'null') ? rawSsid : '';
    const cleanSite = sanitizeUntrustedText(nodeData.devSite ?? '');

    card.setAttribute('data-node-id', nodeId);
    card.setAttribute('data-mac', mac);
    card.setAttribute('data-parentmac', cleanParentMac);
    card.setAttribute('data-parentMac', cleanParentMac);
    card.setAttribute('data-name', cleanName);
    card.setAttribute('data-ip', cleanIp);
    card.setAttribute('data-vendor', cleanVendor);
    card.setAttribute('data-type', cleanType);
    card.setAttribute('data-devisnetworknodedynamic', isNetworkHw ? '1' : '0');
    card.setAttribute('data-devIsNetworkNodeDynamic', isNetworkHw ? '1' : '0');
    card.setAttribute('data-lastseen', sanitizeUntrustedText(nodeData.devLastConnection ?? ''));
    card.setAttribute('data-firstseen', sanitizeUntrustedText(nodeData.devFirstConnection ?? ''));
    card.setAttribute('data-relationship', cleanRel);
    card.setAttribute('data-port', mediumMeta.portLabel);
    card.setAttribute('data-ssid', cleanSsid);
    card.setAttribute('data-vlan', cleanVlan);
    card.setAttribute('data-site', cleanSite);
    card.setAttribute('data-flapping', +nodeData.devFlapping === 1 ? '1' : '0');
    card.setAttribute('data-sleeping', +nodeData.devIsSleeping === 1 ? '1' : '0');
    card.setAttribute('data-archived', +nodeData.devIsArchived === 1 ? '1' : '0');
    card.setAttribute('data-isnew', +nodeData.devIsNew === 1 ? '1' : '0');
    card.setAttribute('data-status', statusMeta.status);
    card.setAttribute('data-present', +nodeData.devPresentLastScan === 1 ? '1' : '0');
    card.setAttribute('data-alertdown', +nodeData.devAlertDown === 1 ? '1' : '0');
    card.setAttribute('data-icon', sanitizedIcon);
    card.setAttribute('data-hidden-children', isCollapsed ? 'true' : 'false');
    card.setAttribute('data-child-count', String(childCount));

    if (isCluster) {
      card.setAttribute('data-cluster-id', String(nodeData.clusterId || nodeId));
    }

    const refs = card._refs;
    if (!refs) return;

    // 3a. .nax-port-chip
    refs.portChip.setAttribute('data-medium', mediumMeta.medium);
    refs.portIcon.className = `nax-port-icon fa fa-solid ${mediumMeta.iconClass}`;
    refs.portText.textContent = mediumMeta.portLabel;

    // 3b. .nax-card-icon
    refs.cardIcon.className = `nax-card-icon ${statusMeta.iconTextClass}`;
    const targetIconHtml = sanitizedIcon !== ''
      ? sanitizedIcon
      : `<i class="fa fa-solid ${isCluster ? 'fa-layer-group' : (isNetworkHw ? 'fa-server' : 'fa-laptop')}"></i>`;
    refs.cardIcon.innerHTML = targetIconHtml;
    card._lastIcon = targetIconHtml;

    // 3c. .nax-card-body
    if (isCluster) {
      const totalMembers = nodeData.counts && typeof nodeData.counts.total === 'number'
        ? nodeData.counts.total
        : (Array.isArray(nodeData.members) ? nodeData.members.length : childCount);
      const baseLabel = sanitizeUntrustedText(nodeData.label || cleanName || 'Cluster');
      refs.nameSpan.textContent = baseLabel.includes(`+${totalMembers}`)
        ? baseLabel
        : `${baseLabel} (+${totalMembers} devices)`;
      refs.hwIcon.className = 'nax-card-hw-icon is-hidden';
      refs.hwIcon.style.display = 'none';

      const pageSize = nodeData.pageSize || 25;
      const curPage = nodeData.currentPage || 0;
      const startIdx = totalMembers > 0 ? curPage * pageSize + 1 : 0;
      const endIdx = Math.min(totalMembers, (curPage + 1) * pageSize);

      refs.secondaryLine.style.display = 'none';
      refs.ipSpan.textContent = `+${totalMembers} devices`;
      refs.ipSpan.style.display = 'none';
      refs.clusterPager.style.display = 'inline-flex';
      refs.rangeSpan.textContent = `${startIdx}-${endIdx} of ${totalMembers}`;
      refs.prevBtn.setAttribute('data-cluster-id', String(nodeData.clusterId || nodeId));
      refs.nextBtn.setAttribute('data-cluster-id', String(nodeData.clusterId || nodeId));
    } else {
      refs.secondaryLine.style.display = 'flex';
      refs.nameSpan.textContent = cleanName;
      if (isNetworkHw) {
        refs.hwIcon.className = 'nax-card-hw-icon fa fa-solid fa-hard-drive';
        refs.hwIcon.style.display = 'inline-block';
      } else {
        refs.hwIcon.className = 'nax-card-hw-icon is-hidden';
        refs.hwIcon.style.display = 'none';
      }
      refs.ipSpan.textContent = cleanIp;
      refs.ipSpan.style.display = cleanIp !== '' ? 'inline' : 'none';
      refs.clusterPager.style.display = 'none';
      refs.rangeSpan.textContent = '';
    }

    const vlanSsidText = (cleanVlan === '' && cleanSsid === '')
      ? ''
      : `${cleanVlan}/${cleanSsid}`;
    if (vlanSsidText !== '') {
      refs.vlanSsidPill.textContent = vlanSsidText;
      refs.vlanSsidPill.setAttribute('data-vlan', cleanVlan);
      refs.vlanSsidPill.setAttribute('data-ssid', cleanSsid);
      refs.vlanSsidPill.style.display = 'inline-flex';
    } else {
      refs.vlanSsidPill.textContent = '';
      refs.vlanSsidPill.removeAttribute('data-vlan');
      refs.vlanSsidPill.removeAttribute('data-ssid');
      refs.vlanSsidPill.style.display = 'none';
    }

    // 3d. .nax-card-collapse
    if (hasCollapsible) {
      refs.collapseBtn.style.display = 'inline-flex';
      refs.collapseBtn.setAttribute('data-mac', mac);
      refs.collapseBtn.setAttribute('data-collapsed', isCollapsed ? 'true' : 'false');
      refs.collapseSymbol.textContent = isCollapsed ? '[+]' : '[-]';
      refs.collapseIcon.className = `nax-collapse-icon fa fa-solid ${isCollapsed ? 'fa-square-plus' : 'fa-square-minus'}`;
      refs.collapseBadge.textContent = String(childCount);
    } else {
      refs.collapseBtn.style.display = 'none';
      refs.collapseBtn.removeAttribute('data-mac');
      refs.collapseBtn.setAttribute('data-collapsed', 'false');
      refs.collapseSymbol.textContent = '';
      refs.collapseBadge.textContent = '';
    }
  }

  // ---------------------------------------------------------------------------
  // Stage Initialization & Viewport Camera Calculation
  // ---------------------------------------------------------------------------
  function measureViewport(container) {
    let w = DEFAULT_VIEWPORT_WIDTH;
    let h = DEFAULT_VIEWPORT_HEIGHT;
    if (container) {
      if (typeof container.clientWidth === 'number' && container.clientWidth > 50) {
        w = container.clientWidth;
      } else if (typeof container.getBoundingClientRect === 'function') {
        const rect = container.getBoundingClientRect();
        if (rect && rect.width > 50) w = rect.width;
        if (rect && rect.height > 50) h = rect.height;
      }
      if (typeof container.clientHeight === 'number' && container.clientHeight > 50) {
        h = container.clientHeight;
      }
    }
    runtime.viewportWidth = w;
    runtime.viewportHeight = h;
    return { width: w, height: h };
  }

  function computeInitialCamera(layout, viewW, viewH) {
    const nodes = (layout && Array.isArray(layout.nodes)) ? layout.nodes : [];
    if (nodes.length === 0) {
      return { panX: 30, panY: 30, zoom: 1 };
    }
    if (nodes.length === 1) {
      const n0 = nodes[0];
      return {
        zoom: 1,
        panX: Math.round(viewW * 0.5 - (n0.x + (n0.width || DEFAULT_NODE_WIDTH) * 0.5)),
        panY: Math.round(viewH * 0.5 - (n0.y + (n0.height || DEFAULT_NODE_HEIGHT) * 0.5))
      };
    }

    const bounds = layout.bounds || { minX: 0, minY: 0, maxX: 1000, maxY: 600, width: 1000, height: 600 };
    const padX = Math.min(48, Math.max(12, Math.round(viewW * 0.04)));
    const padY = Math.min(48, Math.max(12, Math.round(viewH * 0.04)));
    const isRadial = Boolean((runtime.lastState && runtime.lastState.layoutMode === 'radial') || bounds.minX < -100);

    if (isRadial) {
      const bw = Math.max(200, bounds.width || (bounds.maxX - bounds.minX) || 1200);
      const bh = Math.max(200, bounds.height || (bounds.maxY - bounds.minY) || 1200);
      const scaleX = (viewW - padX * 2) / bw;
      const scaleY = (viewH - padY * 2) / bh;
      const zoom = Math.max(MIN_ZOOM, Math.min(1.0, Math.min(scaleX, scaleY)));
      const centerX = (bounds.minX + bounds.maxX) * 0.5;
      const centerY = (bounds.minY + bounds.maxY) * 0.5;
      return {
        panX: Math.round(viewW * 0.5 - centerX * zoom),
        panY: Math.round(viewH * 0.5 - centerY * zoom),
        zoom
      };
    }

    if (nodes.length <= POOL_SIZE) {
      const bw = Math.max(200, bounds.width || (bounds.maxX - bounds.minX));
      const bh = Math.max(100, bounds.height || (bounds.maxY - bounds.minY));
      const scaleX = (viewW - padX * 2) / bw;
      const scaleY = (viewH - padY * 2) / bh;
      const zoom = Math.max(0.45, Math.min(1.15, Math.min(scaleX, scaleY)));
      const panX = Math.round(padX - bounds.minX * zoom);
      const panY = Math.round(Math.max(padY, (viewH - bh * zoom) * 0.5) - bounds.minY * zoom);
      return { panX, panY, zoom };
    }

    const anchorNode =
      nodes.find((n) => n.depth === 2) ||
      nodes.find((n) => n.depth === 1) ||
      (layout.nodeMap && layout.nodeMap.get('internet')) ||
      nodes[0];
    const desiredSpanX = 760;
    const zoom = Math.max(0.48, Math.min(0.85, (viewW - padX * 2) / desiredSpanX));
    const minWorldX = Math.max(0, (anchorNode.x || 0) - 280);
    const panX = Math.round(padX - minWorldX * zoom);
    const panY = Math.round(viewH * 0.5 - ((anchorNode.y || 0) + DEFAULT_NODE_HEIGHT * 0.5) * zoom);
    return { panX, panY, zoom };
  }

  function ensureStageDom(container, state) {
    const targetContainer = upgradeContainerIfNeeded(container);
    const doc = resolveDocument(targetContainer);
    ensureCardPool(doc);

    const existingStage = targetContainer.querySelector
      ? targetContainer.querySelector('.nax-html-stage')
      : null;

    if (
      existingStage &&
      runtime.stageEl === existingStage &&
      runtime.canvasEl &&
      runtime.cardsLayerEl &&
      runtime.svgEl
    ) {
      return;
    }

    targetContainer.innerHTML = '';

    const stageEl = doc.createElement('div');
    stageEl.className = 'nax-html-stage nax-zoom-detail';
    stageEl.setAttribute('data-renderer-stage', 'html');

    const canvasEl = doc.createElement('canvas');
    canvasEl.className = 'nax-html-links-canvas';
    canvasEl.style.position = 'absolute';
    canvasEl.style.top = '0';
    canvasEl.style.left = '0';
    canvasEl.style.width = '100%';
    canvasEl.style.height = '100%';
    canvasEl.style.pointerEvents = 'none';

    const worldEl = doc.createElement('div');
    worldEl.className = 'nax-html-world';

    const svgEl = doc.createElementNS
      ? doc.createElementNS('http://www.w3.org/2000/svg', 'svg')
      : doc.createElement('svg');
    svgEl.setAttribute('class', 'nax-html-links-svg');
    svgEl.setAttribute('aria-hidden', 'true');

    const cardsLayerEl = doc.createElement('div');
    cardsLayerEl.className = 'nax-html-cards-layer';

    const hudEl = doc.createElement('div');
    hudEl.className = 'nax-html-hud';
    hudEl.style.position = 'absolute';
    hudEl.style.bottom = '10px';
    hudEl.style.right = '12px';
    hudEl.style.zIndex = '5';
    hudEl.style.padding = '3px 9px';
    hudEl.style.borderRadius = '4px';
    hudEl.style.fontSize = '11px';
    hudEl.style.fontFamily = 'monospace';
    hudEl.style.backgroundColor = 'rgba(30, 41, 59, 0.84)';
    hudEl.style.color = '#f8fafc';
    hudEl.style.pointerEvents = 'none';

    worldEl.appendChild(svgEl);
    worldEl.appendChild(cardsLayerEl);
    stageEl.appendChild(canvasEl);
    stageEl.appendChild(worldEl);
    stageEl.appendChild(hudEl);
    targetContainer.appendChild(stageEl);

    if (targetContainer._virtualRoot) {
      targetContainer.innerHTML = targetContainer._virtualRoot.innerHTML;
    }

    runtime.container = targetContainer;
    runtime.stageEl = stageEl;
    runtime.canvasEl = canvasEl;
    runtime.worldEl = worldEl;
    runtime.svgEl = svgEl;
    runtime.cardsLayerEl = cardsLayerEl;
    runtime.hudEl = hudEl;

    for (const [, card] of runtime.activeCardMap.entries()) {
      resetPooledCard(card);
      if (!runtime.freePool.includes(card)) {
        runtime.freePool.push(card);
      }
    }
    runtime.activeCardMap.clear();

    bindStageInteractions(stageEl, state);
  }

  // ---------------------------------------------------------------------------
  // Frustum Windowing, >150 Super-Node Clustering & Pool Reconciliation
  // ---------------------------------------------------------------------------
  function buildFrustumSuperClusters(leafNodes, maxSlots) {
    if (!Array.isArray(leafNodes) || leafNodes.length === 0 || maxSlots <= 0) {
      return [];
    }

    const groupMap = new Map();
    for (let i = 0; i < leafNodes.length; i++) {
      const ln = leafNodes[i];
      const d = ln.data || ln;
      const parentMac = String(d.devParentMAC || ln.parentId || 'internet').toLowerCase();
      const ssid = sanitizeUntrustedText(d.devSSID || '').trim();
      const vlan = sanitizeUntrustedText(d.devVlan || '').trim();
      const portNum = Number(d.portLabel || d.devParentPort);
      const portRange = Number.isFinite(portNum) && portNum > 0
        ? `Ports ${Math.floor((portNum - 1) / 25) * 25 + 1}-${(Math.floor((portNum - 1) / 25) + 1) * 25}`
        : '';

      const groupTag = ssid !== ''
        ? `WiFi:${ssid}`
        : (portRange !== '' ? portRange : (vlan !== '' ? `VLAN ${vlan}` : 'Endpoints'));
      const key = `${parentMac}__fcluster__${groupTag}`;

      let grp = groupMap.get(key);
      if (!grp) {
        grp = {
          key,
          parentMac,
          groupTag,
          ssid,
          vlan,
          isEth: ssid === '' && portRange !== '',
          firstNode: ln,
          members: [],
          online: 0,
          down: 0,
          flapping: 0
        };
        groupMap.set(key, grp);
      }
      grp.members.push(d);
      if (+d.devAlertDown === 1) grp.down++;
      else if (+d.devFlapping === 1) grp.flapping++;
      else if (+d.devPresentLastScan === 1) grp.online++;
    }

    const syntheticClusters = [];
    for (const [, grp] of groupMap.entries()) {
      if (syntheticClusters.length >= maxSlots) break;
      if (grp.members.length === 1) {
        syntheticClusters.push(grp.firstNode);
        continue;
      }
      const status = grp.down > 0 ? 'down' : (grp.flapping > 0 ? 'flapping' : (grp.online > 0 ? 'online' : 'offline'));
      const clusterData = {
        isCluster: true,
        isFrustumCluster: true,
        clusterId: grp.key,
        id: grp.key,
        devMac: grp.key,
        devParentMAC: grp.parentMac,
        devName: `${grp.groupTag} (+${grp.members.length} devices)`,
        label: grp.groupTag,
        devType: 'Cluster',
        devVendor: 'NetAlertX Frustum Cluster',
        devLastIP: '',
        devParentPort: '',
        portLabel: String(grp.members.length),
        devSSID: grp.ssid,
        devVlan: grp.vlan,
        devParentRelType: 'child',
        connectionMedium: grp.ssid !== '' ? 'wifi' : (grp.isEth ? 'ethernet' : 'cluster'),
        mediumIcon: grp.ssid !== '' ? 'fa-wifi' : (grp.isEth ? 'fa-ethernet' : 'fa-layer-group'),
        devIsEthernet: grp.isEth,
        linkStyle: grp.isEth ? 'solid' : 'dashed',
        linkColor: '#f39c12',
        status,
        devPresentLastScan: grp.online > 0 ? 1 : 0,
        devAlertDown: grp.down > 0 ? 1 : 0,
        devFlapping: grp.flapping > 0 ? 1 : 0,
        devIsNetworkNodeDynamic: 0,
        members: grp.members,
        counts: { total: grp.members.length, online: grp.online, down: grp.down, flapping: grp.flapping },
        pageSize: 25,
        currentPage: 0,
        totalPages: Math.ceil(grp.members.length / 25),
        hasChildren: true,
        hiddenChildren: true,
        qty: grp.members.length
      };
      syntheticClusters.push({
        id: grp.key,
        devMac: grp.key,
        devName: clusterData.devName,
        x: grp.firstNode.x,
        y: grp.firstNode.y,
        width: grp.firstNode.width || DEFAULT_NODE_WIDTH,
        height: grp.firstNode.height || DEFAULT_NODE_HEIGHT,
        depth: grp.firstNode.depth,
        isCluster: true,
        parentId: grp.firstNode.parentId,
        data: clusterData
      });
    }

    return syntheticClusters;
  }

  /**
   * Select <= POOL_SIZE (150) nodes from frustum candidates and classify excess nodes
   * as macro summary points for the background 2D canvas.
   */
  function selectPooledAndMacroNodes(frustumNodes) {
    if (frustumNodes.length <= POOL_SIZE) {
      return {
        pooledNodes: frustumNodes,
        macroNodes: []
      };
    }

    const priorityNodes = [];
    const clusterNodes = [];
    const standardLeaves = [];

    for (let i = 0; i < frustumNodes.length; i++) {
      const n = frustumNodes[i];
      const d = n.data || n;
      if (Boolean(n.isCluster || d.isCluster)) {
        clusterNodes.push(n);
      } else if (
        n.depth === 0 ||
        +d.devIsNetworkNodeDynamic === 1 ||
        Boolean(d.hasChildren)
      ) {
        priorityNodes.push(n);
      } else {
        standardLeaves.push(n);
      }
    }

    priorityNodes.sort((a, b) => (a.depth - b.depth) || (a.y - b.y));
    clusterNodes.sort((a, b) => (a.depth - b.depth) || (a.y - b.y));

    const pooledNodes = [];
    const mountedIds = new Set();

    // Reserve slots for Super-Node cluster cards when clusters or raw leaves fall in the frustum
    const hasClustersOrLeaves = clusterNodes.length > 0 || standardLeaves.length > 0;
    const priorityCap = hasClustersOrLeaves
      ? Math.min(priorityNodes.length, MAX_PRIORITY_INFRA_WHEN_LEAVES_PRESENT)
      : Math.min(priorityNodes.length, POOL_SIZE);

    for (let i = 0; i < priorityCap; i++) {
      pooledNodes.push(priorityNodes[i]);
      mountedIds.add(priorityNodes[i].id);
    }

    // Mount existing Super-Node clusters from buildClusteredTree
    for (let i = 0; i < clusterNodes.length && pooledNodes.length < POOL_SIZE; i++) {
      pooledNodes.push(clusterNodes[i]);
      mountedIds.add(clusterNodes[i].id);
    }

    // If raw leaves remain and slots are available, group into Frustum Super-Node Clusters
    const remainingSlots = POOL_SIZE - pooledNodes.length;
    if (remainingSlots > 0 && standardLeaves.length > 0) {
      if (standardLeaves.length <= remainingSlots) {
        for (let i = 0; i < standardLeaves.length; i++) {
          pooledNodes.push(standardLeaves[i]);
          mountedIds.add(standardLeaves[i].id);
        }
      } else {
        const frustumClusters = buildFrustumSuperClusters(standardLeaves, remainingSlots);
        for (let i = 0; i < frustumClusters.length && pooledNodes.length < POOL_SIZE; i++) {
          pooledNodes.push(frustumClusters[i]);
          mountedIds.add(frustumClusters[i].id);
        }
      }
    }

    const macroNodes = [];
    for (let i = 0; i < frustumNodes.length; i++) {
      const fn = frustumNodes[i];
      if (!mountedIds.has(fn.id)) {
        macroNodes.push(fn);
      }
    }

    return {
      pooledNodes,
      macroNodes
    };
  }

  /**
   * Reconcile the fixed 150-card DOM pool against the currently visible `pooledNodes`.
   */
  function reconcileCardPool(pooledNodes, state) {
    const cardsLayer = runtime.cardsLayerEl;
    if (!cardsLayer) return;

    const targetCount = Math.min(pooledNodes.length, POOL_SIZE);
    const nextIds = new Set();
    for (let i = 0; i < targetCount; i++) {
      nextIds.add(String(pooledNodes[i].id));
    }

    // 1. Release offscreen cards back to freePool and scrub stale attributes
    for (const [nodeId, cardEl] of runtime.activeCardMap.entries()) {
      if (!nextIds.has(nodeId)) {
        if (cardEl.parentNode === cardsLayer && typeof cardsLayer.removeChild === 'function') {
          cardsLayer.removeChild(cardEl);
        }
        resetPooledCard(cardEl);
        runtime.activeCardMap.delete(nodeId);
        runtime.freePool.push(cardEl);
      }
    }

    // 2. Bind entering / remaining visible nodes to pooled cards
    const curSearchQuery = (state && state.searchQuery) || '';
    const curHighlightMac = (state && state.highlightedMac) || '';
    for (let i = 0; i < targetCount; i++) {
      const layoutNode = pooledNodes[i];
      const nodeId = String(layoutNode.id);
      let cardEl = runtime.activeCardMap.get(nodeId);
      let isNewlyBound = false;

      if (!cardEl) {
        cardEl = runtime.freePool.pop();
        if (!cardEl) break;
        runtime.activeCardMap.set(nodeId, cardEl);
        isNewlyBound = true;
      }

      if (
        isNewlyBound ||
        cardEl._boundNode !== layoutNode ||
        cardEl._boundSearchQuery !== curSearchQuery ||
        cardEl._boundHighlightMac !== curHighlightMac
      ) {
        bindCardToNode(cardEl, layoutNode, state);
        cardEl._boundSearchQuery = curSearchQuery;
        cardEl._boundHighlightMac = curHighlightMac;
      }

      if (cardEl.parentNode !== cardsLayer) {
        cardsLayer.appendChild(cardEl);
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Cubic Bezier Connector Layer (Canvas 2D + Synchronized SVG Underlay)
  // ---------------------------------------------------------------------------
  function computeLinkGeometry(sourceNode, targetNode, layoutMode) {
    const sw = sourceNode.width || DEFAULT_NODE_WIDTH;
    const sh = sourceNode.height || DEFAULT_NODE_HEIGHT;
    const tw = targetNode.width || DEFAULT_NODE_WIDTH;
    const th = targetNode.height || DEFAULT_NODE_HEIGHT;

    let x1;
    let y1;
    let x2;
    let y2;
    let cx1;
    let cy1;
    let cx2;
    let cy2;

    if (layoutMode === 'radial') {
      x1 = sourceNode.x + sw * 0.5;
      y1 = sourceNode.y + sh * 0.5;
      x2 = targetNode.x + tw * 0.5;
      y2 = targetNode.y + th * 0.5;
      const dx = (x2 - x1) * 0.45;
      const dy = (y2 - y1) * 0.15;
      cx1 = x1 + dx;
      cy1 = y1 + dy;
      cx2 = x2 - dx;
      cy2 = y2 - dy;
    } else {
      x1 = sourceNode.x + sw;
      y1 = sourceNode.y + sh * 0.5;
      x2 = targetNode.x;
      y2 = targetNode.y + th * 0.5;
      const midX = (x1 + x2) * 0.5;
      cx1 = midX;
      cy1 = y1;
      cx2 = midX;
      cy2 = y2;
    }

    return { x1, y1, cx1, cy1, cx2, cy2, x2, y2 };
  }

  function renderConnectorLayers(layout, pooledNodes, macroNodes, viewBounds, state) {
    const canvasEl = runtime.canvasEl;
    const svgEl = runtime.svgEl;
    if (!canvasEl || !svgEl) return;

    const layoutMode = (state && state.layoutMode) || 'tree';
    const nodeMap = (layout && layout.nodeMap) ? layout.nodeMap : new Map();

    const visibleLinks = [];
    for (let i = 0; i < pooledNodes.length; i++) {
      const childLayout = pooledNodes[i];
      const parentId = childLayout.parentId || (childLayout.data && childLayout.data.devParentMAC);
      if (!parentId) continue;
      const parentLayout = nodeMap.get(String(parentId).toLowerCase()) || nodeMap.get(String(parentId));
      if (!parentLayout) continue;

      const parentData = parentLayout.data || parentLayout;
      if (parentData.hiddenChildren) continue;

      const childData = childLayout.data || childLayout;
      const relType = String(childData.devParentRelType || '');
      const relConf = resolveRelConf(relType);
      const mediumMeta = resolveMediumMeta(childData);
      const dashStyle = relType === 'virtual'
        ? 'dotted'
        : (mediumMeta.isEthernet ? 'solid' : 'dashed');
      const geom = computeLinkGeometry(parentLayout, childLayout, layoutMode);
      const rawVlan = sanitizeUntrustedText(childData.devVlan ?? '').trim();
      const cleanVlan = (rawVlan !== 'None' && rawVlan !== 'null') ? rawVlan : '';
      const rawSsid = sanitizeUntrustedText(childData.devSSID ?? '').trim();
      const cleanSsid = (rawSsid !== 'None' && rawSsid !== 'null') ? rawSsid : '';
      const linkLabel = (childData.linkLabel !== undefined && childData.linkLabel !== '')
        ? String(childData.linkLabel)
        : ((cleanVlan === '' && cleanSsid === '') ? '' : `${cleanVlan}/${cleanSsid}`);

      visibleLinks.push({
        sourceId: parentLayout.id,
        targetId: childLayout.id,
        source: parentLayout,
        target: childLayout,
        relType,
        color: relConf.color,
        dashStyle,
        linkLabel,
        ...geom
      });
    }

    runtime.visibleLinks = visibleLinks;
    canvasEl.setAttribute('data-connector-count', String(visibleLinks.length));
    canvasEl.setAttribute('data-macro-point-count', String(macroNodes.length));
    svgEl.setAttribute('data-connector-count', String(visibleLinks.length));

    const dpr = (globalScope && typeof globalScope.devicePixelRatio === 'number' && globalScope.devicePixelRatio > 0)
      ? Math.min(2, globalScope.devicePixelRatio)
      : 1;
    const pixelW = Math.max(1, Math.round(runtime.viewportWidth * dpr));
    const pixelH = Math.max(1, Math.round(runtime.viewportHeight * dpr));
    if (canvasEl.width !== pixelW) canvasEl.width = pixelW;
    if (canvasEl.height !== pixelH) canvasEl.height = pixelH;

    const ctx = typeof canvasEl.getContext === 'function' ? canvasEl.getContext('2d') : null;
    if (ctx) {
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, pixelW, pixelH);
      ctx.save();
      ctx.setTransform(
        dpr * runtime.zoom,
        0,
        0,
        dpr * runtime.zoom,
        dpr * runtime.panX,
        dpr * runtime.panY
      );

      ctx.lineWidth = Math.max(1.5, 1.8 / Math.max(0.35, runtime.zoom));
      for (let i = 0; i < visibleLinks.length; i++) {
        const lnk = visibleLinks[i];
        ctx.strokeStyle = lnk.color;
        ctx.setLineDash(resolveDashPattern(lnk.dashStyle));
        ctx.beginPath();
        ctx.moveTo(lnk.x1, lnk.y1);
        ctx.bezierCurveTo(lnk.cx1, lnk.cy1, lnk.cx2, lnk.cy2, lnk.x2, lnk.y2);
        ctx.stroke();
      }

      if (runtime.zoom >= MACRO_ZOOM_THRESHOLD) {
        ctx.setLineDash([]);
        ctx.font = '600 10.5px sans-serif';
        ctx.fillStyle = '#336c87';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'middle';
        for (let i = 0; i < visibleLinks.length; i++) {
          const lnk = visibleLinks[i];
          if (lnk.linkLabel) {
            ctx.fillText(lnk.linkLabel, lnk.target.x - 8, lnk.target.y + DEFAULT_NODE_HEIGHT * 0.5);
          }
        }
        ctx.textAlign = 'left';
      }

      if (macroNodes.length > 0) {
        ctx.setLineDash([]);
        const step = macroNodes.length > 4000 ? Math.ceil(macroNodes.length / 4000) : 1;
        const dotRadius = Math.max(3, 4 / Math.max(0.15, runtime.zoom));
        for (let i = 0; i < macroNodes.length; i += step) {
          const mn = macroNodes[i];
          const md = mn.data || mn;
          const stMeta = resolveStatusMeta(md);
          ctx.fillStyle = stMeta.color;
          ctx.beginPath();
          ctx.arc(mn.x + DEFAULT_NODE_WIDTH * 0.5, mn.y + DEFAULT_NODE_HEIGHT * 0.5, dotRadius, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      ctx.restore();
    }

    const doc = runtime.doc || resolveDocument(runtime.container);
    while (svgEl.children && svgEl.children.length > visibleLinks.length) {
      svgEl.removeChild(svgEl.children[svgEl.children.length - 1]);
    }

    for (let i = 0; i < visibleLinks.length; i++) {
      const lnk = visibleLinks[i];
      let pathEl = svgEl.children && svgEl.children[i];
      if (!pathEl) {
        pathEl = doc.createElementNS
          ? doc.createElementNS('http://www.w3.org/2000/svg', 'path')
          : doc.createElement('path');
        svgEl.appendChild(pathEl);
      }
      pathEl.setAttribute('class', 'nax-html-link-path nax-svg-link');
      pathEl.setAttribute('d', `M ${lnk.x1} ${lnk.y1} C ${lnk.cx1} ${lnk.cy1}, ${lnk.cx2} ${lnk.cy2}, ${lnk.x2} ${lnk.y2}`);
      pathEl.setAttribute('stroke', lnk.color);
      pathEl.setAttribute('stroke-width', '2');
      pathEl.setAttribute('fill', 'none');
      pathEl.setAttribute('data-source', String(lnk.sourceId));
      pathEl.setAttribute('data-target', String(lnk.targetId));
      pathEl.setAttribute('data-rel-type', lnk.relType);
      pathEl.setAttribute('data-dash-style', lnk.dashStyle);

      if (lnk.dashStyle === 'dotted') {
        pathEl.setAttribute('stroke-dasharray', '2,4');
      } else if (lnk.dashStyle === 'dashed') {
        pathEl.setAttribute('stroke-dasharray', '6,4');
      } else {
        pathEl.removeAttribute('stroke-dasharray');
      }
    }
  }

  // ---------------------------------------------------------------------------
  // Core Viewport Frustum Update (< 16 ms at N = 30,000)
  // ---------------------------------------------------------------------------
  function updateFrustum(explicitBounds) {
    const t0 = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();

    const state = runtime.lastState;
    const layout = (state && state.layout) ? state.layout : { nodes: [], links: [], quadtree: null };
    if (!runtime.stageEl || !runtime.cardsLayerEl) {
      return { mountedCount: 0, frustumCount: 0, elapsedMs: 0 };
    }

    const isMacroZoom = runtime.zoom < MACRO_ZOOM_THRESHOLD;
    runtime.stageEl.classList.toggle('nax-zoom-macro', isMacroZoom);
    runtime.stageEl.classList.toggle('nax-zoom-detail', !isMacroZoom);
    runtime.worldEl.style.transform = `translate3d(${Math.round(runtime.panX)}px, ${Math.round(runtime.panY)}px, 0) scale(${runtime.zoom})`;

    const invZoom = 1 / Math.max(MIN_ZOOM, runtime.zoom);
    const padWorld = 80 * invZoom;
    const viewMinX = explicitBounds && typeof explicitBounds.minX === 'number'
      ? explicitBounds.minX
      : (-runtime.panX * invZoom - padWorld);
    const viewMinY = explicitBounds && typeof explicitBounds.minY === 'number'
      ? explicitBounds.minY
      : (-runtime.panY * invZoom - padWorld);
    const viewMaxX = explicitBounds && typeof explicitBounds.maxX === 'number'
      ? explicitBounds.maxX
      : ((runtime.viewportWidth - runtime.panX) * invZoom + padWorld);
    const viewMaxY = explicitBounds && typeof explicitBounds.maxY === 'number'
      ? explicitBounds.maxY
      : ((runtime.viewportHeight - runtime.panY) * invZoom + padWorld);

    let frustumNodes = [];
    if (layout.quadtree && typeof layout.quadtree.queryRange === 'function') {
      frustumNodes = layout.quadtree.queryRange(viewMinX, viewMinY, viewMaxX, viewMaxY);
    } else if (Array.isArray(layout.nodes)) {
      frustumNodes = layout.nodes;
    }

    if (frustumNodes.length === 0 && Array.isArray(layout.nodes) && layout.nodes.length > 0 && !explicitBounds) {
      frustumNodes = layout.nodes.slice(0, POOL_SIZE);
    }

    runtime.frustumNodesCount = frustumNodes.length;
    const { pooledNodes, macroNodes } = selectPooledAndMacroNodes(frustumNodes);
    runtime.macroSummaryNodes = macroNodes;

    reconcileCardPool(pooledNodes, state);
    renderConnectorLayers(layout, pooledNodes, macroNodes, { viewMinX, viewMinY, viewMaxX, viewMaxY }, state);

    const mountedCount = runtime.activeCardMap.size;
    runtime.stageEl.setAttribute('data-mounted-cards', String(mountedCount));
    runtime.stageEl.setAttribute('data-frustum-nodes', String(frustumNodes.length));
    runtime.stageEl.setAttribute('data-pool-cap', String(POOL_SIZE));

    if (runtime.hudEl) {
      const totalNodes = (state && state.counts && state.counts.visible) || (layout.nodes ? layout.nodes.length : 0);
      const macroTag = macroNodes.length > 0 ? ` | Macro Canvas: +${macroNodes.length.toLocaleString()}` : '';
      runtime.hudEl.textContent = `DOM Pool: ${mountedCount} / ${POOL_SIZE} cards | Frustum: ${frustumNodes.length.toLocaleString()} / ${totalNodes.toLocaleString()} nodes${macroTag} | Zoom: ${Math.round(runtime.zoom * 100)}%`;
    }

    if (runtime.container && runtime.container._virtualRoot) {
      runtime.container.innerHTML = runtime.container._virtualRoot.innerHTML;
    }

    const t1 = (typeof performance !== 'undefined' && typeof performance.now === 'function')
      ? performance.now()
      : Date.now();
    runtime.lastRenderDurationMs = t1 - t0;

    return {
      mountedCount,
      frustumCount: frustumNodes.length,
      macroCount: macroNodes.length,
      elapsedMs: runtime.lastRenderDurationMs
    };
  }

  // ---------------------------------------------------------------------------
  // Interactive Event Delegation (Collapse, Cluster Pager, Subtree Focus, Drag/Wheel)
  // ---------------------------------------------------------------------------
  function applyCollapsedSetToTree(rootNode, collapsedSet) {
    if (!rootNode) return;
    const stack = [rootNode];
    while (stack.length > 0) {
      const curr = stack.pop();
      const mac = String(curr.devMac || curr.id || '').toLowerCase();
      if (collapsedSet.has(mac)) {
        curr.hiddenChildren = true;
      } else if (curr._wasCollapsedByHtmlPlugin) {
        curr.hiddenChildren = false;
        curr._wasCollapsedByHtmlPlugin = false;
      }
      if (collapsedSet.has(mac)) {
        curr._wasCollapsedByHtmlPlugin = true;
      }
      const kids = Array.isArray(curr.children) ? curr.children : [];
      for (let i = 0; i < kids.length; i++) {
        if (kids[i]) stack.push(kids[i]);
      }
    }
  }

  function toggleSubtreeByMac(mac) {
    if (!mac) return;
    const normMac = String(mac).trim().toLowerCase();
    const state = runtime.lastState;
    const engine = getScaleEngine();

    if (runtime.collapsedMacs.has(normMac)) {
      runtime.collapsedMacs.delete(normMac);
    } else {
      runtime.collapsedMacs.add(normMac);
    }

    if (state) {
      const targetTree = state.clusteredTree || state.activeSubtreeRoot || state.fullHierarchy;
      if (targetTree) {
        applyCollapsedSetToTree(targetTree, runtime.collapsedMacs);
        if (engine) {
          state.layout = state.layoutMode === 'radial'
            ? engine.computeRadialLayout(targetTree)
            : engine.computeTreeLayout(targetTree);
        }
      }
      updateFrustum();
    }
  }

  function handleStageClick(e) {
    if (!e || !e.target) return;
    const target = e.target;
    const host = runtime.lastHost || (globalScope && globalScope.NaxMapHost);

    // 1. Check inline cluster pagination buttons (◀ / ▶)
    const clusterBtn = typeof target.closest === 'function'
      ? target.closest('[data-cluster-action]')
      : null;
    if (clusterBtn) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      const action = clusterBtn.getAttribute('data-cluster-action');
      const cardEl = typeof clusterBtn.closest === 'function' ? clusterBtn.closest('.nax-html-card') : null;
      const layoutNode = cardEl ? cardEl._boundNode : null;
      const nodeData = layoutNode ? (layoutNode.data || layoutNode) : null;
      const clusterId = clusterBtn.getAttribute('data-cluster-id') || (nodeData && nodeData.clusterId);
      if (clusterId && nodeData) {
        const curPage = nodeData.currentPage || 0;
        const totalPages = nodeData.totalPages || 1;
        const nextPage = action === 'prev'
          ? Math.max(0, curPage - 1)
          : Math.min(totalPages - 1, curPage + 1);
        if (host && typeof host.setClusterPage === 'function') {
          host.setClusterPage(clusterId, nextPage);
        } else {
          const engine = getScaleEngine();
          if (engine && typeof engine.setClusterPage === 'function') {
            engine.setClusterPage(clusterId, nextPage);
          }
          updateFrustum();
        }
      }
      return;
    }

    // 2. Check [+/-] subtree / cluster collapse button (.nax-card-collapse)
    const collapseBtn = typeof target.closest === 'function'
      ? target.closest('.nax-card-collapse')
      : null;
    if (collapseBtn) {
      if (typeof e.stopPropagation === 'function') e.stopPropagation();
      const cardEl = typeof collapseBtn.closest === 'function' ? collapseBtn.closest('.nax-html-card') : null;
      const layoutNode = cardEl ? cardEl._boundNode : null;
      const nodeData = layoutNode ? (layoutNode.data || layoutNode) : null;
      if (nodeData && nodeData.isCluster && nodeData.clusterId) {
        if (host && typeof host.toggleCluster === 'function') {
          host.toggleCluster(nodeData.clusterId);
        } else {
          const engine = getScaleEngine();
          if (engine && typeof engine.expandCluster === 'function') {
            engine.expandCluster(nodeData.clusterId);
          }
          updateFrustum();
        }
      } else {
        const mac = collapseBtn.getAttribute('data-mac') || (nodeData && nodeData.devMac);
        toggleSubtreeByMac(mac);
      }
      return;
    }

    // 3. Card click -> highlightNode, handleNodeClick, and optional subtree focus
    const cardEl = typeof target.closest === 'function'
      ? target.closest('.nax-html-card')
      : null;
    if (cardEl) {
      const layoutNode = cardEl._boundNode;
      const nodeData = layoutNode ? (layoutNode.data || layoutNode) : null;
      const mac = cardEl.getAttribute('data-mac');

      if (nodeData && nodeData.isCluster && nodeData.clusterId) {
        if (host && typeof host.toggleCluster === 'function') {
          host.toggleCluster(nodeData.clusterId);
        }
        return;
      }

      if (mac) {
        if (host && typeof host.highlightNode === 'function') {
          host.highlightNode(mac);
        }
        if (typeof globalScope.handleNodeClick === 'function') {
          globalScope.handleNodeClick(cardEl);
        }
        if ((e.shiftKey || e.detail === 2) && host && typeof host.focusSubtree === 'function') {
          host.focusSubtree(mac);
        }
      }
    }
  }

  function bindStageInteractions(stageEl) {
    if (!stageEl || typeof stageEl.addEventListener !== 'function') return;

    stageEl.addEventListener('click', handleStageClick);

    stageEl.addEventListener('dblclick', function (e) {
      const cardEl = e && e.target && typeof e.target.closest === 'function'
        ? e.target.closest('.nax-html-card')
        : null;
      if (cardEl) {
        const mac = cardEl.getAttribute('data-mac');
        const host = runtime.lastHost || (globalScope && globalScope.NaxMapHost);
        if (mac && host && typeof host.focusSubtree === 'function') {
          host.focusSubtree(mac);
        }
      }
    });

    stageEl.addEventListener('mousedown', function (e) {
      if (e && e.button !== undefined && e.button !== 0) return;
      if (e && e.target && typeof e.target.closest === 'function' && e.target.closest('button')) {
        return;
      }
      runtime.isDragging = true;
      runtime.dragStartX = e.clientX || 0;
      runtime.dragStartY = e.clientY || 0;
      runtime.dragOriginPanX = runtime.panX;
      runtime.dragOriginPanY = runtime.panY;
    });

    stageEl.addEventListener('mousemove', function (e) {
      if (!runtime.isDragging) return;
      const dx = (e.clientX || 0) - runtime.dragStartX;
      const dy = (e.clientY || 0) - runtime.dragStartY;
      runtime.panX = runtime.dragOriginPanX + dx;
      runtime.panY = runtime.dragOriginPanY + dy;
      runtime.hasUserCamera = true;
      updateFrustum();
    });

    stageEl.addEventListener('mouseup', function () {
      runtime.isDragging = false;
    });

    stageEl.addEventListener('mouseleave', function () {
      runtime.isDragging = false;
    });

    stageEl.addEventListener('wheel', function (e) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const factor = (e.deltaY || 0) < 0 ? 1.15 : (1 / 1.15);
      const nextZoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, runtime.zoom * factor));
      const rect = typeof stageEl.getBoundingClientRect === 'function' ? stageEl.getBoundingClientRect() : null;
      let cx;
      let cy;
      if (typeof e.clientX === 'number' && typeof e.clientY === 'number' && rect && (rect.width > 0 || rect.left !== 0 || rect.top !== 0 || e.offsetX === undefined || e.offsetX === 0)) {
        cx = e.clientX - rect.left;
        cy = e.clientY - rect.top;
      } else {
        cx = e.offsetX !== undefined ? e.offsetX : runtime.viewportWidth * 0.5;
        cy = e.offsetY !== undefined ? e.offsetY : runtime.viewportHeight * 0.5;
      }
      zoomAt(nextZoom, cx, cy);
    });
  }

  // ---------------------------------------------------------------------------
  // Public Plugin Lifecycle & API Methods
  // ---------------------------------------------------------------------------
  function init(container, state, host) {
    runtime.lastState = state || runtime.lastState;
    runtime.lastHost = host || runtime.lastHost || (globalScope && globalScope.NaxMapHost);
    if (container) {
      measureViewport(container);
      ensureStageDom(container, runtime.lastState);
    }
  }

  function render(state, container, host) {
    const targetContainer = container || runtime.container ||
      (globalScope && globalScope.document && typeof globalScope.document.getElementById === 'function'
        ? globalScope.document.getElementById('networkTree')
        : null);
    if (!targetContainer) return null;

    runtime.lastState = state || runtime.lastState || {};
    runtime.lastHost = host || runtime.lastHost || (globalScope && globalScope.NaxMapHost);

    const dims = measureViewport(targetContainer);
    ensureStageDom(targetContainer, runtime.lastState);

    if (runtime.collapsedMacs.size > 0 && runtime.lastState) {
      const targetTree = runtime.lastState.clusteredTree || runtime.lastState.activeSubtreeRoot || runtime.lastState.fullHierarchy;
      const engine = getScaleEngine();
      if (targetTree && engine) {
        applyCollapsedSetToTree(targetTree, runtime.collapsedMacs);
        runtime.lastState.layout = runtime.lastState.layoutMode === 'radial'
          ? engine.computeRadialLayout(targetTree)
          : engine.computeTreeLayout(targetTree);
      }
    }

    const layout = runtime.lastState.layout || { nodes: [], links: [], bounds: {} };
    const totalCount = Array.isArray(layout.nodes) ? layout.nodes.length : 0;
    runtime.stageEl.setAttribute('data-node-count', String(totalCount));

    if (runtime.lastLayoutRef !== layout || !runtime.hasUserCamera) {
      const cam = computeInitialCamera(layout, dims.width, dims.height);
      runtime.panX = cam.panX;
      runtime.panY = cam.panY;
      runtime.zoom = cam.zoom;
      runtime.lastLayoutRef = layout;
    }

    return updateFrustum();
  }

  function destroy(container) {
    for (const [, card] of runtime.activeCardMap.entries()) {
      resetPooledCard(card);
      if (!runtime.freePool.includes(card)) {
        runtime.freePool.push(card);
      }
    }
    runtime.activeCardMap.clear();
    runtime.collapsedMacs.clear();
    runtime.visibleLinks = [];
    runtime.macroSummaryNodes = [];
    runtime.hasUserCamera = false;
    runtime.lastLayoutRef = null;

    const target = container || runtime.container;
    if (target && typeof target.innerHTML !== 'undefined') {
      target.innerHTML = '';
    }
    runtime.stageEl = null;
    runtime.canvasEl = null;
    runtime.worldEl = null;
    runtime.svgEl = null;
    runtime.cardsLayerEl = null;
    runtime.hudEl = null;
  }

  function zoomIn() {
    runtime.zoom = Math.min(MAX_ZOOM, runtime.zoom * 1.25);
    runtime.hasUserCamera = true;
    return updateFrustum();
  }

  function zoomOut() {
    runtime.zoom = Math.max(MIN_ZOOM, runtime.zoom / 1.25);
    runtime.hasUserCamera = true;
    return updateFrustum();
  }

  function fitView() {
    const layout = runtime.lastState && runtime.lastState.layout;
    if (layout && layout.bounds) {
      const b = layout.bounds;
      const bw = Math.max(200, b.width || (b.maxX - b.minX) || 200);
      const bh = Math.max(100, b.height || (b.maxY - b.minY) || 100);
      const scaleX = (runtime.viewportWidth - 60) / bw;
      const scaleY = (runtime.viewportHeight - 60) / bh;
      runtime.zoom = Math.max(MIN_ZOOM, Math.min(1.2, Math.min(scaleX, scaleY)));
      runtime.panX = Math.round(30 - b.minX * runtime.zoom);
      runtime.panY = Math.round(30 - b.minY * runtime.zoom);
      runtime.hasUserCamera = true;
    }
    return updateFrustum();
  }

  function getCamera() {
    return {
      tx: runtime.panX,
      ty: runtime.panY,
      k: runtime.zoom,
      minScale: MIN_ZOOM,
      maxScale: MAX_ZOOM
    };
  }

  function setCamera(tx, ty, k) {
    if (typeof tx === 'number' && Number.isFinite(tx)) runtime.panX = tx;
    if (typeof ty === 'number' && Number.isFinite(ty)) runtime.panY = ty;
    if (typeof k === 'number' && Number.isFinite(k) && k > 0) {
      runtime.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));
    }
    runtime.hasUserCamera = true;
    updateFrustum();
    return getCamera();
  }

  function zoomAt(nextScale, pivotX, pivotY) {
    const rawK = Number(nextScale);
    const nextZoom = Number.isFinite(rawK) && rawK > 0
      ? Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, rawK))
      : runtime.zoom;
    const prevZoom = runtime.zoom > 0 ? runtime.zoom : 1;
    const cx = typeof pivotX === 'number' && Number.isFinite(pivotX) ? pivotX : runtime.viewportWidth * 0.5;
    const cy = typeof pivotY === 'number' && Number.isFinite(pivotY) ? pivotY : runtime.viewportHeight * 0.5;
    const worldX = (cx - runtime.panX) / prevZoom;
    const worldY = (cy - runtime.panY) / prevZoom;
    runtime.zoom = nextZoom;
    runtime.panX = cx - worldX * nextZoom;
    runtime.panY = cy - worldY * nextZoom;
    runtime.hasUserCamera = true;
    updateFrustum();
    return getCamera();
  }

  function panBy(dx, dy) {
    runtime.panX += Number(dx) || 0;
    runtime.panY += Number(dy) || 0;
    runtime.hasUserCamera = true;
    return updateFrustum();
  }

  function setViewport(minXOrOpts, minY, maxX, maxY) {
    if (minXOrOpts && typeof minXOrOpts === 'object') {
      if (typeof minXOrOpts.zoom === 'number') runtime.zoom = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, minXOrOpts.zoom));
      if (typeof minXOrOpts.panX === 'number') runtime.panX = minXOrOpts.panX;
      if (typeof minXOrOpts.panY === 'number') runtime.panY = minXOrOpts.panY;
      runtime.hasUserCamera = true;
      if (typeof minXOrOpts.minX === 'number') {
        return updateFrustum(minXOrOpts);
      }
      return updateFrustum();
    }
    runtime.hasUserCamera = true;
    return updateFrustum({
      minX: Number(minXOrOpts) || 0,
      minY: Number(minY) || 0,
      maxX: Number(maxX) || runtime.viewportWidth,
      maxY: Number(maxY) || runtime.viewportHeight
    });
  }

  function focusNodeSubtree(mac) {
    const host = runtime.lastHost || (globalScope && globalScope.NaxMapHost);
    if (host && typeof host.focusSubtree === 'function') {
      return host.focusSubtree(mac);
    }
    return null;
  }

  function onFilterChange(state, container, host) {
    runtime.hasUserCamera = false;
    return render(state, container, host);
  }

  function onSearch(query, matches, state, container, host) {
    return render(state, container, host);
  }

  function onFocusSubtree(mac, subtree, state, container, host) {
    runtime.hasUserCamera = false;
    return render(state, container, host);
  }

  function onHighlightNode(mac, layoutNode, state) {
    runtime.lastState = state || runtime.lastState;
    const normMac = mac ? String(mac).toLowerCase() : null;
    for (const [, card] of runtime.activeCardMap.entries()) {
      const cardMac = (card.getAttribute('data-mac') || '').toLowerCase();
      const isMatch = Boolean(normMac && cardMac === normMac);
      card.classList.toggle('is-highlighted', isMatch);
      card.classList.toggle('highlightedNode', isMatch);
    }
  }

  const NaxHtmlRenderer = {
    id: 'html',
    POOL_SIZE,
    init,
    render,
    destroy,
    getCamera,
    setCamera,
    zoomAt,
    setZoom: zoomAt,
    zoomIn,
    zoomOut,
    fitView,
    panBy,
    setViewport,
    updateFrustum,
    focusNodeSubtree,
    toggleSubtreeByMac,
    onFilterChange,
    onSearch,
    onFocusSubtree,
    onHighlightNode,
    createVirtualDocument,
    createVirtualElement,
    resetPooledCard,
    bindCardToNode,
    getPoolState() {
      return {
        poolSize: POOL_SIZE,
        totalAllocated: runtime.cardPool.length,
        freeCount: runtime.freePool.length,
        mountedCount: runtime.activeCardMap.size,
        frustumCount: runtime.frustumNodesCount,
        macroCount: runtime.macroSummaryNodes.length,
        lastRenderDurationMs: runtime.lastRenderDurationMs,
        activeCardMap: runtime.activeCardMap,
        visibleLinks: runtime.visibleLinks
      };
    },
    getVisibleLinks() {
      return runtime.visibleLinks;
    }
  };

  return NaxHtmlRenderer;
});

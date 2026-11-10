/* -----------------------------------------------------------------------------
 *  NetAlertX
 *  Open Source Network Guard / WIFI & LAN intrusion detector
 *
 *  network-map-svg.js - Plugin 1: Revised SVG Renderer (NaxSvgRenderer)
 *    - Pure SVG 190x42px (rx=8) fixed-pitch node cards (zero foreignObject)
 *    - Deduplicated <defs><symbol> registry for device icons & medium glyphs
 *    - Quadtree2D frustum culling + keyed DOM diffing (MAX_DOM_SVG_NODES = 400)
 *    - Interactive Super-Node Cluster Pills (status badges, paging, drill-down)
 *    - 3-tier semantic zoom (.nax-zoom-macro, standard, .nax-zoom-detail)
 *    - Cubic Bezier links with relationship colors, dash styles & VLAN/SSID labels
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
    globalScope.NaxSvgRenderer = plugin;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function (root) {
  'use strict';

  const globalScope = (typeof window !== 'undefined') ? window : (root || globalThis);

  // ---------------------------------------------------------------------------
  // Constants & Geometry Invariants (REQ-SVG-190x42, REQ-DOM-CAP-400)
  // ---------------------------------------------------------------------------
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const XLINK_NS = 'http://www.w3.org/1999/xlink';
  const NODE_WIDTH = 190;
  const NODE_HEIGHT = 28;
  const NODE_RX = 14;
  const MAX_DOM_SVG_NODES = 400;
  const NETWORK_DEVICE_TYPES = new Set([
    'internet', 'gateway', 'firewall', 'switch', 'router', 'ap',
    'access point', 'wlan', 'plc', 'hypervisor', 'bridge', 'repeater', 'modem'
  ]);
  const ZOOM_MACRO_THRESHOLD = 0.45;
  const ZOOM_DETAIL_THRESHOLD = 1.25;
  const MIN_ZOOM = 0.02;
  const MAX_ZOOM = 4.0;
  const DEFAULT_VIEWPORT_WIDTH = 1200;
  const DEFAULT_VIEWPORT_HEIGHT = 700;
  const FRUSTUM_MARGIN = 260;

  const STATUS_COLORS = {
    online: '#00a65a',
    flapping: '#f39c12',
    sleeping: '#00c0ef',
    archived: '#808080',
    down: '#dd4b39',
    offline: '#808080'
  };

  const REL_COLORS = {
    child: { color: '#f39c12', cssClass: 'text-yellow' },
    nic: { color: '#dd4b39', cssClass: 'text-red' },
    virtual: { color: '#0060df', cssClass: 'text-blue' },
    logical: { color: '#00a65a', cssClass: 'text-green' },
    default: { color: '#5B5B66', cssClass: 'text-light-grey' }
  };

  const SAFE_GEOMETRY_TAGS = new Set([
    'path', 'circle', 'rect', 'polygon', 'polyline', 'line', 'ellipse', 'g'
  ]);
  const SAFE_GEOMETRY_ATTRS = new Set([
    'd', 'cx', 'cy', 'r', 'rx', 'ry', 'x', 'y', 'x1', 'y1', 'x2', 'y2',
    'width', 'height', 'points', 'transform', 'fill', 'stroke', 'stroke-width',
    'stroke-linecap', 'stroke-linejoin', 'opacity', 'fill-rule', 'clip-rule'
  ]);

  // Built-in FontAwesome class -> pure SVG vector path fallback map for <defs><symbol>
  const FA_VECTOR_PATHS = {
    'fa-globe': 'M8 1a7 7 0 1 0 0 14A7 7 0 0 0 8 1zm0 1.5c1.1 0 2.1 1.9 2.4 4.7H5.6C5.9 4.4 6.9 2.5 8 2.5zm-3.9 4.7c.2-1.8.8-3.4 1.7-4.3A5.5 5.5 0 0 0 2.6 7.2h1.5zm0 1.6H2.6a5.5 5.5 0 0 0 3.2 4.3c-.9-.9-1.5-2.5-1.7-4.3zm1.5 0h4.8c-.3 2.8-1.3 4.7-2.4 4.7s-2.1-1.9-2.4-4.7zm6.3 0c-.2 1.8-.8 3.4-1.7 4.3a5.5 5.5 0 0 0 3.2-4.3h-1.5zm0-1.6h1.5a5.5 5.5 0 0 0-3.2-4.3c.9.9 1.5 2.5 1.7 4.3z',
    'fa-server': 'M2 2h12a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm1.5 2a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5zM2 9h12a1 1 0 0 1 1 1v3a1 1 0 0 1-1 1H2a1 1 0 0 1-1-1v-3a1 1 0 0 1 1-1zm1.5 2a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5z',
    'fa-network-wired': 'M6 2h4v3H8.75v2h4.5v2H14v4h-3V9h1.25V8h-8.5v1H5v4H2V9h1.25V7h4.5V5H6V2z',
    'fa-ethernet': 'M2 3a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v10a1 1 0 0 1-1 1H3a1 1 0 0 1-1-1V3zm2 2v5h2v2h4v-2h2V5H4zm1.5 1h1v2h-1V6zm2 0h1v2h-1V6zm2 0h1v2h-1V6z',
    'fa-wifi': 'M8 12.5a1.25 1.25 0 1 0 0 2.5 1.25 1.25 0 0 0 0-2.5zm-3.6-2.1a5.2 5.2 0 0 1 7.2 0l-1.1 1.1a3.6 3.6 0 0 0-5 0l-1.1-1.1zm-2.5-2.5a8.7 8.7 0 0 1 12.2 0l-1.1 1.1a7.1 7.1 0 0 0-10 0L1.9 7.9z',
    'fa-google': 'M15.2 8.2c0-.5 0-1-.1-1.5H8v2.9h4.1c-.2 1-.7 1.8-1.6 2.4v2h2.6c1.5-1.4 2.1-3.4 2.1-5.8zM8 15.5c2 0 3.7-.7 5-1.8l-2.6-2c-.7.5-1.5.7-2.4.7-1.9 0-3.5-1.3-4.1-3H1.2v2.1C2.5 13.9 5 15.5 8 15.5zM3.9 9.4c-.1-.5-.2-.9-.2-1.4s.1-.9.2-1.4V4.5H1.2C.7 5.6.5 6.8.5 8s.2 2.4.7 3.5l2.7-2.1zM8 3.6c1.1 0 2.1.4 2.9 1.1l2.2-2.2C11.7 1.3 10 .5 8 .5 5 .5 2.5 2.1 1.2 4.5l2.7 2.1c.6-1.7 2.2-3 4.1-3z',
    'fa-gamepad': 'M4.5 4h7A3.5 3.5 0 0 1 15 7.5v2.2a2.3 2.3 0 0 1-3.9 1.6L9.6 9.8H6.4l-1.5 1.5A2.3 2.3 0 0 1 1 9.7V7.5A3.5 3.5 0 0 1 4.5 4zm0 2v1.2H3.3v1.1h1.2v1.2h1.1V8.3h1.2V7.2H5.6V6H4.5zm6.2.5a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6zm1.8 1.5a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6z',
    'fa-shield': 'M8 1l6 2.5v4.2c0 3.8-2.6 6.8-6 7.8-3.4-1-6-4-6-7.8V3.5L8 1z',
    'fa-mobile-alt': 'M4.5 1h7A1.5 1.5 0 0 1 13 2.5v11a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-11A1.5 1.5 0 0 1 4.5 1zm3.5 11.5a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7z',
    'fa-mobile-screen': 'M4.5 1h7A1.5 1.5 0 0 1 13 2.5v11a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-11A1.5 1.5 0 0 1 4.5 1zm0 1.5v9h7v-9h-7zm3.5 10a.75.75 0 1 0 0 1.5.75.75 0 0 0 0-1.5z',
    'fa-mobile': 'M4.5 1h7A1.5 1.5 0 0 1 13 2.5v11a1.5 1.5 0 0 1-1.5 1.5h-7A1.5 1.5 0 0 1 3 13.5v-11A1.5 1.5 0 0 1 4.5 1zm3.5 11.5a.85.85 0 1 0 0 1.7.85.85 0 0 0 0-1.7z',
    'fa-apple': 'M11.2 8.4c0-1.8 1.5-2.7 1.6-2.8-.9-1.3-2.2-1.5-2.7-1.5-1.1-.1-2.2.7-2.8.7-.6 0-1.5-.7-2.4-.6-1.2 0-2.4.7-3 1.8-1.3 2.2-.3 5.5.9 7.3.6.9 1.3 1.9 2.3 1.8.9 0 1.3-.6 2.4-.6 1.1 0 1.4.6 2.4.6 1 0 1.6-.9 2.2-1.8.7-1 1-2 1-2.1-.1 0-1.9-.7-1.9-2.8zM9.4 3.1c.5-.6.8-1.5.7-2.3-.7 0-1.6.5-2.1 1.1-.5.5-.9 1.4-.8 2.2.8.1 1.7-.4 2.2-1z',
    'fa-raspberry-pi': 'M5.5 1.5c1 0 1.8.6 2.2 1.5h.6c.4-.9 1.2-1.5 2.2-1.5 1.4 0 2.5 1.1 2.5 2.5 0 .6-.2 1.2-.6 1.6.9.8 1.6 2 1.6 3.4 0 3-2.7 5.5-6 5.5S2 12 2 9c0-1.4.7-2.6 1.6-3.4-.4-.4-.6-1-.6-1.6 0-1.4 1.1-2.5 2.5-2.5z',
    'fa-computer': 'M2 2h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9.5v1.5H12V15H4v-1.5h2.5V12H2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm.5 1.5v7h11v-7h-11z',
    'fa-laptop': 'M2.5 3h11A1.5 1.5 0 0 1 15 4.5V11h1v1.5a.5.5 0 0 1-.5.5H.5a.5.5 0 0 1-.5-.5V11h1V4.5A1.5 1.5 0 0 1 2.5 3zm0 1.5V11h11V4.5h-11z',
    'fa-desktop': 'M2 2h12a1 1 0 0 1 1 1v8a1 1 0 0 1-1 1H9.5v1.5H12V15H4v-1.5h2.5V12H2a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zm.5 1.5v7h11v-7h-11z',
    'fa-microchip': 'M5 3h6a2 2 0 0 1 2 2v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2zm-3 2h1v2H2V5zm0 4h1v2H2V9zm11-4h1v2h-1V5zm0 4h1v2h-1V9zM5 1h2v2H5V1zm4 0h2v2H9V1zM5 13h2v2H5v-2zm4 0h2v2H9v-2z',
    'fa-hard-drive': 'M2 4a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4zm2 6v2h8v-2H4zm6.5.5a.5.5 0 1 1 0 1 .5.5 0 0 1 0-1z'
  };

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

  function getMapHost() {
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

  function resolveRelConf(relType) {
    if (globalScope && typeof globalScope.getRelationshipConf === 'function') {
      try {
        const res = globalScope.getRelationshipConf(relType);
        if (res && res.color) return res;
      } catch (e) { /* fallback */ }
    }
    return REL_COLORS[relType] || REL_COLORS.default;
  }

  function escapeXmlText(str) {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  // ---------------------------------------------------------------------------
  // Lightweight Standards-Compliant SVG DOM Fallback for Node.js Unit Tests
  // ---------------------------------------------------------------------------
  class LiteClassList {
    constructor(owner) {
      this._owner = owner;
      this._set = new Set();
    }
    _syncFromAttr(val) {
      this._set.clear();
      if (!val) return;
      const parts = String(val).trim().split(/\s+/);
      for (let i = 0; i < parts.length; i++) {
        if (parts[i]) this._set.add(parts[i]);
      }
    }
    _syncToAttr() {
      this._owner._attrs.set('class', Array.from(this._set).join(' '));
    }
    add(...tokens) {
      for (let i = 0; i < tokens.length; i++) {
        const t = String(tokens[i] || '').trim();
        if (t) this._set.add(t);
      }
      this._syncToAttr();
    }
    remove(...tokens) {
      for (let i = 0; i < tokens.length; i++) {
        this._set.delete(String(tokens[i] || '').trim());
      }
      this._syncToAttr();
    }
    toggle(token, force) {
      const t = String(token || '').trim();
      if (!t) return false;
      const shouldAdd = force !== undefined ? Boolean(force) : !this._set.has(t);
      if (shouldAdd) this._set.add(t);
      else this._set.delete(t);
      this._syncToAttr();
      return shouldAdd;
    }
    contains(token) {
      return this._set.has(String(token || '').trim());
    }
    get value() {
      return Array.from(this._set).join(' ');
    }
  }

  function matchesSimpleSelector(el, sel) {
    if (!el || !el.tagName) return false;
    let s = sel.trim();
    if (!s) return false;

    // Extract attribute selectors: [attr="val"] or [attr]
    const attrRe = /\[\s*([a-zA-Z0-9_:-]+)\s*(?:=\s*(?:"([^"]*)"|'([^']*)'|([^\]]+)))?\s*\]/g;
    let m;
    while ((m = attrRe.exec(s)) !== null) {
      const attrName = m[1];
      const expectedVal = m[2] ?? m[3] ?? m[4];
      if (!el.hasAttribute(attrName)) return false;
      if (expectedVal !== undefined && el.getAttribute(attrName) !== expectedVal) {
        return false;
      }
    }
    s = s.replace(attrRe, '');

    // Extract ID selector: #id
    const idRe = /#([a-zA-Z0-9_:-]+)/g;
    while ((m = idRe.exec(s)) !== null) {
      if (el.getAttribute('id') !== m[1]) return false;
    }
    s = s.replace(idRe, '');

    // Extract class selectors: .cls
    const classRe = /\.([a-zA-Z0-9_:-]+)/g;
    while ((m = classRe.exec(s)) !== null) {
      if (!el.classList.contains(m[1])) return false;
    }
    s = s.replace(classRe, '').trim();

    if (s && s !== '*') {
      if (el.tagName.toLowerCase() !== s.toLowerCase()) return false;
    }
    return true;
  }

  function matchesSelectorChain(el, selectorChain) {
    const parts = selectorChain.trim().split(/\s+/);
    if (parts.length === 0) return false;
    if (!matchesSimpleSelector(el, parts[parts.length - 1])) return false;

    let curr = el.parentNode;
    for (let i = parts.length - 2; i >= 0; i--) {
      const part = parts[i];
      if (part === '>') continue;
      while (curr && !matchesSimpleSelector(curr, part)) {
        curr = curr.parentNode;
      }
      if (!curr) return false;
      curr = curr.parentNode;
    }
    return true;
  }

  function matchesAnySelector(el, selectorStr) {
    if (!selectorStr || typeof selectorStr !== 'string') return false;
    const groups = selectorStr.split(',');
    for (let i = 0; i < groups.length; i++) {
      if (matchesSelectorChain(el, groups[i])) return true;
    }
    return false;
  }

  class LiteSvgElement {
    constructor(tagName, namespaceURI = SVG_NS, ownerDocument = null) {
      this.tagName = String(tagName || 'g');
      this.nodeName = this.tagName;
      this.nodeType = 1;
      this.namespaceURI = namespaceURI;
      this.ownerDocument = ownerDocument;
      this.parentNode = null;
      this.children = [];
      this._attrs = new Map();
      this._textContent = '';
      this._listeners = new Map();
      this.style = {};
      this.classList = new LiteClassList(this);
      this.clientWidth = DEFAULT_VIEWPORT_WIDTH;
      this.clientHeight = DEFAULT_VIEWPORT_HEIGHT;

      const self = this;
      this.dataset = new Proxy({}, {
        get(_, prop) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
          if (self._attrs.has(attr)) return self._attrs.get(attr);
          const rawAttr = 'data-' + String(prop);
          return self._attrs.get(rawAttr);
        },
        set(_, prop, value) {
          const attr = 'data-' + String(prop).replace(/[A-Z]/g, (c) => '-' + c.toLowerCase());
          self.setAttribute(attr, value);
          return true;
        }
      });
    }

    get parentElement() {
      return this.parentNode;
    }

    get childNodes() {
      return this.children;
    }

    get firstChild() {
      return this.children.length > 0 ? this.children[0] : null;
    }

    get lastChild() {
      return this.children.length > 0 ? this.children[this.children.length - 1] : null;
    }

    get id() {
      return this._attrs.get('id') || '';
    }

    set id(val) {
      this.setAttribute('id', val);
    }

    get className() {
      return this._attrs.get('class') || '';
    }

    set className(val) {
      this.setAttribute('class', val);
    }

    get textContent() {
      if (this.children.length === 0) {
        return this._textContent;
      }
      let out = this._textContent;
      for (let i = 0; i < this.children.length; i++) {
        out += this.children[i].textContent;
      }
      return out;
    }

    set textContent(val) {
      this.children.length = 0;
      this._textContent = (val === null || val === undefined) ? '' : String(val);
    }

    setAttribute(name, value) {
      const k = String(name);
      const v = String(value ?? '');
      this._attrs.set(k, v);
      if (k === 'class') {
        this.classList._syncFromAttr(v);
      }
    }

    setAttributeNS(_ns, name, value) {
      this.setAttribute(name, value);
    }

    getAttribute(name) {
      const k = String(name);
      return this._attrs.has(k) ? this._attrs.get(k) : null;
    }

    getAttributeNS(_ns, name) {
      return this.getAttribute(name);
    }

    hasAttribute(name) {
      return this._attrs.has(String(name));
    }

    removeAttribute(name) {
      const k = String(name);
      this._attrs.delete(k);
      if (k === 'class') {
        this.classList._syncFromAttr('');
      }
    }

    appendChild(child) {
      if (!child) return null;
      if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      this.children.push(child);
      return child;
    }

    removeChild(child) {
      const idx = this.children.indexOf(child);
      if (idx !== -1) {
        this.children.splice(idx, 1);
        child.parentNode = null;
      }
      return child;
    }

    remove() {
      if (this.parentNode && typeof this.parentNode.removeChild === 'function') {
        this.parentNode.removeChild(this);
      }
    }

    replaceChildren(...nodes) {
      for (let i = 0; i < this.children.length; i++) {
        this.children[i].parentNode = null;
      }
      this.children.length = 0;
      this._textContent = '';
      for (let i = 0; i < nodes.length; i++) {
        this.appendChild(nodes[i]);
      }
    }

    addEventListener(type, fn) {
      if (typeof fn !== 'function') return;
      if (!this._listeners.has(type)) {
        this._listeners.set(type, []);
      }
      this._listeners.get(type).push(fn);
    }

    removeEventListener(type, fn) {
      const list = this._listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
    }

    dispatchEvent(evt) {
      const eventObj = evt || { type: 'click' };
      if (!eventObj.target) eventObj.target = this;
      if (typeof eventObj.preventDefault !== 'function') eventObj.preventDefault = () => {};
      if (typeof eventObj.stopPropagation !== 'function') {
        eventObj.stopPropagation = function () { this._stopped = true; };
      }

      let curr = this;
      while (curr) {
        eventObj.currentTarget = curr;
        const handlers = curr._listeners && curr._listeners.get(eventObj.type);
        if (handlers) {
          for (let i = 0; i < handlers.length; i++) {
            handlers[i].call(curr, eventObj);
          }
        }
        if (eventObj._stopped) break;
        curr = curr.parentNode;
      }
      return true;
    }

    click() {
      return this.dispatchEvent({ type: 'click', target: this });
    }

    closest(selector) {
      let curr = this;
      while (curr) {
        if (matchesAnySelector(curr, selector)) return curr;
        curr = curr.parentNode;
      }
      return null;
    }

    querySelector(selector) {
      const all = this.querySelectorAll(selector);
      return all.length > 0 ? all[0] : null;
    }

    querySelectorAll(selector) {
      const results = [];
      function walk(node) {
        const kids = node.children || [];
        for (let i = 0; i < kids.length; i++) {
          const child = kids[i];
          if (matchesAnySelector(child, selector)) {
            results.push(child);
          }
          walk(child);
        }
      }
      walk(this);
      return results;
    }

    get innerHTML() {
      if (this.children.length === 0) {
        return escapeXmlText(this._textContent);
      }
      let out = escapeXmlText(this._textContent);
      for (let i = 0; i < this.children.length; i++) {
        out += this.children[i].outerHTML;
      }
      return out;
    }

    set innerHTML(val) {
      this.children.length = 0;
      this._textContent = val === null || val === undefined ? '' : String(val);
    }

    get outerHTML() {
      let attrStr = '';
      for (const [k, v] of this._attrs.entries()) {
        attrStr += ` ${k}="${escapeXmlText(v)}"`;
      }
      return `<${this.tagName}${attrStr}>${this.innerHTML}</${this.tagName}>`;
    }
  }

  function createTestDocument() {
    const elementsById = new Map();
    const doc = {
      createElementNS(ns, tag) {
        return new LiteSvgElement(tag, ns || SVG_NS, doc);
      },
      createElement(tag) {
        return new LiteSvgElement(tag, 'http://www.w3.org/1999/xhtml', doc);
      },
      getElementById(id) {
        if (elementsById.has(id)) return elementsById.get(id);
        for (const [, el] of elementsById) {
          const found = el.querySelector(`#${id}`);
          if (found) return found;
        }
        return null;
      },
      querySelector(sel) {
        for (const [, el] of elementsById) {
          if (matchesAnySelector(el, sel)) return el;
          const found = el.querySelector(sel);
          if (found) return found;
        }
        return null;
      },
      querySelectorAll(sel) {
        const out = [];
        for (const [, el] of elementsById) {
          if (matchesAnySelector(el, sel)) out.push(el);
          const sub = el.querySelectorAll(sel);
          for (let i = 0; i < sub.length; i++) out.push(sub[i]);
        }
        return out;
      },
      registerElement(id, el) {
        el.id = id;
        elementsById.set(id, el);
        return el;
      }
    };
    const treeContainer = new LiteSvgElement('div', 'http://www.w3.org/1999/xhtml', doc);
    treeContainer.setAttribute('id', 'networkTree');
    treeContainer.setAttribute('class', 'drag nax-map-viewport');
    elementsById.set('networkTree', treeContainer);
    doc.body = treeContainer;
    return doc;
  }

  function resolveDocument(container) {
    if (container && container.ownerDocument && typeof container.ownerDocument.createElementNS === 'function') {
      return container.ownerDocument;
    }
    if (globalScope && globalScope.document) {
      if (typeof globalScope.document.createElementNS !== 'function') {
        globalScope.document.createElementNS = function (ns, tag) {
          return new LiteSvgElement(tag, ns || SVG_NS, globalScope.document);
        };
      }
      return globalScope.document;
    }
    return createTestDocument();
  }

  // ---------------------------------------------------------------------------
  // <defs> <symbol> Construction & Sanitized Device Icon Builder (NETALERTXN-6)
  // ---------------------------------------------------------------------------
  function createSvgEl(doc, tag, attrs = {}) {
    const el = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null) continue;
      if (k === 'xlink:href') {
        el.setAttributeNS(XLINK_NS, 'xlink:href', String(v));
      } else {
        el.setAttribute(k, String(v));
      }
    }
    return el;
  }

  function setUseHref(useEl, symbolRef) {
    useEl.setAttribute('href', symbolRef);
    useEl.setAttributeNS(XLINK_NS, 'xlink:href', symbolRef);
  }

  function buildBuiltinSymbols(doc, defsEl) {
    // 1. ClipPath for node text to guarantee zero visual overflow beyond 190x28 stadium pill
    const clip = createSvgEl(doc, 'clipPath', { id: 'nax-card-text-clip' });
    clip.appendChild(createSvgEl(doc, 'rect', { x: 0, y: 0, width: 164, height: NODE_HEIGHT }));
    defsEl.appendChild(clip);

    const clipLeaf = createSvgEl(doc, 'clipPath', { id: 'nax-card-text-clip-leaf' });
    clipLeaf.appendChild(createSvgEl(doc, 'rect', { x: 0, y: 0, width: 180, height: NODE_HEIGHT }));
    defsEl.appendChild(clipLeaf);

    // 2. #nax-icon-wifi
    const symWifi = createSvgEl(doc, 'symbol', { id: 'nax-icon-wifi', viewBox: '0 0 16 16' });
    symWifi.appendChild(createSvgEl(doc, 'path', {
      d: FA_VECTOR_PATHS['fa-wifi'],
      fill: 'currentColor'
    }));
    defsEl.appendChild(symWifi);

    // 3. #nax-icon-ethernet
    const symEth = createSvgEl(doc, 'symbol', { id: 'nax-icon-ethernet', viewBox: '0 0 16 16' });
    symEth.appendChild(createSvgEl(doc, 'path', {
      d: FA_VECTOR_PATHS['fa-network-wired'],
      fill: 'currentColor'
    }));
    defsEl.appendChild(symEth);

    // 4. #nax-icon-unknown
    const symUnk = createSvgEl(doc, 'symbol', { id: 'nax-icon-unknown', viewBox: '0 0 16 16' });
    symUnk.appendChild(createSvgEl(doc, 'circle', {
      cx: 8, cy: 8, r: 6.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5
    }));
    symUnk.appendChild(createSvgEl(doc, 'path', {
      d: 'M6.5 6.2a1.6 1.6 0 1 1 2.3 1.4c-.5.3-.8.6-.8 1.2v.4h-1.3v-.5c0-.8.4-1.3 1-1.6a.6.6 0 1 0-.9-.5H5.5zm.8 4.6h1.4v1.4H7.3v-1.4z',
      fill: 'currentColor'
    }));
    defsEl.appendChild(symUnk);

    // 5. #nax-icon-hw (fa-hard-drive)
    const symHw = createSvgEl(doc, 'symbol', { id: 'nax-icon-hw', viewBox: '0 0 16 16' });
    symHw.appendChild(createSvgEl(doc, 'path', {
      d: FA_VECTOR_PATHS['fa-hard-drive'],
      fill: 'currentColor'
    }));
    defsEl.appendChild(symHw);

    // 6. #nax-icon-cluster
    const symCluster = createSvgEl(doc, 'symbol', { id: 'nax-icon-cluster', viewBox: '0 0 16 16' });
    symCluster.appendChild(createSvgEl(doc, 'path', {
      d: 'M8 1L1 4.5 8 8l7-3.5L8 1zm0 8.5L2.5 6.8 1 7.6 8 11l7-3.4-1.5-.8L8 9.5zm0 3L2.5 9.8 1 10.6 8 14l7-3.4-1.5-.8L8 12.5z',
      fill: 'currentColor'
    }));
    defsEl.appendChild(symCluster);

    // 7. #nax-icon-device-default
    const symDefault = createSvgEl(doc, 'symbol', { id: 'nax-icon-device-default', viewBox: '0 0 16 16' });
    symDefault.appendChild(createSvgEl(doc, 'path', {
      d: FA_VECTOR_PATHS['fa-laptop'],
      fill: 'currentColor'
    }));
    defsEl.appendChild(symDefault);
  }

  /**
   * Convert a sanitized SVG/FontAwesome icon string into a safe <symbol> in <defs>
   * using strictly document.createElementNS('http://www.w3.org/2000/svg', ...).
   */
  function registerDeviceIconSymbol(doc, defsEl, symbolMap, rawIconKey, sanitizedMarkup) {
    if (!rawIconKey && !sanitizedMarkup) {
      return 'nax-icon-device-default';
    }
    const cacheKey = rawIconKey || sanitizedMarkup;
    if (symbolMap.has(cacheKey)) {
      return symbolMap.get(cacheKey);
    }

    const engine = getScaleEngine();
    const cleanMarkup = sanitizedMarkup ||
      (engine && typeof engine.decodeAndSanitizeIcon === 'function'
        ? engine.decodeAndSanitizeIcon(rawIconKey)
        : '');

    const symId = `nax-dev-icon-${symbolMap.size + 1}`;
    let viewBox = '0 0 16 16';
    const vbMatch = /viewBox\s*=\s*"([^"]+)"/i.exec(cleanMarkup);
    if (vbMatch && vbMatch[1]) {
      const cleanedVb = vbMatch[1].replace(/[^0-9.\-\s]/g, '').trim();
      if (cleanedVb) viewBox = cleanedVb;
    }

    const symbolEl = createSvgEl(doc, 'symbol', { id: symId, viewBox });
    let appendedShapes = 0;

    // Parse only safe SVG geometry tags from already-sanitized markup
    const tagRe = /<([a-zA-Z0-9]+)\b([^>]*?)\/?>/g;
    let match;
    while ((match = tagRe.exec(cleanMarkup)) !== null) {
      const tag = match[1].toLowerCase();
      if (!SAFE_GEOMETRY_TAGS.has(tag) || tag === 'g') continue;

      const attrChunk = match[2] || '';
      const shapeAttrs = {};
      const attrRe = /([a-zA-Z0-9_-]+)\s*=\s*"([^"]*)"/g;
      let am;
      while ((am = attrRe.exec(attrChunk)) !== null) {
        const attrName = am[1].toLowerCase();
        if (SAFE_GEOMETRY_ATTRS.has(attrName)) {
          shapeAttrs[attrName] = am[2];
        }
      }
      if (!shapeAttrs.fill || String(shapeAttrs.fill).toLowerCase() !== 'none') {
        shapeAttrs.fill = 'currentColor';
      }
      symbolEl.appendChild(createSvgEl(doc, tag, shapeAttrs));
      appendedShapes++;
    }

    // If icon was a FontAwesome <i class="fa-..."> tag, map to pure SVG vector path
    if (appendedShapes === 0) {
      let matchedPath = FA_VECTOR_PATHS['fa-laptop'];
      for (const [faClass, pathD] of Object.entries(FA_VECTOR_PATHS)) {
        if (cleanMarkup.includes(faClass)) {
          matchedPath = pathD;
          break;
        }
      }
      symbolEl.appendChild(createSvgEl(doc, 'path', {
        d: matchedPath,
        fill: 'currentColor'
      }));
    }

    defsEl.appendChild(symbolEl);
    symbolMap.set(cacheKey, symId);
    return symId;
  }

  // ---------------------------------------------------------------------------
  // Internal Renderer State
  // ---------------------------------------------------------------------------
  let activeContainer = null;
  let activeState = null;
  let activeHost = null;
  let svgRootEl = null;
  let defsEl = null;
  let cameraGroupEl = null;
  let linksLayerEl = null;
  let nodesLayerEl = null;

  const mountedNodeMap = new Map();
  const mountedLinkMap = new Map();
  const symbolRegistry = new Map();

  let camera = {
    tx: 40,
    ty: 40,
    k: 1.0
  };
  let rafId = null;
  let isDragging = false;
  let dragStartX = 0;
  let dragStartY = 0;
  let dragStartTx = 0;
  let dragStartTy = 0;
  let lastFocusedSubtreeMac = null;
  let lastLayoutMode = null;
  let lastTopologySignature = null;
  let lastAnchorWorldY = null;

  function isDomContainer(el) {
    if (!el || typeof el !== 'object') return false;
    if ('filters' in el && 'rawDevices' in el) return false;
    if (typeof el.registerRenderer === 'function') return false;
    return (
      typeof el.appendChild === 'function' ||
      typeof el.querySelector === 'function' ||
      typeof el.tagName === 'string' ||
      typeof el.innerHTML === 'string'
    );
  }

  function isHostObject(obj) {
    return Boolean(obj && typeof obj === 'object' && typeof obj.registerRenderer === 'function');
  }

  function isStateObject(obj) {
    return Boolean(
      obj &&
      typeof obj === 'object' &&
      !isDomContainer(obj) &&
      !isHostObject(obj) &&
      ('layout' in obj || 'fullHierarchy' in obj || 'clusteredTree' in obj || 'rawDevices' in obj || 'filters' in obj)
    );
  }

  function resolveRenderArgs(...args) {
    let resolvedState = null;
    let resolvedContainer = null;
    let resolvedHost = null;
    for (let i = 0; i < args.length; i++) {
      const a = args[i];
      if (!a || typeof a !== 'object') continue;
      if (!resolvedHost && isHostObject(a)) {
        resolvedHost = a;
      } else if (!resolvedContainer && isDomContainer(a)) {
        resolvedContainer = a;
      } else if (!resolvedState && isStateObject(a)) {
        resolvedState = a;
      }
    }
    return {
      state: resolvedState,
      container: resolvedContainer,
      host: resolvedHost
    };
  }

  // ---------------------------------------------------------------------------
  // Semantic Zoom & Camera Transform Helpers (NETALERTXN-6)
  // ---------------------------------------------------------------------------
  function getZoomTierClass(k) {
    if (k < ZOOM_MACRO_THRESHOLD) return 'nax-zoom-macro';
    if (k > ZOOM_DETAIL_THRESHOLD) return 'nax-zoom-detail';
    return '';
  }

  function applySemanticZoomClasses(k) {
    const isMacro = k < ZOOM_MACRO_THRESHOLD;
    const isDetail = k > ZOOM_DETAIL_THRESHOLD;
    const tier = isMacro ? 'macro' : (isDetail ? 'detail' : 'standard');

    const targets = [svgRootEl, activeContainer];
    for (let i = 0; i < targets.length; i++) {
      const el = targets[i];
      if (!el) continue;
      if (el.classList && typeof el.classList.toggle === 'function') {
        el.classList.toggle('nax-zoom-macro', isMacro);
        el.classList.toggle('nax-zoom-detail', isDetail);
      }
      if (typeof el.setAttribute === 'function') {
        el.setAttribute('data-zoom-tier', tier);
        el.setAttribute('data-zoom-scale', k.toFixed(3));
      }
    }
  }

  function applyCameraTransformToDom() {
    const tx = Number.isFinite(camera.tx) ? camera.tx : 0;
    const ty = Number.isFinite(camera.ty) ? camera.ty : 0;
    const k = Number.isFinite(camera.k) && camera.k > 0 ? camera.k : 1;
    camera.tx = tx;
    camera.ty = ty;
    camera.k = k;

    if (cameraGroupEl) {
      cameraGroupEl.setAttribute(
        'transform',
        `translate(${Math.round(tx * 100) / 100}, ${Math.round(ty * 100) / 100}) scale(${Math.round(k * 1000) / 1000})`
      );
    }
    applySemanticZoomClasses(k);
  }

  function getViewportDimensions(container) {
    const el = container || activeContainer;
    const w = (el && typeof el.clientWidth === 'number' && el.clientWidth > 0)
      ? el.clientWidth
      : DEFAULT_VIEWPORT_WIDTH;
    const h = (el && typeof el.clientHeight === 'number' && el.clientHeight > 0)
      ? el.clientHeight
      : DEFAULT_VIEWPORT_HEIGHT;
    return { width: w, height: h };
  }

  function computeCenteredCameraForLayout(layout, container) {
    const { width: vw, height: vh } = getViewportDimensions(container);
    if (!layout || !Array.isArray(layout.nodes) || layout.nodes.length === 0) {
      return {
        tx: Math.round((vw - NODE_WIDTH) * 0.5),
        ty: Math.round((vh - NODE_HEIGHT) * 0.5),
        k: 1.0
      };
    }

    if (layout.nodes.length === 1) {
      const onlyNode = layout.nodes[0];
      return {
        tx: Math.round((vw - NODE_WIDTH) * 0.5 - (onlyNode.x || 0)),
        ty: Math.round((vh - NODE_HEIGHT) * 0.5 - (onlyNode.y || 0)),
        k: 1.0
      };
    }

    const rootNode = (layout.nodeMap && layout.nodeMap.get('internet')) || layout.nodes[0];
    const bounds = layout.bounds || { minX: 0, minY: 0, maxX: NODE_WIDTH, maxY: NODE_HEIGHT, width: NODE_WIDTH, height: NODE_HEIGHT };
    const padX = Math.min(48, Math.max(12, Math.round(vw * 0.04)));
    const padY = Math.min(40, Math.max(12, Math.round(vh * 0.04)));
    const isRadial = Boolean((activeState && activeState.layoutMode === 'radial') || bounds.minX < -100);

    if (isRadial) {
      const bw = Math.max(200, bounds.width || (bounds.maxX - bounds.minX) || 1200);
      const bh = Math.max(200, bounds.height || (bounds.maxY - bounds.minY) || 1200);
      const scaleX = (vw - padX * 2) / bw;
      const scaleY = (vh - padY * 2) / bh;
      const k = Math.max(MIN_ZOOM, Math.min(1.0, Math.min(scaleX, scaleY)));
      const centerX = (bounds.minX + bounds.maxX) * 0.5;
      const centerY = (bounds.minY + bounds.maxY) * 0.5;
      return {
        tx: Math.round(vw * 0.5 - centerX * k),
        ty: Math.round(vh * 0.5 - centerY * k),
        k
      };
    }

    // Ensure all active hierarchy columns fit horizontally on narrow/mobile screens (vw < 768)
    const maxSpanCap = vw < 768 ? 1400 : 820;
    const minFitScale = vw < 768 ? 0.26 : 0.45;
    const desiredHorizSpan = Math.min(Math.max(bounds.width || NODE_WIDTH, 730), maxSpanCap);
    const scaleX = (vw - padX * 2) / Math.max(desiredHorizSpan, 1);
    let k = Math.max(minFitScale, Math.min(1.0, scaleX));

    if (bounds.height > vh * 1.15 && layout.nodes.length <= 80) {
      const scaleY = (vh - padY * 2) / Math.max(bounds.height, 1);
      k = Math.max(minFitScale, Math.min(k, scaleY));
    }

    const anchorY = rootNode.y || 0;
    const tx = Math.round(padX - (rootNode.x || 0) * k);
    const ty = Math.round(vh * 0.5 - (anchorY + NODE_HEIGHT * 0.5) * k);
    return { tx, ty, k };
  }

  // ---------------------------------------------------------------------------
  // Pure SVG Node & Super-Node Cluster Card Builders (NETALERTXN-6 & NETALERTXN-7)
  // ---------------------------------------------------------------------------
  function resolveNodeStatusColor(data) {
    if (data && data.statusColor && STATUS_COLORS[data.status]) {
      return { status: data.status, color: data.statusColor };
    }
    const present = +(data && data.devPresentLastScan) === 1 ? 1 : 0;
    const flapping = +(data && data.devFlapping) === 1 ? 1 : 0;
    const sleeping = +(data && data.devIsSleeping) === 1 ? 1 : 0;
    const archived = +(data && data.devIsArchived) === 1 ? 1 : 0;
    const alertDown = +(data && data.devAlertDown) === 1 ? 1 : 0;

    if (present === 1 && flapping === 0) return { status: 'online', color: STATUS_COLORS.online };
    if (present === 1 && flapping === 1) return { status: 'flapping', color: STATUS_COLORS.flapping };
    if (sleeping === 1) return { status: 'sleeping', color: STATUS_COLORS.sleeping };
    if (archived === 1) return { status: 'archived', color: STATUS_COLORS.archived };
    if (alertDown === 1) return { status: 'down', color: STATUS_COLORS.down };
    return { status: 'offline', color: STATUS_COLORS.offline };
  }

  function resolvePortAndMedium(data) {
    const rawPort = data ? data.devParentPort : '';
    let portLabel = (data && data.portLabel !== undefined) ? String(data.portLabel) : '';
    if (
      portLabel === '' &&
      rawPort !== undefined &&
      rawPort !== null &&
      rawPort !== '' &&
      rawPort !== 0 &&
      rawPort !== '0' &&
      rawPort !== 'None' &&
      rawPort !== 'none' &&
      rawPort !== 'null'
    ) {
      portLabel = String(rawPort);
    }
    if (portLabel === '0' || portLabel === 'None' || portLabel === 'none' || portLabel === 'null') {
      portLabel = '';
    }

    const ssid = (data && data.devSSID && data.devSSID !== 'None' && data.devSSID !== 'null')
      ? String(data.devSSID)
      : '';
    const rawPortStr = (rawPort !== undefined && rawPort !== null) ? String(rawPort).trim() : '';
    const rawPortLower = rawPortStr.toLowerCase();
    const hasNumericRawPort = rawPortStr !== '' &&
      rawPortLower !== 'none' &&
      rawPortLower !== 'null' &&
      rawPortLower !== 'undefined' &&
      !Number.isNaN(Number(rawPortStr)) &&
      Number(rawPortStr) >= 0;
    const numericPort = (portLabel !== '' && !Number.isNaN(Number(portLabel)) && Number(portLabel) > 0) || hasNumericRawPort;

    if (ssid !== '') {
      return {
        portLabel,
        medium: 'wifi',
        mediumIcon: 'fa-wifi',
        symbolHref: '#nax-icon-wifi',
        isEthernet: false
      };
    }
    if (numericPort || (data && data.devIsEthernet === true)) {
      return {
        portLabel,
        medium: 'ethernet',
        mediumIcon: 'fa-ethernet',
        symbolHref: '#nax-icon-ethernet',
        isEthernet: true
      };
    }
    return {
      portLabel,
      medium: 'unknown',
      mediumIcon: 'fa-circle-question',
      symbolHref: '#nax-icon-unknown',
      isEthernet: false
    };
  }

  function buildClusterCardSvg(doc, layoutNode, state) {
    const d = layoutNode.data || layoutNode;
    const clusterId = String(d.clusterId || layoutNode.id || '');
    const parentMac = String(d.devParentMAC || layoutNode.parentId || 'internet').toLowerCase();
    const counts = d.counts || {
      total: Array.isArray(d.members) ? d.members.length : (d.qty || 0),
      online: 0,
      offline: 0,
      down: 0
    };
    const statusInfo = resolveNodeStatusColor(d);
    const isExpanded = Boolean(d.expanded);
    const pageSize = d.pageSize || 25;
    const currentPage = d.currentPage || 0;
    const totalPages = Math.max(1, d.totalPages || Math.ceil((counts.total || 1) / pageSize));
    const startItem = counts.total > 0 ? currentPage * pageSize + 1 : 0;
    const endItem = Math.min(counts.total, (currentPage + 1) * pageSize);

    const isHighlighted = state && state.highlightedMac === clusterId.toLowerCase();

    const g = createSvgEl(doc, 'g', {
      class: `svg-node nax-svg-node nax-cluster-card status-${statusInfo.status}${isHighlighted ? ' is-highlighted highlightedNode' : ''}`,
      transform: `translate(${layoutNode.x}, ${layoutNode.y})`,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      'data-node-id': clusterId,
      'data-cluster-id': clusterId,
      'data-mac': clusterId,
      'data-parentmac': parentMac,
      'data-parentMac': parentMac,
      'data-expanded': isExpanded ? 'true' : 'false',
      'data-total': counts.total,
      'data-online': counts.online || 0,
      'data-offline': counts.offline || 0,
      'data-down': counts.down || 0,
      'data-page': currentPage,
      'data-total-pages': totalPages
    });

    // 1. Stadium pill background (190x28, rx=14)
    g.appendChild(createSvgEl(doc, 'rect', {
      class: 'nax-card-bg nax-cluster-bg',
      x: 0,
      y: 0,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      rx: NODE_RX,
      ry: NODE_RX,
      fill: '#fffbeb',
      stroke: '#f39c12',
      'stroke-width': 1.5,
      'stroke-dasharray': '4,2'
    }));

    // 2. Hidden status metadata bar (kept in DOM for telemetry/tests)
    g.appendChild(createSvgEl(doc, 'rect', {
      class: 'nax-status-bar',
      x: 0,
      y: 0,
      width: 0,
      height: NODE_HEIGHT,
      rx: 4,
      ry: 4,
      opacity: 0,
      fill: statusInfo.color,
      'data-status': statusInfo.status,
      'data-status-color': statusInfo.color
    }));

    // 3. Bucket Title (strictly bound via .textContent)
    const titleText = createSvgEl(doc, 'text', {
      class: 'nax-cluster-title nax-node-title',
      x: 12,
      y: 12,
      fill: '#1e293b',
      'font-size': 10,
      'font-weight': 700,
      'clip-path': 'url(#nax-card-text-clip)',
      'pointer-events': 'none'
    });
    titleText.textContent = d.devName || `${d.label || 'Cluster'} (${counts.total})`;
    g.appendChild(titleText);

    // 4. Online / Offline / Down status badges
    const badgesGroup = createSvgEl(doc, 'g', {
      class: 'nax-cluster-badges',
      transform: 'translate(12, 23)',
      'pointer-events': 'none'
    });

    const onlineBadge = createSvgEl(doc, 'text', {
      class: 'nax-badge-online',
      x: 0,
      y: 0,
      fill: STATUS_COLORS.online,
      'font-size': 8.5,
      'font-weight': 700,
      'data-status': 'online',
      'data-count': counts.online || 0
    });
    onlineBadge.textContent = `●${counts.online || 0}`;
    badgesGroup.appendChild(onlineBadge);

    const offlineBadge = createSvgEl(doc, 'text', {
      class: 'nax-badge-offline',
      x: 24,
      y: 0,
      fill: STATUS_COLORS.offline,
      'font-size': 8.5,
      'font-weight': 700,
      'data-status': 'offline',
      'data-count': counts.offline || 0
    });
    offlineBadge.textContent = `●${counts.offline || 0}`;
    badgesGroup.appendChild(offlineBadge);

    const downBadge = createSvgEl(doc, 'text', {
      class: 'nax-badge-down',
      x: 48,
      y: 0,
      fill: STATUS_COLORS.down,
      'font-size': 8.5,
      'font-weight': 700,
      'data-status': 'down',
      'data-count': counts.down || 0
    });
    downBadge.textContent = `●${counts.down || 0}`;
    badgesGroup.appendChild(downBadge);
    g.appendChild(badgesGroup);

    // 5. Inline Page Controls (◀ 1-25 of 600 ▶)
    const pagerGroup = createSvgEl(doc, 'g', {
      class: 'nax-cluster-pager',
      transform: 'translate(76, 23)'
    });

    const prevBtn = createSvgEl(doc, 'g', {
      class: 'nax-cluster-page-prev',
      'data-action': 'cluster-prev',
      'data-cluster-id': clusterId,
      'data-page': Math.max(0, currentPage - 1)
    });
    const prevText = createSvgEl(doc, 'text', { x: 0, y: 0, 'font-size': 8.5, fill: '#334155' });
    prevText.textContent = '◀';
    prevBtn.appendChild(prevText);
    pagerGroup.appendChild(prevBtn);

    const pageLabel = createSvgEl(doc, 'text', {
      class: 'nax-cluster-page-label',
      x: 9,
      y: 0,
      'font-size': 8,
      fill: '#475569'
    });
    pageLabel.textContent = `◀ ${startItem}-${endItem} of ${counts.total} ▶`;
    pagerGroup.appendChild(pageLabel);

    const nextBtn = createSvgEl(doc, 'g', {
      class: 'nax-cluster-page-next',
      'data-action': 'cluster-next',
      'data-cluster-id': clusterId,
      'data-page': Math.min(totalPages - 1, currentPage + 1),
      transform: 'translate(64, 0)'
    });
    const nextText = createSvgEl(doc, 'text', { x: 0, y: 0, 'font-size': 8.5, fill: '#334155' });
    nextText.textContent = '▶';
    nextBtn.appendChild(nextText);
    pagerGroup.appendChild(nextBtn);
    g.appendChild(pagerGroup);

    // 6. 1-Click Drill-Down Button to focus parent switch/AP in breadcrumb bar
    const drillBtn = createSvgEl(doc, 'g', {
      class: 'nax-cluster-drilldown',
      'data-action': 'cluster-drilldown',
      'data-parent-mac': parentMac,
      'data-cluster-id': clusterId,
      transform: 'translate(152, 6)'
    });
    drillBtn.appendChild(createSvgEl(doc, 'rect', {
      x: 0, y: 0, width: 16, height: 16, rx: 3, ry: 3, fill: '#e0f2fe', stroke: '#00c0ef', 'stroke-width': 1
    }));
    const drillText = createSvgEl(doc, 'text', {
      x: 8, y: 11, 'text-anchor': 'middle', 'font-size': 8.5, 'font-weight': 700, fill: '#0369a1'
    });
    drillText.textContent = '⌖';
    drillBtn.appendChild(drillText);
    g.appendChild(drillBtn);

    // 7. Expand / Collapse toggle button [+/-]
    const toggleBtn = createSvgEl(doc, 'g', {
      class: 'nax-cluster-toggle nax-collapse-btn',
      'data-action': 'cluster-toggle',
      'data-cluster-id': clusterId,
      transform: 'translate(171, 6)'
    });
    toggleBtn.appendChild(createSvgEl(doc, 'rect', {
      x: 0, y: 0, width: 14, height: 16, rx: 3, ry: 3, fill: '#334155', stroke: '#1e293b', 'stroke-width': 1
    }));
    const toggleText = createSvgEl(doc, 'text', {
      x: 7, y: 11.5, 'text-anchor': 'middle', 'font-size': 10, 'font-weight': 700, fill: '#ffffff'
    });
    toggleText.textContent = isExpanded ? '-' : '+';
    toggleBtn.appendChild(toggleText);
    g.appendChild(toggleBtn);

    return g;
  }

  function buildDeviceCardSvg(doc, layoutNode, state) {
    const d = layoutNode.data || layoutNode;
    if (d && d.isCluster) {
      return buildClusterCardSvg(doc, layoutNode, state);
    }

    const engine = getScaleEngine();
    const mac = String(d.devMac || layoutNode.id || '').toLowerCase();
    const parentMac = String(d.devParentMAC || layoutNode.parentId || '').toLowerCase();
    const devName = d.devName !== undefined && d.devName !== null ? String(d.devName) : '';
    const devLastIP = d.devLastIP !== undefined && d.devLastIP !== null ? String(d.devLastIP) : '';
    const hasExplicitNetDyn = d.devIsNetworkNodeDynamic !== undefined && d.devIsNetworkNodeDynamic !== null && d.devIsNetworkNodeDynamic !== '';
    const isNetDynamic = hasExplicitNetDyn
      ? (+d.devIsNetworkNodeDynamic === 1 ? 1 : 0)
      : (NETWORK_DEVICE_TYPES.has(String(d.devType || '').trim().toLowerCase()) ? 1 : 0);

    const statusInfo = resolveNodeStatusColor(d);
    const portInfo = resolvePortAndMedium(d);

    const sanitizedIcon = d.sanitizedIcon ||
      (engine && typeof engine.decodeAndSanitizeIcon === 'function'
        ? engine.decodeAndSanitizeIcon(d.devIcon || '')
        : '');
    const symbolId = registerDeviceIconSymbol(doc, defsEl, symbolRegistry, d.devIcon || '', sanitizedIcon);

    const isHighlighted = Boolean(state && state.highlightedMac && state.highlightedMac.toLowerCase() === mac);
    const isSearchMatch = Boolean(state && state.searchMatchSet && state.searchMatchSet.has(mac));
    const nodeTypeClass = isNetDynamic ? 'node-network-device' : 'node-standard-device';

    const lastSeenStr = typeof globalScope.localizeTimestamp === 'function'
      ? globalScope.localizeTimestamp(d.devLastConnection)
      : (d.devLastConnection || '');
    const firstSeenStr = typeof globalScope.localizeTimestamp === 'function'
      ? globalScope.localizeTimestamp(d.devFirstConnection)
      : (d.devFirstConnection || '');

    const g = createSvgEl(doc, 'g', {
      class: `svg-node nax-svg-node hover-node-info ${nodeTypeClass} status-${statusInfo.status}${isHighlighted ? ' is-highlighted highlightedNode' : ''}${isSearchMatch ? ' is-search-match' : ''}`,
      transform: `translate(${layoutNode.x}, ${layoutNode.y})`,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      rx: NODE_RX,
      'data-node-id': mac,
      'data-mac': mac,
      'data-parentmac': parentMac,
      'data-parentMac': parentMac,
      'data-name': devName,
      'data-ip': devLastIP,
      'data-vendor': d.devVendor || '',
      'data-type': d.devType || '',
      'data-devisnetworknodedynamic': isNetDynamic,
      'data-devIsNetworkNodeDynamic': isNetDynamic,
      'data-lastseen': lastSeenStr || '',
      'data-firstseen': firstSeenStr || '',
      'data-relationship': d.devParentRelType || '',
      'data-port': portInfo.portLabel,
      'data-ssid': d.devSSID || '',
      'data-vlan': d.devVlan || '',
      'data-site': d.devSite || '',
      'data-flapping': +d.devFlapping === 1 ? 1 : 0,
      'data-sleeping': +d.devIsSleeping === 1 ? 1 : 0,
      'data-archived': +d.devIsArchived === 1 ? 1 : 0,
      'data-isnew': +d.devIsNew === 1 ? 1 : 0,
      'data-status': d.devStatus || statusInfo.status,
      'data-present': +d.devPresentLastScan === 1 ? 1 : 0,
      'data-alertdown': +d.devAlertDown === 1 ? 1 : 0,
      'data-hidden-children': d.hiddenChildren ? 'true' : 'false',
      'data-icon': sanitizedIcon
    });

    // 1. Stock Stadium Pill background rect (190x28, rx=14)
    g.appendChild(createSvgEl(doc, 'rect', {
      class: 'nax-card-bg',
      x: 0,
      y: 0,
      width: NODE_WIDTH,
      height: NODE_HEIGHT,
      rx: NODE_RX,
      ry: NODE_RX,
      fill: '#ffffff',
      stroke: isHighlighted ? '#00c0ef' : '#b0b8c4',
      'stroke-width': isHighlighted ? 2 : 1
    }));

    // 2. Hidden status metadata rect (retains data-status/fill for programmatic checks without boxy left bar)
    g.appendChild(createSvgEl(doc, 'rect', {
      class: 'nax-status-bar',
      x: 0,
      y: 0,
      width: 0,
      height: NODE_HEIGHT,
      rx: 4,
      ry: 4,
      opacity: 0,
      fill: statusInfo.color,
      'data-status': statusInfo.status,
      'data-status-color': statusInfo.color
    }));

    // 3. Stock Indicator #2: On-tab input connection type (.netPort + 30% gray .portBckgIcon with portLabel overlaid centered on top)
    const portChip = createSvgEl(doc, 'g', {
      class: `nax-port-chip netPort ${portInfo.mediumIcon}`,
      'data-port': portInfo.portLabel,
      'data-medium': portInfo.medium,
      'data-medium-icon': portInfo.mediumIcon
    });

    const mediumUse = createSvgEl(doc, 'use', {
      class: `nax-medium-icon portBckgIcon ${portInfo.mediumIcon}`,
      x: 9,
      y: 7,
      width: 14,
      height: 14,
      fill: '#808080',
      opacity: 0.35,
      'data-icon': portInfo.mediumIcon
    });
    setUseHref(mediumUse, portInfo.symbolHref);
    portChip.appendChild(mediumUse);

    const portText = createSvgEl(doc, 'text', {
      class: 'nax-port-label',
      x: 16,
      y: 18,
      'text-anchor': 'middle',
      'font-size': 10.5,
      'font-weight': 700,
      fill: '#0f172a'
    });
    portText.textContent = portInfo.portLabel;
    portChip.appendChild(portText);
    g.appendChild(portChip);

    // 4. Stock Indicator #3: Sanitized device icon (.netIcon) tinted with badgeFromDevice status color
    const iconWrap = createSvgEl(doc, 'g', {
      class: `nax-dev-icon-wrap netIcon ${d.statusCssText || ''}`,
      'data-status-color': statusInfo.color
    });
    const devIconUse = createSvgEl(doc, 'use', {
      class: 'nax-dev-icon',
      x: 28,
      y: 6,
      width: 16,
      height: 16,
      fill: statusInfo.color,
      color: statusInfo.color
    });
    setUseHref(devIconUse, `#${symbolId}`);
    iconWrap.appendChild(devIconUse);
    g.appendChild(iconWrap);

    // 5. Stock Indicator #4: Bold single-line device name (.spanNetworkTree.anonymizeDev)
    const childCount = Array.isArray(d.children) && d.children.length > 0
      ? d.children.length
      : (typeof d.qty === 'number' ? d.qty : 0);
    const hasChildren = Boolean(d.hasChildren || childCount > 0 || d.hiddenChildren);
    const clipUrl = (isNetDynamic === 1 || hasChildren)
      ? 'url(#nax-card-text-clip)'
      : 'url(#nax-card-text-clip-leaf)';

    const textGroup = createSvgEl(doc, 'g', {
      class: 'nax-node-text-group',
      'clip-path': clipUrl
    });

    const nameText = createSvgEl(doc, 'text', {
      class: 'nax-node-title spanNetworkTree anonymizeDev',
      x: 49,
      y: 18,
      fill: '#1e293b',
      'font-size': 11.5,
      'font-weight': 700
    });
    nameText.textContent = devName;
    textGroup.appendChild(nameText);

    const ipText = createSvgEl(doc, 'text', {
      class: 'nax-node-meta nax-node-ip',
      x: 49,
      y: 26,
      fill: '#64748b',
      'font-size': 9,
      opacity: 0,
      display: 'none'
    });
    ipText.textContent = devLastIP || mac;
    textGroup.appendChild(ipText);
    g.appendChild(textGroup);

    // 6. Stock Indicator #5a: Optional network hardware icon (.network-hw-icon fa-hard-drive in 30% gray)
    if (isNetDynamic === 1) {
      const hwGroup = createSvgEl(doc, 'g', {
        class: 'nax-hw-badge network-hw-icon fa-hard-drive',
        'data-icon': 'fa-hard-drive'
      });
      const hwUse = createSvgEl(doc, 'use', {
        class: 'fa-hard-drive',
        x: 168,
        y: 8,
        width: 12,
        height: 12,
        fill: '#808080',
        opacity: 0.35
      });
      setUseHref(hwUse, '#nax-icon-hw');
      hwGroup.appendChild(hwUse);
      g.appendChild(hwGroup);
    }

    // 7. Stock Indicator #5b: Right-edge dark square collapse/expand icon (.netCollapse fa-square-plus/minus)
    if (hasChildren) {
      const isCollapsed = Boolean(d.hiddenChildren);
      const collapseGroup = createSvgEl(doc, 'g', {
        class: 'nax-collapse-btn netCollapse pointer',
        'data-action': 'toggle-subtree',
        'data-mytreemac': mac,
        'data-mytreepath': d.path || '',
        'data-collapsed': isCollapsed ? 'true' : 'false',
        'data-child-count': childCount,
        transform: 'translate(184, 8)'
      });
      collapseGroup.appendChild(createSvgEl(doc, 'rect', {
        class: 'nax-collapse-bg',
        x: 0,
        y: 0,
        width: 12,
        height: 12,
        rx: 2,
        ry: 2,
        fill: '#334155',
        stroke: '#1e293b',
        'stroke-width': 0.8
      }));
      const collapseSign = createSvgEl(doc, 'text', {
        class: 'nax-collapse-sign',
        x: 6,
        y: 9.5,
        'text-anchor': 'middle',
        'font-size': 10,
        'font-weight': 700,
        fill: '#ffffff'
      });
      collapseSign.textContent = isCollapsed ? '+' : '-';
      collapseGroup.appendChild(collapseSign);

      const collapseLabel = createSvgEl(doc, 'text', {
        class: 'nax-collapse-label',
        x: 6,
        y: 9.5,
        opacity: 0,
        'font-size': 0
      });
      collapseLabel.textContent = `${isCollapsed ? '+' : '-'}${childCount > 0 ? childCount : ''}`;
      collapseGroup.appendChild(collapseLabel);
      g.appendChild(collapseGroup);
    }

    return g;
  }

  // ---------------------------------------------------------------------------
  // Cubic Bezier Link & Stock Left-Side Network Label Builder (NETALERTXN-6 & NETALERTXN-21)
  // ---------------------------------------------------------------------------
  function computeLinkGeometry(sourceNode, targetNode, layoutMode) {
    if (layoutMode === 'radial') {
      const sx = sourceNode.x + NODE_WIDTH * 0.5;
      const sy = sourceNode.y + NODE_HEIGHT * 0.5;
      const tx = targetNode.x + NODE_WIDTH * 0.5;
      const ty = targetNode.y + NODE_HEIGHT * 0.5;
      const mx = (sx + tx) * 0.5;
      const my = (sy + ty) * 0.5;
      return {
        d: `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`,
        mx,
        my,
        lx: targetNode.x - 8,
        ly: targetNode.y + NODE_HEIGHT * 0.5 + 3.5
      };
    }

    const sx = sourceNode.x + NODE_WIDTH;
    const sy = sourceNode.y + NODE_HEIGHT * 0.5;
    const tx = targetNode.x;
    const ty = targetNode.y + NODE_HEIGHT * 0.5;
    const mx = (sx + tx) * 0.5;
    const my = (sy + ty) * 0.5;
    return {
      d: `M ${sx} ${sy} C ${mx} ${sy}, ${mx} ${ty}, ${tx} ${ty}`,
      mx,
      my,
      lx: tx - 8,
      ly: ty + 3.5
    };
  }

  function resolveLinkAppearance(targetNode) {
    const d = targetNode.data || targetNode;
    const relType = d.devParentRelType || '';
    const relConf = resolveRelConf(relType);
    const color = relConf.color || d.linkColor || '#5B5B66';

    const portInfo = resolvePortAndMedium(d);
    const linkStyle = relType === 'virtual'
      ? 'dotted'
      : (portInfo.isEthernet ? 'solid' : 'dashed');

    let dashArray = '';
    if (linkStyle === 'dashed') {
      dashArray = '6,4';
    } else if (linkStyle === 'dotted') {
      dashArray = '2,3';
    }

    const vlan = (d.devVlan && d.devVlan !== 'None' && d.devVlan !== 'null') ? String(d.devVlan) : '';
    const ssid = (d.devSSID && d.devSSID !== 'None' && d.devSSID !== 'null') ? String(d.devSSID) : '';
    const linkLabel = (d.linkLabel !== undefined && d.linkLabel !== '')
      ? String(d.linkLabel)
      : ((vlan === '' && ssid === '') ? '' : `${vlan}/${ssid}`);

    return { color, linkStyle, dashArray, linkLabel };
  }

  function buildLinkGroupSvg(doc, sourceNode, targetNode, layoutMode) {
    const geom = computeLinkGeometry(sourceNode, targetNode, layoutMode);
    const style = resolveLinkAppearance(targetNode);

    const g = createSvgEl(doc, 'g', {
      class: 'nax-svg-link-group',
      'data-source': sourceNode.id,
      'data-target': targetNode.id
    });

    const pathAttrs = {
      class: 'nax-svg-link',
      d: geom.d,
      stroke: style.color,
      'stroke-width': 2,
      fill: 'none',
      'data-link-style': style.linkStyle,
      'data-source': sourceNode.id,
      'data-target': targetNode.id
    };
    if (style.dashArray) {
      pathAttrs['stroke-dasharray'] = style.dashArray;
    }

    g.appendChild(createSvgEl(doc, 'path', pathAttrs));

    if (style.linkLabel !== '') {
      const labelEl = createSvgEl(doc, 'text', {
        class: 'nax-link-label',
        x: geom.lx,
        y: geom.ly,
        'text-anchor': 'end',
        fill: '#336c87',
        'font-size': 10.5,
        'font-weight': 600
      });
      labelEl.textContent = style.linkLabel;
      g.appendChild(labelEl);
    }

    return g;
  }

  function updateLinkGroupSvg(doc, linkGroupEl, sourceNode, targetNode, layoutMode) {
    const geom = computeLinkGeometry(sourceNode, targetNode, layoutMode);
    const style = resolveLinkAppearance(targetNode);
    const pathEl = linkGroupEl.querySelector ? linkGroupEl.querySelector('.nax-svg-link') : linkGroupEl.firstChild;
    if (pathEl) {
      pathEl.setAttribute('d', geom.d);
      pathEl.setAttribute('stroke', style.color);
      pathEl.setAttribute('data-link-style', style.linkStyle);
      if (style.dashArray) {
        pathEl.setAttribute('stroke-dasharray', style.dashArray);
      } else {
        pathEl.removeAttribute('stroke-dasharray');
      }
    }
    const labelEl = linkGroupEl.querySelector ? linkGroupEl.querySelector('.nax-link-label') : null;
    if (style.linkLabel !== '') {
      if (labelEl) {
        labelEl.setAttribute('x', String(geom.lx));
        labelEl.setAttribute('y', String(geom.ly));
        labelEl.setAttribute('text-anchor', 'end');
        labelEl.textContent = style.linkLabel;
      } else {
        const newLabel = createSvgEl(doc, 'text', {
          class: 'nax-link-label',
          x: geom.lx,
          y: geom.ly,
          'text-anchor': 'end',
          fill: '#336c87',
          'font-size': 10.5,
          'font-weight': 600
        });
        newLabel.textContent = style.linkLabel;
        linkGroupEl.appendChild(newLabel);
      }
    } else if (labelEl && typeof labelEl.remove === 'function') {
      labelEl.remove();
    }
  }

  // ---------------------------------------------------------------------------
  // Quadtree Frustum Culling & Keyed DOM Diffing (NETALERTXN-7: <= 400 Nodes)
  // ---------------------------------------------------------------------------
  function selectCappedVisibleNodes(candidates, allNodes, maxCount, state) {
    let source = candidates && candidates.length > 0 ? candidates : allNodes;
    if (!Array.isArray(source) || source.length === 0) {
      return [];
    }
    if (source.length <= maxCount) {
      return source;
    }

    // Prioritize: (1) root / highlighted / search matches, (2) clusters & network hw, (3) rest up to maxCount
    const priorityHigh = [];
    const priorityMedium = [];
    const priorityNormal = [];
    const highlightedMac = state && state.highlightedMac ? String(state.highlightedMac).toLowerCase() : null;
    const searchSet = (state && state.searchMatchSet instanceof Set) ? state.searchMatchSet : null;

    for (let i = 0; i < source.length; i++) {
      const n = source[i];
      const id = String(n.id || n.devMac || '').toLowerCase();
      const d = n.data || n;
      if (id === 'internet' || (highlightedMac && id === highlightedMac) || (searchSet && searchSet.has(id))) {
        priorityHigh.push(n);
      } else if (n.isCluster || d.isCluster || +d.devIsNetworkNodeDynamic === 1) {
        priorityMedium.push(n);
      } else {
        priorityNormal.push(n);
      }
    }

    const result = [];
    const appendUpTo = (arr) => {
      for (let i = 0; i < arr.length && result.length < maxCount; i++) {
        result.push(arr[i]);
      }
    };
    appendUpTo(priorityHigh);
    appendUpTo(priorityMedium);
    appendUpTo(priorityNormal);
    return result;
  }

  function flushViewportUpdate() {
    if (rafId !== null) {
      if (typeof globalScope.cancelAnimationFrame === 'function') {
        globalScope.cancelAnimationFrame(rafId);
      }
      rafId = null;
    }

    if (!svgRootEl || !nodesLayerEl || !linksLayerEl || !activeState || !activeState.layout) {
      return;
    }

    const doc = resolveDocument(activeContainer);
    const layout = activeState.layout;
    const allNodes = Array.isArray(layout.nodes) ? layout.nodes : [];
    const nodeMap = layout.nodeMap instanceof Map ? layout.nodeMap : new Map();
    const layoutMode = activeState.layoutMode || 'tree';

    applyCameraTransformToDom();

    const { width: vw, height: vh } = getViewportDimensions(activeContainer);
    const k = camera.k > 0 ? camera.k : 1;
    const viewMinX = (-camera.tx) / k - FRUSTUM_MARGIN;
    const viewMinY = (-camera.ty) / k - FRUSTUM_MARGIN;
    const viewMaxX = (vw - camera.tx) / k + FRUSTUM_MARGIN;
    const viewMaxY = (vh - camera.ty) / k + FRUSTUM_MARGIN;

    let candidates = [];
    if (layout.quadtree && typeof layout.quadtree.queryRange === 'function') {
      candidates = layout.quadtree.queryRange(viewMinX, viewMinY, viewMaxX, viewMaxY);
    } else {
      candidates = allNodes;
    }

    const visibleSlice = selectCappedVisibleNodes(candidates, allNodes, MAX_DOM_SVG_NODES, activeState);

    const nextIds = new Set();
    const nextLinkTargetIds = new Set();
    for (let i = 0; i < visibleSlice.length; i++) {
      const vn = visibleSlice[i];
      nextIds.add(vn.id);
      if (vn.parentId && nodeMap.has(vn.parentId)) {
        nextLinkTargetIds.add(vn.id);
      }
      const d = vn.data || vn;
      if (!d.hiddenChildren && Array.isArray(d.children) && d.children.length > 0) {
        const cap = Math.min(d.children.length, 24);
        for (let c = 0; c < cap; c++) {
          const child = d.children[c];
          const childId = child && (child.devMac || child.id);
          if (childId && nodeMap.has(childId)) {
            nextLinkTargetIds.add(childId);
          }
        }
      }
    }

    // 1. Unmount nodes & links that left the frustum
    for (const [id, nodeEl] of mountedNodeMap.entries()) {
      if (!nextIds.has(id)) {
        if (typeof nodeEl.remove === 'function') {
          nodeEl.remove();
        } else if (nodeEl.parentNode) {
          nodeEl.parentNode.removeChild(nodeEl);
        }
        mountedNodeMap.delete(id);
      }
    }

    for (const [id, linkEl] of mountedLinkMap.entries()) {
      if (!nextLinkTargetIds.has(id)) {
        if (typeof linkEl.remove === 'function') {
          linkEl.remove();
        } else if (linkEl.parentNode) {
          linkEl.parentNode.removeChild(linkEl);
        }
        mountedLinkMap.delete(id);
      }
    }

    // 2. Mount or update visible nodes and their incoming/outgoing links (strictly <= MAX_DOM_SVG_NODES = 400)
    const highlightedMac = activeState.highlightedMac
      ? String(activeState.highlightedMac).toLowerCase()
      : null;
    const searchSet = activeState.searchMatchSet instanceof Set ? activeState.searchMatchSet : null;

    for (let i = 0; i < visibleSlice.length; i++) {
      const layoutNode = visibleSlice[i];
      const id = layoutNode.id;
      const macLower = String(id || '').toLowerCase();

      let nodeEl = mountedNodeMap.get(id);
      if (nodeEl) {
        nodeEl.setAttribute('transform', `translate(${layoutNode.x}, ${layoutNode.y})`);
        if (nodeEl.classList) {
          const isHigh = Boolean(highlightedMac && macLower === highlightedMac);
          const isMatch = Boolean(searchSet && searchSet.has(macLower));
          nodeEl.classList.toggle('is-highlighted', isHigh);
          nodeEl.classList.toggle('highlightedNode', isHigh);
          nodeEl.classList.toggle('is-search-match', isMatch);
        }
      } else {
        nodeEl = buildDeviceCardSvg(doc, layoutNode, activeState);
        nodesLayerEl.appendChild(nodeEl);
        mountedNodeMap.set(id, nodeEl);
      }

      // Mount or update incoming link from parentNode -> layoutNode
      const parentId = layoutNode.parentId;
      const parentNode = parentId ? nodeMap.get(parentId) : null;
      if (parentNode) {
        let linkEl = mountedLinkMap.get(id);
        if (linkEl) {
          updateLinkGroupSvg(doc, linkEl, parentNode, layoutNode, layoutMode);
        } else {
          linkEl = buildLinkGroupSvg(doc, parentNode, layoutNode, layoutMode);
          linksLayerEl.appendChild(linkEl);
          mountedLinkMap.set(id, linkEl);
        }
      }

      // Mount or update outgoing links from layoutNode -> offscreen children so visible parents never appear disconnected
      const d = layoutNode.data || layoutNode;
      if (!d.hiddenChildren && Array.isArray(d.children) && d.children.length > 0) {
        const cap = Math.min(d.children.length, 24);
        for (let c = 0; c < cap; c++) {
          const child = d.children[c];
          const childId = child && (child.devMac || child.id);
          if (!childId || nextIds.has(childId)) continue;
          const childLayout = nodeMap.get(childId);
          if (!childLayout) continue;
          let outLinkEl = mountedLinkMap.get(childId);
          if (outLinkEl) {
            updateLinkGroupSvg(doc, outLinkEl, layoutNode, childLayout, layoutMode);
          } else {
            outLinkEl = buildLinkGroupSvg(doc, layoutNode, childLayout, layoutMode);
            linksLayerEl.appendChild(outLinkEl);
            mountedLinkMap.set(childId, outLinkEl);
          }
        }
      }
    }

    svgRootEl.setAttribute('data-mounted-nodes', String(mountedNodeMap.size));
    svgRootEl.setAttribute('data-total-nodes', String(allNodes.length));

    // Synchronize string innerHTML for minimal mock containers that lack appendChild
    if (activeContainer && typeof activeContainer.appendChild !== 'function' && svgRootEl.outerHTML) {
      activeContainer.innerHTML = svgRootEl.outerHTML;
    }
  }

  function scheduleViewportUpdate() {
    if (typeof globalScope.requestAnimationFrame === 'function') {
      if (rafId !== null) return;
      rafId = globalScope.requestAnimationFrame(() => {
        rafId = null;
        flushViewportUpdate();
      });
    } else {
      flushViewportUpdate();
    }
  }

  // ---------------------------------------------------------------------------
  // Interactive Delegated Event Handlers (Pan, Zoom, Clusters, Collapse, Hover/Click)
  // ---------------------------------------------------------------------------
  function handleSvgClick(e) {
    if (!e || !e.target) return;
    const target = e.target;
    const host = activeHost || getMapHost();

    // 1. Check action buttons (cluster toggle, cluster paging, cluster drilldown, subtree collapse)
    const actionEl = typeof target.closest === 'function' ? target.closest('[data-action]') : null;
    if (actionEl) {
      const action = actionEl.getAttribute('data-action');
      if (typeof e.stopPropagation === 'function') e.stopPropagation();

      if (action === 'cluster-toggle') {
        const clusterId = actionEl.getAttribute('data-cluster-id');
        if (clusterId && host && typeof host.toggleCluster === 'function') {
          host.toggleCluster(clusterId);
        }
        return;
      }

      if (action === 'cluster-prev' || action === 'cluster-next') {
        const clusterId = actionEl.getAttribute('data-cluster-id');
        const nextPage = Number(actionEl.getAttribute('data-page') || 0);
        if (clusterId && host && typeof host.setClusterPage === 'function') {
          host.setClusterPage(clusterId, nextPage);
        }
        return;
      }

      if (action === 'cluster-drilldown') {
        const parentMac = actionEl.getAttribute('data-parent-mac');
        if (parentMac && host && typeof host.focusSubtree === 'function') {
          host.focusSubtree(parentMac);
        }
        return;
      }

      if (action === 'toggle-subtree') {
        const mac = (actionEl.getAttribute('data-mytreemac') || '').toLowerCase();
        const pathStr = actionEl.getAttribute('data-mytreepath') || '';
        if (mac) {
          if (typeof globalScope.toggleSubTree === 'function') {
            globalScope.toggleSubTree(mac, pathStr);
          } else if (host && activeState && activeState.filters && activeState.filters.hiddenMacs instanceof Set) {
            if (activeState.filters.hiddenMacs.has(mac)) {
              activeState.filters.hiddenMacs.delete(mac);
            } else {
              activeState.filters.hiddenMacs.add(mac);
            }
            host.applyFilters();
          }
        }
        return;
      }
    }

    // 2. Check if clicked inside a Super-Node Cluster card body
    const clusterCardEl = typeof target.closest === 'function' ? target.closest('.nax-cluster-card') : null;
    if (clusterCardEl) {
      const clusterId = clusterCardEl.getAttribute('data-cluster-id');
      if (clusterId && host && typeof host.toggleCluster === 'function') {
        host.toggleCluster(clusterId);
      }
      return;
    }

    // 3. Check if clicked inside a standard/network device node card
    const nodeEl = typeof target.closest === 'function' ? target.closest('.svg-node') : null;
    if (nodeEl) {
      const mac = nodeEl.getAttribute('data-mac');
      const macLower = (mac || '').toLowerCase();
      // If the clicked device card is currently collapsed, expand its subtree on 1 tap
      if (nodeEl.getAttribute('data-hidden-children') === 'true' && macLower) {
        const collapseBtn = typeof nodeEl.querySelector === 'function'
          ? nodeEl.querySelector('.nax-collapse-btn')
          : null;
        const pathStr = collapseBtn ? (collapseBtn.getAttribute('data-mytreepath') || '') : '';
        if (typeof globalScope.toggleSubTree === 'function') {
          globalScope.toggleSubTree(macLower, pathStr);
        } else if (host && activeState && activeState.filters && activeState.filters.hiddenMacs instanceof Set) {
          activeState.filters.hiddenMacs.delete(macLower);
          host.applyFilters();
        }
      }
      if (mac && host && typeof host.highlightNode === 'function') {
        host.highlightNode(mac);
      }
      if (typeof globalScope.handleNodeClick === 'function') {
        globalScope.handleNodeClick(nodeEl);
      }
    }
  }

  function bindSvgInteractionEvents(svgEl) {
    if (!svgEl || typeof svgEl.addEventListener !== 'function') return;

    let dragMoved = false;

    svgEl.addEventListener('click', function (e) {
      if (dragMoved) {
        dragMoved = false;
        return;
      }
      handleSvgClick(e);
    });

    svgEl.addEventListener('wheel', function (e) {
      if (typeof e.preventDefault === 'function') e.preventDefault();
      const deltaY = typeof e.deltaY === 'number' ? e.deltaY : 0;
      const factor = deltaY < 0 ? 1.18 : 0.85;
      const { width: vw, height: vh } = getViewportDimensions(activeContainer);
      const rect = typeof svgEl.getBoundingClientRect === 'function' ? svgEl.getBoundingClientRect() : null;
      let pivotX;
      let pivotY;
      if (typeof e.clientX === 'number' && typeof e.clientY === 'number' && rect && (rect.width > 0 || rect.left !== 0 || rect.top !== 0 || e.offsetX === undefined || e.offsetX === 0)) {
        pivotX = e.clientX - rect.left;
        pivotY = e.clientY - rect.top;
      } else {
        pivotX = typeof e.offsetX === 'number' ? e.offsetX : vw * 0.5;
        pivotY = typeof e.offsetY === 'number' ? e.offsetY : vh * 0.5;
      }
      setZoom(camera.k * factor, pivotX, pivotY, true);
    });

    svgEl.addEventListener('mousedown', function (e) {
      if (e && e.button !== undefined && e.button !== 0) return;
      isDragging = true;
      dragMoved = false;
      dragStartX = typeof e.clientX === 'number' ? e.clientX : 0;
      dragStartY = typeof e.clientY === 'number' ? e.clientY : 0;
      dragStartTx = camera.tx;
      dragStartTy = camera.ty;
    });

    svgEl.addEventListener('mousemove', function (e) {
      if (!isDragging) return;
      const cx = typeof e.clientX === 'number' ? e.clientX : 0;
      const cy = typeof e.clientY === 'number' ? e.clientY : 0;
      const dx = cx - dragStartX;
      const dy = cy - dragStartY;
      if (Math.hypot(dx, dy) > 3) {
        dragMoved = true;
      }
      camera.tx = dragStartTx + dx;
      camera.ty = dragStartTy + dy;
      scheduleViewportUpdate();
    });

    svgEl.addEventListener('mouseup', function () {
      isDragging = false;
    });

    svgEl.addEventListener('mouseleave', function () {
      isDragging = false;
    });
  }

  // ---------------------------------------------------------------------------
  // Public Renderer Lifecycle & Control Methods
  // ---------------------------------------------------------------------------
  function ensureStageMounted(container) {
    const targetContainer = container || activeContainer ||
      (globalScope && globalScope.document && typeof globalScope.document.getElementById === 'function'
        ? globalScope.document.getElementById('networkTree')
        : null);

    const doc = resolveDocument(targetContainer);

    if (svgRootEl && activeContainer === targetContainer) {
      return svgRootEl;
    }

    activeContainer = targetContainer;
    mountedNodeMap.clear();
    mountedLinkMap.clear();
    symbolRegistry.clear();

    svgRootEl = createSvgEl(doc, 'svg', {
      class: 'nax-svg-canvas',
      xmlns: SVG_NS,
      width: '100%',
      height: '100%',
      role: 'img',
      'aria-label': 'Network Topology SVG Map'
    });

    defsEl = createSvgEl(doc, 'defs', { class: 'nax-svg-defs' });
    buildBuiltinSymbols(doc, defsEl);
    svgRootEl.appendChild(defsEl);

    cameraGroupEl = createSvgEl(doc, 'g', { class: 'nax-svg-camera' });
    linksLayerEl = createSvgEl(doc, 'g', { class: 'nax-svg-links-layer' });
    nodesLayerEl = createSvgEl(doc, 'g', { class: 'nax-svg-nodes-layer' });

    cameraGroupEl.appendChild(linksLayerEl);
    cameraGroupEl.appendChild(nodesLayerEl);
    svgRootEl.appendChild(cameraGroupEl);

    bindSvgInteractionEvents(svgRootEl);

    if (activeContainer) {
      if (typeof activeContainer.replaceChildren === 'function') {
        activeContainer.replaceChildren(svgRootEl);
      } else if (typeof activeContainer.appendChild === 'function') {
        while (activeContainer.firstChild && typeof activeContainer.removeChild === 'function') {
          activeContainer.removeChild(activeContainer.firstChild);
        }
        activeContainer.appendChild(svgRootEl);
      } else if (typeof activeContainer.innerHTML !== 'undefined') {
        activeContainer.innerHTML = svgRootEl.outerHTML || '';
      }
    }

    if (typeof globalScope.initHoverNodeInfo === 'function') {
      globalScope.initHoverNodeInfo();
    }

    return svgRootEl;
  }

  function init(container, state, host) {
    const parsed = resolveRenderArgs(container, state, host);
    activeHost = parsed.host || activeHost || getMapHost();
    activeState = parsed.state || (activeHost ? activeHost.getState() : null);
    ensureStageMounted(parsed.container);
    return svgRootEl;
  }

  function render(...args) {
    const parsed = resolveRenderArgs(...args);
    activeHost = parsed.host || activeHost || getMapHost();
    const resolvedState = parsed.state || (activeHost ? activeHost.getState() : activeState) || {};
    activeState = resolvedState;

    const targetContainer = parsed.container || activeContainer ||
      (globalScope && globalScope.document && typeof globalScope.document.getElementById === 'function'
        ? globalScope.document.getElementById('networkTree')
        : null);

    // Ensure layout exists if state was passed with rawDevices or hierarchy only
    const engine = getScaleEngine();
    if (!resolvedState.layout && engine) {
      const tree = resolvedState.clusteredTree ||
        resolvedState.fullHierarchy ||
        (Array.isArray(resolvedState.rawDevices) ? engine.buildHierarchy(resolvedState.rawDevices) : null);
      if (tree) {
        resolvedState.layout = resolvedState.layoutMode === 'radial'
          ? engine.computeRadialLayout(tree)
          : engine.computeTreeLayout(tree);
      }
    }

    ensureStageMounted(targetContainer);

    // Clear existing keyed DOM nodes when re-rendering a new layout/cluster state
    for (const [, el] of mountedNodeMap.entries()) {
      if (typeof el.remove === 'function') el.remove();
      else if (el.parentNode) el.parentNode.removeChild(el);
    }
    mountedNodeMap.clear();

    for (const [, el] of mountedLinkMap.entries()) {
      if (typeof el.remove === 'function') el.remove();
      else if (el.parentNode) el.parentNode.removeChild(el);
    }
    mountedLinkMap.clear();

    const layout = resolvedState.layout;
    const nodeCount = layout && Array.isArray(layout.nodes) ? layout.nodes.length : 0;
    const firstId = nodeCount > 0 ? layout.nodes[0].id : '';
    const rawCount = Array.isArray(resolvedState.rawDevices) ? resolvedState.rawDevices.length : nodeCount;
    const rootNode = (layout && layout.nodeMap && layout.nodeMap.get('internet')) ||
      (nodeCount > 0 ? layout.nodes[0] : null);
    const currentAnchorY = rootNode ? (rootNode.y || 0) : 0;
    const sig = `${resolvedState.syntheticScale || 0}:${rawCount}:${firstId}:${resolvedState.focusedSubtreeMac || 'internet'}:${resolvedState.layoutMode || 'tree'}:${nodeCount === 1 ? 'single' : 'multi'}`;

    if (
      lastTopologySignature !== sig ||
      lastFocusedSubtreeMac !== (resolvedState.focusedSubtreeMac || 'internet') ||
      lastLayoutMode !== (resolvedState.layoutMode || 'tree')
    ) {
      camera = computeCenteredCameraForLayout(layout, activeContainer);
      lastTopologySignature = sig;
      lastFocusedSubtreeMac = resolvedState.focusedSubtreeMac || 'internet';
      lastLayoutMode = resolvedState.layoutMode || 'tree';
      lastAnchorWorldY = currentAnchorY;
    } else if (lastAnchorWorldY !== null && lastAnchorWorldY !== currentAnchorY) {
      camera.ty += (lastAnchorWorldY - currentAnchorY) * camera.k;
      lastAnchorWorldY = currentAnchorY;
    }

    flushViewportUpdate();
    return svgRootEl;
  }

  /**
   * Render a raw hierarchy or device array directly (used by network-tree.js delegation or unit tests).
   */
  function renderHierarchy(hierarchyOrDevices, container, options = {}) {
    const host = activeHost || getMapHost();
    if (host && typeof host.getState === 'function' && host.getState().initialized && !container) {
      return render(host.getState(), activeContainer, host);
    }

    const engine = getScaleEngine();
    if (!engine) return null;

    let hierarchy = hierarchyOrDevices;
    if (Array.isArray(hierarchyOrDevices)) {
      hierarchy = engine.buildHierarchy(hierarchyOrDevices, options);
    }
    if (!hierarchy) return null;

    const autoCluster = options.autoCluster !== undefined ? Boolean(options.autoCluster) : true;
    const clusteredTree = autoCluster
      ? engine.buildClusteredTree(hierarchy, { clusterThreshold: 24, bucketSize: 25, pageSize: 25 })
      : hierarchy;
    const layout = options.layoutMode === 'radial'
      ? engine.computeRadialLayout(clusteredTree)
      : engine.computeTreeLayout(clusteredTree);

    const syntheticState = {
      layoutMode: options.layoutMode || 'tree',
      focusedSubtreeMac: hierarchy.devMac || 'internet',
      highlightedMac: options.highlightedMac || null,
      searchMatchSet: options.searchMatchSet || new Set(),
      fullHierarchy: hierarchy,
      clusteredTree,
      layout
    };

    return render(syntheticState, container);
  }

  function setZoom(nextScale, pivotX, pivotY, useRaf = false) {
    const rawK = Number(nextScale);
    const clampedK = Number.isFinite(rawK)
      ? Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, rawK))
      : 1.0;

    const { width: vw, height: vh } = getViewportDimensions(activeContainer);
    const px = typeof pivotX === 'number' ? pivotX : vw * 0.5;
    const py = typeof pivotY === 'number' ? pivotY : vh * 0.5;

    const prevK = camera.k > 0 ? camera.k : 1.0;
    const worldX = (px - camera.tx) / prevK;
    const worldY = (py - camera.ty) / prevK;

    camera.k = clampedK;
    camera.tx = px - worldX * clampedK;
    camera.ty = py - worldY * clampedK;

    if (useRaf) {
      applyCameraTransformToDom();
      scheduleViewportUpdate();
    } else {
      flushViewportUpdate();
    }
    return camera;
  }

  function setCamera(tx, ty, k, useRaf = false) {
    if (typeof tx === 'number' && Number.isFinite(tx)) camera.tx = tx;
    if (typeof ty === 'number' && Number.isFinite(ty)) camera.ty = ty;
    if (typeof k === 'number' && Number.isFinite(k) && k > 0) {
      camera.k = Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, k));
    }
    if (useRaf) {
      applyCameraTransformToDom();
      scheduleViewportUpdate();
    } else {
      flushViewportUpdate();
    }
    return camera;
  }

  function panBy(dx, dy, useRaf = false) {
    camera.tx += Number(dx) || 0;
    camera.ty += Number(dy) || 0;
    if (useRaf) {
      applyCameraTransformToDom();
      scheduleViewportUpdate();
    } else {
      flushViewportUpdate();
    }
    return camera;
  }

  function zoomIn() {
    return setZoom(camera.k * 1.25);
  }

  function zoomOut() {
    return setZoom(camera.k * 0.8);
  }

  function fitView() {
    if (activeState && activeState.layout) {
      const { width: vw, height: vh } = getViewportDimensions(activeContainer);
      const b = activeState.layout.bounds;
      if (b && b.width > 0 && b.height > 0 && activeState.layout.nodes.length > 1) {
        const scaleX = (vw - 80) / Math.max(b.width, 1);
        const scaleY = (vh - 80) / Math.max(b.height, 1);
        const k = Math.max(MIN_ZOOM, Math.min(1.25, Math.min(scaleX, scaleY)));
        const tx = Math.round((vw - b.width * k) * 0.5 - b.minX * k);
        const ty = Math.round((vh - b.height * k) * 0.5 - b.minY * k);
        return setCamera(tx, ty, k);
      }
      camera = computeCenteredCameraForLayout(activeState.layout, activeContainer);
      flushViewportUpdate();
    }
    return camera;
  }

  function onFilterChange(...args) {
    return render(...args);
  }

  function onSearch(_query, matches, ...rest) {
    const parsed = resolveRenderArgs(...rest);
    activeState = parsed.state || activeState;
    if (Array.isArray(matches) && matches.length > 0 && activeState && activeState.layout && activeState.layout.nodeMap) {
      const targetNode = activeState.layout.nodeMap.get(String(matches[0]).toLowerCase());
      if (targetNode) {
        const { width: vw, height: vh } = getViewportDimensions(parsed.container || activeContainer);
        camera.tx = Math.round(vw * 0.5 - (targetNode.x + NODE_WIDTH * 0.5) * camera.k);
        camera.ty = Math.round(vh * 0.5 - (targetNode.y + NODE_HEIGHT * 0.5) * camera.k);
      }
    }
    return render(activeState, parsed.container, parsed.host);
  }

  function onFocusSubtree(_mac, _subtree, ...rest) {
    lastTopologySignature = null;
    return render(...rest);
  }

  function onHighlightNode(mac, _layoutNode, state) {
    if (isStateObject(state)) activeState = state;
    const normMac = mac ? String(mac).toLowerCase() : null;
    for (const [id, el] of mountedNodeMap.entries()) {
      const isMatch = Boolean(normMac && String(id).toLowerCase() === normMac);
      if (el.classList) {
        el.classList.toggle('is-highlighted', isMatch);
        el.classList.toggle('highlightedNode', isMatch);
      }
    }
  }

  function setLayoutMode(_mode, ...rest) {
    lastTopologySignature = null;
    return render(...rest);
  }

  function destroy(container) {
    if (rafId !== null && typeof globalScope.cancelAnimationFrame === 'function') {
      globalScope.cancelAnimationFrame(rafId);
    }
    rafId = null;
    mountedNodeMap.clear();
    mountedLinkMap.clear();
    symbolRegistry.clear();
    const target = isDomContainer(container) ? container : activeContainer;
    if (target) {
      if (typeof target.replaceChildren === 'function') {
        target.replaceChildren();
      } else if (typeof target.innerHTML !== 'undefined') {
        target.innerHTML = '';
      }
    }
    svgRootEl = null;
    defsEl = null;
    cameraGroupEl = null;
    linksLayerEl = null;
    nodesLayerEl = null;
    activeContainer = null;
    lastTopologySignature = null;
    lastAnchorWorldY = null;
  }

  const NaxSvgRenderer = {
    id: 'svg',
    SVG_NS,
    NODE_WIDTH,
    NODE_HEIGHT,
    NODE_RX,
    MAX_DOM_SVG_NODES,
    ZOOM_MACRO_THRESHOLD,
    ZOOM_DETAIL_THRESHOLD,
    STATUS_COLORS,
    init,
    render,
    renderHierarchy,
    destroy,
    setZoom,
    zoomAt: setZoom,
    setCamera,
    panBy,
    zoomIn,
    zoomOut,
    fitView,
    flushViewportUpdate,
    scheduleViewportUpdate,
    onFilterChange,
    onSearch,
    onFocusSubtree,
    onHighlightNode,
    setLayoutMode,
    getZoomTierClass,
    createTestDocument,
    getCamera() {
      return {
        ...camera,
        minScale: MIN_ZOOM,
        maxScale: MAX_ZOOM
      };
    },
    getSvgElement() {
      return svgRootEl;
    },
    getMountedNodeCount() {
      return mountedNodeMap.size;
    },
    getMountedNodeMap() {
      return mountedNodeMap;
    },
    getMountedLinkMap() {
      return mountedLinkMap;
    },
    registerWithHost(hostInstance) {
      const h = hostInstance || getMapHost();
      if (h && typeof h.registerRenderer === 'function') {
        h.registerRenderer('svg', NaxSvgRenderer);
        return true;
      }
      return false;
    }
  };

  // Auto-register with NaxMapHost and preserve registration across NaxMapHost.reset()
  const hostNow = getMapHost();
  if (hostNow && typeof hostNow.registerRenderer === 'function') {
    hostNow.registerRenderer('svg', NaxSvgRenderer);
    if (typeof hostNow.reset === 'function' && !hostNow.reset._svgWrapped) {
      const origReset = hostNow.reset;
      const wrappedReset = function (...args) {
        const res = origReset.apply(this, args);
        hostNow.registerRenderer('svg', NaxSvgRenderer);
        return res;
      };
      wrappedReset._svgWrapped = true;
      hostNow.reset = wrappedReset;
    }
  }

  return NaxSvgRenderer;
});

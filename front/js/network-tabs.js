// network-tabs.js
// Tab management and lazy-loaded tab content rendering functions

const _naxTabsGlobal = (typeof window !== 'undefined') ? window : globalThis;

/**
 * Set of lowercase MAC addresses whose bottom Connected Devices DataTable
 * has already been fetched via loadConnectedDevices(mac).
 * Prevents 200+ concurrent /dbquery/read requests on initial page load.
 * @type {Set<string>}
 */
var loadedNetworkTabs = new Set();
if (_naxTabsGlobal) {
  _naxTabsGlobal.loadedNetworkTabs = loadedNetworkTabs;
}

function getBottomNavTabsSelector() {
  if (typeof $ !== 'function') return null;
  const $scoped = $('.networkTable .nav-tabs');
  if ($scoped && $scoped.length > 0) {
    return $scoped;
  }
  return $('.nav-tabs');
}

function getBottomTabContentSelector() {
  if (typeof $ !== 'function') return null;
  const $scoped = $('.networkTable .tab-content');
  if ($scoped && $scoped.length > 0) {
    return $scoped;
  }
  return $('.tab-content');
}

/**
 * Lazily load connected devices for a single bottom network node tab at most once.
 *
 * @param {string} mac
 * @returns {boolean} True if loadConnectedDevices was invoked, false if already loaded
 */
function ensureNetworkTabLoaded(mac) {
  if (!mac || typeof mac !== 'string') {
    return false;
  }
  const normMac = mac.trim().toLowerCase();
  if (!normMac || loadedNetworkTabs.has(normMac)) {
    return false;
  }
  loadedNetworkTabs.add(normMac);

  const loader = (typeof loadConnectedDevices === 'function')
    ? loadConnectedDevices
    : (_naxTabsGlobal && typeof _naxTabsGlobal.loadConnectedDevices === 'function'
      ? _naxTabsGlobal.loadConnectedDevices
      : null);

  if (loader) {
    loader(normMac);
  }
  return true;
}

/**
 * Resolve which node in `nodes` should be active initially based on `?mac=` URL query,
 * cached `activeNetworkTab`, or fallback to the first node (`nodes[0]`).
 *
 * @param {Array<Object>} nodes
 * @returns {{ activeIndex: number, activeMac: string }}
 */
function resolveActiveNetworkTab(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  if (list.length === 0) {
    return { activeIndex: -1, activeMac: '' };
  }

  let targetTabId = '';
  const queryMac = (typeof getQueryString === 'function') ? getQueryString('mac') : '';
  if (queryMac) {
    targetTabId = `${String(queryMac).replace(/:/g, '_').toLowerCase()}_id`;
  } else if (typeof getCache === 'function') {
    const cachedTab = getCache('activeNetworkTab');
    const emptyCheck = (typeof emptyArr !== 'undefined' && Array.isArray(emptyArr))
      ? emptyArr
      : ['', null, undefined, 'null', 'undefined'];
    if (cachedTab && !emptyCheck.includes(cachedTab)) {
      targetTabId = String(cachedTab).toLowerCase();
    }
  }

  if (targetTabId) {
    for (let i = 0; i < list.length; i++) {
      const nodeMac = String(list[i]?.devMac || '').toLowerCase();
      const candidateId = `${nodeMac.replace(/:/g, '_')}_id`;
      if (candidateId === targetTabId) {
        return { activeIndex: i, activeMac: nodeMac };
      }
    }
  }

  const firstMac = String(list[0]?.devMac || '').toLowerCase();
  return { activeIndex: 0, activeMac: firstMac };
}

/**
 * Render network tabs from nodes
 * @param {Array} nodes - Array of network node objects
 */
function renderNetworkTabs(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  const { activeIndex } = resolveActiveNetworkTab(list);
  let html = '';

  list.forEach((node, i) => {
    const iconClass = node.devPresentLastScan == 1 ? "text-green" :
                      (node.devIsSleeping == 1 ? "text-aqua" :
                      (node.devAlertDown == 1 ? "text-red" : "text-gray50"));

    const portLabel = node.node_ports_count ? ` (${node.node_ports_count})` : '';
    const rawIcon = typeof safeAtob === 'function' ? safeAtob(node.devIcon) : '';
    const icon = typeof sanitizeSvgIcon === 'function' ? sanitizeSvgIcon(rawIcon) : rawIcon;
    const id = String(node.devMac || '').replace(/:/g, '_').toLowerCase();
    const escapedTitle = typeof encodeSpecialChars === 'function'
      ? encodeSpecialChars(node.devName)
      : String(node.devName || '');
    const isActive = (activeIndex >= 0 ? i === activeIndex : i === 0);

    html += `
      <li class="networkNodeTabHeaders ${isActive ? 'active' : ''}">
        <a href="#${id}" data-mytabmac="${node.devMac}" id="${id}_id" data-toggle="tab" title="${escapedTitle}">
          <div class="icon ${iconClass}">${icon}</div>
          <span class="node-name">${escapedTitle}</span>${portLabel}
        </a>
      </li>`;
  });

  const $navTabs = getBottomNavTabsSelector();
  if ($navTabs) {
    $navTabs.html(html);
  }

  // Populate tab panes and load ONLY the active tab's connected devices
  renderNetworkTabContent(list);

  // Initialize selected tab and bind lazy-load events
  initTab();

  // Initialize selected node highlighting
  initSelectedNodeHighlighting();

  // Register events on tab change
  if (typeof $ === 'function') {
    $('a[data-toggle="tab"]').on('shown.bs.tab click', function (e) {
      const tabEl = e && e.currentTarget ? e.currentTarget : (e && e.target ? e.target : this);
      const mac = $(tabEl).attr('data-mytabmac') || $(tabEl).data('mytabmac');
      if (mac) {
        ensureNetworkTabLoaded(String(mac));
      }
      initSelectedNodeHighlighting();
    });
  }
}

/**
 * Render content for each network tab with lazy-loading for inactive tabs.
 * Only the single active tab invokes loadConnectedDevices(node.devMac) on startup.
 *
 * @param {Array} nodes - Array of network node objects
 */
function renderNetworkTabContent(nodes) {
  const list = Array.isArray(nodes) ? nodes : [];
  loadedNetworkTabs.clear();

  const $tabContent = getBottomTabContentSelector();
  if ($tabContent && typeof $tabContent.empty === 'function') {
    $tabContent.empty();
  }

  if (list.length === 0) {
    return;
  }

  const { activeIndex, activeMac } = resolveActiveNetworkTab(list);
  const strFn = typeof getString === 'function' ? getString : (k) => k;
  const encFn = typeof encodeSpecialChars === 'function' ? encodeSpecialChars : (s) => String(s ?? '');
  const badgeFn = typeof badgeFromDevice === 'function'
    ? badgeFromDevice
    : () => ({ url: '#', cssClass: 'bg-green', iconHtml: '', label: 'Online' });
  const devDataFn = typeof getDevDataByMac === 'function' ? getDevDataByMac : () => '';

  list.forEach((node, i) => {
    const nodeMac = String(node.devMac || '').toLowerCase();
    const id = nodeMac.replace(/:/g, '_');

    const badge = badgeFn(node);
    const badgeHtml = `<a href="${badge.url}" class="badge ${badge.cssClass}">${badge.iconHtml} ${badge.label}</a>`;
    const parentMac = String(node.devParentMAC || '');
    const isRootNode = parentMac === '';
    const isActive = (activeIndex >= 0 ? i === activeIndex : i === 0);

    const paneHtml = `
              <div class="tab-pane box box-aqua box-body ${isActive ? 'active' : ''}" id="${id}">
                <h5><i class="fa fa-server"></i> ${strFn('Network_Node')}</h5>

                <div class="mb-3 row">
                  <label class="col-sm-3 col-form-label fw-bold">${strFn('DevDetail_Tab_Details')}</label>
                  <div class="col-sm-9">
                    <a href="./deviceDetails.php?mac=${nodeMac}" target="_blank" class="anonymize">${encFn(node.devName)}</a>
                  </div>
                </div>

                <div class="mb-3 row">
                  <label class="col-sm-3 col-form-label fw-bold">MAC</label>
                  <div class="col-sm-9 anonymize">${nodeMac}</div>
                </div>

                <div class="mb-3 row">
                  <label class="col-sm-3 col-form-label fw-bold">${strFn('Device_TableHead_Type')}</label>
                  <div class="col-sm-9">${encFn(node.devType || '')}</div>
                </div>

                <div class="mb-3 row">
                  <label class="col-sm-3 col-form-label fw-bold">${strFn('Device_TableHead_Status')}</label>
                  <div class="col-sm-9">${badgeHtml}</div>
                </div>

                <div class="mb-3 row">
                  <label class="col-sm-3 col-form-label fw-bold">${strFn('Network_Parent')}</label>
                  <div class="col-sm-9">
                    ${isRootNode ? '' : `<a class="anonymize" href="#">`}
                      <span my-data-mac="${parentMac}" data-mac="${parentMac}" data-devIsNetworkNodeDynamic="1" onclick="handleNodeClick(this)">
                        ${isRootNode ? strFn('Network_Root') : encFn(devDataFn(parentMac, "devName"))}
                      </span>
                    ${isRootNode ? '' : `</a>`}
                  </div>
                </div>
                <hr/>
                <div class="box box-aqua box-body" id="connected">
                  <h5>
                    <i class="fa fa-sitemap fa-rotate-270"></i>
                    ${strFn('Network_Connected')}
                  </h5>

                  <div id="leafs_${id}" class="table-responsive" data-lazy-mac="${nodeMac}"></div>
                </div>
              </div>
            `;

    if ($tabContent && typeof $tabContent.append === 'function') {
      $tabContent.append(paneHtml);
    }
  });

  // Eagerly load connected devices ONLY for the single active tab
  if (activeMac) {
    ensureNetworkTabLoaded(activeMac);
  }
}

/**
 * Initialize the active tab based on cache or query parameter
 */
function initTab() {
  const key = "activeNetworkTab";
  let selectedTab = "internet_id";

  const target = (typeof getQueryString === 'function') ? getQueryString('mac') : '';

  if (target !== "") {
    selectedTab = `${target.replaceAll(":", "_").toLowerCase()}_id`;
    if (typeof setCache === 'function') {
      setCache(key, selectedTab);
    }
  }

  const emptyCheck = (typeof emptyArr !== 'undefined' && Array.isArray(emptyArr))
    ? emptyArr
    : ['', null, undefined, 'null', 'undefined'];

  if (typeof getCache === 'function' && !emptyCheck.includes(getCache(key))) {
    selectedTab = getCache(key);
  }

  if (typeof $ === 'function') {
    const $tabLink = $(`.nav-tabs a[id="${selectedTab}"], .nav-tabs a[id="${String(selectedTab).toLowerCase()}"]`).first();
    if ($tabLink && $tabLink.length && typeof $tabLink.tab === 'function') {
      $tabLink.tab('show');
      const mac = $tabLink.attr('data-mytabmac') || $tabLink.data('mytabmac');
      if (mac) {
        ensureNetworkTabLoaded(String(mac));
      }
    }

    $('a[data-toggle="tab"]').on('shown.bs.tab', function (e) {
      const targetEl = e && e.target ? e.target : this;
      const newId = $(targetEl).attr('id');
      if (newId && typeof setCache === 'function') {
        setCache(key, newId);
      }
      const mac = $(targetEl).attr('data-mytabmac') || $(targetEl).data('mytabmac');
      if (mac) {
        ensureNetworkTabLoaded(String(mac));
      }
    });
  }
}

/**
 * Highlight the currently selected node in the tree
 */
function initSelectedNodeHighlighting() {
  if (typeof $ !== 'function') return;

  const currentNodeMac = $(".networkNodeTabHeaders.active a").data("mytabmac");

  if (typeof _naxTabsGlobal.NaxMapHost !== 'undefined' && _naxTabsGlobal.NaxMapHost && currentNodeMac) {
    _naxTabsGlobal.NaxMapHost.highlightNode(String(currentNodeMac));
  }

  const selNode = $("#networkTree .highlightedNode")[0];
  if (selNode) {
    $(selNode).attr('class', ($(selNode).attr('class') || '').replace('highlightedNode', '').trim());
  }

  const newSelNode = $(`#networkTree div[data-mac='${currentNodeMac}']`)[0];
  if (newSelNode) {
    $(newSelNode).attr('class', `${$(newSelNode).attr('class') || ''} highlightedNode`);
  }
}

/**
 * Update a device's network assignment
 * @param {string} leafMac - MAC address of device to update
 * @param {string} action - 'assign' or 'unassign'
 */
function updateLeaf(leafMac, action) {
  const nodeMac = $(".networkNodeTabHeaders.active a").data("mytabmac") || "";

  if (action === "assign") {
    if (!nodeMac) {
      showMessage(getString("Network_Cant_Assign_No_Node_Selected"));
    } else if (leafMac.toLowerCase().includes("internet")) {
      showMessage(getString("Network_Cant_Assign"));
    } else {
      saveData("updateNetworkLeaf", leafMac, nodeMac);
      loadedNetworkTabs.delete(String(nodeMac).toLowerCase());
      ensureNetworkTabLoaded(String(nodeMac));
    }
  } else if (action === "unassign") {
    saveData("updateNetworkLeaf", leafMac, "");
    if (nodeMac) {
      loadedNetworkTabs.delete(String(nodeMac).toLowerCase());
      ensureNetworkTabLoaded(String(nodeMac));
    }
  } else {
    console.warn("Unknown action:", action);
  }
}

/**
 * Dynamically show/hide tab names based on available space
 * Hides tab names when tabs overflow, shows them again when space is available
 */
function checkTabsOverflow() {
  const $ul = getBottomNavTabsSelector();
  if (!$ul || !$ul.length) return;
  const $lis = $ul.find('li');

  let totalWidth = 0;
  $lis.each(function () {
    totalWidth += $(this).outerWidth(true);
  });

  const ulWidth = $ul.width();
  const isOverflowing = totalWidth > ulWidth;

  if (isOverflowing) {
    if (!$ul.hasClass('hide-node-names')) {
      $ul.addClass('hide-node-names');
    }
  } else if ($ul.hasClass('hide-node-names')) {
    $ul.removeClass('hide-node-names');
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => {
        let newTotal = 0;
        $lis.each(function () {
          newTotal += $(this).outerWidth(true);
        });
        if (newTotal > $ul.width()) {
          $ul.addClass('hide-node-names');
        }
      });
    }
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    loadedNetworkTabs,
    ensureNetworkTabLoaded,
    resolveActiveNetworkTab,
    renderNetworkTabs,
    renderNetworkTabContent,
    initTab,
    initSelectedNodeHighlighting,
    updateLeaf,
    checkTabsOverflow
  };
}

// network-events.js
// Event handlers, reactive in-memory filter bindings, and tree node click interactions

const _naxEventsGlobal = (typeof window !== 'undefined') ? window : globalThis;

/**
 * Handle network node click - select correct tab and scroll to appropriate content
 * @param {HTMLElement} el - The clicked element
 */
function handleNodeClick(el) {
  if (typeof $ !== 'function' || !el) return;

  const isNetworkDevice = $(el).data("devisnetworknodedynamic") == 1 ||
    $(el).attr("data-devIsNetworkNodeDynamic") == "1" ||
    $(el).attr("data-devisnetworknodedynamic") == "1";
  const thisDevMac = String($(el).data("mac") || $(el).attr("data-mac") || "").toLowerCase();
  const parentMac = String($(el).data("parentmac") || $(el).attr("data-parentMac") || $(el).attr("data-parentmac") || "").toLowerCase();
  const targetTabMAC = isNetworkDevice ? thisDevMac : parentMac;

  if (typeof _naxEventsGlobal.NaxMapHost !== 'undefined' && _naxEventsGlobal.NaxMapHost && thisDevMac) {
    _naxEventsGlobal.NaxMapHost.highlightNode(thisDevMac);
  }

  if (typeof ensureNetworkTabLoaded === 'function' && targetTabMAC) {
    ensureNetworkTabLoaded(targetTabMAC);
  }

  const targetTab = $(`a[data-mytabmac="${targetTabMAC}"]`);

  if (targetTab.length) {
    targetTab.click();
  }

  if (isNetworkDevice) {
    if (targetTab.length && typeof targetTab.offset === 'function' && targetTab.offset()) {
      $('html, body').animate({
        scrollTop: targetTab.offset().top - 50
      }, 500);
    }
  } else if (targetTabMAC) {
    $("tr.selected").removeClass("selected");
    $(`tr[data-mac="${thisDevMac}"]`).addClass("selected");

    const tableId = "table_leafs_" + targetTabMAC.replace(/:/g, '_');
    const $tableEl = $(`#${tableId}`);
    if (!$tableEl.length || !$.fn || typeof $.fn.DataTable !== 'function' || !$.fn.DataTable.isDataTable($tableEl)) {
      return;
    }

    const $table = $tableEl.DataTable();
    const rowIndex = $table
      .rows()
      .eq(0)
      .filter(function (idx) {
        const node = $table.row(idx).node();
        return node && node.getAttribute("data-mac") === thisDevMac;
      });

    if (rowIndex.length > 0) {
      $table.page(Math.floor(rowIndex[0] / $table.page.len())).draw(false);

      setTimeout(() => {
        if (typeof $ !== 'function') return;
        const rowNode = $table.row(rowIndex[0]).node();
        if (rowNode) {
          $(rowNode).addClass("selected");
          if (typeof $(rowNode).offset === 'function' && $(rowNode).offset()) {
            $('html, body').animate({
              scrollTop: $(rowNode).offset().top - 50
            }, 500);
          }
        }
      }, 0);
    }
  }
}

/**
 * Enable or disable #showArchived based on #showOffline state.
 */
function updateArchivedToggle() {
  if (typeof $ !== 'function') return;
  const isOfflineChecked = $('input[name="showOffline"], #showOffline').first().is(':checked');
  const archivedToggle = $('input[name="showArchived"], #showArchived');

  if (!isOfflineChecked) {
    archivedToggle.prop('checked', false);
    archivedToggle.prop('disabled', true);
    if (typeof setCache === 'function' && typeof CACHE_KEYS !== 'undefined') {
      setCache(CACHE_KEYS.SHOW_ARCHIVED, false);
    }
  } else {
    archivedToggle.prop('disabled', false);
  }
}

/**
 * Bind reactive in-memory filter handlers to #showOffline and #showArchived
 * without triggering a full page refresh.
 */
function bindNetworkFilterEvents() {
  if (typeof $ !== 'function') return;

  const cachedOffline = typeof getCache === 'function' && typeof CACHE_KEYS !== 'undefined'
    ? getCache(CACHE_KEYS.SHOW_OFFLINE)
    : null;
  if (cachedOffline !== null && cachedOffline !== '') {
    $('input[name="showOffline"], #showOffline').prop('checked', cachedOffline === 'true');
  }

  const cachedArchived = typeof getCache === 'function' && typeof CACHE_KEYS !== 'undefined'
    ? getCache(CACHE_KEYS.SHOW_ARCHIVED)
    : null;
  if (cachedArchived !== null && cachedArchived !== '') {
    $('input[name="showArchived"], #showArchived').prop('checked', cachedArchived === 'true');
  }

  updateArchivedToggle();

  $('input[name="showOffline"], input[name="showArchived"], #showOffline, #showArchived')
    .off('change.naxFilters')
    .on('change.naxFilters', function () {
      const name = $(this).attr('name') || $(this).attr('id');
      const value = $(this).is(':checked');

      if (typeof setCache === 'function' && name) {
        setCache(name, value);
      }

      if (name === 'showOffline') {
        updateArchivedToggle();
      }

      const showOfflineNow = Boolean($('input[name="showOffline"], #showOffline').first().is(':checked'));
      const showArchivedNow = showOfflineNow && Boolean($('input[name="showArchived"], #showArchived').first().is(':checked'));

      _naxEventsGlobal.showOffline = showOfflineNow;
      _naxEventsGlobal.showArchived = showArchivedNow;

      // Re-filter in-memory via NaxMapHost without reloading the page
      if (typeof _naxEventsGlobal.NaxMapHost !== 'undefined' &&
          _naxEventsGlobal.NaxMapHost &&
          typeof _naxEventsGlobal.NaxMapHost.applyFilters === 'function') {
        _naxEventsGlobal.NaxMapHost.applyFilters({
          showOffline: showOfflineNow,
          showArchived: showArchivedNow
        });
      }
    });
}

/**
 * Handle window resize events to recheck tab overflow
 */
let resizeTimeout;
if (typeof $ === 'function' && typeof window !== 'undefined') {
  $(window).on('resize', function () {
    clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      if (typeof checkTabsOverflow === 'function') {
        checkTabsOverflow();
      }
    }, 100);
  });

  $(document).ready(function () {
    bindNetworkFilterEvents();

    if (typeof initHoverNodeInfo === 'function') {
      initHoverNodeInfo();
    }
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    handleNodeClick,
    updateArchivedToggle,
    bindNetworkFilterEvents
  };
}

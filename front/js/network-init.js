// network-init.js
// Main initialization and data loading logic for network topology

const _naxInitGlobal = (typeof window !== 'undefined') ? window : globalThis;

// Global variables needed by other modules
var networkDeviceTypes = "";
var showArchived = false;
var showOffline = true;

const DEFAULT_NETWORK_DEVICE_TYPES = "'AP','Gateway','Firewall','Hypervisor','Powerline','Switch','WLAN','PLC','Router','USB LAN Adapter','USB WIFI Adapter','internet'";

/**
 * Initialize network topology on page load
 * Coordinates NaxMapHost, synthetic scale overrides, and live device loading
 */
function initNetworkTopology(isRetry) {
  const rawDeviceTypes = (typeof getSetting === 'function') ? getSetting("NETWORK_DEVICE_TYPES") : "";
  const cleanedDeviceTypes = String(rawDeviceTypes || "").replace("[", "").replace("]", "").trim();
  networkDeviceTypes = cleanedDeviceTypes !== "" ? cleanedDeviceTypes : DEFAULT_NETWORK_DEVICE_TYPES;

  const cachedArchived = (typeof getCache === 'function' && typeof CACHE_KEYS !== 'undefined')
    ? getCache(CACHE_KEYS.SHOW_ARCHIVED)
    : "";
  const cachedOffline = (typeof getCache === 'function' && typeof CACHE_KEYS !== 'undefined')
    ? getCache(CACHE_KEYS.SHOW_OFFLINE)
    : "";

  showOffline = (cachedOffline === "" || cachedOffline === null) ? true : (cachedOffline === "true");
  showArchived = showOffline && (cachedArchived === "true");

  // Initialize NaxMapHost shell (resolves ?renderer=... & ?synthetic=... URL params)
  if (typeof _naxInitGlobal.NaxMapHost !== 'undefined' && _naxInitGlobal.NaxMapHost) {
    _naxInitGlobal.NaxMapHost.init();
    if (_naxInitGlobal.NaxMapHost.getState().syntheticScale > 0) {
      if (typeof hideSpinner === 'function') {
        hideSpinner();
      }
    }
  }

  // Always get all devices
  const rawSql = `
    SELECT *,
      LOWER(devMac) AS devMac,
      LOWER(devParentMAC) AS devParentMAC,
      CASE
        WHEN devPresentLastScan = 1 THEN 'On-line'
        WHEN devIsSleeping = 1 THEN 'Sleeping'
        WHEN devAlertDown != 0 AND devPresentLastScan = 0 THEN 'Down'
        ELSE 'Off-line'
      END AS devStatus,
      CASE
        WHEN devType IN (${networkDeviceTypes}) THEN 1
        ELSE 0
      END AS devIsNetworkNodeDynamic
    FROM DevicesView a
  `;

  if (typeof getAuthContext !== 'function') {
    return;
  }

  const { token: apiToken, apiBase, authHeader } = getAuthContext();

  // Verify token is available before making API call
  if (!apiToken || apiToken.trim() === '') {
    console.error("API_TOKEN not available. Settings may not be loaded yet. Retrying in 500ms...");
    setTimeout(() => {
      initNetworkTopology();
    }, 500);
    return;
  }

  const url = `${apiBase}/dbquery/read`;

  const processLoadedDevices = function (allDevices) {
    if (!allDevices || allDevices.length === 0) {
      if (!_naxInitGlobal.NaxMapHost || _naxInitGlobal.NaxMapHost.getState().syntheticScale === 0) {
        showModalOK(getString('Gen_Warning'), getString('Network_NoDevices'));
      }
      return;
    }

    // Count totals for UI
    let archivedCount = 0;
    let offlineCount = 0;

    allDevices.forEach((device) => {
      if (parseInt(device.devIsArchived, 10) === 1) archivedCount++;
      if (parseInt(device.devPresentLastScan, 10) === 0 && parseInt(device.devIsArchived, 10) === 0) offlineCount++;
    });

    if (archivedCount > 0) {
      $('#showArchivedNumber').text(`(${archivedCount})`);
    }

    if (offlineCount > 0) {
      $('#showOfflineNumber').text(`(${offlineCount})`);
    }

    // Apply UI filter based on toggles (always keep root)
    const filteredDevices = allDevices.filter((device) => {
      const isRoot = (device.devMac || '').toLowerCase() === 'internet';

      if (isRoot) return true;
      if (!showArchived && parseInt(device.devIsArchived, 10) === 1) return false;
      if (!showOffline && parseInt(device.devPresentLastScan, 10) === 0) return false;
      return true;
    });

    // Sort filtered devices
    const orderTopologyBy = typeof createArray === 'function'
      ? createArray(getSetting("UI_TOPOLOGY_ORDER"))
      : ['Name'];
    const devicesSorted = filteredDevices.sort((a, b) => {
      const parsePort = (port) => {
        const parsed = parseInt(port, 10);
        return isNaN(parsed) ? Infinity : parsed;
      };

      switch (orderTopologyBy[0]) {
        case "Name": {
          const nameA = (a.devName ?? "").toString();
          const nameB = (b.devName ?? "").toString();
          const nameCompare = nameA.localeCompare(nameB);
          return nameCompare !== 0
            ? nameCompare
            : parsePort(a.devParentPort) - parsePort(b.devParentPort);
        }

        case "Port":
          return parsePort(a.devParentPort) - parsePort(b.devParentPort);

        default:
          return (a.rowid || 0) - (b.rowid || 0);
      }
    });

    setCache(CACHE_KEYS.DEVICES_TOPOLOGY, JSON.stringify(devicesSorted));
    deviceListGlobal = devicesSorted;

    // Provide full unfiltered device list to NaxMapHost so reactive filter toggles work in-memory
    if (typeof _naxInitGlobal.NaxMapHost !== 'undefined' && _naxInitGlobal.NaxMapHost) {
      _naxInitGlobal.NaxMapHost.setDevices(allDevices, true);
      if (_naxInitGlobal.NaxMapHost.getState().syntheticScale === 0) {
        if (typeof loadNetworkNodes === 'function') {
          loadNetworkNodes();
        }
        if (typeof attachTreeEvents === 'function') {
          attachTreeEvents();
        }
        if (typeof hideSpinner === 'function') {
          hideSpinner();
        }
      }
    } else {
      initTree(getHierarchy());
      loadNetworkNodes();
      attachTreeEvents();
    }
  };

  $.ajax({
    url,
    method: "POST",
    headers: { ...authHeader, "Content-Type": "application/json" },
    data: JSON.stringify({ rawSql: btoa(unescape(encodeURIComponent(rawSql))) }),
    contentType: "application/json",
    success: function (data) {
      processLoadedDevices(data.results || []);
    },
    error: function (xhr, status, error) {
      console.error("Error loading topology data:", status, error);
      if ((xhr.status === 401 || xhr.status === 403) && !isRetry && typeof cacheApiConfig === 'function') {
        cacheApiConfig().then(function () {
          initNetworkTopology(true);
        });
        return;
      }
      if (typeof $ !== 'undefined' && typeof $.get === 'function') {
        const netTypesSet = new Set(
          networkDeviceTypes.split(',').map((s) => s.replace(/['"]/g, '').trim().toLowerCase()).filter(Boolean)
        );
        $.get('php/server/query_json.php', { file: 'table_devices.json', nocache: Date.now() })
          .done(function (res) {
            const rows = (res && Array.isArray(res.data)) ? res.data : [];
            if (rows.length > 0) {
              const normalized = rows.map(function (d) {
                const devTypeLower = String(d.devType || '').toLowerCase();
                return Object.assign({}, d, {
                  devMac: String(d.devMac || '').toLowerCase(),
                  devParentMAC: String(d.devParentMAC || '').toLowerCase(),
                  devIsNetworkNodeDynamic: netTypesSet.has(devTypeLower) ? 1 : 0
                });
              });
              processLoadedDevices(normalized);
              return;
            }
            if (xhr.status === 401 && typeof showMessage === 'function') {
              showMessage("Authorization Failed: API_TOKEN setting may be invalid or not loaded. Please refresh the page.");
            }
          });
        return;
      }
      if (xhr.status === 401) {
        console.error("Authorization failed! API_TOKEN may be invalid. Check that API_TOKEN setting is correct and not empty.");
        showMessage("Authorization Failed: API_TOKEN setting may be invalid or not loaded. Please refresh the page.");
      }
    }
  });
}

// Initialize on page load
if (typeof $ === 'function' && typeof document !== 'undefined') {
  $(document).ready(function () {
    if (typeof showSpinner === 'function') {
      showSpinner();
    }
    initNetworkTopology();
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    initNetworkTopology
  };
}

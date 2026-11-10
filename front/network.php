<?php
  require 'php/templates/header.php';
?>

<!-- Page ------------------------------------------------------------------ -->
<div class="content-wrapper">
  <span class="helpIcon">
    <a target="_blank" href="https://docs.netalertx.com/NETWORK_TREE">
      <i class="fa fa-circle-question"></i>
    </a>
  </span>

  <!-- Unified Network Map Toolbar (4-Plugin Host Shell) -->
  <div class="nax-netmap-toolbar" id="naxNetmapToolbar" role="toolbar" aria-label="Network Map Controls">
    <div class="nax-netmap-toolbar-row nax-netmap-toolbar-primary">
      <!-- 4-Plugin Renderer Tab Switcher -->
      <ul id="networkRendererTabs" class="nax-renderer-tabs" role="tablist">
        <li role="presentation" class="nax-renderer-tab-item active" data-renderer="svg">
          <button type="button" class="nax-renderer-tab-btn active" id="naxTabRenderer_svg" data-renderer="svg" role="tab" aria-selected="true" title="Fixed-Pitch Viewport-Culled SVG Tree">
            <i class="fa-solid fa-diagram-project"></i>
            <span>Revised SVG</span>
          </button>
        </li>
        <li role="presentation" class="nax-renderer-tab-item" data-renderer="mermaid">
          <button type="button" class="nax-renderer-tab-btn" id="naxTabRenderer_mermaid" data-renderer="mermaid" role="tab" aria-selected="false" title="Auto-Clustered Mermaid Flowchart">
            <i class="fa-solid fa-code-branch"></i>
            <span>Mermaid</span>
          </button>
        </li>
        <li role="presentation" class="nax-renderer-tab-item" data-renderer="html">
          <button type="button" class="nax-renderer-tab-btn" id="naxTabRenderer_html" data-renderer="html" role="tab" aria-selected="false" title="Quadtree-Virtualized HTML Node Cards">
            <i class="fa-solid fa-table-cells-large"></i>
            <span>HTML Nodes</span>
          </button>
        </li>
        <li role="presentation" class="nax-renderer-tab-item" data-renderer="canvas">
          <button type="button" class="nax-renderer-tab-btn" id="naxTabRenderer_canvas" data-renderer="canvas" role="tab" aria-selected="false" title="Hardware-Accelerated 2D Canvas &amp; Minimap">
            <i class="fa-solid fa-compass-drafting"></i>
            <span>Canvas 2D</span>
          </button>
        </li>
      </ul>

      <!-- Search Input -->
      <div class="nax-search-group">
        <i class="fa-solid fa-magnifying-glass nax-search-icon"></i>
        <input
          type="search"
          id="naxMapSearchInput"
          class="form-control input-sm nax-map-search-input"
          placeholder="Search name, IP, MAC, VLAN, SSID..."
          autocomplete="off"
          aria-label="Search network topology"
        />
        <span id="naxMapSearchCount" class="nax-search-count" aria-live="polite"></span>
      </div>

      <!-- Synthetic Scale Selector -->
      <div class="nax-scale-selector-group">
        <label for="naxSyntheticScaleSelect" class="nax-toolbar-label">
          <i class="fa-solid fa-gauge-high"></i>
          <span>Scale:</span>
        </label>
        <select id="naxSyntheticScaleSelect" class="form-control input-sm nax-scale-select" title="Topology Data Source / Synthetic Scale">
          <option value="0">Live</option>
          <option value="1">1 Node</option>
          <option value="100">100 Nodes</option>
          <option value="1000">1,000 Nodes</option>
          <option value="30000">30,000 Nodes</option>
        </select>
      </div>

      <!-- Auto-Cluster & Offline/Archived Toggles -->
      <div class="nax-toolbar-toggles">
        <label class="nax-toggle-item" title="Group high-density switch/AP leaf ports into expandable Super-Node clusters">
          <input type="checkbox" id="toggleAutoCluster" name="toggleAutoCluster" checked />
          <span>Auto-Cluster</span>
        </label>

        <div id="toggleFilters" class="nax-inline-filters">
          <div class="checkbox icheck nax-filter-check">
            <label>
              <input type="checkbox" id="showOffline" name="showOffline" checked />
              <div class="nax-filter-label-text">
                <?= lang('Network_ShowOffline');?>
                <span id="showOfflineNumber"></span>
              </div>
            </label>
          </div>
          <div class="checkbox icheck nax-filter-check">
            <label>
              <input type="checkbox" id="showArchived" name="showArchived" />
              <div class="nax-filter-label-text">
                <?= lang('Network_ShowArchived');?>
                <span id="showArchivedNumber"></span>
              </div>
            </label>
          </div>
        </div>
      </div>

      <!-- Layout / Zoom / Fit / Copy Mermaid Action Buttons -->
      <div class="nax-toolbar-actions btn-group" role="group" aria-label="Viewport Controls">
        <button type="button" id="naxBtnLayoutMode" class="btn btn-default btn-sm" data-layout-mode="tree" title="Toggle Tree / Radial Layout">
          <i class="fa-solid fa-sitemap"></i>
          <span class="nax-btn-text">Tree</span>
        </button>
        <button type="button" id="naxBtnZoomIn" class="btn btn-default btn-sm" title="Zoom In">
          <i class="fa-solid fa-magnifying-glass-plus"></i>
        </button>
        <button type="button" id="naxBtnZoomOut" class="btn btn-default btn-sm" title="Zoom Out">
          <i class="fa-solid fa-magnifying-glass-minus"></i>
        </button>
        <button type="button" id="naxBtnFitView" class="btn btn-default btn-sm" title="Fit Topology to Viewport">
          <i class="fa-solid fa-expand"></i>
          <span class="nax-btn-text">Fit</span>
        </button>
        <button type="button" id="naxBtnCopyMermaid" class="btn btn-default btn-sm" title="Copy Mermaid Flowchart Definition">
          <i class="fa-regular fa-copy"></i>
          <span class="nax-btn-text">Copy Mermaid</span>
        </button>
      </div>
    </div>

    <!-- Breadcrumb Bar & Telemetry Summary -->
    <div class="nax-netmap-toolbar-row nax-netmap-toolbar-secondary">
      <nav id="naxMapBreadcrumb" class="nax-map-breadcrumb" aria-label="Topology Subtree Breadcrumb">
        <span class="nax-breadcrumb-label"><i class="fa-solid fa-location-dot"></i> Focus:</span>
        <button type="button" class="nax-breadcrumb-item active" data-mac="internet">Internet</button>
      </nav>
      <div id="naxMapStatsBadge" class="nax-map-stats-badge" aria-live="polite"></div>
    </div>
  </div>

  <div id="networkTree" class="drag nax-map-viewport" data-active-renderer="svg">
    <!-- Tree topology Placeholder -->
  </div>

  <!-- Main content ---------------------------------------------------------- -->
  <section class="content networkTable">
    <!-- /.content -->
    <div class="nav-tabs-custom">
      <ul class="nav nav-tabs">
        <!-- Placeholder -->
      </ul>
    </div>
    <div class="tab-content">
      <!-- Placeholder -->
    </div>
  </section>
  <section id="unassigned-devices-wrapper">
    <!-- Placeholder -->
  </section>
  <!-- /.content -->
</div>
<!-- /.content-wrapper -->
<!-- ----------------------------------------------------------------------- -->

<?php
  require 'php/templates/footer.php';
?>

<script src="lib/treeviz/treeviz.iife.js"></script>

<!-- Network Topology Scale Engine, Host Shell & Renderer Plugins -->
<script src="js/network-scale-engine.js?v=<?= @filemtime(__DIR__ . '/js/network-scale-engine.js') ?: time() ?>"></script>
<script src="js/network-map-host.js?v=<?= @filemtime(__DIR__ . '/js/network-map-host.js') ?: time() ?>"></script>
<script src="js/network-map-svg.js?v=<?= @filemtime(__DIR__ . '/js/network-map-svg.js') ?: time() ?>"></script>
<script src="js/network-map-mermaid.js?v=<?= @filemtime(__DIR__ . '/js/network-map-mermaid.js') ?: time() ?>"></script>
<script src="js/network-map-html.js?v=<?= @filemtime(__DIR__ . '/js/network-map-html.js') ?: time() ?>"></script>
<script src="js/network-map-canvas.js?v=<?= @filemtime(__DIR__ . '/js/network-map-canvas.js') ?: time() ?>"></script>

<!-- Network Topology JavaScript Modules -->
<script defer src="js/network-api.js?v=<?= @filemtime(__DIR__ . '/js/network-api.js') ?: time() ?>"></script>
<script defer src="js/network-tree.js?v=<?= @filemtime(__DIR__ . '/js/network-tree.js') ?: time() ?>"></script>
<script defer src="js/network-tabs.js?v=<?= @filemtime(__DIR__ . '/js/network-tabs.js') ?: time() ?>"></script>
<script defer src="js/network-events.js?v=<?= @filemtime(__DIR__ . '/js/network-events.js') ?: time() ?>"></script>
<script defer src="js/network-init.js?v=<?= @filemtime(__DIR__ . '/js/network-init.js') ?: time() ?>"></script>

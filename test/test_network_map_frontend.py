"""
NETALERTXN-16 & NETALERTXN-14 — Network Map 4-Plugin Frontend & Scale Verification Suite.

Executes:
1. JavaScript syntax verification (`node --check`) across all `front/js/network-*.js` modules
   and `test/e2e/network_map_plugins_scale.spec.js`.
2. PHP syntax and contract verification on `front/network.php` (4 renderer tab buttons,
   search input, synthetic scale selector, breadcrumb bar, and script includes).
3. UI settings configuration contract (`server/plugins/ui_settings/config.json` -> `TOPOLOGY_RENDERER`).
4. Full Node.js unit test suite (`node --test --test-concurrency=1 test/unit/*.test.js`) covering:
   - `network-scale-engine.js` (NETALERTXN-3)
   - `network-map-host.js` (NETALERTXN-4)
   - `network-map-svg.js` (NETALERTXN-6 & NETALERTXN-7)
   - `network-map-mermaid.js` (NETALERTXN-9 & NETALERTXN-10)
   - `network-map-html.js` (NETALERTXN-12 & NETALERTXN-13)
   - `network-map-canvas.js` (NETALERTXN-15 & NETALERTXN-16)
"""

from __future__ import annotations

import json
import shutil
import subprocess
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parent.parent

REQUIRED_NETWORK_JS_FILES = [
    "front/js/network-scale-engine.js",
    "front/js/network-map-host.js",
    "front/js/network-map-svg.js",
    "front/js/network-map-mermaid.js",
    "front/js/network-map-html.js",
    "front/js/network-map-canvas.js",
    "front/js/network-init.js",
    "front/js/network-tree.js",
    "front/js/network-tabs.js",
    "front/js/network-events.js",
]

REQUIRED_UNIT_TEST_FILES = [
    "test/unit/network_scale_engine.test.js",
    "test/unit/network_map_host.test.js",
    "test/unit/network_map_svg.test.js",
    "test/unit/network_map_svg_scale.test.js",
    "test/unit/network_map_mermaid.test.js",
    "test/unit/network_map_mermaid_scale.test.js",
    "test/unit/network_map_html.test.js",
    "test/unit/network_map_html_scale.test.js",
    "test/unit/network_map_canvas.test.js",
]


def test_network_js_modules_exist_and_pass_node_syntax_check() -> None:
    """Verify all Network Map JS modules and E2E spec pass `node --check`."""
    targets = REQUIRED_NETWORK_JS_FILES + ["test/e2e/network_map_plugins_scale.spec.js"]
    for rel_path in targets:
        abs_path = REPO_ROOT / rel_path
        assert abs_path.is_file(), f"Missing required JS file: {rel_path}"
        proc = subprocess.run(
            ["node", "--check", str(abs_path)],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"node --check failed for {rel_path}: {proc.stderr}"


def test_network_php_toolbar_and_script_contracts() -> None:
    """Verify `front/network.php` contains the 4 plugin tabs, toolbar controls, and script tags."""
    network_php = REPO_ROOT / "front/network.php"
    assert network_php.is_file()
    content = network_php.read_text(encoding="utf-8")

    # Verify PHP syntax when php CLI is present
    php_bin = shutil.which("php")
    if php_bin:
        proc = subprocess.run(
            [php_bin, "-l", str(network_php)],
            cwd=str(REPO_ROOT),
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"php -l front/network.php failed: {proc.stderr}"

    # Verify 4 renderer tab attributes
    for renderer_id in ("svg", "mermaid", "html", "canvas"):
        assert f'data-renderer="{renderer_id}"' in content, (
            f"Missing data-renderer=\"{renderer_id}\" tab in front/network.php"
        )

    # Verify host toolbar controls & script includes
    required_snippets = [
        'id="networkRendererTabs"',
        'id="naxMapSearchInput"',
        'id="naxSyntheticScaleSelect"',
        'id="naxMapBreadcrumb"',
        'id="naxBtnLayoutMode"',
        'js/network-scale-engine.js',
        'js/network-map-host.js',
        'js/network-map-svg.js',
        'js/network-map-mermaid.js',
        'js/network-map-html.js',
        'js/network-map-canvas.js',
    ]
    for snippet in required_snippets:
        assert snippet in content, f"Missing '{snippet}' in front/network.php"


def test_ui_settings_topology_renderer_contract() -> None:
    """Verify `server/plugins/ui_settings/config.json` defines `TOPOLOGY_RENDERER` for all 4 plugins."""
    config_path = REPO_ROOT / "server/plugins/ui_settings/config.json"
    assert config_path.is_file()
    data = json.loads(config_path.read_text(encoding="utf-8"))

    settings = data.get("settings", [])
    topo_setting = next(
        (s for s in settings if s.get("function") == "TOPOLOGY_RENDERER"),
        None,
    )
    assert topo_setting is not None, "Missing TOPOLOGY_RENDERER in ui_settings/config.json"
    options = topo_setting.get("options", [])
    for plugin_id in ("svg", "mermaid", "html", "canvas"):
        assert plugin_id in options, f"Missing '{plugin_id}' in TOPOLOGY_RENDERER options"


def test_node_unit_test_suite_passes_for_all_four_plugins() -> None:
    """Execute the complete Node.js unit test suite across all 4 Network Map plugins."""
    test_paths = [str(REPO_ROOT / rel) for rel in REQUIRED_UNIT_TEST_FILES]
    for path_str in test_paths:
        assert Path(path_str).is_file(), f"Missing unit test file: {path_str}"

    proc = subprocess.run(
        ["node", "--test", "--test-concurrency=1", *test_paths],
        cwd=str(REPO_ROOT),
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, (
        f"Node.js unit test suite failed (exit {proc.returncode}):\n"
        f"{proc.stdout}\n{proc.stderr}"
    )
    assert "fail 0" in proc.stdout

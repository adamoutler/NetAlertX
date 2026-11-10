# Forensic Audit Context Note - NETALERTXN-2

## Scope & Visual Proof Applicability
- **Ticket:** `NETALERTXN-2` ([Backend & Synthetic Scale Fixtures] Deterministic 1-to-30,000 Node Synthetic Topology Generator & High-Scale Topology API)
- **UI / Screenshot Status:** `N/A - Non-UI Ticket` (Pure backend Python synthetic generator, model method upgrade, Flask REST API endpoint, and pytest unit test suite).

## Requirement-to-Evidence Mapping

1. **Deterministic 1-to-30,000 Node Synthetic Topology Generator (`REQ-SYNTH-FIXTURES`, `REQ-SCALE-30K`):**
   - **File:** `server/utils/synthetic_topology.py`
   - `validate_synthetic_count()` (lines 147-159) and `clamp_synthetic_count()` (lines 136-144): Strictly validates integer `count` in `[1, 30000]` (rejecting booleans, non-integers, `< 1`, and `> 30000` with `ValueError("synthetic_count must be between 1 and 30000")`).
   - `generate_synthetic_devices(count, seed=42, include_hostile=False)` (lines 169-413):
     - `count == 1` (lines 213-223): Returns only the root `Internet` node (`devMac="internet"`, `devParentMAC=""`, `devType="Internet"`, `devPresentLastScan=1`, `devIsNetworkNodeDynamic=1`).
     - `count > 1` (lines 225-413): Generates a multi-tier connected acyclic hierarchy (`Internet` -> Core Routers/Firewalls -> Switches with numeric `devParentPort` `1..48` -> WiFi APs with `devSSID` in `["Garage wifi", "guest net wifi", "living room wifi", "office wifi"]` and `devVlan` in `["1", "10", "20", "100"]` -> wired/wireless Leaf endpoints) exercising all 7 statuses (`online`, `flapping`, `sleeping`, `archived`, `down`, `offline`, `new`), all 4 `devParentRelType` values (`child`, `nic`, `virtual`, `logical`), and base64 `devIcon` strings from `UI_ICONS`.
     - `include_hostile=True` (lines 108-133, 369-375): Deterministically injects adversarial XSS test payloads in `devName`, `devSSID`, `devParentPort`, `devVendor`, and base64 `devIcon` (`<svg onload=alert(1)>`).
     - `generate_synthetic_topology(count, seed=42, include_hostile=False)` (lines 416-445): Returns `{"success": True, "nodes": devices, "links": links, "devices": devices}`.
   - **Performance Benchmark (`docs/qa/NETALERTXN-2/contract-sample.json`):** `count = 30000` executes in `63.22 ms` (target `< 500.0 ms`).

2. **Upgraded `DeviceInstance.getNetworkTopology()` and `GET /devices/network/topology`:**
   - **File:** `server/models/device_instance.py` (line 24 import, lines 207-322 `getNetworkTopology`)
     - Supports `synthetic_count`, `seed`, and `include_hostile` parameters without touching `app.db`.
     - Live DB mode queries `DevicesView` (with `Devices` fallback) and populates all 18 required topology fields (`devMac`, `devName`, `devParentMAC`, `devParentPort`, `devParentRelType`, `devSSID`, `devVlan`, `devType`, `devVendor`, `devLastIP`, `devIcon`, `devPresentLastScan`, `devAlertDown`, `devFlapping`, `devIsSleeping`, `devIsArchived`, `devIsNew`, `devIsNetworkNodeDynamic`) while preserving backward-compatible `nodes` and `links` keys alongside `devices`.
   - **File:** `server/api_server/api_server_start.py` (lines 1010-1084 `api_devices_network_topology`)
     - Accepts optional `synthetic_count`, `seed` (default `42`), and `include_hostile` (default `False`) query parameters.
     - Returns HTTP `400` (`{"success": False, "error": "..."}`) on negative, zero, `> 30000`, or non-integer `synthetic_count`, invalid `seed`, or invalid `include_hostile`.

3. **Unit & API Scale Tests (`test/api_endpoints/test_network_topology_scale.py`):**
   - Lines 65-96: `test_generate_synthetic_devices_counts_and_determinism` for `count` in `(1, 100, 1000, 30000)`.
   - Lines 99-125: `test_generate_synthetic_devices_tiers_ports_ssids_vlans_statuses_and_icons`.
   - Lines 128-159: `test_generate_synthetic_30000_speed_and_acyclic_connected_tree` (`< 500 ms` + zero parent cycles).
   - Lines 162-186: Negative/boundary validation tests for invalid counts, seeds, and `clamp_synthetic_count`.
   - Lines 189-206: `test_generate_synthetic_devices_hostile_xss_payloads`.
   - Lines 218-304: `test_api_network_topology_synthetic_and_live_db` and `test_api_network_topology_rejects_invalid_params_with_400`.

## Forensic Verification Bundle Contents
- `docs/qa/NETALERTXN-2/git-diff.patch`
- `docs/qa/NETALERTXN-2/changed-files-manifest.txt`
- `docs/qa/NETALERTXN-2/unit-test-results.txt` (44 passed in 1.13s across `test_network_topology_scale.py` and `test_devices_endpoints.py`)
- `docs/qa/NETALERTXN-2/build-check.txt` (`ruff check` -> `All checks passed!`)
- `docs/qa/NETALERTXN-2/contract-sample.json`
- `docs/qa/NETALERTXN-2/message-to-reality-checker.md`

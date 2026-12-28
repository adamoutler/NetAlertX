# Backend & API Specialist Review: NAX-2

**Ticket:** NAX-2 - 7-Tool Intent-Driven MCP Surface Adapter (`mcp_adapter.py`)
**Reviewer:** Backend Architect (Clean-Room Specialist Audit)
**Verdict: APPROVED**

## Scope Audited
- `server/api_server/mcp_adapter.py` (965 lines)
- `test/api_endpoints/test_mcp_adapter.py` (642 lines, 13 test suites)
- `docs/qa/NAX-2/unit-test-results.txt` (13 passed, 0 failed, 0 warnings, 95.39% coverage)
- `docs/qa/NAX-2/build-check.txt` (`py_compile` and `flake8 --max-line-length=180` exit 0)
- `docs/qa/NAX-2/message-to-reality-checker.md`
- Cross-referenced real NetAlertX modules: `models/device_instance.py`, `models/event_instance.py`, `models/plugin_object_instance.py`, `models/user_events_queue_instance.py`, `db/db_helper.py`, `db/authoritative_handler.py`, `api_server/api_server_start.py`, `api_server/nettools_endpoint.py`, `api_server/sessions_endpoint.py`, `api_server/logs_endpoint.py`, `api_server/openapi/registry.py`, `api_server/openapi/spec_generator.py`, `app_state.py`, `helper.py`, `messaging/in_app.py`, `initialise.py`, `config_paths.py`, `utils/datetime_utils.py`, and `back/app.conf`.

## Multi-Pass Audit Revision History
- **Revision 1 (`CHANGES_REQUESTED` -> Fixed in Revision 2):** Identified 8 real-model/runtime issues: ISO-8601 UTC `pause_until` state contract in `network_probe`, `db_helper.json_obj` and 6-item list unwrapping in `network_overview`, `devChildrenDynamic` `devGUID`/`devIcon` stripping in `full` LOD and compact `recent_events` projection for `< 1500 B` in `devices`, `*Source = "USER"` tracking + self-parenting cycle guard + `< 120 B` WoL ack in `manage_device`, `ipaddress` validation on device-resolved IPs in `network_probe`, `hours` cutoffs + `log_not_found` handling in `investigate_events`, AST span replacement + trailing-comment newline protection + `__metadata` exclusion + `NETALERTX_CONFIG`/`NETALERTX_API` parity + `initialise.read_config_file()` testing in `manage_settings`, and host-path scrubbing at the exception boundary.
- **Revision 2 (`CHANGES_REQUESTED` -> Fixed in Revision 3):** Identified 4 surgical schema/runtime items: SQLite `Events.eveIp` column casing, `get_sessions()` `{"success": True, "sessions": [...]}` dict slicing to `[:limit]`, `timeNowUTC(as_string=False)` compliance + multi-segment `_PATH_RE` refinement + 10+ field `manage_device` `< 120 B` ack summarization, and 1-indexed proof packet citations.
- **Revision 4 (`reality-checker` R1 Hardening -> Fixed):** Added lowercase MAC key normalization/lookup against `DeviceInstance.getAllByMacs()`, HTTP `>= 400` and `{"success": False}` error propagation (`isError=True`) across all endpoint/DB calls, `_CLEANABLE_LOGS` `stderr.log` rejection at `stage="request"`, and `try / except SyntaxError` -> `corrupt_config` protection on pre-existing `app.conf`.
- **Revision 5 (`reality-checker` R2 Hardening -> Fixed):** Added direct `MCP_DISABLED_TOOLS` union enforcement across `openapi.registry`, `app.conf`, and `os.environ`, and refactored `_handle_manage_device` to atomic single-call `repo.setDeviceData(mac, merged)` read-merge-patch preserving omitted fields and unchanged plugin `*Source` attribution.
- **Revision 6 (`reality-checker` R3 Hardening -> `APPROVED`):** Verified both R3 surgical findings resolved and covered by automated regression tests:
  1. `_is_readonly_setting(meta)` (`mcp_adapter.py:331-349`) selects the active value-carrying UI element (`elementHasInputValue == 1`, falling back to `elements[-1]` per `server/helper.py:344-355`) and evaluates `has_ro and not has_ed`, permitting editable `<select>` list settings such as real `SCAN_SUBNETS` (`initialise.py:313`, tested verbatim at `test_mcp_adapter.py:69-73, 421-430`) while blocking genuinely readonly settings (`RO_NESTED` at `test_mcp_adapter.py:87-91, 415`; edge cases at `test_mcp_adapter.py:201-206`).
  2. `_live_setting(key, default="")` (`mcp_adapter.py:182-186`) passes `use_cache=False` to `get_setting_value` for `MCP_DISABLED_TOOLS` (`line 192`), `NETALERTX_LOG` (`line 270`), and `LOADED_PLUGINS` (`lines 449, 699`), preventing stale `SETTINGS_SECONDARYCACHE` freezes across runtime `conf.mySettings` reloads (`test_mcp_adapter.py:184-199`).

## Contract Verification Matrix

1. **Strict 7-Tool Allowlist, `< 6000 B` Wire Budget, and Discovery Suffix - PASS**
   - `server/api_server/mcp_adapter.py:101-171` defines strictly 7 tools (`network_overview`, `devices`, `manage_device`, `network_probe`, `investigate_events`, `manage_settings`, `purge_records`) with `additionalProperties: False` (`line 95`).
   - Compact JSON wire size is `3,976 B` (`< 6,000 B`), verified at `test/api_endpoints/test_mcp_adapter.py:154-159`.
   - `list_tools(base_url)` (`lines 411-421`) appends `Docs: netalertx://llms.txt | REST OpenAPI: {base_url.rstrip('/')}/openapi.json` to `network_overview` and omits disabled tools via `_is_disabled()`.

2. **`ToolNotFoundError`, Live `MCP_DISABLED_TOOLS` Enforcement, and Exception Scrubbing - PASS**
   - `call_tool()` (`lines 423-436`) raises `ToolNotFoundError` (`lines 54-55, 424-425`) on all unbound routes (`dbquery_*`, `get_setting`, `login`, `check_auth`, `graphql_query`, `sync_data_*`, `import_devices`, `delete_devices`, `delete_all_events`).
   - `_live_setting()`, `_configured_disabled_tools()`, `_is_disabled()`, and `_any_disabled()` (`lines 182-212`) enforce live `MCP_DISABLED_TOOLS` (`use_cache=False`) from `conf.mySettings`, environment variables, and `openapi.registry` across all 7 intent names (`lines 415, 429`) and mapped legacy `operation_id`s (`lines 537, 554, 556, 639, 652-659, 726-731, 900-910`; verified unmocked at `test_mcp_adapter.py:161-199`).
   - Uncaught exceptions are scrubbed via `redact_secrets()` and `_PATH_RE` (`lines 76, 433-436`), leaking zero stack traces, secrets, or host paths (`test_mcp_adapter.py:208-223`).

3. **`network_overview` Real-Model Aggregation - PASS**
   - `server/api_server/mcp_adapter.py:395-405, 438-453` unwraps `DeviceInstance.getNamedTotals()` (`db_helper.json_obj`) and 6-item `EventInstance.getEventsTotals("7 days")` lists, summarizes top-5 down/new devices, and returns health, `app_state.json`, `execution_queue.log` tail, live `LOADED_PLUGINS`, and cleaned distinct groups/locations/types (`test_mcp_adapter.py:225-245`).

4. **`devices` Correlated Single-Target Inspect & Fail-Closed Filtered List - PASS**
   - `server/api_server/mcp_adapter.py:81, 295-313, 455-534` defaults single-target `lod="standard"` (`line 461`), strips `devGUID`, base64 `devIcon`, `devCustomProps`, `devChildrenDynamic`, `devChildrenNicsDynamic`, `id`, `title`, `favorite`, and `*Source` across all LODs (`lines 81, 296`), hydrates case-normalized parent MACs (`lines 481-483`), correlates `getOpenPorts(mac)`, compact `children` (`[:15]` + `children_total`), and 5 compact `recent_events` (`eveIp` at `line 493`), staying `< 1,500 B` on a 10-child switch with a 4KB base64 SVG icon and 5 full 7-column events (`test_mcp_adapter.py:247-266, 575-586`).
   - List mode clamps `limit` `1..100` (`line 464`), handles `query="help"` (`lines 510-514`), and fails closed (`count: 0` + `valid_choices`) on unknown `group`, `location`, or `parent` (`lines 519-531`).

5. **`manage_device` Atomic Read-Merge-Patch, Field Locking, WoL, & `< 120 B` Ack - PASS**
   - `server/api_server/mcp_adapter.py:237-240, 536-646` enforces `allow_latest=False` (`line 563`), blocks `devIcon`/`devCustomProps` (`lines 539-541`), validates `unlock_fields`/`lock_fields` against `FIELD_SOURCE_MAP` (`lines 542-553`), unlocks requested fields prior to merging (`lines 576-580`), preserves omitted columns and `LOCKED` columns (`skipped_locked`) (`lines 582, 606-609`), skips unchanged values so plugin `*Source` attribution is preserved (`lines 610-617`), rejects self-parenting cycles (`lines 599-600`), cleans text via `clean_text()` (`line 604`), writes atomically via a single `repo.setDeviceData(mac, merged)` call (`lines 624-626`), surfaces DB/WoL failures as `isError=True` (`lines 578, 625, 629, 641-644`), and bounds the YAML ack `< 120 B` (`lines 632-637`; verified at `test_mcp_adapter.py:281-345, 624-634`).

6. **`network_probe` 9 Actions, Strict IP/Plugin Validation, & Error Propagation - PASS**
   - `server/api_server/mcp_adapter.py:648-720` supports all 9 actions, validates both direct and `resolve_device(..., allow_latest=False)` IPs via `ipaddress.ip_address()` blocking unspecified/invalid/CLI-flag strings (`lines 665-685`), checks `plugin` against live `LOADED_PLUGINS` (`lines 697-705`), propagates HTTP `>= 400` / `{"success": False}` errors as `isError=True` (`lines 690-696`), returns `app_state`, `execution_queue.log`, and `PluginObjectInstance().getStats()` on `scan_status` (`lines 706-711`), and updates state with canonical `timeNowUTC(as_string=False)` ISO-8601 `pause_until` / `""` (`lines 712-720`; verified at `test_mcp_adapter.py:347-375, 617-622`).

7. **`investigate_events` Non-Destructive Scopes, Lowercase MAC Hydration, & Realpath Log Jail - PASS**
   - `server/api_server/mcp_adapter.py:273-280, 722-778` exposes strictly non-destructive scopes (`events`, `down_alerts`, `sessions`, `notifications`, `mark_read`, `logs`), applies UTC `hours` cutoffs (`lines 745, 748, 761`), normalizes `getAllByMacs()` keys to lowercase for `O(1)` mixed-case `eveMac` hydration (`lines 749-753`), propagates `get_sessions` errors and slices `sessions[:limit]` (`lines 761-766`), jails `.log` tails (`<= 200` lines) via `os.path.realpath()` blocking `../../` traversal, and scrubs log lines with `redact_secrets()` (`lines 772-778`; verified at `test_mcp_adapter.py:377-399, 567-574`).

8. **`manage_settings` Secret Redaction, Active-Element Readonly Check, Corrupt-Config Guard, & AST `app.conf` Patching - PASS**
   - `server/api_server/mcp_adapter.py:316-392, 780-891` honors `NETALERTX_CONFIG`/`NETALERTX_API` (`lines 251-258`), excludes `__metadata` rows (`line 786`), redacts secrets as `"<redacted>"` (`lines 797, 813`), blocks unknown keys, `_IMMUTABLE_KEYS`, `_IMMUTABLE_PREFIXES`, secrets, active-element readonly settings via `_is_readonly_setting(meta)` (`lines 331-349, 827-829`), `setOverriddenByEnv == 1`, and PR #1946 invalid/empty/boolean numeric values (`lines 352-377, 823-835`), catches pre-existing `app.conf` `SyntaxError` fail-closed as `corrupt_config` (`lines 850-853`), encodes `'` as `{s-quote}`, replaces AST spans under `fcntl.flock`, verifies with `_verify_conf_ast()`, writes `.bak`, `fsync` + `os.replace()`s atomically, calls `write_notification`, and round-trips through `initialise.read_config_file()` (`lines 837-891`; verified at `test_mcp_adapter.py:201-206, 401-431, 635-642`).

9. **`purge_records` Two-Stage HMAC Handshake, `_CLEANABLE_LOGS` Allowlist, & Failure Surfacing - PASS**
   - `server/api_server/mcp_adapter.py:58, 67, 893-962` enforces `allow_latest=False` (`line 917`), enforces both `_jail_log_path` and `_CLEANABLE_LOGS` (rejecting `stderr.log` at `stage="request"`) (`lines 927-932`), binds `PURGE_STORE` HMAC challenges to `(operation, target_key, session_key)` (`lines 937-942`), and surfaces `clean_log` or DB deletion failures (`{"success": False}` / HTTP `>= 400`) as `isError=True` (`lines 943-962`; verified at `test_mcp_adapter.py:433-469, 587-615`).

10. **Coverage, Zero Warnings (`-W error`), Lint, and Typography - PASS**
    - `docs/qa/NAX-2/unit-test-results.txt`: 13 passed, 0 failed, 0 warnings, `95.39%` coverage (`>=95%` threshold met).
    - `docs/qa/NAX-2/build-check.txt`: `py_compile` and `flake8 --max-line-length=180` exit 0.
    - Zero em-dashes (`U+2014`) and zero en-dashes (`U+2013`) in any audited file.

# Backend & API Specialist Review: NAX-2

**Ticket:** NAX-2 - 7-Tool Intent-Driven MCP Surface Adapter (`mcp_adapter.py`)
**Reviewer:** Backend Architect (Clean-Room Specialist Audit)
**Verdict: APPROVED**

## Scope Audited
- `server/api_server/mcp_adapter.py` (937 lines)
- `test/api_endpoints/test_mcp_adapter.py` (616 lines, 11 test suites)
- `docs/qa/NAX-2/unit-test-results.txt` (0 failed, 0 warnings, >=95% coverage on `mcp_adapter.py`)
- `docs/qa/NAX-2/build-check.txt` (`py_compile` and `flake8 --max-line-length=180` exit 0)
- `docs/qa/NAX-2/message-to-reality-checker.md`
- Cross-referenced real NetAlertX modules: `models/device_instance.py`, `models/event_instance.py`, `models/plugin_object_instance.py`, `models/user_events_queue_instance.py`, `db/db_helper.py`, `db/authoritative_handler.py`, `api_server/api_server_start.py`, `api_server/nettools_endpoint.py`, `api_server/sessions_endpoint.py`, `api_server/logs_endpoint.py`, `api_server/openapi/registry.py`, `api_server/openapi/spec_generator.py`, `app_state.py`, `messaging/in_app.py`, `initialise.py`, `config_paths.py`, `utils/datetime_utils.py`, and `back/app.conf`.

## Multi-Pass Audit Revision History
- **Revision 1 (`CHANGES_REQUESTED` -> Fixed in Revision 2):** Identified 8 real-model/runtime issues: ISO-8601 UTC `pause_until` state contract in `network_probe`, `db_helper.json_obj` and 6-item list unwrapping in `network_overview`, `devChildrenDynamic` `devGUID`/`devIcon` stripping in `full` LOD and compact `recent_events` projection for `< 1500 B` in `devices`, `*Source = "USER"` tracking + self-parenting cycle guard + `< 120 B` WoL ack in `manage_device`, `ipaddress` validation on device-resolved IPs in `network_probe`, `hours` cutoffs + `log_not_found` handling in `investigate_events`, AST span replacement + trailing-comment newline protection + `__metadata` exclusion + `NETALERTX_CONFIG`/`NETALERTX_API` parity + `initialise.read_config_file()` testing in `manage_settings`, and host-path scrubbing at the exception boundary.
- **Revision 2 (`CHANGES_REQUESTED` -> Fixed in Revision 3):** Identified 4 surgical schema/runtime items: SQLite `Events.eveIp` column casing, `get_sessions()` `{"success": True, "sessions": [...]}` dict slicing to `[:limit]`, nested `elements[*].elementOptions[*].readonly` regex detection + `timeNowUTC(as_string=False)` compliance + multi-segment `_PATH_RE` refinement + 10+ field `manage_device` `< 120 B` ack summarization, and 1-indexed proof packet citations.
- **Revision 4 (`reality-checker` R1 Hardening -> Fixed):** Added lowercase MAC key normalization/lookup against `DeviceInstance.getAllByMacs()`, HTTP `>= 400` and `{"success": False}` error propagation (`isError=True`) across all endpoint/DB calls, `_CLEANABLE_LOGS` `stderr.log` rejection at `stage="request"`, and `try / except SyntaxError` -> `corrupt_config` protection on pre-existing `app.conf`.
- **Revision 5 (`reality-checker` R2 Hardening -> `APPROVED`):** Verified both R2 findings resolved and tested end-to-end:
  1. Direct `MCP_DISABLED_TOOLS` enforcement (`_configured_disabled_tools()`, `_is_disabled()`, `_any_disabled()` at `mcp_adapter.py:182-205`) unions `openapi.registry.is_tool_disabled`, `get_setting_value("MCP_DISABLED_TOOLS")`, and `os.getenv("MCP_DISABLED_TOOLS")` so intent tool names (`purge_records`, `manage_settings`, `network_probe`, etc.) and legacy `operation_id`s (`delete_devices`, etc.) are disabled fail-closed in real runtime without requiring intent names in `openapi.registry._operation_ids` (`test_mcp_adapter.py:159-180`, tested without global `is_tool_disabled` monkeypatching).
  2. Atomic single-call read-merge-patch in `_handle_manage_device` (`mcp_adapter.py:535-599`) reads `existing = dict(repo.getDeviceData(mac) or {})`, applies `unlock_fields` first (`lines 548-552`), merges only modified unlocked columns into `merged`, skips unchanged values (`lines 582-589`) so existing plugin `*Source` attribution (`ARPSCAN`, etc.) is preserved (`device_instance.py:860-879`), preserves `LOCKED` columns in `merged` and reports them in `skipped_locked` (`lines 578-581`), and executes a single atomic `repo.setDeviceData(mac, merged)` call (`lines 596-598`) for both updates and `create_new=True` (`test_mcp_adapter.py:255-319`).

## Contract Verification Matrix

1. **Strict 7-Tool Allowlist, `< 6000 B` Wire Budget, and Discovery Suffix - PASS**
   - `server/api_server/mcp_adapter.py:101-171` defines strictly 7 tools (`network_overview`, `devices`, `manage_device`, `network_probe`, `investigate_events`, `manage_settings`, `purge_records`) with `additionalProperties: False` (`line 95`).
   - Compact JSON wire size is `3,976 B` (`< 6,000 B`), verified at `test/api_endpoints/test_mcp_adapter.py:153-158`.
   - `list_tools(base_url)` (`lines 383-393`) appends `Docs: netalertx://llms.txt | REST OpenAPI: {base_url.rstrip('/')}/openapi.json` to `network_overview` and omits disabled tools via `_is_disabled()`.

2. **`ToolNotFoundError`, Real `MCP_DISABLED_TOOLS` Enforcement, and Exception Scrubbing - PASS**
   - `call_tool()` (`lines 395-408`) raises `ToolNotFoundError` (`lines 54-55, 396-397`) on all unbound routes (`dbquery_*`, `get_setting`, `login`, `check_auth`, `graphql_query`, `sync_data_*`, `import_devices`, `delete_devices`, `delete_all_events`).
   - `_configured_disabled_tools()`, `_is_disabled()`, and `_any_disabled()` (`lines 182-205`) enforce `MCP_DISABLED_TOOLS` from `app.conf` settings, environment variables, and `openapi.registry` across all 7 intent names (`lines 387, 401`) and mapped legacy `operation_id`s (`lines 509, 526, 528, 611, 624-631, 698-703, 872-882`; verified unmocked at `test_mcp_adapter.py:159-180`).
   - Uncaught exceptions are scrubbed via `redact_secrets()` and `_PATH_RE` (`lines 76, 405-408`), leaking zero stack traces, secrets, or host paths (`test_mcp_adapter.py:190-197`).

3. **`network_overview` Real-Model Aggregation - PASS**
   - `server/api_server/mcp_adapter.py:367-377, 410-425` unwraps `DeviceInstance.getNamedTotals()` (`db_helper.json_obj`) and 6-item `EventInstance.getEventsTotals("7 days")` lists, summarizes top-5 down/new devices, and returns health, `app_state.json`, `execution_queue.log` tail, `LOADED_PLUGINS`, and cleaned distinct groups/locations/types (`test_mcp_adapter.py:199-219`).

4. **`devices` Correlated Single-Target Inspect & Fail-Closed Filtered List - PASS**
   - `server/api_server/mcp_adapter.py:81, 288-306, 427-506` defaults single-target `lod="standard"` (`line 433`), strips `devGUID`, base64 `devIcon`, `devCustomProps`, `devChildrenDynamic`, `devChildrenNicsDynamic`, `id`, `title`, `favorite`, and `*Source` across all LODs (`lines 81, 289`), hydrates case-normalized parent MACs (`lines 453-455`), correlates `getOpenPorts(mac)`, compact `children` (`[:15]` + `children_total`), and 5 compact `recent_events` (`eveIp` at `line 465`), staying `< 1,500 B` on a 10-child switch with a 4KB base64 SVG icon and 5 full 7-column events (`test_mcp_adapter.py:221-240, 549-560`).
   - List mode clamps `limit` `1..100` (`line 436`), handles `query="help"` (`lines 482-486`), and fails closed (`count: 0` + `valid_choices`) on unknown `group`, `location`, or `parent` (`lines 491-503`).

5. **`manage_device` Atomic Read-Merge-Patch, Field Locking, WoL, & `< 120 B` Ack - PASS**
   - `server/api_server/mcp_adapter.py:230-233, 508-618` enforces `allow_latest=False` (`line 535`), blocks `devIcon`/`devCustomProps` (`lines 511-513`), validates `unlock_fields`/`lock_fields` against `FIELD_SOURCE_MAP` (`lines 514-525`), unlocks requested fields prior to merging (`lines 548-552`), preserves omitted columns and `LOCKED` columns (`skipped_locked`) (`lines 554, 578-581`), skips unchanged values so plugin `*Source` attribution is preserved (`lines 582-589`), rejects self-parenting cycles (`lines 571-572`), cleans text via `clean_text()` (`line 576`), writes atomically via a single `repo.setDeviceData(mac, merged)` call (`lines 596-598`), surfaces DB/WoL failures as `isError=True` (`lines 550, 597, 601, 613-616`), and bounds the YAML ack `< 120 B` (`lines 604-609`; verified at `test_mcp_adapter.py:255-319, 598-608`).

6. **`network_probe` 9 Actions, Strict IP/Plugin Validation, & Error Propagation - PASS**
   - `server/api_server/mcp_adapter.py:620-692` supports all 9 actions, validates both direct and `resolve_device(..., allow_latest=False)` IPs via `ipaddress.ip_address()` blocking unspecified/invalid/CLI-flag strings (`lines 637-657`), checks `plugin` against `LOADED_PLUGINS` (`lines 669-677`), propagates HTTP `>= 400` / `{"success": False}` errors as `isError=True` (`lines 662-668`), returns `app_state`, `execution_queue.log`, and `PluginObjectInstance().getStats()` on `scan_status` (`lines 678-683`), and updates state with canonical `timeNowUTC(as_string=False)` ISO-8601 `pause_until` / `""` (`lines 684-692`; verified at `test_mcp_adapter.py:321-349, 591-596`).

7. **`investigate_events` Non-Destructive Scopes, Lowercase MAC Hydration, & Realpath Log Jail - PASS**
   - `server/api_server/mcp_adapter.py:266-273, 694-750` exposes strictly non-destructive scopes (`events`, `down_alerts`, `sessions`, `notifications`, `mark_read`, `logs`), applies UTC `hours` cutoffs (`lines 717, 720, 733`), normalizes `getAllByMacs()` keys to lowercase for `O(1)` mixed-case `eveMac` hydration (`lines 721-725`), propagates `get_sessions` errors and slices `sessions[:limit]` (`lines 733-738`), jails `.log` tails (`<= 200` lines) via `os.path.realpath()` blocking `../../` traversal, and scrubs log lines with `redact_secrets()` (`lines 744-750`; verified at `test_mcp_adapter.py:351-373, 541-548`).

8. **`manage_settings` Secret Redaction, Corrupt-Config Guard, AST-Verified `app.conf` Patching, & `read_config_file()` - PASS**
   - `server/api_server/mcp_adapter.py:309-364, 752-863` honors `NETALERTX_CONFIG`/`NETALERTX_API` (`lines 244-251`), excludes `__metadata` rows (`line 758`), redacts secrets as `"<redacted>"` (`lines 769, 785`), blocks unknown keys, `_IMMUTABLE_KEYS`, `_IMMUTABLE_PREFIXES`, secrets, nested `readonly` settings, `setOverriddenByEnv == 1`, and PR #1946 invalid/empty/boolean numeric values (`lines 324-349, 795-807`), catches pre-existing `app.conf` `SyntaxError` fail-closed as `corrupt_config` (`lines 822-825`), encodes `'` as `{s-quote}`, replaces AST spans under `fcntl.flock`, verifies with `_verify_conf_ast()`, writes `.bak`, `fsync` + `os.replace()`s atomically, calls `write_notification`, and round-trips through `initialise.read_config_file()` (`lines 809-863`; verified at `test_mcp_adapter.py:375-405, 609-616`).

9. **`purge_records` Two-Stage HMAC Handshake, `_CLEANABLE_LOGS` Allowlist, & Failure Surfacing - PASS**
   - `server/api_server/mcp_adapter.py:58, 67, 865-934` enforces `allow_latest=False` (`line 889`), enforces both `_jail_log_path` and `_CLEANABLE_LOGS` (rejecting `stderr.log` at `stage="request"`) (`lines 899-904`), binds `PURGE_STORE` HMAC challenges to `(operation, target_key, session_key)` (`lines 909-914`), and surfaces `clean_log` or DB deletion failures (`{"success": False}` / HTTP `>= 400`) as `isError=True` (`lines 915-934`; verified at `test_mcp_adapter.py:407-443, 561-589`).

10. **Coverage, Zero Warnings (`-W error`), Lint, and Typography - PASS**
    - `docs/qa/NAX-2/unit-test-results.txt`: `>=95%` coverage on `server/api_server/mcp_adapter.py`, 0 failed, 0 warnings (`-W error`).
    - `docs/qa/NAX-2/build-check.txt`: `py_compile` and `flake8 --max-line-length=180` exit 0.
    - Zero em-dashes (`U+2014`) and zero en-dashes (`U+2013`) in any audited file.

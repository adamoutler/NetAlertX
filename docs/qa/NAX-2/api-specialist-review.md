# Backend & API Specialist Review: NAX-2

**Ticket:** NAX-2 - 7-Tool Intent-Driven MCP Surface Adapter (`mcp_adapter.py`)
**Reviewer:** Backend Architect (Clean-Room Specialist Audit)
**Verdict: APPROVED**

## Scope Audited
- `server/api_server/mcp_adapter.py` (901 lines)
- `test/api_endpoints/test_mcp_adapter.py` (576 lines, 11 test suites)
- `docs/qa/NAX-2/unit-test-results.txt` (11 passed, 0 failed, 0 warnings, 95.18% coverage)
- `docs/qa/NAX-2/build-check.txt` (`py_compile` and `flake8 --max-line-length=180` exit 0)
- `docs/qa/NAX-2/message-to-reality-checker.md`
- Cross-referenced real NetAlertX modules: `models/device_instance.py`, `models/event_instance.py`, `models/plugin_object_instance.py`, `models/user_events_queue_instance.py`, `db/db_helper.py`, `db/authoritative_handler.py`, `api_server/api_server_start.py`, `api_server/nettools_endpoint.py`, `api_server/sessions_endpoint.py`, `api_server/logs_endpoint.py`, `api_server/openapi/registry.py`, `app_state.py`, `messaging/in_app.py`, `initialise.py`, `config_paths.py`, `utils/datetime_utils.py`, and `back/app.conf`.

## Multi-Pass Audit Revision History
- **Revision 1 (`CHANGES_REQUESTED` -> Fixed in Revision 2):** Identified 8 real-model/runtime issues: ISO-8601 UTC `pause_until` vs integer state writes in `network_probe`, `db_helper.json_obj` and 6-item list unwrapping in `network_overview`, `devChildrenDynamic` `devGUID`/`devIcon` stripping in `full` LOD and compact `recent_events` projection for `< 1500 B` in `devices`, `*Source = "USER"` tracking + self-parenting guard + `< 120 B` WoL ack in `manage_device`, `ipaddress` validation on device-resolved IPs in `network_probe`, `hours` cutoffs + `log_not_found` handling in `investigate_events`, AST span replacement + trailing-comment newline protection + `__metadata` exclusion + `NETALERTX_CONFIG`/`NETALERTX_API` parity + `initialise.read_config_file()` testing in `manage_settings`, and host-path scrubbing at the exception boundary.
- **Revision 2 (`CHANGES_REQUESTED` -> Fixed in Revision 3):** Identified 4 surgical schema/runtime items: SQLite `Events.eveIp` column casing, `get_sessions()` `{"success": True, "sessions": [...]}` dict slicing to `[:limit]`, nested `elements[*].elementOptions[*].readonly` regex detection + `timeNowUTC(as_string=False)` compliance + multi-segment `_PATH_RE` refinement + 10+ field `manage_device` `< 120 B` ack summarization, and 1-indexed proof packet citations.
- **Revision 3 -> Revision 4 (`reality-checker` Adversarial Hardening -> `APPROVED`):** Verified all 4 clean-room `reality-checker` findings resolved and regression-tested in `test_r2_regression_fixes` (`test_mcp_adapter.py:496-576`):
  1. Lowercase MAC key normalization and lookup against `DeviceInstance.getAllByMacs()` in `devices` parent hydration (`mcp_adapter.py:431-433`) and `investigate_events` batch MAC hydration (`mcp_adapter.py:686-689`), with `_make_repo()` returning lowercase keys (`test_mcp_adapter.py:148`) and uppercase `eveMac`/`devParentMAC` tests (`test_mcp_adapter.py:501-519`).
  2. HTTP `>= 400` and `{"success": False}` error propagation (`isError=True`) via `_call_endpoint` / `_reply_endpoint` (`mcp_adapter.py:186-205`) and `_check_db_res` (`mcp_adapter.py:208-211`) across `manage_device` (`lines 518-519, 528-529, 557-561, 565-566, 577-581`), `network_probe` (`lines 626-627, 630, 632`), `investigate_events(scope="sessions")` (`lines 697-699`), and `purge_records` (`lines 879-898`), plus `_CLEANABLE_LOGS` validation rejecting `stderr.log` at `stage="request"` (`lines 67, 867-868`).
  3. Fail-closed `try / except SyntaxError` around `ast.parse(existing_text, mode="exec")` in `manage_settings(action="set")` returning `corrupt_config` without mutating `app.conf` (`mcp_adapter.py:786-789`; `test_mcp_adapter.py:570-576`).
  4. Removal of duplicated tail assertions in `test_mcp_adapter.py` and addition of 5 targeted adversarial regression checks (`test_mcp_adapter.py:496-576`).

## Contract Verification Matrix

1. **Strict 7-Tool Allowlist, `< 6000 B` Wire Budget, and Discovery Suffix - PASS**
   - `server/api_server/mcp_adapter.py:101-171` defines strictly 7 tools (`network_overview`, `devices`, `manage_device`, `network_probe`, `investigate_events`, `manage_settings`, `purge_records`) with `additionalProperties: False` (`line 95`).
   - Compact JSON wire size is `3,976 B` (`< 6,000 B`), verified at `test/api_endpoints/test_mcp_adapter.py:153-158`.
   - `list_tools(base_url)` (`lines 361-371`) appends `Docs: netalertx://llms.txt | REST OpenAPI: {base_url.rstrip('/')}/openapi.json` to `network_overview` and filters disabled tools via `is_tool_disabled()`.

2. **`ToolNotFoundError`, Legacy `is_tool_disabled()`, and Exception Scrubbing - PASS**
   - `call_tool()` (`lines 373-386`) raises `ToolNotFoundError` (`lines 54-55, 374-375`) on all unbound routes (`dbquery_*`, `get_setting`, `login`, `check_auth`, `graphql_query`, `sync_data_*`, `import_devices`, `delete_devices`, `delete_all_events`).
   - `is_tool_disabled()` is honored for all 7 intent names (`lines 365, 379`) and mapped legacy `operation_id`s (`lines 182-183, 487, 504, 506, 575, 588-595, 662-667, 836-846`).
   - Uncaught exceptions are scrubbed via `redact_secrets()` and `_PATH_RE` (`lines 76, 383-386`), leaking zero stack traces, secrets, or host paths (`test_mcp_adapter.py:166-181`).

3. **`network_overview` Real-Model Aggregation - PASS**
   - `server/api_server/mcp_adapter.py:345-355, 388-403` unwraps `DeviceInstance.getNamedTotals()` (`db_helper.json_obj`) and 6-item `EventInstance.getEventsTotals("7 days")` lists, summarizes top-5 down/new devices, and returns health (`_call_endpoint(get_health_status)[0]`), `app_state.json`, `execution_queue.log` tail, `LOADED_PLUGINS`, and cleaned distinct groups/locations/types (`test_mcp_adapter.py:183-203`).

4. **`devices` Correlated Single-Target Inspect & Fail-Closed Filtered List - PASS**
   - `server/api_server/mcp_adapter.py:81, 266-284, 405-484` defaults single-target `lod="standard"` (`line 411`), strips `devGUID`, base64 `devIcon`, `devCustomProps`, `devChildrenDynamic`, `devChildrenNicsDynamic`, `id`, `title`, `favorite`, and `*Source` across all LODs (`lines 81, 267`), hydrates case-normalized parent MACs (`lines 431-433`), correlates `getOpenPorts(mac)`, compact `children` (`[:15]` + `children_total`), and 5 compact `recent_events` (`eveIp` at `line 443`), staying `< 1,500 B` on a 10-child switch with a 4KB base64 SVG icon and 5 full 7-column events (`test_mcp_adapter.py:205-224, 509-519`).
   - List mode clamps `limit` `1..100` (`line 414`), handles `query="help"` (`lines 460-464`), and fails closed (`count: 0` + `valid_choices`) on unknown `group`, `location`, or `parent` (`lines 469-481`).

5. **`manage_device` Read-Merge-Patch, Field Locking, DB Error Surfacing, WoL, & `< 120 B` Ack - PASS**
   - `server/api_server/mcp_adapter.py:208-211, 486-582` enforces `allow_latest=False` (`line 513`), blocks `devIcon`/`devCustomProps` (`lines 489-491`), validates `unlock_fields`/`lock_fields` against `FIELD_SOURCE_MAP` (`lines 492-503`), unlocks requested fields before patching (`lines 527-530`), skips remaining `LOCKED` fields (`lines 554-556`), rejects self-parenting cycles (`lines 547-548`), sanitizes text via `clean_text()` (`line 552`), persists `*Source = "USER"` (`lines 559-561`), surfaces any DB/WoL failure as `isError=True` (`lines 518, 528, 557, 560, 565, 577-580`), and keeps the YAML ack `< 120 B` (`lines 568-573`; verified at `test_mcp_adapter.py:239-279, 557-568`).

6. **`network_probe` 9 Actions, Strict IP/Plugin Validation, & Error Propagation - PASS**
   - `server/api_server/mcp_adapter.py:584-656` supports all 9 actions, validates both direct and `resolve_device(..., allow_latest=False)` IPs via `ipaddress.ip_address()` blocking unspecified/invalid/CLI-flag strings (`lines 601-621`), checks `plugin` against `LOADED_PLUGINS` (`lines 633-641`), surfaces HTTP `>= 400` / `{"success": False}` probe failures as `isError=True` via `_reply_endpoint` (`lines 626-632`), returns `app_state`, `execution_queue.log`, and `PluginObjectInstance().getStats()` on `scan_status` (`lines 642-647`), and updates state with canonical `timeNowUTC(as_string=False)` ISO-8601 `pause_until` / `""` (`lines 648-656`; verified at `test_mcp_adapter.py:281-309, 551-556`).

7. **`investigate_events` Non-Destructive Scopes, Lowercase MAC Hydration, & Realpath Log Jail - PASS**
   - `server/api_server/mcp_adapter.py:244-251, 658-714` exposes strictly non-destructive scopes (`events`, `down_alerts`, `sessions`, `notifications`, `mark_read`, `logs`), applies UTC `hours` cutoffs (`lines 681, 684, 697`), normalizes `getAllByMacs()` keys to lowercase for `O(1)` mixed-case `eveMac` hydration (`lines 685-689`), propagates `get_sessions` errors and slices `sessions[:limit]` (`lines 697-702`), jails `.log` tails (`<= 200` lines) via `os.path.realpath()` blocking `../../` traversal, and scrubs log lines with `redact_secrets()` (`lines 708-714`; verified at `test_mcp_adapter.py:311-333, 501-508`).

8. **`manage_settings` Secret Redaction, Corrupt-Config Guard, AST-Verified `app.conf` Patching, & `read_config_file()` - PASS**
   - `server/api_server/mcp_adapter.py:287-342, 716-827` honors `NETALERTX_CONFIG`/`NETALERTX_API` (`lines 222-229`), excludes `__metadata` rows (`line 722`), redacts secrets as `"<redacted>"` (`lines 733, 749`), blocks unknown keys, `_IMMUTABLE_KEYS`, `_IMMUTABLE_PREFIXES`, secrets, nested `readonly` settings, `setOverriddenByEnv == 1`, and PR #1946 invalid/empty/boolean numeric values (`lines 302-327, 759-771`), catches pre-existing `app.conf` `SyntaxError` fail-closed as `corrupt_config` (`lines 786-789`), encodes `'` as `{s-quote}`, replaces AST spans under `fcntl.flock`, verifies with `_verify_conf_ast()`, writes `.bak`, `fsync` + `os.replace()`s atomically, calls `write_notification`, and round-trips through `initialise.read_config_file()` (`lines 773-827`; verified at `test_mcp_adapter.py:335-365, 569-576`).

9. **`purge_records` Two-Stage HMAC Handshake, `_CLEANABLE_LOGS` Allowlist, & Failure Surfacing - PASS**
   - `server/api_server/mcp_adapter.py:58, 67, 829-898` enforces `allow_latest=False` (`line 853`), enforces both `_jail_log_path` and `_CLEANABLE_LOGS` (rejecting `stderr.log` at `stage="request"`) (`lines 863-868`), binds `PURGE_STORE` HMAC challenges to `(operation, target_key, session_key)` (`lines 873-878`), and surfaces `clean_log` or DB deletion failures (`{"success": False}` / HTTP `>= 400`) as `isError=True` (`lines 879-898`; verified at `test_mcp_adapter.py:367-403, 521-549`).

10. **Coverage, Zero Warnings (`-W error`), Lint, and Typography - PASS**
    - `docs/qa/NAX-2/unit-test-results.txt`: 11 passed, 0 failed, 0 warnings, `95.18%` coverage (`>=95%` threshold met).
    - `docs/qa/NAX-2/build-check.txt`: `py_compile` and `flake8 --max-line-length=180` exit 0.
    - Zero em-dashes (`U+2014`) and zero en-dashes (`U+2013`) in any audited file.

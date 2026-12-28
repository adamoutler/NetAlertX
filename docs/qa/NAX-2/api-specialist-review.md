# Backend & API Specialist Review: NAX-2

**Ticket:** NAX-2 - 7-Tool Intent-Driven MCP Surface Adapter (`mcp_adapter.py`)
**Reviewer:** Backend Architect (Clean-Room Specialist Audit)
**Verdict: APPROVED**

## Scope Audited
- `server/api_server/mcp_adapter.py` (866 lines)
- `test/api_endpoints/test_mcp_adapter.py` (553 lines, 10 test suites)
- `docs/qa/NAX-2/unit-test-results.txt` (10 passed, 0 failed, 0 warnings, 95.78% coverage)
- `docs/qa/NAX-2/build-check.txt` (`py_compile: OK`, `flake8` `EXIT 0`)
- `docs/qa/NAX-2/message-to-reality-checker.md`
- Cross-referenced real NetAlertX modules: `models/device_instance.py`, `models/event_instance.py`, `models/plugin_object_instance.py`, `models/user_events_queue_instance.py`, `db/db_helper.py`, `db/authoritative_handler.py`, `api_server/api_server_start.py`, `api_server/nettools_endpoint.py`, `api_server/sessions_endpoint.py`, `api_server/logs_endpoint.py`, `api_server/openapi/registry.py`, `app_state.py`, `messaging/in_app.py`, `initialise.py`, `config_paths.py`, `utils/datetime_utils.py`, and `back/app.conf`.

## Audit Revision History
- **Revision 1 (`CHANGES_REQUESTED` -> Fixed in Revision 2):** Caught 8 real-model/runtime mismatches: (1) `pause_scans`/`resume_scans` `pause_until` ISO-8601 UTC vs integer contract in `app_state.py`, (2) `DeviceInstance.getNamedTotals()` returning `db_helper.json_obj` and `EventInstance.getEventsTotals()` returning a 6-item list, (3) `devChildrenDynamic` leaking child `devGUID`/`devIcon` in `full` LOD and 7-column `Events` rows risking `< 1500 B` overflow, (4) `manage_device` `*Source = "USER"` persistence, self-parenting cycle check, WoL `< 120 B` ack size, and legacy write `operation_id` checks, (5) `ipaddress` validation on device-resolved IPs in `network_probe`, (6) `hours` cutoff, `sessions` bounding, `down_alerts` MAC filtering, and `log_not_found` handling in `investigate_events`, (7) AST span replacement for multi-line `app.conf` lists, trailing-comment newline safety (`back/app.conf:112`), `__metadata` exclusion, `NETALERTX_CONFIG`/`NETALERTX_API` parity, and real `initialise.read_config_file()` + `{s-quote}` testing, and (8) host-path scrubbing at the exception boundary + umbrella legacy disablement in `purge_records`.
- **Revision 2 (`CHANGES_REQUESTED` -> Fixed in Revision 3):** Caught 4 surgical schema/runtime items: (1) SQLite `Events.eveIp` casing (`eveIp` vs `eveIP`), (2) unwrapping `get_sessions()`'s real `{"success": True, "sessions": [...]}` dict shape before slicing `[:limit]`, (3) regex detection for nested `elements[*].elementOptions[*].readonly`, `timeNowUTC(as_string=False)` compliance (`utils/datetime_utils.py:30`), multi-segment `_PATH_RE` precision, and 10+ field `manage_device` `< 120 B` ack summarization, and (4) 1-indexed proof packet line alignment.
- **Revision 3 (`APPROVED`):** All 12 cumulative findings across Revisions 1-2 and every literal NAX-2 contract requirement are verified resolved and covered by automated tests.

## Contract Verification Matrix

1. **Strict 7-Tool Allowlist, `< 6000 B` Wire Budget, and Discovery Suffix - PASS**
   - `server/api_server/mcp_adapter.py:100-170` defines strictly 7 tools (`network_overview`, `devices`, `manage_device`, `network_probe`, `investigate_events`, `manage_settings`, `purge_records`) with `additionalProperties: False` (`line 93`).
   - Compact JSON wire payload (`json.dumps({"tools": ...}, separators=(",", ":"))`) measures `3,945 B` (`< 6,000 B`), verified at `test/api_endpoints/test_mcp_adapter.py:153-158`.
   - `list_tools(base_url)` (`lines 347-357`) appends `Docs: netalertx://llms.txt | REST OpenAPI: {base_url.rstrip('/')}/openapi.json` to `network_overview` and filters disabled tools via `is_tool_disabled()`.

2. **`ToolNotFoundError`, Legacy `is_tool_disabled()`, and Exception Boundary Scrubbing - PASS**
   - `call_tool()` (`lines 359-372`) raises `ToolNotFoundError` on all non-allowlisted names (`dbquery_*`, `get_setting`, `login`, `check_auth`, `graphql_query`, `sync_data_*`, `import_devices`, `delete_devices`, `delete_all_events`) (`lines 360-361`).
   - `is_tool_disabled()` is enforced on both the 7 intent names (`lines 350, 365`) and mapped legacy `operation_id`s across `manage_device` (`lines 473, 490, 492, 556`), `network_probe` (`lines 568-575`), `investigate_events` (`lines 642-647`), and `purge_records` (`lines 810-820`).
   - Uncaught exceptions are scrubbed via `redact_secrets()` and `_PATH_RE` (`lines 75, 369-372`), preventing stack traces, credential leaks, and filesystem path leaks (`test_mcp_adapter.py:166-181`).

3. **`network_overview` Real-Model Aggregation - PASS**
   - `server/api_server/mcp_adapter.py:331-341, 374-389` unwraps `DeviceInstance.getNamedTotals()` (`db_helper.json_obj`), maps `EventInstance.getEventsTotals("7 days")` 6-item lists to named keys, summarizes top-5 down/new devices, includes health, `app_state.json`, `execution_queue.log` tail, `LOADED_PLUGINS`, and distinct cleaned groups/locations/types (`test_mcp_adapter.py:183-203`).

4. **`devices` Correlated Single-Target Inspect & Fail-Closed Filtered List - PASS**
   - `server/api_server/mcp_adapter.py:80, 252-270, 391-470` defaults single-target `lod="standard"` (`line 397`), strips `devGUID`, base64 `devIcon`, `devCustomProps`, `devChildrenDynamic`, `devChildrenNicsDynamic`, `id`, `title`, `favorite`, and `*Source` across all LODs (`lines 80, 253`), correlates `getOpenPorts(mac)`, hydrated `parent`, compact `children` (`[:15]` + `children_total`), and 5 compact `recent_events` (`eveIp` mapped at `line 429`), staying `< 1,500 B` on a 10-child switch with a 4KB base64 SVG icon and 5 full 7-column events (`test_mcp_adapter.py:205-223`).
   - List search clamps `limit` `1..100` (`line 400`), supports `query="help"` (`lines 446-450`), and fails closed (`count: 0` + `valid_choices`) on unknown `group`, `location`, or `parent` (`lines 455-467`).

5. **`manage_device` Read-Merge-Patch, Field Locking, WoL, and `< 120 B` Ack - PASS**
   - `server/api_server/mcp_adapter.py:472-562` enforces `allow_latest=False` (`line 499`), blocks `devIcon`/`devCustomProps` (`lines 475-477`), normalizes and validates `unlock_fields`/`lock_fields` against `FIELD_SOURCE_MAP` (`lines 478-489`), unlocks requested fields prior to patching (`lines 512-514`), skips remaining `LOCKED` fields into `skipped_locked` (`lines 538-540`), rejects self-parenting cycles (`lines 531-532`), cleans text via `clean_text()` (`line 536`), persists `*Source = "USER"` on modified tracked columns (`lines 542-543`), executes `wakeonlan` when `wake=True` (`lines 555-561`), and bounds the YAML ack under `< 120 B` even across 10+ field updates (`lines 549-554`; verified at `test_mcp_adapter.py:239-279`).

6. **`network_probe` 9 Active/Control Actions & Strict IP/Plugin Validation - PASS**
   - `server/api_server/mcp_adapter.py:564-636` implements all 9 actions (`nmap`, `traceroute`, `nslookup`, `internet_info`, `interfaces`, `trigger_plugin`, `scan_status`, `pause_scans`, `resume_scans`), validates both direct IP targets and `resolve_device(..., allow_latest=False)` candidate IPs (`devLastIP`, `devPrimaryIPv4`, `devPrimaryIPv6`) via `ipaddress.ip_address()` while rejecting unspecified/invalid/CLI-flag strings (`lines 581-601`), checks `plugin` against `LOADED_PLUGINS` (`lines 613-621`), reports `app_state`, `execution_queue.log`, and `PluginObjectInstance().getStats()` on `scan_status` (`lines 622-627`), and writes canonical `timeNowUTC(as_string=False)` ISO-8601 `pause_until` / `""` state transitions (`lines 628-636`; verified at `test_mcp_adapter.py:281-309`).

7. **`investigate_events` Non-Destructive Scopes, `O(1)` MAC Hydration, & Realpath Log Jail - PASS**
   - `server/api_server/mcp_adapter.py:230-237, 638-692` exposes strictly read/mark-read scopes (`events`, `down_alerts`, `sessions`, `notifications`, `mark_read`, `logs`), applies `hours` UTC cutoffs (`lines 661, 664, 677`), hydrates device names in `O(1)` via `getAllByMacs()` (`lines 665-669`), bounds `get_sessions` dict/list results to `limit` (`lines 677-680`), jails `.log` files under `os.path.realpath(_log_dir())` (`<= 200` lines) blocking `../../` traversal, checks `os.path.isfile()`, and scrubs lines with `redact_secrets()` (`lines 686-692`; verified at `test_mcp_adapter.py:311-333`).

8. **`manage_settings` Secret Redaction, Line/AST-Targeted `app.conf` Patching, & `read_config_file()` Round-Trip - PASS**
   - `server/api_server/mcp_adapter.py:273-328, 694-801` honors `NETALERTX_CONFIG` and `NETALERTX_API` (`lines 208-215`), excludes `__metadata` dummy rows (`line 700`), redacts secret/password/sha256 settings as `"<redacted>"` in `search` and `get` (`lines 711, 727`), blocks unknown keys, `_IMMUTABLE_KEYS` (`API_TOKEN`, `MCP_DISABLED_TOOLS`, `CORS_ORIGINS`, `GRAPHQL_PORT`), `_IMMUTABLE_PREFIXES` (`SETPWD_`, `AUTH_`, `LDAP_`, `SYNC_`), secret settings, nested `readonly` settings, `setOverriddenByEnv == 1`, and PR #1946 invalid/empty/boolean numeric values (`lines 288-313, 738-749`), encodes `'` as `{s-quote}` (`lines 310, 313`), replaces single- and multi-line AST spans while guarding trailing non-newline comments under `fcntl.flock`, verifies the full file via `_verify_conf_ast()`, writes `.bak`, `fsync` + `os.replace()`s atomically, emits `write_notification`, and parses cleanly via `initialise.read_config_file()` (`lines 751-801`; verified at `test_mcp_adapter.py:335-365`).

9. **`purge_records` Two-Stage Session-Bound HMAC Handshake - PASS**
   - `server/api_server/mcp_adapter.py:58, 803-863` enforces `allow_latest=False` on device targets (`line 827`), jails `clean_log` targets (`line 838`), binds `PURGE_STORE.issue()` / `PURGE_STORE.consume()` challenges to `(operation, target_key, session_key)`, blocks cross-session/replayed confirmations, and honors `MCP_DISABLED_TOOLS` on `purge_records` and umbrella legacy operation IDs (`test_mcp_adapter.py:160-163, 367-403`).

10. **Coverage, Zero Warnings (`-W error`), Lint, and Typography - PASS**
    - `docs/qa/NAX-2/unit-test-results.txt`: 10 passed, 0 failed, 0 warnings, `95.78%` coverage (`>=95%` threshold satisfied).
    - `docs/qa/NAX-2/build-check.txt`: `py_compile: OK` and `flake8` `EXIT 0`.
    - Zero em-dashes (`U+2014`) and zero en-dashes (`U+2013`) in any audited file.

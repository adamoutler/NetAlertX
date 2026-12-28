# NAX-2 Reality Checker Proof Packet (v3)

## Requirement-to-File/Line Map (`server/api_server/mcp_adapter.py`, 866 lines)

- `ToolNotFoundError` & `PURGE_STORE`: lines 54-58
- `_TOOLS_SPEC` (7 allowlisted intent tools, `< 6000 B` compact wire JSON): lines 100-170
- `_call_endpoint` (lightweight Flask app_context wrapper + response unwrap): lines 185-197
- `_jail_log_path` (realpath prefix jail for `.log` files): lines 230-237
- `_strip_device` (strips `devGUID`, `devIcon`, `devCustomProps`, `devChildrenDynamic`, `devChildrenNicsDynamic`, `id`, `title`, `favorite`, `*Source` across all LODs): lines 252-270
- `_is_secret_setting` & `_format_setting_literal` & `_verify_conf_ast`: lines 273-328
- `_unwrap_named_totals` & `_unwrap_events_totals`: lines 331-341
- `McpSurfaceAdapter.list_tools`: lines 347-357
- `McpSurfaceAdapter.call_tool` (allowlist, `ToolNotFoundError`, `is_tool_disabled`, `redact_secrets` + `_PATH_RE` scrubbing error boundary): lines 359-372
- `network_overview` handler: lines 374-389
- `devices` handler (correlated single-target inspect + fail-closed filtered list): lines 391-470
- `manage_device` handler (read-merge-patch, unlock-before-update, `LOCKED` skip, `FIELD_SOURCE_MAP` `*Source="USER"`, self-parenting guard, WoL, `create_new`, `< 120 B` ack): lines 472-562
- `network_probe` handler (`ipaddress` validation on resolved IPs, `LOADED_PLUGINS` check, `timeNowUTC` + `updateState`): lines 564-636
- `investigate_events` handler (`hours` cutoff, bounded `sessions` dict/list, `down_alerts` `mac` filter, `log_not_found`, jailed log tail): lines 638-692
- `manage_settings` handler (`NETALERTX_CONFIG`/`NETALERTX_API`, `__metadata`/nested `readonly` exclusion, `_IMMUTABLE_KEYS`, `fcntl.flock`, AST `lineno..end_lineno` replacement, atomic `os.replace`): lines 694-801
- `purge_records` handler (two-stage `PURGE_STORE` HMAC challenge/confirm + umbrella legacy disablement): lines 803-863
- `MCP_ADAPTER = McpSurfaceAdapter()`: line 866

## Verification Evidence

- Unit tests: `docs/qa/NAX-2/unit-test-results.txt` (10 passed, 0 warnings under `-W error`, 95.78% coverage on `api_server.mcp_adapter`)
- Build & lint: `docs/qa/NAX-2/build-check.txt` (`py_compile: OK`, `flake8` `EXIT 0`)
- UI review: `docs/qa/NAX-2/ui-specialist-review.md` (`N/A - Non-UI Ticket`)

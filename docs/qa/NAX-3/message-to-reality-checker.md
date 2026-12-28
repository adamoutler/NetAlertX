# NAX-3 Reality-Checker Proof Mapping

## Target Files & Exact 1-Indexed Line Mapping

1. `server/api_server/mcp_endpoint.py`
   - Imports (`hashlib`, `ipaddress`, `Path`, `has_request_context`, `MCP_ADAPTER`, `ToolNotFoundError`, `redact_secrets`): lines 26-52
   - `_SAFE_HOSTNAME_RE`, `_SAFE_IPV6_HOST_RE`, `_SAFE_PREFIX_RE` (`^...\Z` anchors, line 764), `_get_safe_graphql_port`, `_is_valid_host_header`, `_get_request_host_port`, `_get_request_api_base`: lines 762-852
   - `initialize` `result.instructions`: lines 867-903
   - `tools/list` (`MCP_ADAPTER.list_tools(base_url=_get_request_api_base())`): lines 918-927
   - `tools/call` (validation, `session_key` derivation, `MCP_ADAPTER.call_tool`, `ToolNotFoundError` -> `-32601`): lines 932-964
   - `get_log_dir()`, `_list_resources()` (`netalertx://llms.txt`), `_read_resource()` (`netalertx://llms.txt` before `get_log_dir()`, `redact_secrets` on `netalertx://logs/*`): lines 1179-1305
   - `_get_prompt()` aligned with 7 intent tools: lines 1345-1412
   - Preserved intact: `get_openapi_spec` (line 423), `openapi_spec` (line 461), `map_openapi_to_mcp_tools` (line 489), `find_route_for_tool` (line 591), `_execute_tool` (line 1057)

2. `front/llms.txt` (56 lines)
   - `<= 80` lines Cloudflare-style index with `# For Humans`, `# For AI Agents`, and 24 categorized `https://raw.githubusercontent.com/netalertx/NetAlertX/main/docs/<FILE>.md` links.

3. `docs/API_MCP.md` (71 lines)
   - Updated Streamable HTTP `/mcp` architecture diagram, 7 intent tools table matching `mcp_adapter.py`, `lod`, dynamic `<HOST>:<PORT>` discovery, 2-stage `purge_records` session isolation (line 45 clarifying stateful `Mcp-Session-Id` vs shared-token stateless `auth:<sha256_prefix>` scoping), `MCP_DISABLED_TOOLS`, `CORS_ORIGINS`, secret-redacted `netalertx://logs/*`, and `GET /openapi.json` coexistence.

4. `test/api_endpoints/test_mcp_endpoint.py`
   - Updated 5 legacy `POST /mcp` loopback assertions to `MCP_ADAPTER` while preserving direct unit tests on `get_openapi_spec`, `openapi_spec`, `map_openapi_to_mcp_tools`, `find_route_for_tool`, and `_execute_tool`.
   - Wrapped `api_server_start` import in `warnings.catch_warnings()` for third-party `ldap3` `DeprecationWarning` (lines 16-18), yielding `0` warnings under bare `pytest -W error` (`120 passed`).
   - Added NAX-3 tests for dynamic `Host` in `initialize` & `tools/list` (`< 6000` compact bytes), `netalertx://llms.txt` substitution & 24-link integrity, trusted vs untrusted `X-Forwarded-*` (including `REMOTE_ADDR="127.0.0.1"` and `REMOTE_ADDR="::1"`) & malformed `Host` fallback, `-32601` for all 8 unbound dangerous tools, `redact_secrets` & traversal blocking on `netalertx://logs/*`, 2-stage `purge_records` session isolation, and `>=95%` coverage on `mcp_endpoint.py`.

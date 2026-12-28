# Backend & API Specialist Review - NAX-3

## Audit Metadata
- **Ticket:** NAX-3 (`[MCP-03] Surgical /mcp Cutover, Dynamic HOST:PORT Schema Discovery, & Cloudflare-Style llms.txt`)
- **Worktree / Branch:** `/home/adamoutler/MeatloafBot/NetAlertX-mcp-adapter` (`feat/mcp-intent-adapter`, base `b160107b6`)
- **Specialist Persona:** Backend & API Architect (Clean-Room Read-Only Audit)
- **Audit History:**
  - **Revision 1 (`6f3d2abde`):** `CHANGES_REQUESTED` - flagged 4 defects: (1) `docs/API_MCP.md:38` listed non-existent `network_probe` actions (`trigger_scan`/`run_plugin` instead of `trigger_plugin`/`scan_status`) and omitted `manage_device`/`purge_records` schema parameters; (2) `_is_valid_host_header()` and `_get_request_api_base()` used `$` instead of `\Z` (allowing trailing `\n`), permitted mid-string brackets in non-IPv6 hosts (`evil[1].com`), skipped `ipaddress.IPv6Address` validation on bracketed literals (`[::::]`), and permitted single-dot `X-Forwarded-Prefix` segments (`/.`, `/./app`); (3) `prompts/get`, `resources/read`, and `tools/call` lacked null-normalization / type guards on `arguments`, `name`, and `uri`, and `_get_prompt("investigate_device")` omitted `target='{device_id}'` on `network_probe(action='nmap')`; (4) missing regression tests for those edge cases and trusted-proxy `https://` + `/prefix` substitution on `netalertx://llms.txt`.
  - **Revision 2 (`ab2f93bc5`):** Remediated all 4 Revision 1 defects and passed initial specialist re-audit; subsequent clean-room `reality-checker` pass requested 3 surgical polish items (`^...\Z` anchoring on `_SAFE_PREFIX_RE`, stateful vs shared-token stateless scoping note in `docs/API_MCP.md:45`, third-party `ldap3` `DeprecationWarning` import filter for bare `pytest -W error` + `REMOTE_ADDR="::1"` test).
  - **Revision 3 (`feat/mcp-intent-adapter`):** `APPROVED` - addressed all 3 `reality-checker` polish items plus `flake8` formatting (`E305`/`W503`/`E127`), restored full `flake8` + clean ASCII dash verification in `docs/qa/NAX-3/build-check.txt`, and synced every 1-indexed line citation in `docs/qa/NAX-3/message-to-reality-checker.md` (`120 passed in 12.27s`, `0` warnings under bare `-W error`, `95.31%` combined coverage).

---

## Contract Verification Matrix

### 1. Zero-Churn Boundary
- **Status:** PASS
- **Verification:** Confirmed against git worktree reflog and coverage statement counts that `server/api_server/mcp_helpers.py` (`204` stmts), `server/api_server/mcp_adapter.py` (`673` stmts), `server/api_server/api_server_start.py`, `server/api_server/openapi/*`, `requirements.txt`, `install/*`, `.devcontainer/*`, `test/api_endpoints/test_mcp_openapi_spec.py`, `test/api_endpoints/test_mcp_disabled_tools.py`, and `test/test_mcp_disablement.py` have `0` modifications relative to `b160107b6`. `check_dependency_mirroring` exits `0` (`docs/qa/NAX-3/build-check.txt:5-7`).

### 2. Dynamic `<HOST>:<PORT>` Discovery & Spoof/Injection Hardening
- **Status:** PASS
- **Citations:** `server/api_server/mcp_endpoint.py:762-852`
  - `_SAFE_HOSTNAME_RE`, `_SAFE_IPV6_HOST_RE`, and `_SAFE_PREFIX_RE` (`lines 762-764`) are all anchored explicitly with `^...\Z`.
  - `_get_safe_graphql_port()` (`lines 767-779`): reads live `GRAPHQL_PORT` (`use_cache=False` with 1-arg fallback), validates integer `1..65535`, and falls back safely to `20212`.
  - `_is_valid_host_header()` (`lines 782-814`): enforces `1..255` length, rejects `".."`, rejects all ASCII control characters, whitespace, and non-ASCII bytes (`ord(ch) <= 32 or ord(ch) >= 127`), validates bracketed IPv6 literals via `_SAFE_IPV6_HOST_RE.fullmatch()` + stdlib `ipaddress.IPv6Address(match.group(1))` + optional port `1..65535`, and validates non-IPv6 hostnames/IPv4 + optional single `:port` (`1..65535`) via bracket-free `_SAFE_HOSTNAME_RE.fullmatch()`.
  - `_get_request_host_port()` (`lines 816-824`) & `_get_request_api_base()` (`lines 827-852`): falls back safely to `localhost:<GRAPHQL_PORT>` outside request context or on any invalid `Host`; honors `X-Forwarded-Proto` (`http`/`https`) and sanitized relative `X-Forwarded-Prefix` (rejecting `//`, `..`, `/`, and `.` segments via `all(...)` at `lines 841-848`) strictly when `request.remote_addr in {"127.0.0.1", "::1"}`.

### 3. `/mcp` In-Process Adapter Cutover, Session Isolation & Preserved Legacy Symbols
- **Status:** PASS
- **Citations:** `server/api_server/mcp_endpoint.py:423-626, 867-1027, 1057-1173`
  - `initialize` (`lines 867-903`): emits `result.instructions` advertising `netalertx://llms.txt` (or UI `/llms.txt`) and `{api_base}/openapi.json` using the same Bearer `API_TOKEN`.
  - `tools/list` (`lines 918-927`): delegates strictly to `MCP_ADAPTER.list_tools(base_url=_get_request_api_base())` (`7` tools, `< 6000` compact JSON bytes verified in `test_mcp_endpoint.py:1739-1741`).
  - `tools/call` (`lines 932-964`): normalizes `arguments: null -> {}`, rejects non-string/blank `name` and non-dict `arguments` with `-32602`, derives isolated `sess:<session_id>` (stateful) vs `auth:<sha256_prefix>` (stateless) `session_key`, dispatches in-process to `MCP_ADAPTER.call_tool(...)` with zero loopback HTTP, and maps `ToolNotFoundError` to JSON-RPC `-32601`.
  - `resources/read` (`lines 982-994`) & `prompts/get` (`lines 1012-1027`): reject non-string/blank `uri` and `name` and non-dict `arguments` with `-32602` while normalizing `arguments: null -> {}`.
  - Preserved symbols for `GET /openapi.json` and untouched legacy helper tests: `get_openapi_spec` (`line 423`), `openapi_spec` (`line 461`), `map_openapi_to_mcp_tools` (`line 489`), `find_route_for_tool` (`line 591`), and `_execute_tool` (`line 1057`).

### 4. MCP Resources, Secret Redaction & Prompt Alignment
- **Status:** PASS
- **Citations:** `server/api_server/mcp_endpoint.py:1179-1412`
  - `_list_resources()` (`lines 1196-1246`) replaces `netalertx://api/openapi.json` with `netalertx://llms.txt` (`mimeType: "text/markdown"`).
  - `_read_resource()` (`lines 1249-1305`) serves `netalertx://llms.txt` before `get_log_dir()` (`lines 1253-1267`), so it works even when `NETALERTX_LOG` is unset, substituting `http://<HOST>:<GRAPHQL_PORT>` with `_get_request_api_base()` (including trusted-proxy `https://` + `/prefix`) and `<HOST>:<GRAPHQL_PORT>` with `_get_request_host_port()`.
  - `netalertx://logs/*` (`lines 1273-1303`) enforces `os.path.realpath` containment inside `real_log_dir + os.sep` (`lines 1278-1282`) and scrubs log tails with `redact_secrets()` (`line 1293`).
  - `_get_prompt()` (`lines 1345-1412`) aligns all 3 built-in prompts (`analyze_network_health`, `investigate_device`, `troubleshoot_connectivity`) with the 7 intent tools and real parameter names (`target`, `lod`, `scope`, `action`).

### 5. `front/llms.txt`, `docs/API_MCP.md`, Tests & QA Proof Packet
- **Status:** PASS
- **Citations:** `front/llms.txt:1-56`, `docs/API_MCP.md:1-71`, `test/api_endpoints/test_mcp_endpoint.py:16-18, 1717-2222`, `docs/qa/NAX-3/*`
  - `front/llms.txt` is `56` lines (`<= 80`), contains `# For Humans`, `# For AI Agents`, and categorized `## Documentation Index`, and all `24` `https://raw.githubusercontent.com/netalertx/NetAlertX/main/docs/<FILE>.md` files exist on disk under `docs/`.
  - `docs/API_MCP.md:33-45` accurately documents all 7 intent tools, parameter names, and enum values matching `server/api_server/mcp_adapter.py:60-170`, plus stateful `Mcp-Session-Id` (`sess:<id>`) per-client isolation vs shared-token stateless `auth:<sha256_prefix>` scoping (`line 45`).
  - `test/api_endpoints/test_mcp_endpoint.py` wraps the `api_server_start` import in `warnings.catch_warnings()` (`lines 16-18`) for third-party `ldap3` `DeprecationWarning` and passes all `120` tests across the 6 MCP test files (`0` warnings under bare `pytest -W error`, `95%` coverage on `mcp_endpoint.py`, `95.31%` combined across `mcp_helpers.py`, `mcp_adapter.py`, and `mcp_endpoint.py`), including both `REMOTE_ADDR="127.0.0.1"` and `REMOTE_ADDR="::1"` trusted loopback assertions (`lines 1777-1802`).
  - Every 1-indexed line citation in `docs/qa/NAX-3/message-to-reality-checker.md` (`lines 6-23`) matches `server/api_server/mcp_endpoint.py` and `test/api_endpoints/test_mcp_endpoint.py` exactly, and `docs/qa/NAX-3/build-check.txt` confirms `py_compile`, `flake8`, `check_dependency_mirroring`, and `em/en-dash check` all exit `0`.

Verdict: APPROVED

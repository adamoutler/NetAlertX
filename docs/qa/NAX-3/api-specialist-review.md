# Backend & API Specialist Review - NAX-3

## Audit Metadata
- **Ticket:** NAX-3 (`[MCP-03] Surgical /mcp Cutover, Dynamic HOST:PORT Schema Discovery, & Cloudflare-Style llms.txt`)
- **Worktree / Branch:** `/home/adamoutler/MeatloafBot/NetAlertX-nax-3` (`nax-3` @ `ab2f93bc5`, base `b160107b6`)
- **Specialist Persona:** Backend & API Architect (Clean-Room Read-Only Audit)
- **Audit History:**
  - **Revision 1 (`6f3d2abde`):** `CHANGES_REQUESTED` - flagged 4 defects: (1) `docs/API_MCP.md:38` listed non-existent `network_probe` actions (`trigger_scan`/`run_plugin` instead of `trigger_plugin`/`scan_status`) and omitted `manage_device`/`purge_records` schema parameters; (2) `_is_valid_host_header()` and `_get_request_api_base()` used `$` instead of `\Z` (allowing trailing `\n`), permitted mid-string brackets in non-IPv6 hosts (`evil[1].com`), skipped `ipaddress.IPv6Address` validation on bracketed literals (`[::::]`), and permitted single-dot `X-Forwarded-Prefix` segments (`/.`, `/./app`); (3) `prompts/get`, `resources/read`, and `tools/call` lacked null-normalization / type guards on `arguments`, `name`, and `uri`, and `_get_prompt("investigate_device")` omitted `target='{device_id}'` on `network_probe(action='nmap')`; (4) missing regression tests for those edge cases and trusted-proxy `https://` + `/prefix` substitution on `netalertx://llms.txt`.
  - **Revision 2 (`ab2f93bc5`):** `APPROVED` - all 4 Revision 1 findings remediated cleanly with regression tests, re-synced 1-indexed proof citations, `120 passed` (`95.35%` combined coverage, `95%` on `mcp_endpoint.py`), and `0` lint/compile/typography issues.

---

## Contract Verification Matrix

### 1. Zero-Churn Boundary
- **Status:** PASS
- **Verification:** Confirmed against git worktree reflog (`b160107b6..ab2f93bc5`) and coverage statement counts that `server/api_server/mcp_helpers.py` (`204` stmts), `server/api_server/mcp_adapter.py` (`673` stmts), `server/api_server/api_server_start.py`, `server/api_server/openapi/*`, `requirements.txt`, `install/*`, `.devcontainer/*`, `test/api_endpoints/test_mcp_openapi_spec.py`, `test/api_endpoints/test_mcp_disabled_tools.py`, and `test/test_mcp_disablement.py` have `0` modifications. `check_dependency_mirroring` exits `0` (`docs/qa/NAX-3/build-check.txt:5-7`).

### 2. Dynamic `<HOST>:<PORT>` Discovery & Spoof/Injection Hardening
- **Status:** PASS
- **Citations:** `server/api_server/mcp_endpoint.py:763-853`
  - `_get_safe_graphql_port()` (`lines 768-780`): reads live `GRAPHQL_PORT` (`use_cache=False` with 1-arg fallback), validates integer `1..65535`, and falls back safely to `20212`.
  - `_is_valid_host_header()` (`lines 783-815`): enforces `1..255` length, rejects `".."`, rejects all ASCII control characters, whitespace, and non-ASCII bytes (`ord(ch) <= 32 or ord(ch) >= 127`), validates bracketed IPv6 literals via `\Z`-anchored `_SAFE_IPV6_HOST_RE.fullmatch()` + stdlib `ipaddress.IPv6Address(match.group(1))` + optional port `1..65535`, and validates non-IPv6 hostnames/IPv4 + optional single `:port` (`1..65535`) via bracket-free `\Z`-anchored `_SAFE_HOSTNAME_RE.fullmatch()`.
  - `_get_request_host_port()` (`lines 817-825`) & `_get_request_api_base()` (`lines 828-853`): falls back safely to `localhost:<GRAPHQL_PORT>` outside request context or on any invalid `Host`; honors `X-Forwarded-Proto` (`http`/`https`) and sanitized relative `X-Forwarded-Prefix` (rejecting `//`, `..`, `/`, and `.` segments) strictly when `request.remote_addr in {"127.0.0.1", "::1"}`.

### 3. `/mcp` In-Process Adapter Cutover, Session Isolation & Preserved Legacy Symbols
- **Status:** PASS
- **Citations:** `server/api_server/mcp_endpoint.py:424-627, 868-1028, 1058-1174`
  - `initialize` (`lines 868-904`): emits `result.instructions` advertising `netalertx://llms.txt` (or UI `/llms.txt`) and `{api_base}/openapi.json` using the same Bearer `API_TOKEN`.
  - `tools/list` (`lines 919-928`): delegates strictly to `MCP_ADAPTER.list_tools(base_url=_get_request_api_base())` (`7` tools, `< 6000` compact JSON bytes verified in `test_mcp_endpoint.py:1735-1737`).
  - `tools/call` (`lines 933-965`): normalizes `arguments: null -> {}`, rejects non-string/blank `name` and non-dict `arguments` with `-32602`, derives isolated `sess:<session_id>` (stateful) vs `auth:<sha256_prefix>` (stateless) `session_key`, dispatches in-process to `MCP_ADAPTER.call_tool(...)` with zero loopback HTTP, and maps `ToolNotFoundError` to JSON-RPC `-32601`.
  - `resources/read` (`lines 983-995`) & `prompts/get` (`lines 1013-1028`): reject non-string/blank `uri` and `name` and non-dict `arguments` with `-32602` while normalizing `arguments: null -> {}`.
  - Preserved symbols for `GET /openapi.json` and untouched legacy helper tests: `get_openapi_spec` (`line 424`), `openapi_spec` (`line 462`), `map_openapi_to_mcp_tools` (`line 490`), `find_route_for_tool` (`line 592`), and `_execute_tool` (`line 1058`).

### 4. MCP Resources, Secret Redaction & Prompt Alignment
- **Status:** PASS
- **Citations:** `server/api_server/mcp_endpoint.py:1180-1413`
  - `_list_resources()` (`lines 1197-1247`) replaces `netalertx://api/openapi.json` with `netalertx://llms.txt` (`mimeType: "text/markdown"`).
  - `_read_resource()` (`lines 1250-1306`) serves `netalertx://llms.txt` before `get_log_dir()` (`lines 1254-1268`), so it works even when `NETALERTX_LOG` is unset, substituting `http://<HOST>:<GRAPHQL_PORT>` with `_get_request_api_base()` (including trusted-proxy `https://` + `/prefix`) and `<HOST>:<GRAPHQL_PORT>` with `_get_request_host_port()`.
  - `netalertx://logs/*` (`lines 1274-1304`) enforces `os.path.realpath` containment inside `real_log_dir + os.sep` (`lines 1279-1283`) and scrubs log tails with `redact_secrets()` (`line 1294`).
  - `_get_prompt()` (`lines 1346-1413`) aligns all 3 built-in prompts (`analyze_network_health`, `investigate_device`, `troubleshoot_connectivity`) with the 7 intent tools and real parameter names (`target`, `lod`, `scope`, `action`).

### 5. `front/llms.txt`, `docs/API_MCP.md`, Tests & QA Proof Packet
- **Status:** PASS
- **Citations:** `front/llms.txt:1-56`, `docs/API_MCP.md:1-71`, `test/api_endpoints/test_mcp_endpoint.py:1713-2202`, `docs/qa/NAX-3/*`
  - `front/llms.txt` is `56` lines (`<= 80`), contains `# For Humans`, `# For AI Agents`, and categorized `## Documentation Index`, and all `24` `https://raw.githubusercontent.com/netalertx/NetAlertX/main/docs/<FILE>.md` files were verified on disk under `docs/`.
  - `docs/API_MCP.md:33-41` accurately documents all 7 intent tools, parameter names, and enum values matching `server/api_server/mcp_adapter.py:60-170`, plus Streamable HTTP architecture, dynamic discovery, 2-stage `purge_records` session isolation, `MCP_DISABLED_TOOLS`, `CORS_ORIGINS`, and `GET /openapi.json` coexistence.
  - `test/api_endpoints/test_mcp_endpoint.py` passes `120` tests (`0` warnings, `95%` coverage on `mcp_endpoint.py`, `95.35%` combined across `mcp_helpers.py`, `mcp_adapter.py`, and `mcp_endpoint.py`), covering dynamic `Host`, trusted vs untrusted `X-Forwarded-*`, CRLF/newline/mid-bracket/invalid-IPv6 `Host` rejection, dot-segment `X-Forwarded-Prefix` rejection, forwarded `https://` + `/app` rendering on `netalertx://llms.txt`, `-32601` on all 8 unbound dangerous tools, `redact_secrets()` + `../../` traversal blocking on `netalertx://logs/*`, 2-stage `purge_records` cross-session isolation, and JSON-RPC parameter type validation.
  - Every 1-indexed line citation in `docs/qa/NAX-3/message-to-reality-checker.md` (`lines 6-13`) was verified exact against `server/api_server/mcp_endpoint.py`, and zero em-dashes or en-dashes exist across all target and QA files (`docs/qa/NAX-3/build-check.txt:8-10`).

Verdict: APPROVED

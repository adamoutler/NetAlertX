# NAX-1 Reality Checker Proof Packet

## Ticket Summary
**NAX-1:** `[MCP-01] Minimal MCP Helpers Module (mcp_helpers.py: Compact YAML, Device Resolver, & 2-Stage Purge Store)`

## Requirement-to-File & Line Mapping

1. **100% Python Stdlib Implementation (`server/api_server/mcp_helpers.py`, lines 1-342, zero external dependencies)**
   - Imports (`server/api_server/mcp_helpers.py:3-14`): strictly Python stdlib (`__future__`, `hashlib`, `hmac`, `html`, `ipaddress`, `json`, `re`, `secrets`, `threading`, `time`, `typing.Any`) plus lazy `from models.device_instance import DeviceInstance` (`lines 201-203`).
   - `prune_empty(value: Any) -> Any` (`server/api_server/mcp_helpers.py:53-71`, with `_EMPTY_SENTINELS` at `line 16` and `_is_empty_val` at `lines 41-50`): Recursively strips `None`, `""`, `[]`, `{}`, `"dont_force"`, `"default"`, and `"(unknown)"` while preserving `0`, `0.0`, `False`, and `True`.
   - `dump_compact_yaml(data: Any) -> str` (`server/api_server/mcp_helpers.py:137-142`, `_yaml_scalar` at `lines 74-84`, `_dump_node` at `lines 91-134`): Prunes empty sentinels, renders 2-space indented anchor-free YAML, emits inline flow arrays `[a, b]` (`<= 100` chars), emits 1-line inline YAML maps `- {mac: "aa:bb:cc:dd:ee:ff", ip: 192.168.1.5, status: online, name: Router}` for flat summary rows (`<= 6` scalar keys), emits literal block scalars (`|`) for multiline strings, and JSON-double-quotes strings containing `:` (YAML 1.1 MAC hex safety), special YAML characters, numeric-looking strings, leading/trailing whitespace, control characters, and YAML reserved words (`true`, `false`, `null`, `yes`, `no`, `on`, `off`, `~`).
   - `clean_text(raw: Any, max_len: int = 500) -> str` (`server/api_server/mcp_helpers.py:145-163`, regexes at `lines 21-30`): Strips NetAlertX favorite badge HTML (`<span class="text-yellow">&#9733</span>&nbsp;`), unescapes HTML entities (up to 3 passes), strips ASCII control chars except `\n` and `\t` prior to tag/URI/handler stripping (preventing null-byte filter bypasses), removes `<script>`, `<style>`, and `<svg>` blocks plus remaining HTML/SVG tags, strips `javascript:`/`vbscript:`/`data:` URIs and `on*=` event handlers, normalizes spaces without clobbering `\t`, and truncates at `max_len`.
   - `redact_secrets(text: str) -> str` (`server/api_server/mcp_helpers.py:166-175`, regexes at `lines 31-38`): Scrubs URL `user:pass@` userinfo, URL query credentials (`token=`, `api_token=`, `access_token=`, `password=`, `secret=`, `apikey=`, `key=`), `Bearer`/`Basic` values, and unquoted/quoted/JSON secret assignments (`*_PASS*`, `*_TOKEN*`, `*_SECRET*`, `*_KEY*`, `API_TOKEN`, `SHA256*`, `WEBHOOK_URL*`) to `<redacted>`.
   - `resolve_device(target: str, device_repo: Any = None, allow_latest: bool = True) -> dict[str, Any]` (`server/api_server/mcp_helpers.py:196-276`, `_parse_ip` at `lines 178-184`, `_candidate_summary` at `lines 187-193`): Enforces strict 5-step precedence: (1) `"latest"` rejected fail-closed when `allow_latest=False`, (2) normalized MAC or `"internet"`, (3) canonical `ipaddress.ip_address` IPv4/IPv6 match (`devLastIP`, `devPrimaryIPv4`, `devPrimaryIPv6`) preferring `devPresentLastScan == 1` and failing closed with top-5 candidate list if `>1` online MACs share the IP, (4) case-insensitive exact `devName` / `devFQDN`, (5) unique case-insensitive substring on `devName` / `devFQDN` failing closed with top-5 candidates when `>1` match or `device_not_found` when `0`.
   - `PendingPurgeStore(max_pending: int = 32, ttl_seconds: int = 120)` (`server/api_server/mcp_helpers.py:279-342`): Thread-safe (`threading.Lock`) bounded store with per-instance 32-byte random HMAC-SHA256 secret, oldest-entry eviction at `max_pending=32`, `issue()` challenge minting, and single-use `consume()` verification via `hmac.compare_digest` over `(request_id, action, target_key, session_key, confirm_phrase)`.

2. **Unit Test Suite (`test/api_endpoints/test_mcp_helpers.py`, lines 1-248)**
   - 15 test suites/methods (`TestPruneEmpty`, `TestDumpCompactYaml`, `TestCleanText`, `TestRedactSecrets`, `TestResolveDevice`, `TestPendingPurgeStore`) covering positive, negative/security, and boundary conditions (`95.85%` coverage, `0` failures, `0` warnings under `-W error`).

## Forensic Verification Artifacts (`docs/qa/NAX-1/`)
1. `docs/qa/NAX-1/git-diff.patch` - Commit-scoped unified diff of `server/api_server/mcp_helpers.py` and `test/api_endpoints/test_mcp_helpers.py`.
2. `docs/qa/NAX-1/unit-test-results.txt` - Verbatim `pytest --cov=api_server.mcp_helpers --cov-report=term-missing --cov-fail-under=95 -W error` output (`15 passed`, `95.85%` coverage).
3. `docs/qa/NAX-1/build-check.txt` - Verbatim `py_compile` and `flake8 --max-line-length=180` exit-0 check.
4. `docs/qa/NAX-1/api-specialist-review.md` - Native `backend-architect` clean-room `APPROVED` review.
5. `docs/qa/NAX-1/ui-specialist-review.md` - Literal `N/A - Non-UI Ticket`.
6. `docs/qa/NAX-1/message-to-reality-checker.md` - This requirement-to-file/line traceability document.
7. `docs/qa/NAX-1/changed-files-manifest.txt` - `sha256sum` manifest across touched files and QA proof packet passing `sha256sum -c`.

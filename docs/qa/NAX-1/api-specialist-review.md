# Backend & API Specialist Review: NAX-1

**Ticket:** NAX-1 - Shared Stdlib MCP Helpers (`mcp_helpers.py`)
**Reviewer:** Backend Architect (Clean-Room Specialist Audit)
**Verdict: APPROVED**

## Scope Audited
- `server/api_server/mcp_helpers.py` (342 lines)
- `test/api_endpoints/test_mcp_helpers.py` (248 lines)
- `docs/qa/NAX-1/unit-test-results.txt` (15 passed, 0 failed, 0 warnings, 95.85% coverage)
- `docs/qa/NAX-1/build-check.txt` (`py_compile` and `flake8 --max-line-length=180`: `EXIT 0`)

## Contract Verification Summary

1. **100% Python Stdlib Only (Zero External Packages) - PASS**
   - `server/api_server/mcp_helpers.py:3-14` imports strictly from the Python standard library (`__future__`, `hashlib`, `hmac`, `html`, `ipaddress`, `json`, `re`, `secrets`, `threading`, `time`, `typing.Any`), with a lazy internal repository fallback (`from models.device_instance import DeviceInstance`) at `server/api_server/mcp_helpers.py:201-203`.

2. **`prune_empty()` Recursive Sentinel Stripping & Falsy Preservation - PASS**
   - `server/api_server/mcp_helpers.py:16, 41-50, 53-71` strips `None`, `""`, `[]`, `{}`, `"dont_force"`, `"default"`, and `"(unknown)"` across nested dicts, lists, and tuples while explicitly preserving `0`, `0.0`, `False`, and `True` (`lines 44-45, 55-56`).
   - Verified by `TestPruneEmpty` in `test/api_endpoints/test_mcp_helpers.py:19-49`.

3. **`dump_compact_yaml()` Compact Anchor-Free YAML & YAML 1.1 Quoting Safety - PASS**
   - `server/api_server/mcp_helpers.py:17-19, 74-84, 87-88, 91-134, 137-142` prunes inputs first (`line 139`), enforces 2-space indentation (`lines 100, 107, 110, 125, 127`), emits inline flow arrays `[a, b]` (`lines 101-104`), renders 1-line inline YAML maps `- {mac: "aa:bb:cc:dd:ee:ff", ip: 192.168.1.5, ...}` for flat summary rows with `1 <= len(item) <= 6` scalar keys (`lines 117-121`), and formats multiline strings as literal block scalars (`|`) (`lines 97-100, 122-125`).
   - `_yaml_scalar()` (`lines 74-84`) double-quotes via `json.dumps(..., ensure_ascii=False)` any string containing `:` (protecting YAML 1.1 sexagesimal/MAC hex values), special YAML characters (`_YAML_SPECIAL` at `line 18`), numeric-looking strings (`_NUM_RE` at `line 19`), leading/trailing whitespace or control characters (`line 82`), and YAML 1.1/1.2 reserved words (`_YAML_RESERVED` at `line 17`, including `true`, `false`, `null`, `yes`, `no`, `on`, `off`, `~`).
   - Verified by `TestDumpCompactYaml` in `test/api_endpoints/test_mcp_helpers.py:51-104`.

4. **`clean_text()` HTML, XSS, Favorite Badge, and Control-Character Sanitization - PASS**
   - `server/api_server/mcp_helpers.py:21-30, 145-163` handles `None` safely, strips NetAlertX favorite badge HTML (`<span class="text-yellow">&#9733</span>&nbsp;`) via `_FAV_BADGE_RE` (`lines 21-24, 150`), performs bounded multi-pass `html.unescape()` (`lines 151-155`), strips ASCII control characters `0x00-0x08`, `0x0B-0x1F` (including `\r`), and `0x7F` while preserving `\n` and `\t` (`lines 29, 156`) *prior* to tag/URI/handler filtering (preventing null-byte filter-reassembly bypasses), removes `<script>`, `<style>`, and `<svg>` blocks (`lines 25, 157`), strips remaining HTML/SVG tags (`lines 26, 158`), strips `javascript:`, `vbscript:`, and `data:` URIs (`lines 27, 159`) and `on*=` event handlers (`lines 28, 160`), normalizes `\xa0` and repeated spaces without clobbering `\t` (`lines 30, 161-162`), and truncates to `max_len` (`line 163`).
   - Verified by `TestCleanText` in `test/api_endpoints/test_mcp_helpers.py:106-114`.

5. **`redact_secrets()` Multi-Format Credential Scrubbing - PASS**
   - `server/api_server/mcp_helpers.py:31-38, 166-175` scrubs URL `user:pass@` userinfo across arbitrary URI schemes (`http://`, `https://`, `mqtt://`, etc.) (`lines 31, 171`), query credentials (`api_token`, `access_token`, `token`, `password`, `secret`, `apikey`, `key`) without consuming surrounding quotes/brackets (`lines 32, 172`), `Bearer`/`Basic` authorization tokens (`lines 33, 173`), and unquoted, single/double-quoted, or JSON-serialized secret assignments (`*_PASS*`, `*_TOKEN*`, `*_SECRET*`, `*_KEY*`, `API_TOKEN`, `SHA256*`, `WEBHOOK_URL*`) (`lines 34-38, 174`) to `<redacted>`.
   - Verified by `TestRedactSecrets` in `test/api_endpoints/test_mcp_helpers.py:116-142`.

6. **`resolve_device()` Strict 5-Step Precedence & Fail-Closed Disambiguation - PASS**
   - `server/api_server/mcp_helpers.py:178-184, 187-193, 196-276` rejects empty/non-string targets (`lines 198-199`) and enforces strict 5-step resolution order:
     1. `"latest"` rejected fail-closed (`latest_not_allowed`) when `allow_latest=False` (`lines 205-212`).
     2. Normalized colon-delimited lowercase MAC or `"internet"` (`lines 214-221`).
     3. Canonical `ipaddress.ip_address` IPv4/IPv6 matching across `devLastIP`, `devPrimaryIPv4`, and `devPrimaryIPv6`, preferring `devPresentLastScan == 1` and failing closed with `ambiguous_target` and top-5 `_candidate_summary` entries (`pool[:5]`) when `>1` online (or `>1` total offline) devices match (`lines 178-184, 224-246`).
     4. Case-insensitive exact match on raw/cleaned `devName` or `devFQDN`, failing closed with top-5 candidates on `>1` matches (`lines 248-261`).
     5. Case-insensitive unique substring match on cleaned `devName` or `devFQDN`, failing closed with top-5 candidates on `>1` matches (`lines 263-276`).
   - Verified by `TestResolveDevice` in `test/api_endpoints/test_mcp_helpers.py:144-205`.

7. **`PendingPurgeStore` Thread-Safe Bounded HMAC-SHA256 Confirmation Store - PASS**
   - `server/api_server/mcp_helpers.py:279-342` defaults to `max_pending=32` and `ttl_seconds=120` (`line 282`), synchronizes all mutations under `threading.Lock()` (`lines 286, 301, 331`), prunes expired challenges and evicts the oldest entry when at capacity (`lines 293-296, 302-305`), binds 32-byte `secrets.token_bytes(32)` HMAC-SHA256 signatures over `(request_id, action, target_key, session_key, confirm_phrase)` (`lines 285, 289-291, 308`), verifies with constant-time `hmac.compare_digest` (`lines 338-340`), and atomically deletes consumed entries to block replay (`line 341`).
   - Verified by `TestPendingPurgeStore` in `test/api_endpoints/test_mcp_helpers.py:207-248`.

8. **Test Coverage, Zero-Warning Execution, Lint, and Typography Hygiene - PASS**
   - `docs/qa/NAX-1/unit-test-results.txt:6-19`: 15 passed, 0 failed, 0 warnings, `95.85%` coverage (`>=95%` threshold met).
   - `docs/qa/NAX-1/build-check.txt:1-5`: `py_compile` and `flake8` passed with `EXIT 0`.
   - Zero em-dashes (`U+2014`) and zero en-dashes (`U+2013`) in any implementation, test, or QA artifact.

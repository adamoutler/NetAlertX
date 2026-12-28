# Backend & API Specialist Review: NAX-1

**Ticket:** NAX-1 - Shared Stdlib MCP Helpers (`mcp_helpers.py`)
**Reviewer:** Backend Architect (Clean-Room Specialist Audit)
**Verdict: APPROVED**

## Audited Artifacts
- `server/api_server/mcp_helpers.py` (276 lines)
- `test/api_endpoints/test_mcp_helpers.py` (317 lines, 19 unit tests)
- `docs/qa/NAX-1/unit-test-results.txt` (19 passed in 0.15s, 0 failed, 0 warnings, 96.08% coverage)
- `docs/qa/NAX-1/build-check.txt` (`py_compile` + `flake8 --max-line-length=180` exit 0)
- `docs/qa/NAX-1/message-to-reality-checker.md` (1-indexed line citations verified exact)

## Audit Revision History
- **Initial Audit (Revision 1 - `CHANGES_REQUESTED` -> Fixed):** Identified 6 defects across favorite badge HTML stripping (`<span class="text-yellow">&#9733</span>&nbsp;`), `\r` stripping and `\t` preservation, control-character filter-ordering bypasses and `<svg>` block removal in `clean_text()`, JSON/quoted secret key redaction and non-HTTP URL userinfo in `redact_secrets()`, canonical IPv6 comparison in `resolve_device()`, and missing edge-case unit tests. All 6 were resolved.
- **Adversarial Hardening Audit (Revision 2b - `APPROVED`):** Verified fixes for all 4 adversarial findings plus boundary/quoting hardening:
  1. Multiline YAML block scalars (`_emit_block_scalar`, `mcp_helpers.py:82-87`) now emit explicit `|2` indentation indicators when leading spaces/tabs or leading newlines are present, omit trailing whitespace on blank lines, and fall back to `json.dumps` double-quoted scalars when control characters (`_CTRL_RE`) appear in multiline text.
  2. `redact_secrets()` (`mcp_helpers.py:33-39, 146-159`) now redacts composite `Bearer`/`Basic` tokens containing `:`, `|`, or `@`, enforces left/right identifier boundaries (`(?<![A-Za-z0-9_])` and `\b`) so benign flags like `BYPASS=0` are preserved, and scrubs bare keys (`PASSWORD`, `PASS`, `TOKEN`, `SECRET`, `APIKEY`) as well as single/double-quoted secret values containing spaces, commas, or escaped quotes without corrupting delimiters.
  3. `resolve_device()` (`mcp_helpers.py:173-176, 183-227`) now rejects sentinel targets (`(unknown)`, `dont_force`, `default`) fail-closed with `invalid_target`, hydrates matched rows consistently via `_hydrate_row()` across all 5 steps, prefers a unique online device on exact-name ties, and excludes `_EMPTY_SENTINELS` from substring matching.
  4. `PendingPurgeStore` (`mcp_helpers.py:230-276`) now validates `max_pending >= 1` and `ttl_seconds >= 0` (rejecting booleans/invalid types with `ValueError`), validates non-empty string inputs in `issue()` and `consume()` (returning `invalid_input` fail-closed on `None`/non-strings), and strips internal `"sig"` from `consume()` results.

## Contract Verification Matrix

1. **100% Python Stdlib Only (Zero External Packages) - PASS**
   - `server/api_server/mcp_helpers.py:3-14` imports exclusively from the Python standard library (`__future__`, `hashlib`, `hmac`, `html`, `ipaddress`, `json`, `re`, `secrets`, `threading`, `time`, `typing.Any`), with a lazy internal model import (`from models.device_instance import DeviceInstance`) at `server/api_server/mcp_helpers.py:188-190`.

2. **`prune_empty()` Sentinel Stripping & Falsy Value Preservation - PASS**
   - `server/api_server/mcp_helpers.py:16, 42-49, 52-62` recursively strips `None`, `""`, `[]`, `{}`, `"dont_force"`, `"default"`, and `"(unknown)"` across dicts, lists, and tuples while preserving `0`, `0.0`, `False`, and `True`.
   - Verified in `test/api_endpoints/test_mcp_helpers.py:21-50`.

3. **`dump_compact_yaml()` Compact 2-Space YAML & YAML 1.1 Safety - PASS**
   - `server/api_server/mcp_helpers.py:17-19, 65-75, 78-79, 82-87, 90-121, 124-129` prunes empty fields (`line 126`), formats 2-space indentation (`lines 101, 116`), inline flow arrays `[a, b]` (`lines 98-99`), 1-line inline YAML maps `- {mac: "aa:bb:cc:dd:ee:ff", ip: 192.168.1.5, ...}` for flat summary rows with `1..6` scalar keys (`lines 108-112`), and indentation-safe literal block scalars (`|` / `|2`, with `json.dumps` fallback for embedded control chars) (`lines 82-87, 96-97, 113-114`).
   - `_yaml_scalar()` (`lines 65-75`) double-quotes strings containing `:` (YAML 1.1 MAC hex safety), special YAML characters (`line 18`), numeric-looking strings (`line 19`), leading/trailing whitespace or control characters (`line 73`), and YAML reserved words (`line 17`: `true`, `false`, `null`, `yes`, `no`, `on`, `off`, `~`, etc.).
   - Verified in `test/api_endpoints/test_mcp_helpers.py:53-119`.

4. **`clean_text()` HTML, XSS, Favorite Badge, and Control-Character Hygiene - PASS**
   - `server/api_server/mcp_helpers.py:21-30, 132-143` strips NetAlertX favorite badge HTML (`<span class="text-yellow">&#9733</span>&nbsp;`) (`lines 21-24, 136`), runs up to 3 `html.unescape()` passes (`lines 137-140`), strips ASCII control chars except `\n` and `\t` (`_CTRL_RE` at `lines 29, 141`) prior to stripping `<script>`/`<style>`/`<svg>` blocks, HTML/SVG tags, `javascript:`/`vbscript:`/`data:` URIs, and `on*=` event handlers (`lines 25-28, 141-142`), collapses spaces while preserving `\n` and `\t`, and truncates at `max_len` (`line 143`).
   - Verified in `test/api_endpoints/test_mcp_helpers.py:121-129`.

5. **`redact_secrets()` Multi-Format Credential Scrubbing - PASS**
   - `server/api_server/mcp_helpers.py:31-39, 146-159` scrubs URL `user:pass@` userinfo across schemes (`lines 31, 156`), URL query credentials (`token=`, `api_token=`, `password=`, `secret=`, `apikey=`, `key=`) (`lines 32, 157`), standard and composite `Bearer`/`Basic` credentials (`lines 33, 158`), and word-boundary-safe unquoted, single/double-quoted (including spaces/commas), and JSON secret assignments (`*_PASS*`, `*_TOKEN*`, `*_SECRET*`, `*_KEY*`, `API_TOKEN`, `PASSWORD`, `PASS`, `TOKEN`, `SECRET`, `APIKEY`, `*SHA256*`, `*WEBHOOK_URL*`) (`lines 34-39, 146-149, 159`) to `<redacted>` while leaving `BYPASS=0` untouched.
   - Verified in `test/api_endpoints/test_mcp_helpers.py:131-172`.

6. **`resolve_device()` Strict 5-Step Precedence & Fail-Closed Disambiguation - PASS**
   - `server/api_server/mcp_helpers.py:162-180, 183-227` rejects empty, non-string, and sentinel targets (`lines 185-186`), hydrates matched rows uniformly via `_hydrate_row()` (`lines 173-176`), and enforces strict 5-step precedence:
     1. `"latest"` rejected fail-closed (`latest_not_allowed`) when `allow_latest=False` (`lines 191-200`).
     2. Normalized lowercase colon-separated MAC or `"internet"` (`lines 201-210`).
     3. Canonical `ipaddress.ip_address` IPv4/IPv6 match across `devLastIP`, `devPrimaryIPv4`, and `devPrimaryIPv6`, preferring `devPresentLastScan == 1` and failing closed with top-5 candidates (`pool[:5]`) on `>1` online (or `>1` offline) matches (`lines 212-217`).
     4. Case-insensitive exact `devName`/`devFQDN` match, preferring a unique online match and failing closed with top-5 candidates on ties (`lines 219-223`).
     5. Case-insensitive unique substring match on non-sentinel cleaned `devName` or `devFQDN`, failing closed with top-5 candidates on `>1` matches (`lines 224-227`).
   - Verified in `test/api_endpoints/test_mcp_helpers.py:174-262`.

7. **`PendingPurgeStore` Thread-Safe Bounded HMAC-SHA256 Confirmation Store - PASS**
   - `server/api_server/mcp_helpers.py:230-276` enforces `max_pending >= 1` (default `32`) and `ttl_seconds >= 0` (default `120`) (`lines 233-237`), guards state with `threading.Lock()` (`lines 239, 249, 267`), evicts expired and oldest entries at capacity (`lines 250-253`), signs `(request_id, action, target_key, session_key, confirm_phrase)` with 32-byte `secrets.token_bytes(32)` HMAC-SHA256 (`lines 239, 241-242, 258`), validates non-empty string arguments fail-closed (`lines 246-247, 264-265`), verifies via `hmac.compare_digest` (`line 273`), pops consumed entries (`line 275`), and omits `"sig"` from returned entries (`line 276`).
   - Verified in `test/api_endpoints/test_mcp_helpers.py:264-317`.

8. **Coverage, Warnings, Lint, and Typography - PASS**
   - `docs/qa/NAX-1/unit-test-results.txt:7-38`: 19 passed, 0 failed, 0 warnings, `96.08%` coverage (`>=95%` required).
   - `docs/qa/NAX-1/build-check.txt`: `py_compile` and `flake8 --max-line-length=180` exit 0.
   - Zero em-dashes (`U+2014`) and zero en-dashes (`U+2013`) in any audited file.

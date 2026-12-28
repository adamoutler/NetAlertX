# NAX-1 Revision 2b - Reality-Checker Proof Packet

All 5 findings from the clean-room reality-checker review (Grade B- / NEEDS_WORK) and pre-review catches have been fixed and verified in `server/api_server/mcp_helpers.py` (276 lines) and `test/api_endpoints/test_mcp_helpers.py`.

## Requirement-to-File/Line Map (`server/api_server/mcp_helpers.py`)

1. **`prune_empty(value)` (lines 52-62, helper `_is_empty_val` lines 42-49):**
   - Recursively strips empty/sentinel values (`""`, `"dont_force"`, `"default"`, `"(unknown)"`, `None`, `[]`, `{}`) while preserving `0`, `0.0`, `False`, and `True`.
2. **`dump_compact_yaml(data)` (lines 124-129, helpers `_yaml_scalar` lines 65-75, `_is_flat_scalar` lines 78-79, `_emit_block_scalar` lines 82-87, `_dump_node` lines 90-121):**
   - Control characters other than `\n` and `\t` (`_CTRL_RE`, line 29) fall back to `json.dumps(v, ensure_ascii=False)` single-line double-quoted YAML scalars.
   - Clean multiline strings with leading spaces/tabs on the first non-empty line or leading `\n` emit `|2`; others emit `|`, preserving blank lines without trailing spaces.
3. **`clean_text(raw, max_len=500)` (lines 132-143):**
   - Unescapes HTML, strips favorite star badges, tags, `<script>`/`<style>`/`<svg>`, dangerous URIs, `on*=` handlers, control chars, normalizes whitespace, and truncates.
4. **`redact_secrets(text)` (lines 152-159, `_AUTH_HDR_RE` line 33, `_ASSIGN_SECRET_RE` lines 34-39, `_redact_assign` lines 146-149):**
   - `_AUTH_HDR_RE` redacts composite `Bearer` and `Basic` credentials containing `:`, `|`, or `@`.
   - `_ASSIGN_SECRET_RE` uses `(?<![A-Za-z0-9_])` and `\b` boundaries so `BYPASS=0` is untouched, and redacts double-quoted (with spaces/commas), single-quoted, and unquoted secret values across env, INI/YAML, and JSON without consuming quotes, `&`, commas, or braces.
5. **`resolve_device(target, device_repo=None, allow_latest=True)` (lines 183-227, helpers `_parse_ip` lines 162-166, `_candidate_summary` lines 169-170, `_hydrate_row` lines 173-176, `_ambiguous` lines 179-180):**
   - Rejects sentinel targets (`(unknown)`, `dont_force`, `default`) fail-closed with `invalid_target` (lines 185-186).
   - Uses `_hydrate_row(row, device_repo)` consistently across all 5 steps (`latest`, `mac`, `ip`, `name`, `substring`).
   - Step 4 (`name`) prefers a single online (`devPresentLastScan == 1`) device when 1 online + offline rows share the exact name, failing closed with top-5 candidates otherwise.
   - Step 5 (`substring`) ignores sentinel `devName` values (`_EMPTY_SENTINELS`).
6. **`PendingPurgeStore` (lines 230-276: `__init__` lines 233-239, `_sign` lines 241-242, `issue` lines 244-260, `consume` lines 262-276):**
   - `__init__` validates `max_pending >= 1` and `ttl_seconds >= 0` (rejecting booleans/invalid types with `ValueError`).
   - `issue` and `consume` validate non-empty string parameters; `consume` returns `{"ok": False, "error": "invalid_input", ...}` on non-string/`None` inputs without raising `TypeError`.
   - `consume` strips internal `"sig"` from the returned `entry` dict (line 276).

## Verification Results

- `docs/qa/NAX-1/unit-test-results.txt`: 19 passed in 0.23s, 96.08% coverage, 0 warnings under `-W error`.
- `docs/qa/NAX-1/build-check.txt`: `py_compile` + `flake8 --max-line-length=180` exited 0 (`BUILD_CHECK_PASS`).

# Integration Agent Reality-Based Report

## Reality Check Validation
- **Ticket / Revision:** `NAX-4` (Revision 13, non-UI ticket)
- **Audit Mode:** Independent clean-room passive forensic read-only review (`read_file` only; no files modified, no subagents spawned, no live URLs visited).
- **Primary Source & Cross-Reference Files Read Directly:**
  - `server/api_server/mcp_adapter.py` (lines 1-1489, full read)
  - `test/api_endpoints/test_mcp_adapter.py` (lines 1-1657, full read)
  - `server/api_server/nettools_endpoint.py` (lines 1-416, full read)
  - `server/api_server/logs_endpoint.py` (lines 1-62, full read)
  - `server/api_server/mcp_helpers.py` (lines 1-306, full read)
  - `server/models/device_instance.py` (lines 1-600)
  - `server/db/authoritative_handler.py` (lines 1-100)
  - `server/api_server/mcp_endpoint.py` (lines 1-200)
- **7-File Passive Proof Packet Read Directly (`docs/qa/NAX-4/`):**
  - `git-diff.patch` (lines 1-2099, full read)
  - `unit-test-results.txt` (lines 1-28, full read)
  - `build-check.txt` (lines 1-49, full read)
  - `api-specialist-review.md` (lines 1-29, full read)
  - `ui-specialist-review.md` (line 1: `N/A - Non-UI Ticket`)
  - `message-to-reality-checker.md` (lines 1-38, full read)
  - `changed-files-manifest.txt` (lines 1-8, full read)
- **Read-Only Harness Limitations (Explicit):** No shell tool is available in this harness, so `sha256sum`, `pytest`, `flake8`, `py_compile`, `check_dependency_mirroring.py`, `git diff HEAD`, and `git status --short` could not be re-executed live. All claims were verified structurally and mathematically against the primary source files and committed proof packet artifacts.
- **QA Cross-Validation:** Confirmed. Builder specialist reviews do not make a fantasy "zero issues found" claim; `api-specialist-review.md:29` explicitly carries forward 8 scoped non-blocking observations. All AST line citations in `api-specialist-review.md` and `message-to-reality-checker.md` match the actual primary source lines verbatim.

## Complete System Evidence
- **Visual Documentation:** N/A - Non-UI Ticket (`docs/qa/NAX-4/ui-specialist-review.md:1`).
- **Diff Consistency (`git-diff.patch` vs Live Target Files):** Spot-checked key hunks across both target files (`git-diff.patch:27-39` == `mcp_adapter.py:77-88`; `552-564` == `766-778`; `567-574` == `781-788`; `1064` == `test_mcp_adapter.py:401`; `1254` == `812`; `1260` == `818`; `1296` == `854`; `1438` == `996`; `1728` == `1286`; `1739` == `1297`). Exact alignment.
- **Test & Coverage Math (`docs/qa/NAX-4/unit-test-results.txt`):**
  - Command recorded at line 1 with `-W error`, `--cov=api_server.mcp_adapter`, `--cov-fail-under=95`, `0` warnings, `EXIT_CODE=0`.
  - Test counts reconcile exactly: `22 + 19 + 26 + 2 + 4 + 56 = 129 passed in 12.56s`. All 19 `def test_` functions in `test/api_endpoints/test_mcp_adapter.py` were counted individually (lines `158, 188, 205, 212, 229, 251, 285, 351, 381, 405, 437, 475, 566, 649, 934, 992, 1172, 1252, 1365`).
  - Coverage math reconciles exactly: `1121` statements, `11` missed lines (`314-315` [2], `336` [1], `783` [1], `966` [1], `1205` [1], `1240` [1], `1363-1366` [4] = 11 total), `(1121 - 11) / 1121 = 99.02%` (threshold `>=95%`).
- **Build, Lint, Wire Budget, Dash, Zero-Churn (`docs/qa/NAX-4/build-check.txt`):**
  - `PY_COMPILE_EXIT=0` (line 7), `FLAKE8_EXIT=0` (line 10), `DEP_MIRROR_EXIT=0` (line 14), `WIRE_LIST_BYTES: 4224` and `WIRE_ENVELOPE_BYTES: 4268` (`< 6000`, `TOOL_COUNT: 7`, lines 30-33), `DASH_CHECK=OK` (line 36), `ZERO_CHURN_EXIT=0` (line 40).
  - Honest git status reporting (`tracked_modified_vs_head`, lines 41-49): only `server/api_server/mcp_adapter.py` and `test/api_endpoints/test_mcp_adapter.py` modified vs `HEAD`, plus untracked `docs/qa/NAX-4/`.
- **What the System Actually Delivers:** A hardened 7-tool in-process NetAlertX MCP surface adapter with strict allowlisting, descriptor-relative log jailing, fail-closed secret/immutability detection, AST-verified atomic config writes, SSRF-hardened probe targets and payload sanitization, topology cycle protection, and TOCTOU-free two-stage HMAC purge confirmation.

## Integration Testing & Specification Compliance Results
- **End-to-End DoD & R12 Remediation Matrix:**
  1. **GAP-01 & GAP-02 (Settings Immutability, Options, Atomic Safe Writes):** PASS. Verified case-insensitive `_IMMUTABLE_KEYS_LOWER`/`_IMMUTABLE_PREFIXES_LOWER` (`mcp_adapter.py:95-105, 1308-1309`), `_IMMUTABLE_TOKEN_RE` (`106-113`), malformed/oversized `setOptions` fail-closed rejection (`1313-1316`), `_parse_set_type`/`_is_readonly_setting`/`_parse_set_options`/`_should_enforce_options`/`_is_textarea_setting`/`_format_setting_literal`/`_verify_conf_ast` (`579-734`), `_write_file_atomic_mode` (`737-763`, `except FileNotFoundError:` at `761`), `lock_fd` with `O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK` + `S_ISREG` + `fchmod(0o600)` (`1324-1337`), and single-fd `app.conf` read with `c_had_file` (`1343, 1352, 1396, 1398`).
  2. **GAP-03 (Secret Classification, `frozenset`, Binary Types, Tuple Literals):** PASS. Verified `_SECRET_KEY_RE` (`mcp_adapter.py:77-88`) with non-alphanumeric Branch 1 boundaries and all 9 R12 tokens at line `86` (`passphrase`, `privkey`, `credential`, `mysqlpass`, `ftppass`, `sshpass`, `adminpwd`, `userpwd`, `mailpwd`), tested at `test_mcp_adapter.py:812`. Uniform `frozenset` support across `_dict_has_secret` (`522, 531, 535`), `_has_secret_element` (`543, 548, 552`), `_is_secret_setting` (`563, 572`), `_contains_bytes` (`786`), and `_redact_setting_value` (`808`), tested at `test_mcp_adapter.py:820-823` and `862`. Benign tuple-literal negative control `UI_EL_TUP_SAFE` verified (`test_mcp_adapter.py:818`), `redacted_tup_b1.count("<redacted>") == 5` verified (`test_mcp_adapter.py:854`), `(bytes, bytearray, memoryview)` redaction verified (`mcp_adapter.py:784, 794`; `test_mcp_adapter.py:855-856`), empty `"{}"` returns `False` (`837`), and `UI_DBL_SET_TYPE` hits fail-closed non-container return at line `574` (`835`).
  3. **GAP-04 (Topology Cycles & Lock Field Validation):** PASS. Verified non-list `unlock_fields`/`lock_fields` rejection (`mcp_adapter.py:967-972`; `test_mcp_adapter.py:956-957`) and bounded 32-hop parent cycle walk (`mcp_adapter.py:1035-1053`; `test_mcp_adapter.py:942-954, 1198-1208`).
  4. **GAP-05 (DevicesView & UI Field Stripping):** PASS. Verified `_get_all_view_devices` (`mcp_adapter.py:377-382`) calls `repo.getByStatus(None)`, which queries `DevicesView` and adds `id`/`title`/`favorite` (`server/models/device_instance.py:486-528`), and `_STRIP_KEYS` (`mcp_adapter.py:126`) strips those fields.
  5. **GAP-06 (Forbidden Lock Fields & Wire Budget):** PASS. Verified `_FORBIDDEN_LOCK_FIELDS` (`mcp_adapter.py:127`) reused in `_LOCKABLE_CHOICES` (`138-140`, excluding `devMac`) and `_handle_manage_device` (`973`). Wire budget `4224` B list / `4268` B envelope (`< 6000` B, `build-check.txt:31-32`; adding a `base_url` suffix leaves comfortable margin under `6000` B).
  6. **GAP-07 (Descriptor-Relative Log Jail & Combined ANSI+Secret Scrub):** PASS. Verified `_CLEANABLE_LOGS` (`mcp_adapter.py:72`, matches `server/api_server/logs_endpoint.py:33-36` and excludes `stderr.log`), `_LOG_NAME_RE` (`115`), `_jail_log_path` (`322-337`) blocking `.encoded.`/`.decoded.` case-insensitively and symlinks, `_open_jailed_log` (`340-374`) using `dir_fd` + `O_DIRECTORY|O_NOFOLLOW|O_CLOEXEC|O_NONBLOCK` + `S_ISREG`, and `redact_secrets(strip_ansi(ln.rstrip("\r\n")))` (`1251`). Combined ANSI+secret `plugins/ok.log` verified (`test_mcp_adapter.py:996-1003`) and `app.log` `<redacted>` check verified (`test_mcp_adapter.py:401`).
  7. **GAP-08 (Probe SSRF/Sanitization, Realistic Interface Mock, TOCTOU-Free Purge):** PASS. Verified `_is_blocked_probe_ip` (`385-413`), `_resolve_safe_external_ip` (`416-434`), `_is_valid_external_fqdn` (`441-457`), `_sanitize_probe_payload` (`766-778`: `depth > 6` and 200-entry dict cap) invoked on all 5 active probe endpoint calls (`1161, 1163, 1167, 1170`) with equivalent direct `redact_secrets(strip_ansi(ln))` + `[:200]` on FQDN subprocess output (`1140`). Verified `network_interfaces` mock (`test_mcp_adapter.py:1286`) matches `server/api_server/nettools_endpoint.py:387-398,407` field-for-field with no synthetic `"note"`, tainting both the interface dict key and `"short"` field with ANSI + secret markers and asserting absence of raw markers/ANSI plus `count("<redacted>") >= 2` (`test_mcp_adapter.py:1297`). Verified `purge_records` confirm calls `PURGE_STORE.consume(...)` before instantiating `DeviceInstance()` (`1430-1436`) and re-checks `_jail_log_path(log_target)` at confirm (`1465`).
- **Adversarial & Boundary Probes Checked:**
  - `bytes`/`bytearray`/`memoryview` handling: safe in `_contains_bytes` (`784`) and `_redact_setting_value` (`794`).
  - Regex ReDoS review on `_SECRET_KEY_RE` (`77-88`) and `_IMMUTABLE_TOKEN_RE` (`106-113`): flat alternations without nested quantifiers; safe.
  - Inline `(?-i:...)` inside `re.IGNORECASE` in `_IMMUTABLE_TOKEN_RE` (`110-111`): valid Python syntax enforcing case-sensitive camelCase matching while keeping Branches 1-2 case-insensitive.
  - ANSI embedded before/around secret assignments: `strip_ansi` executes before `redact_secrets` at `770, 775, 1140, 1251`, preventing ANSI-split secret bypasses.
  - `devIcon`/`devCustomProps`/unhashable `unlock_fields` element: membership test at `974` uses equality (no `TypeError`), and `978` enforces `isinstance(fld, str)`.
  - `clean_log` symlink swap after `request`: rejected at `1465` after `PURGE_STORE.consume` pops the entry (prevents replay of compromised challenge).
  - Unchanged/chained config assignments: `A = B = 1` fails `_verify_conf_ast` (`728`) with `ast_verification_failed` (fail-closed).
- **Cross-Device Consistency:** N/A - Non-UI Ticket.
- **Performance Validation:** `129 passed in 12.56s`; wire payload `4224` B list / `4268` B envelope (`< 6000` B).

## Comprehensive Issue Assessment
- **Critical Issues:** None found in `server/api_server/mcp_adapter.py` or `test/api_endpoints/test_mcp_adapter.py`.
- **Medium Issues:** None found inside ticket scope.
- **Minor / Non-Blocking Observations (In-Scope Polish):**
  1. **Untested 200-entry dict cap boundary (`mcp_adapter.py:776`, `test_mcp_adapter.py:1056-1076`):** Production code implements `list(val.items())[:200]`, and `message-to-reality-checker.md` does not falsely claim a dedicated dict-cap test; however, `test_mcp_adapter.py` only asserts `[:200]` truncation for a `list` (`1062`) and `str.splitlines()` (`1087`), not a `>200`-key `dict`.
  2. **Slightly loose depth-6 assertion (`test_mcp_adapter.py:1059-1060`):** `deep_p` asserts `"<redacted>" in str(...)` without also asserting `"leaf" not in str(...)`.
  3. **Legacy stub in older test (`test_mcp_adapter.py:363`):** `test_network_probe` still mocks `network_interfaces` as `{"eth0": {}}` (does not weaken the exact-shape R13 test at `1286`). Also note `internet_info` mock (`1285`) uses a synthetic `"note"` key inside `"output"` (acceptable because `nettools_endpoint.py:317-320` forwards arbitrary `ipinfo.io` JSON, and the R13 claim specifically referenced `network_interfaces`).
  4. **Precision note on `api-specialist-review.md:17`:** States `_sanitize_probe_payload` covers all 5 `network_probe` actions (`1161, 1163, 1167, 1170`), which is exact for the 5 active endpoint paths; the FQDN `subprocess.run` path (`1140`) performs the equivalent `redact_secrets(strip_ansi(ln))` + `[:200]` inline rather than calling `_sanitize_probe_payload`.
  5. **Minor key-pattern edge note (`mcp_adapter.py:106-113`):** Unseparated all-lowercase compound setting keys with unlisted prefixes (e.g., `foocmd`/`foourl`) would not match `_IMMUTABLE_TOKEN_RE`, though standard NetAlertX, prefix-listed, underscore, digit-suffixed, uppercase, and camelCase variants are blocked.
  6. **Non-hermetic `PYTHONPATH` & interpreter split (disclosed at `api-specialist-review.md:29`):** `unit-test-results.txt:1` includes an external scratch `cov_only` `PYTHONPATH` entry (Python 3.12.7) and `build-check.txt:9` includes an external uv cache path (Python 3.14.4). Combined with read-only audit constraints, independent CI execution should remain the final hash/runtime confirmation.
- **Out-of-Scope Pre-Existing Notes Carried Forward (Confirmed Accurate):**
  - `server/api_server/logs_endpoint.py:50`: `open(log_path, "w")` lacks `O_NOFOLLOW` (leaves narrow TOCTOU window after `mcp_adapter.py:1465`).
  - `server/api_server/nettools_endpoint.py:93, 228, 277, 305, 339`: `subprocess.run` calls lack `timeout=` / `stdin=DEVNULL`.
  - `server/api_server/mcp_helpers.py:43-48`: `_ASSIGN_SECRET_RE` does not yet include the 9 R12 compound tokens (`passphrase`, `privkey`, `credential`, `mysqlpass`, `ftppass`, `sshpass`, `adminpwd`, `userpwd`, `mailpwd`) for free-form log/probe output lines.
  - `test/api_endpoints/test_mcp_adapter.py:36-38`: suppresses `DeprecationWarning` on `initialise.read_config_file` import.
  - `test_mcp_endpoint.py` ordering race tracked for `NAX-5` (`api-specialist-review.md:29`).

## Realistic Quality Certification
- **Overall Quality Rating:** `A-`
- **Design Implementation Level:** Excellent (hardened, fail-closed, 13 revision cycles)
- **System Completeness:** 100% of `NAX-4` Revision 13 scope implemented in primary source (`99.02%` statement coverage; all 11 uncovered lines verified)
- **Production Readiness:** `READY`

## Deployment Readiness Assessment
- **Status:** `READY` (Grade: `A-`)
- **Decision Basis:** Every `NAX-4` GAP-01 through GAP-08 clause and every Revision 12 remediation item is verified directly in primary source and test files with zero unresolved in-scope defects, zero warning regressions under `-W error`, exact AST citation parity across the 7-file proof packet, realistic `nettools_endpoint.py:387-398,407` interface mocking, and honest disclosure of non-blocking out-of-scope items and external tool paths.
- **Required Fixes Before Production:** None for `NAX-4`.
- **Recommended Follow-Ups (Non-Blocking / Future Tickets):**
  1. Add a `>200`-key dict truncation assertion and `"leaf" not in` assertion for `_sanitize_probe_payload` in `test/api_endpoints/test_mcp_adapter.py`, and align the legacy stub at line `363`.
  2. Extend out-of-scope hardening in follow-up tickets: `O_NOFOLLOW` in `server/api_server/logs_endpoint.py:50`, `timeout`/`stdin=DEVNULL` in `server/api_server/nettools_endpoint.py:93,228,277,305,339`, the 9 R12 tokens in `server/api_server/mcp_helpers.py:43-48`, and the `test_mcp_endpoint.py` ordering race in `NAX-5`.
  3. Confirm CI run on clean repo environment (no external scratch `cov_only` `PYTHONPATH`) upon push/merge to seal runtime reproducibility.
- **Revision Cycle Required:** NO

---
**Integration Agent:** RealityIntegration (`TestingRealityChecker`)
**Assessment Date:** 2026-12-28
**Evidence Location:** `/home/adamoutler/MeatloafBot/NetAlertX-mcp-adapter/docs/qa/NAX-4/`
**Re-assessment Required:** Only if post-R13 changes are pushed to the target files

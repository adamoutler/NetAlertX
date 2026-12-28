# API & Security Specialist Review - Kanban Ticket `NAX-4` (Revision 13)

## 1. Backend Architecture Review (`backend-architect`)

**VERDICT: APPROVED**

- **Target Files Verified:**
  - `server/api_server/mcp_adapter.py` (1489 lines)
  - `test/api_endpoints/test_mcp_adapter.py` (1657 lines)
- **AST-Verified Requirement Audit (`GAP-01` .. `GAP-08`):**
  1. **`GAP-01` & `GAP-02` (`mcp_adapter.py:95-114, 579-593, 596-616, 619-633, 636-653, 656-662, 665-719, 722-734, 737-763, 1297-1398`):** Case-insensitive immutability, expanded `_IMMUTABLE_TOKEN_RE`, strict `setOptions` rejection, TOCTOU-free `lock_fd` (`invalid_config`) and single-fd `app.conf` read (`c_had_file` at `1343`, `1352`, `1396`), random sibling staging (`737-763`, `except FileNotFoundError:` at `761`).
  2. **`GAP-03` (`mcp_adapter.py:77-93, 493-502, 505-537, 540-554, 557-576, 781-788, 791-820`):** Branch 1 non-alphanumeric boundaries + all 9 R12 secret tokens (`passphrase`, `privkey`, `credential`, `mysqlpass`, `ftppass`, `sshpass`, `adminpwd`, `userpwd`, `mailpwd`). Uniform `frozenset` support across `_dict_has_secret()` (incl. `transformers` line `522`), `_has_secret_element()`, `_is_secret_setting()`, `_contains_bytes()`, and `_redact_setting_value()`. `(bytes, bytearray, memoryview)` all redacted in `_contains_bytes()` and `_redact_setting_value()`. Empty `"{}"` -> `False`; `UI_DBL_SET_TYPE` hits fail-closed non-container return at line `574`.
  3. **`GAP-04` (`mcp_adapter.py:967-972, 1035-1053`):** Non-list `lock_fields`/`unlock_fields` rejection and bounded 32-hop parent cycle walk.
  4. **`GAP-05` (`mcp_adapter.py:126, 377-382, 883-962`):** Queries `DevicesView`, strips `title`/`id`/`favorite`.
  5. **`GAP-06` (`mcp_adapter.py:127, 138, 973`):** Reuses `_FORBIDDEN_LOCK_FIELDS`; wire budget `WIRE_LIST_BYTES: 4224`, `WIRE_ENVELOPE_BYTES: 4268` (`< 6000`).
  6. **`GAP-07` (`mcp_adapter.py:72, 115, 322-337, 340-374, 1251`):** Descriptor-relative log jail, `.encoded.`/`.decoded.` blocking, combined ANSI+secret scrub (`redact_secrets(strip_ansi(...))`).
  7. **`GAP-08` (`mcp_adapter.py:116-122, 385-413, 416-434, 766-778, 1101-1194, 1407-1486`):** `_sanitize_probe_payload(val, depth=0)` enforces `depth > 6` and 200-entry dict cap across all 5 `network_probe` actions (`1161`, `1163`, `1167`, `1170`); `clean_log` confirm `_jail_log_path()` at `1465`.

---

## 2. Security Engineering Review (`security-engineer`)

**VERDICT: APPROVED**

- Verified verbatim against `docs/qa/NAX-4/unit-test-results.txt` (`129 passed in 12.56s`, `0` warnings under `-W error`, `EXIT_CODE=0`, `/home/adamoutler/.local/share/uv/tools/pytest/bin/python3` Python 3.12.7):
  - `server/api_server/mcp_adapter.py    1121     11    99%   314-315, 336, 783, 966, 1205, 1240, 1363-1366`
  - `Required test coverage of 95% reached. Total coverage: 99.02%`
- Verified verbatim against `docs/qa/NAX-4/build-check.txt` (zero placeholders, exact literal commands, `tracked_modified_vs_head` + `git status --short` confirming only the 2 Target Files modified plus untracked `docs/qa/NAX-4/`): `PY_COMPILE_EXIT=0`, `FLAKE8_EXIT=0`, `DEP_MIRROR_EXIT=0`, `WIRE_LIST_BYTES: 4224`, `WIRE_ENVELOPE_BYTES: 4268`, `WIRE_EXIT=0`, `DASH_CHECK=OK`, `ZERO_CHURN_EXIT=0`, `TRACKED_CHECK_EXIT=0`.
- Scoped non-blocking notes carried forward transparently: `test_is_readonly_setting_edge_cases:209`, `server/api_server/logs_endpoint.py:50`, `server/api_server/nettools_endpoint.py:93,228,277,305,339`, `test/api_endpoints/test_mcp_adapter.py:36-38`, `server/api_server/mcp_helpers.py:43-48`, external scratch/uv `PYTHONPATH` entries, Python 3.14.4 (`flake8`/`py_compile`) vs Python 3.12.7 (`pytest`), and ordering `test_mcp_endpoint.py` last (race fixed in `NAX-5`).

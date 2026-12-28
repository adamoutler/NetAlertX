# API & Security Specialist Review - Kanban Ticket `NAX-5` (Revision 3)

## 1. Backend Architecture Review (`backend-architect`)

**VERDICT: APPROVED**

- **Target Files Verified:**
  - `server/api_server/mcp_endpoint.py` (2011 lines)
  - `front/llms.txt` (58 lines)
  - `docs/API_MCP.md` (73 lines)
  - `test/api_endpoints/test_mcp_endpoint.py` (2439 lines)
- **AST-Verified Requirement Audit (`GAP-07`, `GAP-09`):**
  1. **`GAP-07` (`mcp_endpoint.py:54, 1198-1258, 1261, 1264-1357`):** `_MCP_LOG_REL_RE` (`line 1261`) now includes `(?!.*\.\.)` so `_list_resources()` and `_read_resource()` share identical dot/double-dot rejection (`plugins/a..b.log`). `_list_resources()` enforces `os.path.isfile and not os.path.islink` (`line 1224`), `os.path.isdir and not os.path.islink` (`line 1234`), case-insensitive `.encoded.`/`.decoded.` (`lines 1240-1241`), and leaf check (`line 1246`). `_read_resource()` delegates non-regular `stat.S_ISREG` (`line 1317`) fd closure strictly to `finally:` (`line 1349`), preventing double-close on error, runs per-line `redact_secrets(strip_ansi(ln))` (`line 1329`), and emits exact Linux-accurate `ELOOP` (`line 1334`) / `ENOTDIR` (`line 1336`) denials.
  2. **`GAP-09` (`front/llms.txt:24-25`, `docs/API_MCP.md:51, 59`):** Trimmed `front/llms.txt:24` to `LLMS_BYTES: 4878` (`122 B` headroom under `5000 B`), `LLMS_LINES: 58` (`<= 65`), `LLMS_DOC_LINKS: 24` (`24` verified, `LLMS_MISSING: []`). `docs/API_MCP.md:51, 59` match implementation and loopback guidance.
  3. **Test Hardening (`test_mcp_endpoint.py:2099, 2398-2414`):** Module-scoped `api_server.mcp_endpoint.open` mock eliminates the `logger.py` daemon-thread race; `test_mcp_session_cleanup_helpers` contains concrete assertions (`qsize`, `mock_log.assert_called_once`, `mock_evict.assert_called_once`).

---

## 2. Security Engineering Review (`security-engineer`)

**VERDICT: APPROVED**

- Verified verbatim against `docs/qa/NAX-5/unit-test-results.txt` (`133 passed in 12.61s`, `0` warnings under `-W error`, `EXIT_CODE=0`, `/home/adamoutler/.local/share/uv/tools/pytest/bin/python3` Python 3.12.7):
  - `server/api_server/mcp_endpoint.py    1061     42    96%   228-230, 667, 671, 691, 872, 953-955, 1595, 1629, 1632-1633, 1637-1638, 1641-1643, 1646-1649, 1671, 1680, 1717, 1756, 1778-1779, 1784-1785, 1789-1790, 1806-1809, 1872-1874, 1915, 1923, 1943, 1949, 1999`
  - `Required test coverage of 95% reached. Total coverage: 96.04%`
- Zero missed lines inside `_list_resources()` (`1198-1258`) or `_read_resource()` (`1264-1357`); all `42` uncovered lines lie strictly outside those two functions.
- Verified verbatim against `docs/qa/NAX-5/build-check.txt` (`PY_COMPILE_EXIT=0`, `FLAKE8_EXIT=0`, `DEP_MIRROR_EXIT=0`, `LLMS_LINES: 58`, `LLMS_BYTES: 4878`, `LLMS_DOC_LINKS: 24`, `LLMS_MISSING: []`, `LLMS_EXIT=0`, `DASH_CHECK=OK`, `ZERO_CHURN_EXIT=0`, `TRACKED_CHECK_EXIT=0`).
- Scoped non-blocking notes carried forward transparently: external scratch/uv `PYTHONPATH` entries, Python 3.14.4 (`flake8`/`py_compile`) vs Python 3.12.7 (`pytest`), and pre-existing `mcp_endpoint.py:1256` log sanitization outside `NAX-5` diff.

# Message to Reality Checker - `NAX-5` (Revision 3)

## Scope & Target Files
- `server/api_server/mcp_endpoint.py` (lines 1-2011)
- `front/llms.txt` (lines 1-58)
- `docs/API_MCP.md` (lines 1-73)
- `test/api_endpoints/test_mcp_endpoint.py` (lines 1-2439)

## AST-Verified Exact Production & Doc Line Map
- `mcp_endpoint.py`: `strip_ansi` import (`54`), `_MCP_LOG_REL_RE` with `(?!.*\.\.)` (`1261`), `_list_resources` (`1198-1258`: top-level `os.path.isfile` `1224`, `plugins/` `os.path.isdir` `1234`, `.encoded.`/`.decoded.` `1240-1241`, leaf `1246`), `_read_resource` (`1264-1357`: `.encoded.`/`.decoded.` `1293-1294`, `o_dir` `1300`, `o_file` `1301`, `sub_fd` `1309`, `leaf` `1315`, `S_ISREG` delegating close to `finally:` `1317`, per-line `redact_secrets(strip_ansi(ln))` `1329`, `ELOOP` `1334`, `ENOTDIR` `1336`, `finally:` `1349`).
- `front/llms.txt`: Client Variants (`24`), Compact YAML Semantics (`25`), `LLMS_LINES: 58`, `LLMS_BYTES: 4878` (`122 B` headroom), `LLMS_DOC_LINKS: 24`, `LLMS_MISSING: []`.
- `docs/API_MCP.md`: `dir_fd + O_DIRECTORY + O_NOFOLLOW + O_CLOEXEC + O_NONBLOCK + stat.S_ISREG` (`51`), loopback remote-client guidance (`59`).

## AST-Verified Exact Test Line Citations (`test/api_endpoints/test_mcp_endpoint.py`)
- Module-scoped `api_server.mcp_endpoint.open` mock: `2099`.
- `test_mcp_logs_reject_symlinks_temp_files_and_traversal`: distinct expected-message URI checks (`2294-2312`), top-level FIFO + regular-file `plugins` (`2323`), `_list_resources` exclusions incl. `plugins/a..b.log` (`2333`, `2303`), `ansi_sec.log` read & assertion (`2345-2346`), real FIFO `"not a regular file"` (`2347`), symlinked `plugins/` list+read (`2350`), exact 3-fd close lists (`2382`, `2388`, `2395`).
- `test_mcp_session_cleanup_helpers` (with concrete assertions): `2398-2414`.
- `test_mcp_llms_txt_compatibility_notes_and_size_bounds`: `2417-2439` (raw `< 5000` B at `2421`).

## Verbatim Coverage & Test Output (`docs/qa/NAX-5/unit-test-results.txt`)
```
server/api_server/mcp_endpoint.py    1061     42    96%   228-230, 667, 671, 691, 872, 953-955, 1595, 1629, 1632-1633, 1637-1638, 1641-1643, 1646-1649, 1671, 1680, 1717, 1756, 1778-1779, 1784-1785, 1789-1790, 1806-1809, 1872-1874, 1915, 1923, 1943, 1949, 1999
Required test coverage of 95% reached. Total coverage: 96.04%
133 passed in 12.61s
EXIT_CODE=0
```

## Revision 3 Fixes Summary (Addressing All R2 `NEEDS WORK` Items)
- Added `(?!.*\.\.)` to `_MCP_LOG_REL_RE` (`mcp_endpoint.py:1261`) eliminating `_list_resources()`/`_read_resource()` parity drift on `plugins/a..b.log`; dropped redundant `os.close(fd)` inside `S_ISREG` so `finally:` owns single-close cleanup; updated Linux `ENOTDIR` message for symlinked directories (`line 1337`).
- Trimmed `front/llms.txt:24` from `4973 B` to `4878 B` (`122 B` headroom under `5000 B`).
- Added concrete assertions to `test_mcp_session_cleanup_helpers`, exact distinct error checks on real symlinks/FIFOs/traversal, exact `==` 3-fd close-order assertions, `plugins/a..b.log` list exclusion assertion, `'"type": "http"'` + loopback/`LAN IP` assertions in `test_mcp_llms_txt_compatibility_notes_and_size_bounds`, and fixed the `ansi_sec.log` assertion line citation (`2345-2346`).

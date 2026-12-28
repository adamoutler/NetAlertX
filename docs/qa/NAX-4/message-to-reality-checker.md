# Message to Reality Checker - `NAX-4` (Revision 13)

## Scope & Target Files
- `server/api_server/mcp_adapter.py` (lines 1-1489)
- `test/api_endpoints/test_mcp_adapter.py` (lines 1-1657)

## AST-Verified Exact Production Line Map
- `_SECRET_KEY_RE`: `77` (incl. 9 R12 tokens at `86`)
- `_IMMUTABLE_TOKEN_RE`: `106`
- `_dict_has_secret`: `505-537` (`transformers` `frozenset` at `522`, `"("` tuple prefix at `529`)
- `_has_secret_element`: `540-554`; `_is_secret_setting`: `557-576` (non-container return at `574`)
- `_sanitize_probe_payload`: `766-778` (`depth > 6`, 200-entry dict cap)
- `_contains_bytes`: `781-788` (`bytes`/`bytearray`/`memoryview`); `_redact_setting_value`: `791-820`
- `_handle_manage_settings`: `c_had_file` at `1343`, `1352`, `1396`; final `app.conf` write at `1398`
- `_handle_network_probe`: `_sanitize_probe_payload(payload)` at `1161`, `1163`, `1167`, `1170`
- `GAP-04` (`_handle_manage_device`): `967-972`, `1035-1053`
- `_handle_purge_records`: `clean_log` confirm `_jail_log_path(log_target)` at `1465`

## AST-Verified Exact Test Line Citations (`test/api_endpoints/test_mcp_adapter.py`)
- 9 R12 `_SECRET_KEY_RE` tokens (`812`); benign tuple-literal negative control `UI_EL_TUP_SAFE` (`818`).
- `frozenset` secret helpers: `_dict_has_secret` (`820`), `_has_secret_element` (`821`), `UI_FZ_SEC` (`822`), `UI_FZ_SAFE` (`823`).
- Positive `<redacted>` count check `redacted_tup_b1.count("<redacted>") == 5` (`854`); `bytearray` (`855`), `memoryview` (`856`).
- Combined ANSI+secret `plugins/ok.log` (`996`); `app.log` `<redacted>` check (`401`); `_sanitize_probe_payload` depth-6 test (`1059`).
- Exact `nettools_endpoint.py:387-398,407` dict-keyed `network_interfaces` mock (`1286`) with ANSI+secret in both interface key and `"short"` field, asserting `tok_ifk`/`tok_if_1`/`\u001b`/`[32m` absent and `count("<redacted>") >= 2` (`1297`).

## Verbatim Coverage & Test Output (`docs/qa/NAX-4/unit-test-results.txt`)
```
server/api_server/mcp_adapter.py    1121     11    99%   314-315, 336, 783, 966, 1205, 1240, 1363-1366
Required test coverage of 95% reached. Total coverage: 99.02%
129 passed in 12.56s
EXIT_CODE=0
```

## Revision 13 Fixes Summary (Addressing All R12 `NEEDS WORK` Items)
- Fixed `network_interfaces` mock (`test_mcp_adapter.py:1286`) to exact dict-keyed `nettools_endpoint.py:387-398,407` shape with `"state": "up"`, no synthetic `"note"`, and ANSI+secret scrubbing on both dict key and `"short"` field (`1297`).
- Added combined ANSI+secret test line in `plugins/ok.log` (`996`) and `<redacted>` check in `app.log` (`401`).
- Added unit tests for all 9 R12 `_SECRET_KEY_RE` tokens (`812`), `frozenset` across `_dict_has_secret`/`_has_secret_element`/`_is_secret_setting` (`820`, `821`, `822`, `823`), benign tuple-literal negative control `UI_EL_TUP_SAFE` (`818`), and `redacted_tup_b1.count("<redacted>") == 5` (`854`).
- Hardened `(bytes, bytearray, memoryview)` in `_contains_bytes()` and `_redact_setting_value()`, added `depth > 6` and 200-entry dict cap to `_sanitize_probe_payload()`, and renamed `build-check.txt` section to `tracked_modified_vs_head` with `git status --short`.

# Message to Reality Checker - `NAX-6`

## Scope & Target Files
- `server/api_server/mcp_helpers.py` (lines 1-306)
- `test/api_endpoints/test_mcp_helpers.py` (lines 1-374)

## Requirement-to-File/Line Traceability Map
1. **`strip_ansi(text: Any) -> str` (`GAP-07`):**
   - Regexes `_ANSI_RE` and `_ENTITY_ANSI_RE` covering 7-bit ECMA-48 CSI (`\x1b\[[0-?]*[ -/]*[@-~]`), OSC with BEL/ST terminators (`\][^\x07\x1b]*(?:\x07|\x1b\\)`), 2-byte Fe (`[@-Z\\-_]`), 8-bit C1 CSI (`\x9b[0-?]*[ -/]*[@-~]`), and HTML numeric-entity ESC (`&#x1b;` / `&#27;`): `server/api_server/mcp_helpers.py:30-31`.
   - Public `strip_ansi()` helper returning `""` on `None` and stripping ANSI sequences on `str(text)`: `server/api_server/mcp_helpers.py:147-152`.
2. **Deterministic ANSI & C0/C1 Control-Character Ordering in `clean_text()` (`GAP-07`):**
   - Expanded `_CTRL_RE` (`[\x00-\x08\x0b-\x1f\x7f-\x9f]`) and newline horizontal-space trimmer `_NL_SPACE_RE` (` *\n *`): `server/api_server/mcp_helpers.py:29, 32`.
   - Pre-unescape `strip_ansi()`, bounded 3-pass `html.unescape()`, `\r\n`/`\r` -> `\n` and `\t` -> `" "` normalization, post-unescape `strip_ansi()` + `_CTRL_RE` before HTML/script/URI/event stripping, final `_CTRL_RE` pass, and clean multi-line YAML `|` emission: `server/api_server/mcp_helpers.py:155-170`.
3. **Expanded Secret Redaction in `redact_secrets()` (`GAP-03`):**
   - Expanded `_QUERY_CRED_RE` (`passwd`, `pass`, `pwd`, `api_key`, `auth`), `_NOTIFY_URI_RE` (`tgram://`, `discord://`, `slack://`), and `_TELEGRAM_BOT_RE` (`https?://api.telegram.org/bot...`): `server/api_server/mcp_helpers.py:36-41`.
   - `redact_secrets(text: Any) -> str` applying all redaction passes cleanly: `server/api_server/mcp_helpers.py:179-189`.
4. **Preserve Empty Result-List Keys & Unquoted `key: []` in Compact YAML (`GAP-09`):**
   - `_PRESERVE_EMPTY_LIST_KEYS = frozenset({"items", "lines", "sessions", "unread", "all", "valid_choices", "candidates"})`: `server/api_server/mcp_helpers.py:34`.
   - `prune_empty()` dict branch preserving empty lists strictly when `k in _PRESERVE_EMPTY_LIST_KEYS and isinstance(v, list)`: `server/api_server/mcp_helpers.py:67-73`.
   - `_dump_node()` emitting unquoted `f"{pad}{ks}: []"` for empty lists: `server/api_server/mcp_helpers.py:113-114`.
5. **Mandatory Unit Tests (`>=95%` Coverage, `0` Warnings):**
   - Empty result-list preservation vs non-list/non-container pruning (`TestPruneEmpty.test_preserves_empty_result_list_keys_only_when_list`, `TestDumpCompactYaml.test_empty_returns_braces_or_brackets`): `test/api_endpoints/test_mcp_helpers.py:46-66, 77-81`.
   - `strip_ansi`, `clean_text` ordering, `Root switch \x07\nline2`, `&#7;&#x1b;[31mAlert\x1b[0m`, 8-bit C1 `\x9b31m`, and YAML `|` block scalar emission (`TestCleanText.test_strip_ansi_and_control_ordering`): `test/api_endpoints/test_mcp_helpers.py:154-169`.
   - Apprise `mailto://...?pass=...`, `tgram://`, `discord://`, `slack://`, `api.telegram.org/bot...`, and ANSI-wrapped credential redaction (`TestRedactSecrets.test_redacts_notification_uris_expanded_query_and_ansi_wrapped`): `test/api_endpoints/test_mcp_helpers.py:209-225`.

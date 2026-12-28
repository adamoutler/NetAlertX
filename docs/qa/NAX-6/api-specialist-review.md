# API & Security Specialist Review - Kanban Ticket `NAX-6`

## 1. Backend Architecture Review (`backend-architect`)

**VERDICT: APPROVED**

- **Target Files Reviewed:**
  - `server/api_server/mcp_helpers.py` (lines 1-306)
  - `test/api_endpoints/test_mcp_helpers.py` (lines 1-374)
- **Requirement Audit:**
  1. **`strip_ansi(text: Any) -> str` (`mcp_helpers.py:30-31, 147-152`):** Strips ECMA-48 / VT100 7-bit CSI (`\x1b\[[0-?]*[ -/]*[@-~]`), OSC terminated by BEL (`\x07`) or ST (`\x1b\\`), 2-byte Fe escapes (`\x1b[@-Z\\-_]`), 8-bit C1 CSI (`\x9b[0-?]*[ -/]*[@-~]`), and HTML numeric-entity ESC (`&#x1b;` / `&#27;`, since Python `html.unescape()` strips C0 numeric entities to `""` leaving `[31m` if not stripped pre-unescape). Returns `""` on `None` and coerces non-strings cleanly.
  2. **`clean_text()` Deterministic Ordering (`mcp_helpers.py:29-32, 155-170`):** Strips `_FAV_BADGE_RE` and pre-unescape `strip_ansi()`, unescapes HTML entities up to 3 bounded passes, normalizes `\r\n`/`\r` to `\n` and `\t` to `" "`, runs post-unescape `strip_ansi()` and `_CTRL_RE` (`[\x00-\x08\x0b-\x1f\x7f-\x9f]`) before `_SCRIPT_STYLE_RE`/`_TAG_RE`/`_URI_RE`/`_EVENT_RE`, runs a final `_CTRL_RE` pass, collapses horizontal whitespace, and trims spaces flanking newlines (`_NL_SPACE_RE`) so multi-line strings emit clean YAML `|` block scalars without `\u0007` JSON-fallback escaping.
  3. **`redact_secrets()` Expanded Query & Notification URI Scrubbing (`mcp_helpers.py:35-42, 179-189`):** Expands `_QUERY_CRED_RE` with `passwd`, `pass`, `pwd`, `api_key`, and `auth` (closing Apprise `mailto://...&pass=...` leaks) and adds `_NOTIFY_URI_RE` (`tgram://`, `discord://`, `slack://`) and `_TELEGRAM_BOT_RE` (`https?://api.telegram.org/bot<token>`). Composes cleanly with `strip_ansi()` on ANSI-wrapped assignments.
  4. **`_PRESERVE_EMPTY_LIST_KEYS` & Unquoted `[]` YAML Serialization (`mcp_helpers.py:34, 67-73, 113-114`):** Preserves empty lists strictly on result-container keys (`items`, `lines`, `sessions`, `unread`, `all`, `valid_choices`, `candidates` when `isinstance(v, list)`), still prunes `None`/`""`/`{}` and non-container empty lists (`0` extra bytes on device summary rows), and emits unquoted YAML `key: []` in `_dump_node()`.

---

## 2. Security Engineering Review (`security-engineer`)

**VERDICT: APPROVED**

- **Terminal & Entity Smuggling Defense:** `_ANSI_RE` and `_ENTITY_ANSI_RE` use linear, non-overlapping ASCII character classes (zero ReDoS risk) and cover 7-bit ESC (`\x1b`), 8-bit C1 CSI (`\x9b`), and HTML numeric-entity ESC (`&#x1b;` / `&#27;`, preventing Python's HTML5 `html.unescape` C0-deletion rule from leaving dangling `[31m` parameters).
- **Tag-Splitting & Control-Byte Hygiene:** Pre-tag and post-tag `_CTRL_RE` passes eliminate null/control-byte XSS tag/scheme splitting (`jav\x00ascript:`, `on\x00click=`) and C0/C1 control leakage.
- **Credential Scrubbing Coverage:** Verified Apprise query credentials (`pass=`, `pwd=`, `api_key=`, `auth=`), notification scheme URIs (`tgram://`, `discord://`, `slack://`), Telegram bot endpoints, and ANSI-colored token assignments redact to `<redacted>` without corrupting benign keys (`BYPASS=0`).

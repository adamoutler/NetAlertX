"""Stdlib-only helpers for NetAlertX MCP tools: pruning, compact YAML, text/secret hygiene, device resolution, and purge confirmation."""

from __future__ import annotations

import contextlib
import hashlib
import hmac
import html
import ipaddress
import json
import re
import secrets
import threading
import time
import zlib
from typing import Any

_EMPTY_SENTINELS = frozenset({"", "dont_force", "default", "(unknown)"})
_YAML_RESERVED = frozenset({"true", "false", "null", "none", "yes", "no", "on", "off", "~", "y", "n", ".nan", "+.nan", "-.nan", ".inf", "+.inf", "-.inf"})
_YAML_SPECIAL = frozenset(":#{}[],&*?|-<>=!%@`'\"\\")
_NUM_RE = re.compile(
    r"^[+-]?(?:\d[\d_]*(?:\.[\d_]*)?|\.\d[\d_]*)(?:[eE][+-]?\d[\d_]*)?$|^0[xXoObB][0-9a-fA-F_]+$"
)
_MAC_RE = re.compile(r"^(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$")
_FAV_BADGE_RE = re.compile(
    r"""<span\b[^<>]*class=["'][^"'<>]*text-yellow[^"'<>]*["'][^<>]*>\s*(?:&#9733;?|&#x2605;?|\u2605)\s*</span>(?:\s|&nbsp;|\xa0)*""",
    re.IGNORECASE,
)
_SCRIPT_OPEN_RE = re.compile(r"<((?ai:script|style|svg))\b[^<>]*>")
_SCRIPT_CLOSE_RES = {
    tag: re.compile(rf"</(?ai:{tag})\s*>")
    for tag in ("script", "style", "svg")
}
_TAG_RE = re.compile(r"<[^<>]+>")
_URI_RE = re.compile(r"\b(?:javascript|vbscript|data)\s*:[^\s<>\"']*", re.IGNORECASE)
_EVENT_RE = re.compile(r"\bon\w+\s*=", re.IGNORECASE)
_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")
_ANSI_RE = re.compile(r"(?:\x1b(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\)|[@-Z\\-_])|\x9b[0-?]*[ -/]*[@-~])")
_ENTITY_ANSI_RE = re.compile(r"&#(?:0*27|[xX]0*1[bB]);?(?:\[[0-?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|&#0*7;?|&#[xX]0*7;?|\x1b\\)|[@-Z\\-_])")
_NL_SPACE_RE = re.compile(r" *\n *")
_HSPACE_RE = re.compile(r" {2,}")
_PRESERVE_EMPTY_LIST_KEYS = frozenset({"items", "lines", "sessions", "unread", "all", "valid_choices", "candidates"})
_URL_USERINFO_RE = re.compile(r"(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,31}://[^/\s:@\"']*):[^/\s@\"']+@", re.IGNORECASE)
_QUERY_CRED_RE = re.compile(
    r"([?&](?:api_token|access_token|token|password|passwd|pass|pwd|secret|apikey|api_key|key|auth)=)([^&\s\"'<>)\]]+)",
    re.IGNORECASE,
)
_NOTIFY_URI_RE = re.compile(r"((?:tgram|discord|slack)://)[^\s\"'<>)\],;]+", re.IGNORECASE)
_TELEGRAM_BOT_RE = re.compile(r"(https?://api\.telegram\.org/bot)[^\s/\"'<>)\],;]+", re.IGNORECASE)
_AUTH_HDR_RE = re.compile(r"\b(Bearer|Basic)\s+([^\s\"'<>)\],;]+)", re.IGNORECASE)
_SECRET_KEY_CHECK_RE = re.compile(
    r"(?:[_-](?:PASS(?:WORD|WD)?|PWD|TOKEN|SECRET|KEY)|API[_-]?KEY|PASSWORD|PASSWD|PASSPHRASE|SECRET|TOKEN|SHA256|WEBHOOK(?:[_-]URL)?"
    r"|COOKIE|BEARER|CUSTOM[_-]HEADERS|URL[_-]QUERY[_-]STRING|COMMUNITY)"
    r"|^(?:TELEGRAM_URL|APPRISE_URL|DDNS_UPDATE_URL|NTFY_TOPIC"
    r"|PASS|PWD|SETPWD|PRIVATE[_-]?KEY|USER[_-]?KEY|ENCRYPTION[_-]?KEY|ACCESS[_-]?KEY|SIGNING[_-]?KEY|MASTER[_-]?KEY|SESSION[_-]?KEY|SSH[_-]?KEY|HMAC[_-]?KEY|AES[_-]?KEY|RSA[_-]?KEY|AUTH[_-]?KEY|ENC[_-]?KEY|PRIVKEY)$",
    re.IGNORECASE,
)
_ASSIGN_HEAD_RE = re.compile(r"""(?<![A-Za-z0-9_-])(["']?(?:--?)?([A-Za-z0-9_][A-Za-z0-9_-]*)["']?[ \t]*[:=][ \t]*)""")
_ASSIGN_VAL_RE = re.compile(r"""(?:"[^"\\]*(?:\\.[^"\\]*)*"|'[^'\\]*(?:\\.[^'\\]*)*'|[^"'\s,}&;\])]+)""")
_WITH_VALUE_HEAD_RE = re.compile(
    r"""(?<![A-Za-z0-9_-])(["']?([A-Za-z0-9_][A-Za-z0-9_-]*)["']?[ \t]+with[ \t]+value[ \t]*[:=][ \t]*)""",
    re.IGNORECASE,
)
_WITH_VALUE_VAL_RE = re.compile(r"[^\r\n]+")
_YAML_BLOCK_IND_RE = re.compile(r"[|>](?:(?P<indent1>[1-9])[+-]?|[+-](?P<indent2>[1-9])?)?[ \t]*(?:#[^\r\n]*)?(?:\r\n|\r|\n)")
_YAML_SEQ_PREFIX_RE = re.compile(r"[ \t]*(?:-[ \t]+)+")
_EOL_RE = re.compile(r"\r\n|\r|\n")


def _is_empty_val(val: Any) -> bool:
    """Return True when val is None, an empty sentinel string, or an empty container."""
    if val is None:
        return True
    if isinstance(val, (bool, int, float)):
        return False
    if isinstance(val, str):
        return val in _EMPTY_SENTINELS
    return isinstance(val, (list, tuple, dict)) and len(val) == 0


def prune_empty(value: Any, preserve_keys: frozenset[str] = frozenset()) -> Any:
    """Recursively strip empty/sentinel values while preserving 0, 0.0, False, True, and preserve_keys."""
    if isinstance(value, (bool, int, float)) or value is None:
        return value
    if isinstance(value, str):
        return None if value in _EMPTY_SENTINELS else value
    if isinstance(value, dict):
        out: dict[Any, Any] = {}
        for k, v in value.items():
            if k in preserve_keys and v is not None:
                out[k] = v
                continue
            pv = prune_empty(v, preserve_keys)
            if not _is_empty_val(pv) or (k in _PRESERVE_EMPTY_LIST_KEYS and isinstance(v, list)):
                out[k] = pv
        return out
    if isinstance(value, (list, tuple)):
        return [pv for item in value if not _is_empty_val(pv := prune_empty(item, preserve_keys))]
    return value


_YAML_ESCAPE_RE = re.compile(r"[\x7f-\x9f\u2028\u2029]")


def _yaml_quote(s: str) -> str:
    """Return a double-quoted YAML-safe string escaping C1 controls, NEL, LS, and PS."""
    return _YAML_ESCAPE_RE.sub(lambda m: f"\\u{ord(m.group(0)):04x}", json.dumps(s, ensure_ascii=False))


def _yaml_scalar(val: Any) -> str:
    """Format a scalar value for Compact YAML, JSON-quoting reserved, numeric, or control-bearing strings."""
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    s = str(val)
    if not s or s != s.strip() or any(ord(c) < 32 or c in _YAML_SPECIAL for c in s) or _YAML_ESCAPE_RE.search(s) or s.lower() in _YAML_RESERVED or _NUM_RE.match(s):
        return _yaml_quote(s)
    return s


def _is_flat_scalar(val: Any) -> bool:
    """Return True when val can be formatted inline without multiline block syntax."""
    return val is None or isinstance(val, (bool, int, float)) or (isinstance(val, str) and "\n" not in val)


def _emit_block_scalar(prefix: str, v: str, pad: str) -> list[str]:
    """Emit a multiline string as a JSON-quoted scalar when containing controls or trailing newlines, else a strip block scalar."""
    if _CTRL_RE.search(v) or _YAML_ESCAPE_RE.search(v) or v.endswith("\n"):
        return [f"{pad}{prefix}{_yaml_quote(v)}"]
    lines = v.split("\n")
    first_nonempty = next((ln for ln in lines if ln), "")
    needs_indent = first_nonempty.startswith((" ", "\t")) or lines[0] == "" or lines[0].startswith((" ", "\t"))
    ind = "|2-" if needs_indent else "|-"
    return [f"{pad}{prefix}{ind}", *[("" if sub == "" else f"{pad}  {sub}") for sub in lines]]


def _dump_node(node: Any, indent: int) -> list[str]:
    """Recursively render dicts, lists, and scalars as compact 2-space YAML lines."""
    pad = " " * indent
    if isinstance(node, dict):
        lines: list[str] = []
        for k, v in node.items():
            ks = _yaml_scalar(str(k))
            if isinstance(v, str) and "\n" in v:
                lines.extend(_emit_block_scalar(f"{ks}: ", v, pad))
            elif isinstance(v, list) and v and all(_is_flat_scalar(x) for x in v) and len(inline := "[" + ", ".join(_yaml_scalar(x) for x in v) + "]") <= 100:
                lines.append(f"{pad}{ks}: {inline}")
            elif isinstance(v, list) and not v:
                lines.append(f"{pad}{ks}: []")
            elif isinstance(v, dict) and not v:
                lines.append(f"{pad}{ks}: {{}}")
            elif isinstance(v, (dict, list)) and v:
                lines.extend([f"{pad}{ks}:", *_dump_node(v, indent + 2)])
            else:
                lines.append(f"{pad}{ks}: {_yaml_scalar(v)}")
        return lines
    if isinstance(node, list):
        lines = []
        for item in node:
            if isinstance(item, dict) and 1 <= len(item) <= 6 and all(_is_flat_scalar(v) for v in item.values()):
                inline_map = "{" + ", ".join(f"{_yaml_scalar(str(k))}: {_yaml_scalar(v)}" for k, v in item.items()) + "}"
                if len(inline_map) <= 160:
                    lines.append(f"{pad}- {inline_map}")
                    continue
            if isinstance(item, str) and "\n" in item:
                lines.extend(_emit_block_scalar("- ", item, pad))
            elif isinstance(item, dict) and not item:
                lines.append(f"{pad}- {{}}")
            elif isinstance(item, list) and not item:
                lines.append(f"{pad}- []")
            elif isinstance(item, (dict, list)) and item:
                sub = _dump_node(item, indent + 2)
                lines.extend([f"{pad}- {sub[0].lstrip()}", *sub[1:]])
            else:
                lines.append(f"{pad}- {_yaml_scalar(item)}")
        return lines
    return [f"{pad}{_yaml_scalar(node)}"]


def dump_compact_yaml(data: Any, preserve_keys: frozenset[str] = frozenset()) -> str:
    """Prune empty fields (honoring preserve_keys) and render compact, anchor-free 2-space YAML."""
    pruned = prune_empty(data, preserve_keys=preserve_keys)
    if _is_empty_val(pruned):
        return "[]" if isinstance(data, (list, tuple)) else "{}"
    return "\n".join(_dump_node(pruned, 0))


def strip_ansi(text: Any) -> str:
    """Strip ECMA-48 / VT100 CSI, OSC, Fe, C1 CSI, and HTML-entity ESC ANSI escape sequences."""
    if text is None:
        return ""
    s = text if isinstance(text, str) else str(text)
    return _ANSI_RE.sub("", _ENTITY_ANSI_RE.sub("", s))


def _decode_and_strip_controls(raw: Any) -> str:
    """Strip favorite badge, ANSI escapes, up to three rounds of HTML entities, and control characters."""
    if raw is None:
        return ""
    raw_s = raw if isinstance(raw, str) else str(raw)
    if "text-yellow" in raw_s.lower():
        raw_s = _FAV_BADGE_RE.sub("", raw_s)
    s = strip_ansi(raw_s)
    for _ in range(3):
        if (unescaped := html.unescape(s)) == s:
            break
        s = unescaped
    s = s.replace("\r\n", "\n").replace("\r", "\n").replace("\t", " ")
    return _CTRL_RE.sub("", strip_ansi(s))


def _strip_script_style_blocks(s: str) -> str:
    """Strip paired script/style/svg blocks in linear time without quadratic backtracking."""
    if "</" not in s:
        return s
    out: list[str] = []
    pos = 0
    no_close: set[str] = set()
    for m in _SCRIPT_OPEN_RE.finditer(s):
        if m.start() < pos:
            continue
        tag = m.group(1).lower()
        if tag in no_close:
            continue
        close_re = _SCRIPT_CLOSE_RES.get(tag)
        if close_re is None:
            continue
        cm = close_re.search(s, m.end())
        if cm is None:
            no_close.add(tag)
            continue
        out.append(s[pos:m.start()])
        pos = cm.end()
    if pos == 0:
        return s
    out.append(s[pos:])
    return "".join(out)


def _strip_html_and_normalize(decoded: str, max_len: int | None = 500) -> str:
    """Strip HTML tags/scripts/URIs/event handlers in linear time, normalize whitespace, and optionally truncate."""
    s = decoded
    if "<" in s and ">" in s:
        s = _strip_script_style_blocks(s)
        for _ in range(3):
            updated = _TAG_RE.sub("", s)
            if updated == s:
                break
            s = updated
    for rx in (_URI_RE, _EVENT_RE):
        s = rx.sub("", s)
    s = _CTRL_RE.sub("", s).replace("\xa0", " ")
    s = _NL_SPACE_RE.sub("\n", _HSPACE_RE.sub(" ", s))
    cleaned = s.strip()
    return cleaned if max_len is None else cleaned[:max_len]


def clean_text(raw: Any, max_len: int | None = 500) -> str:
    """Strip ANSI/control chars, unescape HTML, strip tags/scripts/URIs/handlers, normalize whitespace, and truncate."""
    return _strip_html_and_normalize(_decode_and_strip_controls(raw), max_len)


def _scan_balanced_compound(text: str, start: int) -> int:
    """Scan past a balanced [...], {...}, or (...) value respecting quoted strings and escapes."""
    pairs = {"[": "]", "{": "}", "(": ")"}
    stack = [pairs[text[start]]]
    quote: str | None = None
    escaped = False
    n = len(text)
    for i in range(start + 1, n):
        ch = text[i]
        if quote is not None:
            if escaped:
                escaped = False
            elif ch == "\\":
                escaped = True
            elif ch == quote:
                quote = None
            continue
        if ch in ('"', "'"):
            quote = ch
        elif ch in pairs:
            stack.append(pairs[ch])
        elif ch in ("]", "}", ")"):
            if not stack or stack[-1] != ch:
                return n
            stack.pop()
            if not stack:
                return i + 1
    return n


def _scan_yaml_block_scalar(text: str, key_start: int, block_start: int) -> int | None:
    """Return end offset covering an indented YAML block scalar following a secret key, or None."""
    bm = _YAML_BLOCK_IND_RE.match(text, block_start)
    if not bm:
        return None
    nl_pos = text.rfind("\n", 0, key_start)
    cr_pos = text.rfind("\r", nl_pos + 1, key_start)
    line_start = max(nl_pos, cr_pos) + 1
    key_prefix = text[line_start:key_start]
    key_indent = (
        len(key_prefix)
        if _YAML_SEQ_PREFIX_RE.fullmatch(key_prefix)
        else len(key_prefix) - len(key_prefix.lstrip(" \t"))
    )
    ind_str = bm.group("indent1") or bm.group("indent2")
    block_indent: int | None = (key_indent + int(ind_str)) if ind_str else None
    ind_eol = bm.group(0).rstrip("\r\n")
    last_content_end = block_start + len(ind_eol)
    pos = bm.end()
    n = len(text)
    while pos < n:
        eol = _EOL_RE.search(text, pos)
        line_end = eol.start() if eol else n
        line = text[pos:line_end]
        stripped = line.lstrip(" \t")
        if stripped:
            cur_indent = len(line) - len(stripped)
            if block_indent is None:
                if cur_indent <= key_indent:
                    break
                block_indent = cur_indent
            elif cur_indent < block_indent:
                break
            last_content_end = line_end
        if eol is None:
            break
        pos = eol.end()
    return last_content_end


def _scrub_keyed_values(
    text: str,
    head_re: re.Pattern[str],
    val_re: re.Pattern[str],
    preserve_quotes: bool,
    allow_compound: bool = True,
) -> str:
    """Redact values (optionally full balanced compound or YAML block values) following secret-named keys."""
    out: list[str] = []
    pos = 0
    n = len(text)
    for m in head_re.finditer(text):
        if m.start() < pos or not _SECRET_KEY_CHECK_RE.search(m.group(2)):
            continue
        if allow_compound and m.end() < n and text[m.end()] in "[{(":
            end_idx = _scan_balanced_compound(text, m.end())
            out.append(text[pos:m.end()])
            out.append("<redacted>")
            pos = end_idx
            continue
        if allow_compound and ":" in m.group(1) and m.end() < n and text[m.end()] in "|>":
            block_end = _scan_yaml_block_scalar(text, m.start(), m.end())
            if block_end is not None:
                out.append(text[pos:m.end()])
                out.append("<redacted>")
                pos = block_end
                continue
        vm = val_re.match(text, m.end())
        if not vm:
            continue
        out.append(text[pos:m.end()])
        val = vm.group(0)
        q = val[0] if (preserve_quotes and val[:1] in ('"', "'")) else ""
        out.append(f"{q}<redacted>{q}")
        pos = vm.end()
    if pos == 0:
        return text
    out.append(text[pos:])
    return "".join(out)


def redact_secrets(text: Any) -> str:
    """Scrub URL userinfo, query credentials, notification URIs, auth headers, and secret assignments."""
    if text is None:
        return ""
    s = str(text)
    if "://" in s:
        s = _URL_USERINFO_RE.sub(r"\1:<redacted>@", s)
    s = _QUERY_CRED_RE.sub(r"\1<redacted>", s)
    s = _NOTIFY_URI_RE.sub(r"\1<redacted>", s)
    s = _TELEGRAM_BOT_RE.sub(r"\1<redacted>", s)
    s = _AUTH_HDR_RE.sub(r"\1 <redacted>", s)
    s = _scrub_keyed_values(s, _WITH_VALUE_HEAD_RE, _WITH_VALUE_VAL_RE, False, allow_compound=False)
    return _scrub_keyed_values(s, _ASSIGN_HEAD_RE, _ASSIGN_VAL_RE, True, allow_compound=True)


def redact_and_clean(raw: Any, max_len: int | None = 500) -> str:
    """Decode HTML entities, redact secrets across tag stripping, and truncate only after redaction."""
    if raw is None:
        return ""
    marker = f"__NAX_REDACTED_{secrets.token_hex(8)}__"
    decoded = _decode_and_strip_controls(raw)
    redacted = redact_secrets(decoded).replace("<redacted>", marker)
    cleaned = _strip_html_and_normalize(redacted, None)
    final = redact_secrets(cleaned)
    final = re.sub(rf"{re.escape(marker)}[^\s\"'<>)\],;@&/]*", "<redacted>", final)
    return final if max_len is None else final[:max_len]


def _parse_ip(val: Any) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    """Parse an IPv4 or IPv6 address string, returning None when invalid or empty."""
    try:
        return ipaddress.ip_address(str(val).strip()) if val else None
    except ValueError:
        return None


def _candidate_summary(row: dict[str, Any]) -> dict[str, Any]:
    """Build a compact disambiguation summary dict for a candidate device row."""
    return {"mac": row.get("devMac", ""), "name": clean_text(row.get("devName", ""), 80), "ip": row.get("devLastIP", ""), "online": int(row.get("devPresentLastScan") or 0) == 1}


def _hydrate_row(row: dict[str, Any], device_repo: Any) -> dict[str, Any]:
    """Return the full device record from device_repo.getDeviceData when available."""
    mac = row.get("devMac")
    full = device_repo.getDeviceData(mac) if mac and hasattr(device_repo, "getDeviceData") else None
    return full if isinstance(full, dict) and full else row


def _ambiguous(pool: list[dict[str, Any]], msg: str) -> dict[str, Any]:
    """Return an ambiguous_target error payload listing up to five matching candidate devices."""
    return {"ok": False, "error": "ambiguous_target", "candidates": [_candidate_summary(r) for r in pool[:5]], "message": msg}


def resolve_device(target: str, device_repo: Any = None, allow_latest: bool = True) -> dict[str, Any]:
    """Resolve a device by latest, MAC, IP, exact name/FQDN, or unique substring."""
    if not isinstance(target, str) or not target.strip() or target.strip().lower() in {"(unknown)", "dont_force", "default"}:
        return {"ok": False, "error": "invalid_target", "message": "Target must be a valid device identifier."}
    t = target.strip()
    if device_repo is None:
        from models.device_instance import DeviceInstance
        device_repo = DeviceInstance()
    if t.lower() == "latest":
        if not allow_latest:
            return {"ok": False, "error": "latest_not_allowed", "message": "'latest' is not allowed for this operation."}
        latest = device_repo.getLatest()
        row = latest[0] if isinstance(latest, list) and latest else (latest if isinstance(latest, dict) and latest else None)
        return (
            {"ok": True, "device": _hydrate_row(row, device_repo), "matched_by": "latest"}
            if row
            else {"ok": False, "error": "device_not_found", "message": "No latest device found."}
        )
    if _MAC_RE.match(t) or t.lower() == "internet":
        norm_mac = "internet" if t.lower() == "internet" else t.lower().replace("-", ":")
        row = (device_repo.getDeviceData(norm_mac) if hasattr(device_repo, "getDeviceData") else None) or (
            device_repo.getByMac(norm_mac) if hasattr(device_repo, "getByMac") else None
        )
        return (
            {"ok": True, "device": _hydrate_row(row, device_repo), "matched_by": "mac"}
            if row
            else {"ok": False, "error": "device_not_found", "message": f"Device '{norm_mac}' not found."}
        )
    all_rows: list[dict[str, Any]] = device_repo.getAll() or []
    if (tip := _parse_ip(t)) is not None:
        ip_m = [r for r in all_rows if tip in (_parse_ip(r.get("devLastIP")), _parse_ip(r.get("devPrimaryIPv4")), _parse_ip(r.get("devPrimaryIPv6")))]
        pool = [r for r in ip_m if int(r.get("devPresentLastScan") or 0) == 1] or ip_m
        if len(pool) == 1:
            return {"ok": True, "device": _hydrate_row(pool[0], device_repo), "matched_by": "ip"}
        return _ambiguous(pool, f"Multiple devices match IP '{t}'.") if pool else {"ok": False, "error": "device_not_found", "message": f"No device found with IP '{t}'."}
    tl = t.lower()
    exact = [r for r in all_rows if tl in ((r.get("devName") or "").strip().lower(), clean_text(r.get("devName") or "").lower(), (r.get("devFQDN") or "").strip().lower())]
    if exact:
        on = [r for r in exact if int(r.get("devPresentLastScan") or 0) == 1]
        pool = on if len(on) == 1 else exact
        return {"ok": True, "device": _hydrate_row(pool[0], device_repo), "matched_by": "name"} if len(pool) == 1 else _ambiguous(pool, f"Multiple devices match name '{t}'.")
    sub = [r for r in all_rows if ((cn := clean_text(r.get("devName") or "").lower()) not in _EMPTY_SENTINELS and tl in cn) or tl in (r.get("devFQDN") or "").strip().lower()]
    if len(sub) == 1:
        return {"ok": True, "device": _hydrate_row(sub[0], device_repo), "matched_by": "substring"}
    return _ambiguous(sub, f"Multiple devices partially match '{t}'.") if sub else {"ok": False, "error": "device_not_found", "message": f"No device found matching '{t}'."}


class PendingPurgeStore:
    """Thread-safe bounded confirmation store with HMAC-SHA256 binding and TTL."""

    def __init__(self, max_pending: int = 32, ttl_seconds: int = 120) -> None:
        """Initialize the confirmation store with bounded entry count, TTL seconds, and HMAC key."""
        if not isinstance(max_pending, int) or isinstance(max_pending, bool) or max_pending < 1:
            raise ValueError("max_pending must be >= 1")
        if not isinstance(ttl_seconds, (int, float)) or isinstance(ttl_seconds, bool) or ttl_seconds < 0:
            raise ValueError("ttl_seconds must be >= 0")
        self._max_pending, self._ttl_seconds = max_pending, ttl_seconds
        self._secret, self._lock, self._entries = secrets.token_bytes(32), threading.Lock(), {}

    def _sign(self, request_id: str, action: str, target_key: str, session_key: str, confirm_phrase: str) -> str:
        """Return the HMAC-SHA256 hex digest binding all five purge confirmation fields."""
        return hmac.new(self._secret, "\x00".join((request_id, action, target_key, session_key, confirm_phrase)).encode("utf-8"), hashlib.sha256).hexdigest()

    def issue(self, action: str, target_key: str, session_key: str, summary: str = "") -> dict[str, Any]:
        """Issue a bounded, HMAC-bound purge confirmation challenge."""
        if not all(isinstance(x, str) and bool(x.strip()) for x in (action, target_key, session_key)):
            raise ValueError("action, target_key, and session_key must be non-empty strings")
        now = time.monotonic()
        with self._lock:
            for k in [k for k, v in self._entries.items() if (now - v["created_at"]) > self._ttl_seconds]:
                del self._entries[k]
            if len(self._entries) >= self._max_pending:
                del self._entries[next(iter(self._entries))]
            rid, phrase = secrets.token_hex(8), f"PURGE {action} {target_key}"
            self._entries[rid] = {
                "request_id": rid, "action": action, "target_key": target_key, "session_key": session_key,
                "confirm_phrase": phrase, "summary": summary, "created_at": now,
                "sig": self._sign(rid, action, target_key, session_key, phrase),
            }
        return {"request_id": rid, "confirm_phrase": phrase, "expires_in_seconds": self._ttl_seconds, "action": action, "target": target_key, "summary": summary}

    def consume(self, request_id: str, confirm_phrase: str, action: str, target_key: str, session_key: str) -> dict[str, Any]:
        """Verify HMAC, TTL, and 5-field binding, then pop entry to prevent replay."""
        if not all(isinstance(x, str) and bool(x.strip()) for x in (request_id, confirm_phrase, action, target_key, session_key)):
            return {"ok": False, "error": "invalid_input", "message": "All confirmation parameters must be non-empty strings."}
        now = time.monotonic()
        with self._lock:
            if (entry := self._entries.get(request_id)) is None:
                return {"ok": False, "error": "not_found", "message": "Unknown or already consumed request_id."}
            if (now - entry["created_at"]) > self._ttl_seconds:
                del self._entries[request_id]
                return {"ok": False, "error": "expired", "message": "Purge confirmation expired."}
            if not hmac.compare_digest(entry["sig"], self._sign(request_id, action, target_key, session_key, confirm_phrase)):
                return {"ok": False, "error": "mismatch", "message": "Confirmation details do not match."}
            del self._entries[request_id]
            return {"ok": True, "entry": {k: v for k, v in entry.items() if k != "sig"}}


_DEVICE_WRITE_LOCKS = tuple(threading.Lock() for _ in range(64))
_TOPOLOGY_WRITE_LOCK = threading.Lock()


def _canonicalize_lock_mac(mac: str) -> str:
    """Canonicalize accepted MAC formats to match plugin_helper.normalize_mac() using stdlib only."""
    s = str(mac or "").strip().lower()
    if not s or s == "internet":
        return s
    if ":" in s:
        parts = s.split(":")
    elif "-" in s:
        parts = s.split("-")
    elif "." in s and len(s.replace(".", "")) == 12:
        compact = s.replace(".", "")
        parts = [compact[i:i + 2] for i in range(0, 12, 2)]
    else:
        parts = [s[i:i + 2] for i in range(0, len(s), 2)]
    return ":".join("*" if p.strip() == "*" else p.strip().zfill(2) for p in parts)


def _device_lock_index(mac: str) -> int:
    """Return the stripe index in _DEVICE_WRITE_LOCKS for a canonicalized device MAC."""
    return zlib.crc32(_canonicalize_lock_mac(mac).encode("utf-8")) % len(_DEVICE_WRITE_LOCKS)


def device_write_lock(mac: str) -> threading.Lock:
    """Return the striped mutex protecting concurrent writes to a device MAC."""
    return _DEVICE_WRITE_LOCKS[_device_lock_index(mac)]


@contextlib.contextmanager
def device_write_locks(macs: Any = None):
    """Acquire striped device write mutexes in ascending index order to prevent deadlocks."""
    if macs is None:
        indices = range(len(_DEVICE_WRITE_LOCKS))
    elif isinstance(macs, str):
        indices = (_device_lock_index(macs),)
    else:
        indices = sorted({_device_lock_index(m) for m in macs if isinstance(m, str) and m.strip()})
    with contextlib.ExitStack() as stack:
        for idx in indices:
            stack.enter_context(_DEVICE_WRITE_LOCKS[idx])
        yield


def topology_write_lock() -> threading.Lock:
    """Return the module-level mutex serializing cross-device topology parent checks and writes."""
    return _TOPOLOGY_WRITE_LOCK

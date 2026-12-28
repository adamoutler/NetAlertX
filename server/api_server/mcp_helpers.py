"""Stdlib-only helpers for NetAlertX MCP tools: pruning, compact YAML, text/secret hygiene, device resolution, and purge confirmation."""

from __future__ import annotations

import hashlib
import hmac
import html
import ipaddress
import json
import re
import secrets
import threading
import time
from typing import Any

_EMPTY_SENTINELS = frozenset({"", "dont_force", "default", "(unknown)"})
_YAML_RESERVED = frozenset({"true", "false", "null", "none", "yes", "no", "on", "off", "~", "y", "n", ".nan", ".inf", "-.inf"})
_YAML_SPECIAL = frozenset(":#{}[],&*?|-<>=!%@`'\"\\")
_NUM_RE = re.compile(r"^[+-]?(?:\d+|\d*\.\d+)(?:[eE][+-]?\d+)?$|^0[xXoObB][0-9a-fA-F_]+$")
_MAC_RE = re.compile(r"^(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$")
_FAV_BADGE_RE = re.compile(
    r"""<span\b[^>]*class=["'][^"']*text-yellow[^"']*["'][^>]*>\s*(?:&#9733;?|&#x2605;?|\u2605)\s*</span>(?:\s|&nbsp;|\xa0)*""",
    re.IGNORECASE,
)
_SCRIPT_STYLE_RE = re.compile(r"<(script|style|svg)\b[^>]*>.*?</\1\s*>", re.IGNORECASE | re.DOTALL)
_TAG_RE = re.compile(r"<[^>]+>")
_URI_RE = re.compile(r"\b(?:javascript|vbscript|data)\s*:[^\s<>\"']*", re.IGNORECASE)
_EVENT_RE = re.compile(r"\bon\w+\s*=", re.IGNORECASE)
_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f]")
_HSPACE_RE = re.compile(r" {2,}")
_URL_USERINFO_RE = re.compile(r"([a-z][a-z0-9+.-]*://[^/\s:@\"']+):[^/\s@\"']+@", re.IGNORECASE)
_QUERY_CRED_RE = re.compile(r"([?&](?:api_token|access_token|token|password|secret|apikey|key)=)([^&\s\"'<>)\]]+)", re.IGNORECASE)
_AUTH_HDR_RE = re.compile(r"\b(Bearer|Basic)\s+([A-Za-z0-9._~+/=-]+)", re.IGNORECASE)
_ASSIGN_SECRET_RE = re.compile(
    r"""(["']?[A-Za-z0-9_]*(?:_PASS[A-Za-z0-9_]*|_TOKEN[A-Za-z0-9_]*|_SECRET[A-Za-z0-9_]*|_KEY[A-Za-z0-9_]*"""
    r"""|API_TOKEN|SHA256[A-Za-z0-9_]*|WEBHOOK_URL[A-Za-z0-9_]*)["']?\s*[:=]\s*["']?)([^"'\s,}]+)""",
    re.IGNORECASE,
)


def _is_empty_val(val: Any) -> bool:
    if val is None:
        return True
    if isinstance(val, (bool, int, float)):
        return False
    if isinstance(val, str):
        return val in _EMPTY_SENTINELS
    if isinstance(val, (list, tuple, dict)):
        return len(val) == 0
    return False


def prune_empty(value: Any) -> Any:
    """Recursively strip empty/sentinel values while preserving 0, 0.0, False, and True."""
    if isinstance(value, (bool, int, float)):
        return value
    if value is None:
        return None
    if isinstance(value, str):
        return None if value in _EMPTY_SENTINELS else value
    if isinstance(value, dict):
        out: dict[Any, Any] = {}
        for k, v in value.items():
            pv = prune_empty(v)
            if not _is_empty_val(pv):
                out[k] = pv
        return out
    if isinstance(value, (list, tuple)):
        items = [pv for item in value if not _is_empty_val(pv := prune_empty(item))]
        return items
    return value


def _yaml_scalar(val: Any) -> str:
    if val is None:
        return "null"
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    s = str(val)
    if not s or s != s.strip() or any(ord(c) < 32 or c in _YAML_SPECIAL for c in s) or s.lower() in _YAML_RESERVED or _NUM_RE.match(s):
        return json.dumps(s, ensure_ascii=False)
    return s


def _is_flat_scalar(val: Any) -> bool:
    return val is None or isinstance(val, (bool, int, float)) or (isinstance(val, str) and "\n" not in val)


def _dump_node(node: Any, indent: int) -> list[str]:
    pad = " " * indent
    if isinstance(node, dict):
        lines: list[str] = []
        for k, v in node.items():
            key_s = _yaml_scalar(str(k))
            if isinstance(v, str) and "\n" in v:
                lines.append(f"{pad}{key_s}: |")
                for sub in v.splitlines():
                    lines.append(f"{pad}  {sub}")
            elif isinstance(v, list) and v and all(_is_flat_scalar(x) for x in v):
                inline = "[" + ", ".join(_yaml_scalar(x) for x in v) + "]"
                if len(inline) <= 100:
                    lines.append(f"{pad}{key_s}: {inline}")
                else:
                    lines.append(f"{pad}{key_s}:")
                    lines.extend(_dump_node(v, indent + 2))
            elif isinstance(v, (dict, list)) and v:
                lines.append(f"{pad}{key_s}:")
                lines.extend(_dump_node(v, indent + 2))
            else:
                lines.append(f"{pad}{key_s}: {_yaml_scalar(v)}")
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
                lines.append(f"{pad}- |")
                for sub in item.splitlines():
                    lines.append(f"{pad}  {sub}")
            elif isinstance(item, (dict, list)) and item:
                sub_lines = _dump_node(item, indent + 2)
                first = sub_lines[0].lstrip()
                lines.append(f"{pad}- {first}")
                lines.extend(sub_lines[1:])
            else:
                lines.append(f"{pad}- {_yaml_scalar(item)}")
        return lines
    return [f"{pad}{_yaml_scalar(node)}"]


def dump_compact_yaml(data: Any) -> str:
    """Prune empty fields and render compact, anchor-free 2-space YAML."""
    pruned = prune_empty(data)
    if _is_empty_val(pruned):
        return "[]" if isinstance(data, (list, tuple)) else "{}"
    return "\n".join(_dump_node(pruned, 0))


def clean_text(raw: Any, max_len: int = 500) -> str:
    """Unescape HTML, strip badges/tags/scripts/URIs/handlers, normalize whitespace, and truncate."""
    if raw is None:
        return ""
    s = raw if isinstance(raw, str) else str(raw)
    s = _FAV_BADGE_RE.sub("", s)
    for _ in range(3):
        unescaped = html.unescape(s)
        if unescaped == s:
            break
        s = unescaped
    s = _CTRL_RE.sub("", s)
    s = _SCRIPT_STYLE_RE.sub("", s)
    s = _TAG_RE.sub("", s)
    s = _URI_RE.sub("", s)
    s = _EVENT_RE.sub("", s)
    s = s.replace("\xa0", " ")
    s = _HSPACE_RE.sub(" ", s).strip()
    return s[:max_len]


def redact_secrets(text: str) -> str:
    """Scrub URL userinfo, query credentials, auth headers, and secret assignments."""
    if text is None:
        return ""
    s = str(text)
    s = _URL_USERINFO_RE.sub(r"\1:<redacted>@", s)
    s = _QUERY_CRED_RE.sub(r"\1<redacted>", s)
    s = _AUTH_HDR_RE.sub(r"\1 <redacted>", s)
    s = _ASSIGN_SECRET_RE.sub(r"\1<redacted>", s)
    return s


def _parse_ip(val: Any) -> ipaddress.IPv4Address | ipaddress.IPv6Address | None:
    if not val:
        return None
    try:
        return ipaddress.ip_address(str(val).strip())
    except ValueError:
        return None


def _candidate_summary(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "mac": row.get("devMac", ""),
        "name": clean_text(row.get("devName", ""), 80),
        "ip": row.get("devLastIP", ""),
        "online": int(row.get("devPresentLastScan") or 0) == 1,
    }


def resolve_device(target: str, device_repo: Any = None, allow_latest: bool = True) -> dict[str, Any]:
    """Resolve a device by latest, MAC, IP, exact name/FQDN, or unique substring."""
    if not isinstance(target, str) or not target.strip():
        return {"ok": False, "error": "invalid_target", "message": "Target must be a non-empty string."}
    t = target.strip()
    if device_repo is None:
        from models.device_instance import DeviceInstance
        device_repo = DeviceInstance()

    if t.lower() == "latest":
        if not allow_latest:
            return {"ok": False, "error": "latest_not_allowed", "message": "'latest' is not allowed for this operation."}
        latest = device_repo.getLatest()
        row = latest[0] if isinstance(latest, list) and latest else (latest if isinstance(latest, dict) and latest else None)
        if row:
            return {"ok": True, "device": row, "matched_by": "latest"}
        return {"ok": False, "error": "device_not_found", "message": "No latest device found."}

    if _MAC_RE.match(t) or t.lower() == "internet":
        norm_mac = "internet" if t.lower() == "internet" else t.lower().replace("-", ":")
        row = device_repo.getDeviceData(norm_mac) if hasattr(device_repo, "getDeviceData") else None
        if not row and hasattr(device_repo, "getByMac"):
            row = device_repo.getByMac(norm_mac)
        if row:
            return {"ok": True, "device": row, "matched_by": "mac"}
        return {"ok": False, "error": "device_not_found", "message": f"Device '{norm_mac}' not found."}

    all_rows: list[dict[str, Any]] = device_repo.getAll() or []
    try:
        target_ip = ipaddress.ip_address(t)
        ip_matches = [
            r for r in all_rows
            if target_ip in (_parse_ip(r.get("devLastIP")), _parse_ip(r.get("devPrimaryIPv4")), _parse_ip(r.get("devPrimaryIPv6")))
        ]
        online = [r for r in ip_matches if int(r.get("devPresentLastScan") or 0) == 1]
        pool = online if online else ip_matches
        if len(pool) == 1:
            row = pool[0]
            mac = row.get("devMac")
            full = device_repo.getDeviceData(mac) if mac and hasattr(device_repo, "getDeviceData") else None
            return {"ok": True, "device": full or row, "matched_by": "ip"}
        if len(pool) > 1:
            return {
                "ok": False,
                "error": "ambiguous_target",
                "candidates": [_candidate_summary(r) for r in pool[:5]],
                "message": f"Multiple devices match IP '{t}'.",
            }
        return {"ok": False, "error": "device_not_found", "message": f"No device found with IP '{t}'."}
    except ValueError:
        pass

    tl = t.lower()
    exact = [
        r for r in all_rows
        if tl in ((r.get("devName") or "").strip().lower(), clean_text(r.get("devName") or "").lower(), (r.get("devFQDN") or "").strip().lower())
    ]
    if len(exact) == 1:
        return {"ok": True, "device": exact[0], "matched_by": "name"}
    if len(exact) > 1:
        return {
            "ok": False,
            "error": "ambiguous_target",
            "candidates": [_candidate_summary(r) for r in exact[:5]],
            "message": f"Multiple devices match name '{t}'.",
        }

    sub = [
        r for r in all_rows
        if tl in clean_text(r.get("devName") or "").lower() or tl in (r.get("devFQDN") or "").strip().lower()
    ]
    if len(sub) == 1:
        return {"ok": True, "device": sub[0], "matched_by": "substring"}
    if len(sub) > 1:
        return {
            "ok": False,
            "error": "ambiguous_target",
            "candidates": [_candidate_summary(r) for r in sub[:5]],
            "message": f"Multiple devices partially match '{t}'.",
        }
    return {"ok": False, "error": "device_not_found", "message": f"No device found matching '{t}'."}


class PendingPurgeStore:
    """Thread-safe bounded confirmation store with HMAC-SHA256 binding and TTL."""

    def __init__(self, max_pending: int = 32, ttl_seconds: int = 120) -> None:
        self._max_pending = max_pending
        self._ttl_seconds = ttl_seconds
        self._secret = secrets.token_bytes(32)
        self._lock = threading.Lock()
        self._entries: dict[str, dict[str, Any]] = {}

    def _sign(self, request_id: str, action: str, target_key: str, session_key: str, confirm_phrase: str) -> str:
        msg = "\x00".join((request_id, action, target_key, session_key, confirm_phrase)).encode("utf-8")
        return hmac.new(self._secret, msg, hashlib.sha256).hexdigest()

    def _prune_expired(self, now: float) -> None:
        expired = [k for k, v in self._entries.items() if (now - v["created_at"]) > self._ttl_seconds]
        for k in expired:
            del self._entries[k]

    def issue(self, action: str, target_key: str, session_key: str, summary: str = "") -> dict[str, Any]:
        """Issue a bounded, HMAC-bound purge confirmation challenge."""
        now = time.monotonic()
        with self._lock:
            self._prune_expired(now)
            if len(self._entries) >= self._max_pending:
                oldest = next(iter(self._entries))
                del self._entries[oldest]
            request_id = secrets.token_hex(8)
            confirm_phrase = f"PURGE {action} {target_key}"
            sig = self._sign(request_id, action, target_key, session_key, confirm_phrase)
            self._entries[request_id] = {
                "request_id": request_id,
                "action": action,
                "target_key": target_key,
                "session_key": session_key,
                "confirm_phrase": confirm_phrase,
                "summary": summary,
                "created_at": now,
                "sig": sig,
            }
        return {
            "request_id": request_id,
            "confirm_phrase": confirm_phrase,
            "expires_in_seconds": self._ttl_seconds,
            "action": action,
            "target": target_key,
            "summary": summary,
        }

    def consume(self, request_id: str, confirm_phrase: str, action: str, target_key: str, session_key: str) -> dict[str, Any]:
        """Verify HMAC, TTL, and 5-field binding, then pop entry to prevent replay."""
        now = time.monotonic()
        with self._lock:
            entry = self._entries.get(request_id)
            if entry is None:
                return {"ok": False, "error": "not_found", "message": "Unknown or already consumed request_id."}
            if (now - entry["created_at"]) > self._ttl_seconds:
                del self._entries[request_id]
                return {"ok": False, "error": "expired", "message": "Purge confirmation expired."}
            expected_sig = self._sign(request_id, action, target_key, session_key, confirm_phrase)
            if not hmac.compare_digest(entry["sig"], expected_sig):
                return {"ok": False, "error": "mismatch", "message": "Confirmation details do not match."}
            del self._entries[request_id]
            return {"ok": True, "entry": entry}

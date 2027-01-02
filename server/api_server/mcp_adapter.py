"""7-tool intent-driven MCP surface adapter for NetAlertX."""

from __future__ import annotations

import ast
import base64
import contextlib
import fcntl
import ipaddress
import json
import math
import os
import re
import secrets
import stat
import socket
import subprocess
import threading
import time
from collections import Counter
from datetime import timedelta
from typing import Any

from flask import Flask, has_app_context

from api_server.health_endpoint import get_health_status
from api_server.mcp_helpers import (
    PendingPurgeStore,
    clean_text,
    device_write_lock,
    device_write_locks,
    dump_compact_yaml,
    redact_and_clean,
    redact_secrets,
    resolve_device,
    strip_ansi,
    topology_write_lock,
)
from api_server.nettools_endpoint import (
    internet_info,
    network_interfaces,
    nmap_scan,
    nslookup,
    traceroute,
    wakeonlan,
)
from api_server.openapi.registry import is_tool_disabled
from api_server.sessions_endpoint import get_sessions
from app_state import updateState
from helper import decode_textarea_escapes, get_setting_value
from utils.datetime_utils import timeNowUTC
from logger import mylog
from messaging.in_app import (
    get_unread_notifications,
    mark_all_notifications_read,
    mark_notification_as_read,
    read_notifications_file,
    write_notification,
)
from models.device_instance import FIELD_SOURCE_MAP, DeviceInstance
from models.event_instance import EventInstance
from models.plugin_object_instance import PluginObjectInstance
from models.user_events_queue_instance import UserEventsQueueInstance


class ToolNotFoundError(KeyError):
    """Raised when an unknown or non-allowlisted MCP tool is called."""


PURGE_STORE = PendingPurgeStore(max_pending=32, ttl_seconds=120)

_SENTINELS = frozenset({"", "dont_force", "default", "(unknown)"})
_VALID_STATUSES = frozenset({"all", "connected", "down", "offline", "favorites", "new", "archived", "my"})
_VALID_LODS = frozenset({"summary", "standard", "full"})
_PROBE_ACTIONS = frozenset(
    {"nmap", "traceroute", "nslookup", "internet_info", "interfaces", "trigger_plugin", "scan_status", "pause_scans", "resume_scans"}
)
_PROBE_MODES = frozenset({"fast", "normal", "detail", "skipdiscovery"})
_EVENT_SCOPES = frozenset({"events", "down_alerts", "sessions", "notifications", "mark_read"})
_PURGE_OPS = frozenset(
    {"delete_device", "delete_unknown_devices", "delete_empty_macs", "delete_device_events", "delete_old_events", "reset_device_props"}
)
_SECRET_KEY_RE = re.compile(
    r"(?:^|[^A-Za-z0-9])(?:PASS|PASSWORD|PASSWD|PWD|SETPWD|TOKEN|SECRET|APIKEY|API[_-]?KEY|PRIVATE[_-]?KEY|"
    r"CLIENT[_-]?SECRET|USER[_-]?KEY|ENCRYPTION[_-]?KEY|AUTH[_-]?TOKEN|KEY|WEBHOOK|SHA256|BEARER|COOKIE|"
    r"CUSTOM[_-]?HEADERS|URL[_-]?QUERY[_-]?STRING|COMMUNITY|AUTHORIZATION)\d*(?:[^A-Za-z0-9]|\Z)"
    r"|(?:token|secret|passwd|password|apikey|webhook|bearer|privatekey|clientsecret|encryptionkey|"
    r"userkey|authtoken|authheader|authorization|sshkey|masterkey|signingkey|jwttoken|oauthtoken|"
    r"csrftoken|smtppass|dbpass|adminpass|proxypass|webhookurl|smtppassword|dbpassword|userpassword|"
    r"adminpassword|apipassword|accesskey|cookie|hmackey|aeskey|rsakey|licensekey|sessionkey|"
    r"enckey|authkey|apipass|mailpass|redispass|ldappass|bindpass|smtppwd|dbpwd|"
    r"passphrase|privkey|credential|mysqlpass|ftppass|sshpass|adminpwd|userpwd|mailpwd)",
    re.IGNORECASE,
)
_EXPLICIT_SECRET_KEYS = frozenset({
    "TELEGRAM_URL", "APPRISE_URL", "DDNS_UPDATE_URL", "NTFY_TOPIC", "NTFY_CUSTOM_HEADERS",
    "UNIFIAPI_sites", "RSTIMPRT_imports", "SNMPDSC_routers", "PUSHOVER_USER_KEY", "SYNC_encryption_key",
})
_EXPLICIT_SECRET_KEYS_LOWER = frozenset(k.lower() for k in _EXPLICIT_SECRET_KEYS)
_PATH_RE = re.compile(r"(?<![A-Za-z0-9:])/(?:[A-Za-z0-9._-]+/)+[A-Za-z0-9._-]*")
_IMMUTABLE_KEYS = frozenset({
    "API_TOKEN", "MCP_DISABLED_TOOLS", "CORS_ORIGINS", "GRAPHQL_PORT",
    "API_CUSTOM_SQL", "BACKEND_API_URL", "REPORT_DASHBOARD_URL", "LOADED_PLUGINS",
    "DISCOVER_PLUGINS", "SCAN_SUBNETS", "VERSION", "UI_ICONS", "CUSTPROP_icon",
    "NEWDEV_devIcon", "NEWDEV_devCustomProps", "SNMPDSC_routers", "DOCKERDISC_hosts",
    "RSTIMPRT_imports", "UNIFIAPI_sites", "WEBMON_urls_to_check", "DHCPLSS_paths_to_check",
    "CSVBCKP_location", "CSVBCKP_overwrite", "FREEBOX_address",
})
_IMMUTABLE_KEYS_LOWER = frozenset(k.lower() for k in _IMMUTABLE_KEYS)
_IMMUTABLE_PREFIXES = ("SETPWD_", "AUTH_", "LDAP_", "SYNC_", "MCP_", "NETALERTX_")
_IMMUTABLE_PREFIXES_LOWER = tuple(p.lower() for p in _IMMUTABLE_PREFIXES)
_IMMUTABLE_TOKEN_RE = re.compile(
    r"(?:^|_)(?:CMD|ARGS|ARG|SQL|PATH|PATHS|LOCATION|URL|URLS|HOST|HOSTS|SERVER|BROKER|SCRIPT|EXEC|ICON|ICONS|CUSTOMPROPS)\d*(?:_|\Z)"
    r"|(?:api|plugin|custom|check|smtp|db|backup|exec|script|server|web|report|csv|dhcp)"
    r"(?:cmd|args?|sql|paths?|location|urls?|hosts?|server|broker|script|exec|icons?|customprops)\d*(?:[_\d-]|\Z)"
    r"|(?-i:(?:Cmd|Args?|Sql|Paths?|Location|Urls?|Hosts?|Server|Broker|Script|Exec|Icons?|CustomProps)(?:[_\d-]|(?=[A-Z])|\Z))"
    r"|(?-i:^(?:cmd|url|sql|host|path|exec|script|server)[A-Z])",
    re.IGNORECASE,
)
_SETTING_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}\Z")
_BLOCKED_IMDS_V6 = ipaddress.IPv6Address("fd00:ec2::254")
_NAT64_NET = ipaddress.IPv6Network("64:ff9b::/96")
_NAT64_LOCAL_NET = ipaddress.IPv6Network("64:ff9b:1::/48")
_IPV4_TRANSLATED_NET = ipaddress.IPv6Network("::ffff:0:0:0/96")
_IPV4_ZERO_NET = ipaddress.IPv4Network("0.0.0.0/8")
_CGNAT_NET = ipaddress.IPv4Network("100.64.0.0/10")
_BROADCAST_V4 = ipaddress.IPv4Address("255.255.255.255")
_MAC_RE = re.compile(r"^(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}\Z")
_DNS_LABEL_RE = re.compile(r"^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\Z")
_DNS_TLD_RE = re.compile(r"^[A-Za-z]{2,63}\Z")
_STRIP_KEYS = frozenset({"devGUID", "devIcon", "devCustomProps", "devChildrenDynamic", "devChildrenNicsDynamic", "id", "title", "favorite"})
_FORBIDDEN_LOCK_FIELDS = frozenset({"devIcon", "devCustomProps"})
_DEVICE_COL_MAP = {
    "alias": "devName", "owner": "devOwner", "device_type": "devType", "vendor": "devVendor",
    "group": "devGroup", "location": "devLocation", "vlan": "devVlan", "parent": "devParentMAC",
    "parent_port": "devParentPort", "favorite": "devFavorite", "alert_down": "devAlertDown",
    "alert_events": "devAlertEvents", "can_sleep": "devCanSleep", "archived": "devIsArchived",
    "is_new": "devIsNew", "comments": "devComments",
}
_BOOL_INT_COLS = frozenset({"devFavorite", "devAlertDown", "devAlertEvents", "devCanSleep", "devIsArchived", "devIsNew"})
_TEXT_COLS = frozenset({"devName", "devOwner", "devType", "devVendor", "devGroup", "devLocation", "devVlan", "devParentPort", "devComments"})
_EVENT_TOTAL_KEYS = ("total", "sessions", "missing", "voided", "new", "down")
_LOCKABLE_CHOICES = sorted((set(FIELD_SOURCE_MAP.keys()) - {"devMac"} - _FORBIDDEN_LOCK_FIELDS).union(
    {alias for alias, col in _DEVICE_COL_MAP.items() if col in FIELD_SOURCE_MAP and col != "devMac"}
))


def _schema(props: dict[str, Any], req: list[str] | None = None) -> dict[str, Any]:
    """Build a strict JSON Schema object definition disallowing extra properties."""
    s: dict[str, Any] = {"type": "object", "properties": props, "additionalProperties": False}
    if req:
        s["required"] = req
    return s


_TOOLS_SPEC: tuple[dict[str, Any], ...] = (
    {
        "name": "network_overview",
        "description": "Get network summary: device totals, 7d events, top down/new devices, health, scan state, plugins, and groups/locations/types.",
        "inputSchema": _schema({}),
    },
    {
        "name": "devices",
        "description": "Inspect one device (target: MAC/IP/name/latest) or list/filter devices (status, group, location, parent, query='help').",
        "inputSchema": _schema({
            "target": {"type": "string"}, "status": {"type": "string", "enum": sorted(_VALID_STATUSES)},
            "query": {"type": "string"}, "group": {"type": "string"}, "location": {"type": "string"},
            "parent": {"type": "string"}, "lod": {"type": "string", "enum": sorted(_VALID_LODS)},
            "limit": {"type": "integer", "minimum": 1, "maximum": 100}, "offset": {"type": "integer", "minimum": 0},
        }),
    },
    {
        "name": "manage_device",
        "description": "Update device metadata, topology parent, alert flags, field locks, WoL, or create_new by MAC (optional initial ip on create_new).",
        "inputSchema": _schema({
            "target": {"type": "string"}, "alias": {"type": "string"}, "owner": {"type": "string"},
            "device_type": {"type": "string"}, "vendor": {"type": "string"}, "group": {"type": "string"},
            "location": {"type": "string"}, "vlan": {"type": "string"}, "parent": {"type": "string"},
            "parent_port": {"type": "string"}, "favorite": {"type": "boolean"}, "alert_down": {"type": "boolean"},
            "alert_events": {"type": "boolean"}, "can_sleep": {"type": "boolean"}, "archived": {"type": "boolean"},
            "is_new": {"type": "boolean"}, "comments": {"type": "string"},
            "ip": {"type": "string", "description": "Initial IPv4/IPv6 address (only used when create_new=true; existing device IPs are scan-managed)."},
            "lock_fields": {"type": "array", "items": {"type": "string", "enum": _LOCKABLE_CHOICES}},
            "unlock_fields": {"type": "array", "items": {"type": "string", "enum": _LOCKABLE_CHOICES}},
            "wake": {"type": "boolean"}, "create_new": {"type": "boolean"},
        }, ["target"]),
    },
    {
        "name": "network_probe",
        "description": "Run active network tools (nmap, traceroute, nslookup, internet_info, interfaces) or control scans/plugins.",
        "inputSchema": _schema({
            "action": {"type": "string", "enum": sorted(_PROBE_ACTIONS)}, "target": {"type": "string"},
            "mode": {"type": "string", "enum": sorted(_PROBE_MODES)}, "plugin": {"type": "string"},
            "pause_minutes": {"type": "integer", "minimum": 1, "maximum": 1440},
        }, ["action"]),
    },
    {
        "name": "investigate_events",
        "description": "Query events, down_alerts, sessions, notifications, or mark_read (hours defaults to 24, max 720; target accepts MAC/IP/name).",
        "inputSchema": _schema({
            "scope": {"type": "string", "enum": sorted(_EVENT_SCOPES)}, "target": {"type": "string"},
            "hours": {"type": "integer", "minimum": 1, "maximum": 720},
            "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            "mark_read_guid": {"type": "string"},
        }),
    },
    {
        "name": "manage_settings",
        "description": "Search (omit query to list groups), get (keys list; returns native value, data_type, options, readonly), or set (updates dict using native JSON types matching data_type; writes app.conf).",
        "inputSchema": _schema({
            "action": {"type": "string", "enum": ["search", "get", "set"]},
            "query": {"type": "string"}, "keys": {"type": "array", "items": {"type": "string"}},
            "updates": {"type": "object"},
        }),
    },
    {
        "name": "purge_records",
        "description": "Two-stage HMAC-confirmed deletion or reset of devices and events (request then confirm with request_id and confirm_phrase).",
        "inputSchema": _schema({
            "stage": {"type": "string", "enum": ["request", "confirm"]},
            "operation": {"type": "string", "enum": sorted(_PURGE_OPS)}, "target": {"type": "string"},
            "older_than_days": {"type": "integer", "minimum": 1},
            "request_id": {"type": "string"}, "confirm_phrase": {"type": "string"},
        }, ["stage", "operation"]),
    },
)
_ALLOWED_TOOLS = frozenset(t["name"] for t in _TOOLS_SPEC)


_UNSAFE_MARKUP_RE = re.compile(
    r"<\s*/?\s*(?:script|style|svg|iframe|object|embed|form|meta|link|base)\b"
    r"""|["'][\s/]*on[a-z]+\s*="""
    r"|\b(?:javascript|vbscript)\s*:"
    r"|\bdata\s*:\s*(?:text/html|application/xhtml|image/svg)",
    re.IGNORECASE,
)
_TAG_START_RE = re.compile(r"<\s*[a-zA-Z]")
_TAG_EVENT_ATTR_RE = re.compile(r"(?<![a-zA-Z0-9_])on[a-z]+\s*=", re.IGNORECASE)
_WRITE_CTRL_RE = re.compile(r"[\x00-\x08\x0b-\x1f\x7f-\x9f]")


def _sanitize_device_write_text(raw: Any, field: str, max_len: int) -> tuple[str | None, dict[str, Any] | None]:
    """Preserve ordinary device metadata text while stripping controls and rejecting over-length or unsafe markup."""
    s = strip_ansi(raw if isinstance(raw, str) else str(raw))
    s = s.replace("\r\n", "\n").replace("\r", "\n")
    s = _WRITE_CTRL_RE.sub("", s)
    if field != "comments":
        s = s.replace("\n", " ").replace("\t", " ")
    s = s.strip()
    if len(s) > max_len:
        return None, _err("invalid_field_length", f"Field '{field}' exceeds maximum length of {max_len} characters.")
    if _UNSAFE_MARKUP_RE.search(s):
        return None, _err("invalid_field_value", f"Field '{field}' contains disallowed HTML or script markup.")
    if (tm := _TAG_START_RE.search(s)) and _TAG_EVENT_ATTR_RE.search(s, tm.end()):
        return None, _err("invalid_field_value", f"Field '{field}' contains disallowed HTML or script markup.")
    if field in ("vendor", "device_type") and '"' in s:
        return None, _err("invalid_field_value", f"Field '{field}' cannot contain double quotes.")
    return s, None


def _reply(data: Any, is_error: bool = False, preserve_keys: frozenset[str] = frozenset()) -> dict[str, Any]:
    """Serialize data as Compact YAML inside an MCP tool result payload."""
    return {"content": [{"type": "text", "text": dump_compact_yaml(data, preserve_keys=preserve_keys)}], "isError": is_error}


def _err(code: str, message: str, **extra: Any) -> dict[str, Any]:
    """Build a secret-redacted MCP error payload with an error code and optional fields."""
    return _reply({"error": code, "message": redact_secrets(message), **extra}, is_error=True)


def _live_setting(key: str, default: Any = "") -> Any:
    """Read a live NetAlertX setting bypassing the secondary cache when supported."""
    try:
        return get_setting_value(key, default=default, use_cache=False)
    except TypeError:
        return get_setting_value(key)


def _configured_disabled_tools() -> set[str]:
    """Return normalized tool and operation IDs disabled via live setting or environment."""
    tokens: set[str] = set()
    try:
        setting_val = _live_setting("MCP_DISABLED_TOOLS")
        if isinstance(setting_val, (list, tuple, set)):
            tokens.update(str(p).strip() for p in setting_val if str(p).strip())
        elif setting_val:
            tokens.update(p.strip() for p in str(setting_val).split(",") if p.strip())
    except Exception:
        pass
    env_val = os.getenv("MCP_DISABLED_TOOLS")
    if env_val:
        tokens.update(p.strip() for p in env_val.split(",") if p.strip())
    return tokens


def _is_disabled(*names: str) -> bool:
    """Return True if any given tool or operation ID is disabled by policy."""
    configured = _configured_disabled_tools()
    return any(is_tool_disabled(n) or n in configured for n in names)


def _any_disabled(*op_ids: str) -> str | None:
    """Return the first disabled legacy operation ID, or None if all are enabled."""
    configured = _configured_disabled_tools()
    return next((op for op in op_ids if is_tool_disabled(op) or op in configured), None)


def _call_endpoint(fn: Any, *args: Any, **kwargs: Any) -> tuple[Any, int]:
    """Invoke a Flask endpoint helper inside an app context and return (payload, status_code)."""
    if has_app_context():
        res = fn(*args, **kwargs)
    else:
        with Flask(__name__).app_context():
            res = fn(*args, **kwargs)
    code = 200
    if isinstance(res, tuple) and len(res) == 2:
        res, code = res
    if hasattr(res, "get_json"):
        payload = res.get_json(silent=True)
        return (payload if payload is not None else {"status": code}), int(code)
    return res, int(code)


def _reply_endpoint(payload: Any, code: int, err_code: str = "endpoint_error") -> dict[str, Any]:
    """Convert an endpoint (payload, status_code) tuple into an MCP reply or error."""
    if code >= 400 or (isinstance(payload, dict) and payload.get("success") is False):
        msg = str(payload.get("error") or payload.get("message") or f"Endpoint failed (HTTP {code}).") if isinstance(payload, dict) else f"Endpoint failed (HTTP {code})."
        return _err(err_code, msg, status=code)
    return _reply(payload)


def _check_db_res(res: Any) -> dict[str, Any] | None:
    """Return an MCP error payload when a repository result reports success=False."""
    if isinstance(res, dict) and res.get("success") is False:
        return _err("db_write_failed", str(res.get("error") or "Device update failed."))
    return None


def _call_endpoint_with_timeout(fn: Any, *args: Any, timeout_s: float = 60.0, **kwargs: Any) -> tuple[Any, int]:
    """Run an in-process endpoint helper on a daemon thread with a bounded caller wait."""
    result: list[tuple[Any, int]] = []
    errors: list[BaseException] = []
    done = threading.Event()

    def _runner() -> None:
        """Invoke the endpoint callable and capture its response or exception before signaling done."""
        try:
            result.append(_call_endpoint(fn, *args, **kwargs))
        except BaseException as exc:  # pragma: no cover - re-raised on caller thread
            errors.append(exc)
        finally:
            done.set()

    threading.Thread(target=_runner, daemon=True).start()
    if not done.wait(timeout_s):
        return {"success": False, "error": f"Probe timed out after {int(timeout_s)}s"}, 504
    if errors:
        raise errors[0]
    return result[0]


def _int_param(val: Any, default: int, lo: int, hi: int, name: str) -> tuple[int | None, dict[str, Any] | None]:
    """Validate an integer parameter within [lo, hi], rejecting booleans."""
    if val is None:
        return default, None
    if isinstance(val, bool) or not isinstance(val, int):
        return None, _err("invalid_parameter", f"'{name}' must be an integer.")
    if val < lo or val > hi:
        return None, _err("invalid_parameter", f"'{name}' must be between {lo} and {hi}.")
    return val, None


def _api_path(filename: str) -> str:
    """Resolve a filename inside NETALERTX_API (falling back to NETALERTX_TMP/api)."""
    base = os.getenv("NETALERTX_API") or os.path.join(os.getenv("NETALERTX_TMP", "/tmp"), "api")
    return os.path.join(base, filename)


def _conf_path() -> str:
    """Resolve the active app.conf path from NETALERTX_CONFIG or NETALERTX_DATA."""
    base = os.getenv("NETALERTX_CONFIG") or os.path.join(os.getenv("NETALERTX_DATA", "/data"), "config")
    return os.path.join(base, "app.conf")


def _read_json_file(path: str, default: Any) -> Any:
    """Read and parse a JSON file, returning default on any read or decode failure."""
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _get_all_view_devices(repo: Any) -> list[dict[str, Any]]:
    """Return device rows from getByStatus(None), falling back to getAll() when empty."""
    rows = repo.getByStatus(None) if hasattr(repo, "getByStatus") else None
    if isinstance(rows, list) and rows:
        return rows
    all_r = repo.getAll() if hasattr(repo, "getAll") else []
    return all_r or []


def _is_blocked_probe_ip(ip_obj: ipaddress.IPv4Address | ipaddress.IPv6Address, block_private: bool = False) -> bool:
    """Return True if an IP targets loopback, link-local, metadata, multicast, or disallowed ranges."""
    if isinstance(ip_obj, ipaddress.IPv6Address) and ip_obj.scope_id:
        return True
    check_ip: ipaddress.IPv4Address | ipaddress.IPv6Address = ip_obj
    if isinstance(check_ip, ipaddress.IPv6Address):
        ip_int = int(check_ip)
        if check_ip.ipv4_mapped is not None:
            return _is_blocked_probe_ip(check_ip.ipv4_mapped, block_private=block_private)
        if check_ip in _IPV4_TRANSLATED_NET:
            return _is_blocked_probe_ip(ipaddress.IPv4Address(check_ip.packed[-4:]), block_private=block_private)
        if 0 < ip_int <= 0xFFFFFFFF:
            return _is_blocked_probe_ip(ipaddress.IPv4Address(ip_int), block_private=block_private)
        if check_ip in _NAT64_LOCAL_NET:
            return True if block_private else _is_blocked_probe_ip(ipaddress.IPv4Address(check_ip.packed[-4:]), block_private=False)
        if check_ip in _NAT64_NET:
            return _is_blocked_probe_ip(ipaddress.IPv4Address(check_ip.packed[-4:]), block_private=block_private)
        if check_ip.sixtofour is not None and _is_blocked_probe_ip(check_ip.sixtofour, block_private=block_private):
            return True
        if check_ip.teredo is not None and any(_is_blocked_probe_ip(t, block_private=block_private) for t in check_ip.teredo):
            return True
    return any((
        check_ip.is_unspecified,
        check_ip.is_loopback,
        check_ip.is_multicast,
        check_ip.is_link_local,
        isinstance(check_ip, ipaddress.IPv4Address) and (check_ip in _IPV4_ZERO_NET or check_ip in _CGNAT_NET or check_ip == _BROADCAST_V4),
        isinstance(check_ip, ipaddress.IPv6Address) and check_ip.packed == _BLOCKED_IMDS_V6.packed,
        block_private and not check_ip.is_global,
    ))


def _resolve_safe_external_ip(fqdn: str) -> tuple[str | None, str]:
    """Resolve fqdn and return (ip, 'ok'), (None, 'dns_failed'), or (None, 'blocked')."""
    try:
        infos = socket.getaddrinfo(fqdn, None)
    except OSError:
        return None, "dns_failed"
    if not infos:
        return None, "dns_failed"
    first_ip: str | None = None
    for info in infos:
        addr = str(info[4][0]).strip()
        try:
            ip_obj = ipaddress.ip_address(addr)
        except ValueError:
            return None, "blocked"
        if _is_blocked_probe_ip(ip_obj, block_private=True):
            return None, "blocked"
        if first_ip is None:
            first_ip = str(ip_obj)
    return (first_ip, "ok") if first_ip is not None else (None, "dns_failed")


def _run_external_traceroute(fqdn: str, budget_s: float = 25.0) -> tuple[dict[str, Any], int]:
    """Resolve an external FQDN and run traceroute within one shared wall-clock budget."""
    deadline = time.monotonic() + budget_s
    safe_ip, status = _resolve_safe_external_ip(fqdn)
    if status == "dns_failed":
        return {"success": False, "error_code": "probe_failed", "error": f"Target '{fqdn}' could not be resolved."}, 502
    if safe_ip is None:
        return {"success": False, "error_code": "invalid_target", "error": f"Target '{fqdn}' resolves to a blocked IP address."}, 400
    remaining = deadline - time.monotonic()
    if remaining <= 0:
        return {"success": False, "error_code": "probe_failed", "error": f"traceroute timed out for '{fqdn}' during DNS resolution."}, 504
    cmd = ["traceroute", "-w", "2", "-q", "1", "--", safe_ip]
    try:
        proc = subprocess.run(cmd, capture_output=True, text=True, check=True, stdin=subprocess.DEVNULL, timeout=remaining)
        return {"success": True, "output": [ln for ln in redact_secrets(strip_ansi(proc.stdout)).splitlines()[:200] if ln.strip()]}, 200
    except (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError) as exc:
        return {"success": False, "error_code": "probe_failed", "error": f"traceroute failed for '{fqdn}': {exc}"}, 500


def _fqdn_resolves_to_blocked_ip(fqdn: str) -> bool:
    """Return True when fqdn fails to resolve cleanly to non-blocked public IP addresses."""
    return _resolve_safe_external_ip(fqdn)[0] is None


def _is_valid_external_fqdn(raw: str) -> str | None:
    """Validate and normalize an external FQDN, rejecting localhost and local suffixes."""
    h = raw.strip()
    if h.endswith("."):
        h = h[:-1]
    if not h or len(h) > 253 or h.startswith("-"):
        return None
    low = h.lower()
    if low == "localhost" or low.endswith((".localhost", ".local", ".internal")):
        return None
    labels = h.split(".")
    if len(labels) < 2:
        return None
    if not all(_DNS_LABEL_RE.fullmatch(lb) for lb in labels):
        return None
    if not _DNS_TLD_RE.fullmatch(labels[-1]):
        return None
    return h


def _distinct_clean(rows: list[dict[str, Any]], col: str, max_len: int | None = 80) -> list[str]:
    """Return sorted unique cleaned non-sentinel values for column col across device rows."""
    return sorted({clean_text(r.get(col, ""), max_len) for r in rows if (r.get(col) or "") not in _SENTINELS} - {""})


def _summary_row(r: dict[str, Any]) -> dict[str, Any]:
    """Project a device row into a compact summary dict with display-bounded text fields."""
    return {
        "mac": r.get("devMac", ""), "ip": r.get("devLastIP", ""), "status": r.get("devStatus", ""),
        "name": clean_text(r.get("devName", ""), 80), "vendor": clean_text(r.get("devVendor", ""), 60),
        "group": clean_text(r.get("devGroup", ""), 40),
    }


def _strip_device(r: dict[str, Any], lod: str) -> dict[str, Any]:
    """Clean and project a device record according to the requested level of detail."""
    out = {k: v for k, v in r.items() if k not in _STRIP_KEYS and not k.endswith("Source")}
    for tk in ("devName", "devComments", "devOwner", "devVendor", "devGroup", "devLocation"):
        if tk in out:
            out[tk] = clean_text(out[tk], 200 if tk == "devComments" else 80)
    if lod == "summary":
        return _summary_row(out)
    if lod == "standard":
        keep = (
            "devMac", "devName", "devLastIP", "devStatus", "devPresentLastScan", "devVendor",
            "devType", "devGroup", "devLocation", "devOwner", "devFQDN", "devParentMAC",
            "devParentPort", "devFavorite", "devAlertDown", "devAlertEvents", "devIsArchived",
            "devIsNew", "devFirstConnection", "devLastConnection", "devComments",
        )
        return {k: out[k] for k in keep if k in out}
    locked = [col for col, src in FIELD_SOURCE_MAP.items() if str(r.get(src, "")).upper() == "LOCKED"]
    if locked:
        out["locked_fields"] = locked
    return out


def _parse_nested_struct(raw: str) -> Any:
    """Parse a JSON or Python-literal string into a Python structure, returning None on failure."""
    if len(raw) > 32768:
        return None
    try:
        return json.loads(raw)
    except Exception:
        try:
            return ast.literal_eval(raw)
        except (TypeError, ValueError, SyntaxError, MemoryError, RecursionError):
            return None


def _dict_has_secret(node: dict[str, Any], depth: int) -> bool:
    """Return True when a parsed setting schema dict describes a secret or password field."""
    if depth > 4:
        return True
    if str(node.get("dataType") or "").lower() in ("password", "secret"):
        return True
    if str(node.get("elementType") or "").lower() in ("password", "secret"):
        return True
    fn_name = str(node.get("function") or "")
    if fn_name.lower() in _EXPLICIT_SECRET_KEYS_LOWER or _SECRET_KEY_RE.search(fn_name):
        return True
    transformers = node.get("transformers") or []
    if isinstance(transformers, str):
        if "sha256" in transformers.lower():
            return True
    elif isinstance(transformers, dict):
        if any("sha256" in str(k).lower() or "sha256" in str(v).lower() for k, v in transformers.items()):
            return True
    elif isinstance(transformers, (list, tuple, set, frozenset)) and any("sha256" in str(t).lower() for t in transformers):
        return True
    for field in ("type", "elementOptions", "popupForm", "elements"):
        val = node.get(field)
        if isinstance(val, str):
            if field == "type" and val.lower() in ("password", "secret"):
                return True
            if val.strip().startswith(("{", "[", "(", '"', "'")):
                val = _parse_nested_struct(val)
                if not isinstance(val, (dict, list, tuple, set, frozenset)):
                    return True
        if isinstance(val, dict) and _dict_has_secret(val, depth + 1):
            return True
        if isinstance(val, (list, tuple, set, frozenset)) and _has_secret_element(list(val), depth + 1):
            return True
    return False


def _has_secret_element(elements: Any, depth: int = 0) -> bool:
    """Recursively check setting UI element descriptors for secret or password inputs."""
    if depth > 4:
        return bool(elements)
    if not isinstance(elements, (list, tuple, set, frozenset)) or not elements:
        return False
    for el in elements:
        if isinstance(el, str) and el.strip().startswith(("{", "[", "(", '"', "'")):
            el = _parse_nested_struct(el)
            if not isinstance(el, (dict, list, tuple, set, frozenset)):
                return True
        if isinstance(el, dict) and _dict_has_secret(el, depth):
            return True
        if isinstance(el, (list, tuple, set, frozenset)) and _has_secret_element(el, depth + 1):
            return True
    return False


def _is_secret_setting(key: str, meta: dict[str, Any]) -> bool:
    """Return True if a setting key or its schema metadata marks it as sensitive."""
    if key.lower() in _EXPLICIT_SECRET_KEYS_LOWER or _SECRET_KEY_RE.search(key):
        return True
    raw_type = meta.get("setType")
    if isinstance(raw_type, str) and len(raw_type) > 32768:
        return True
    if isinstance(raw_type, (list, tuple, set, frozenset)):
        return _has_secret_element(raw_type, 0)
    st = _parse_set_type(meta)
    if st:
        return _dict_has_secret(st, 0)
    if isinstance(raw_type, str) and raw_type.strip().startswith(("{", "[", "(", '"', "'")):
        parsed = _parse_nested_struct(raw_type)
        if isinstance(parsed, dict):
            return _dict_has_secret(parsed, 0)
        if isinstance(parsed, (list, tuple, set, frozenset)):
            return _has_secret_element(parsed, 0)
        return True
    stype = str(raw_type or "").lower()
    return "password" in stype or "secret" in stype or "sha256" in stype


def _parse_set_type(meta: dict[str, Any]) -> dict[str, Any]:
    """Return the parsed setType metadata dict for a setting, or an empty dict."""
    raw_type = meta.get("setType")
    if isinstance(raw_type, dict):
        return raw_type
    if isinstance(raw_type, str) and len(raw_type) <= 32768 and raw_type.strip().startswith("{"):
        try:
            parsed = json.loads(raw_type)
            return parsed if isinstance(parsed, dict) else {}
        except Exception:
            try:
                parsed = ast.literal_eval(raw_type)
                return parsed if isinstance(parsed, dict) else {}
            except (TypeError, ValueError, SyntaxError, MemoryError, RecursionError):
                return {}
    return {}


def _is_readonly_setting(meta: dict[str, Any]) -> bool:
    """Return True if a setting's metadata marks it as readonly at the top level or element level."""
    st = _parse_set_type(meta)
    if not st:
        raw = str(meta.get("setType") or "")
        has_ro = bool(re.search(r"""['"]readonly['"]\s*:\s*(?:['"]true['"]|true\b)""", raw, re.IGNORECASE))
        has_ed = bool(re.search(r"""['"]editable['"]\s*:\s*(?:['"]true['"]|true\b)""", raw, re.IGNORECASE))
        return has_ro and not has_ed
    if str(st.get("readonly", "")).lower() == "true" and str(st.get("editable", "")).lower() != "true":
        return True
    elements = st.get("elements")
    if isinstance(elements, list) and elements:
        input_elems = [el for el in elements if isinstance(el, dict) and el.get("elementHasInputValue") == 1]
        inspected = input_elems if input_elems else [el for el in elements if isinstance(el, dict)]
        for el in inspected:
            opts = el.get("elementOptions") or []
            opt_list = opts if isinstance(opts, list) else [opts]
            has_ro = any(isinstance(o, dict) and str(o.get("readonly", "")).lower() == "true" for o in opt_list)
            has_ed = any(isinstance(o, dict) and str(o.get("editable", "")).lower() == "true" for o in opt_list)
            if has_ro and not has_ed:
                return True
    return False


def _parse_set_options(meta: dict[str, Any]) -> list[Any]:
    """Return the parsed setOptions list for a setting, or an empty list."""
    raw_opts = meta.get("setOptions")
    if isinstance(raw_opts, list):
        return raw_opts
    if isinstance(raw_opts, str) and len(raw_opts) <= 32768 and raw_opts.strip().startswith("["):
        try:
            parsed = json.loads(raw_opts)
            return parsed if isinstance(parsed, list) else []
        except Exception:
            try:
                parsed = ast.literal_eval(raw_opts)
                return parsed if isinstance(parsed, list) else []
            except (TypeError, ValueError, SyntaxError, MemoryError, RecursionError):
                return []
    return []


def _should_enforce_options(meta: dict[str, Any], opts: list[Any]) -> bool:
    """Return True when updates must be restricted to the literal values in setOptions."""
    if not opts or opts == ["{value}"]:
        return False
    if not all(isinstance(x, (str, int, float, bool)) and not isinstance(x, dict) for x in opts):
        return False
    if any(isinstance(x, str) and "{" in x and "}" in x for x in opts):
        return False
    st = _parse_set_type(meta)
    elements = st.get("elements")
    if isinstance(elements, list):
        for el in elements:
            if not isinstance(el, dict):
                continue
            el_opts = el.get("elementOptions") or []
            opt_list = el_opts if isinstance(el_opts, list) else [el_opts]
            if any(isinstance(o, dict) and str(o.get("editable", "")).lower() == "true" for o in opt_list):
                return False
    return True


def _is_textarea_setting(st: dict[str, Any]) -> bool:
    """Return True when the setting's active input element is a textarea."""
    elements = st.get("elements")
    if isinstance(elements, list) and elements:
        input_el = next(
            (el for el in elements if isinstance(el, dict) and el.get("elementHasInputValue") == 1),
            None,
        )
        if input_el is None and isinstance(elements[-1], dict):
            input_el = elements[-1]
        return bool(input_el and str(input_el.get("elementType") or "").lower() == "textarea")
    return False


def _input_transformers(st: dict[str, Any]) -> list[str]:
    """Collect transformer names declared on input/select elements or top-level setType metadata."""
    out: list[str] = []
    elements = st.get("elements")
    if isinstance(elements, list):
        for el in elements:
            if not isinstance(el, dict):
                continue
            el_type = str(el.get("elementType") or "").lower()
            if not el.get("elementHasInputValue") and el_type != "select":
                continue
            trans = el.get("transformers")
            if isinstance(trans, list):
                out.extend(t for t in trans if isinstance(t, str))
    if not out and isinstance(st.get("transformers"), list):
        out.extend(t for t in st["transformers"] if isinstance(t, str))
    return out


def _encode_write_transformers(val: str, transformers: list[str]) -> str:
    """Apply supported write-side transformers (base64, prefix|base64) matching the settings reader."""
    out = val
    for t in transformers:
        if t == "base64":
            out = base64.b64encode(out.encode("utf-8")).decode("ascii")
        elif t == "prefix|base64" and not out.startswith("base64:"):
            out = "base64:" + base64.b64encode(out.encode("utf-8")).decode("ascii")
    return out


def _decode_write_transformers(val: str, transformers: list[str]) -> str:
    """Reverse supported write-side transformers (base64, prefix|base64), leaving invalid data untouched."""
    out = val
    for t in reversed(transformers):
        try:
            if t == "prefix|base64" and out.startswith("base64:"):
                out = base64.b64decode(out[7:].encode("ascii"), validate=True).decode("utf-8")
            elif t == "base64":
                out = base64.b64decode(out.encode("ascii"), validate=True).decode("utf-8")
        except (ValueError, UnicodeDecodeError):
            return val
    return out


def _is_immutable_setting(key: str, meta: dict[str, Any]) -> bool:
    """Return True when a setting is immutable, readonly, or secret-protected."""
    kl = key.lower()
    return (
        kl in _IMMUTABLE_KEYS_LOWER
        or kl.startswith(_IMMUTABLE_PREFIXES_LOWER)
        or bool(_IMMUTABLE_TOKEN_RE.search(key))
        or _is_secret_setting(key, meta)
        or _is_readonly_setting(meta)
    )


def _read_pending_conf_overrides() -> dict[str, Any]:
    """Read literal assignments from app.conf unless settingsImported confirms import."""
    conf_path = _conf_path()
    flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_CLOEXEC", 0)
    fd = -1
    try:
        fd = os.open(conf_path, flags)
        conf_st = os.fstat(fd)
        if not stat.S_ISREG(conf_st.st_mode) or conf_st.st_size > 1_048_576:
            return {}
        app_state = _read_json_file(_api_path("app_state.json"), {})
        imported_ts = app_state.get("settingsImported") if isinstance(app_state, dict) else None
        if isinstance(imported_ts, (int, float)) and not isinstance(imported_ts, bool) and math.isfinite(float(imported_ts)) and imported_ts > 0:
            if math.isclose(conf_st.st_mtime, float(imported_ts), rel_tol=0.0, abs_tol=1e-6):
                return {}
        fobj = os.fdopen(fd, "r", encoding="utf-8", errors="replace")
        fd = -1
        with fobj as fh:
            text = fh.read(1_048_577)
        if len(text) > 1_048_576:
            return {}
    except OSError:
        return {}
    finally:
        if fd >= 0:
            os.close(fd)
    try:
        tree = ast.parse(text, mode="exec")
    except SyntaxError:
        return {}
    out: dict[str, Any] = {}
    for node in tree.body:
        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
            try:
                out[node.targets[0].id] = ast.literal_eval(node.value)
            except (ValueError, TypeError, SyntaxError, MemoryError, RecursionError):
                continue
    return out


def _coerce_setting_value(raw_val: Any, meta: dict[str, Any], is_env_overridden: bool = False) -> Any:
    """Coerce and decode stored setting values to native Python types and redact any embedded secrets."""
    st = _parse_set_type(meta)
    dtype = str(st.get("dataType") or "").lower()
    trans = _input_transformers(st)
    allow_nl = _is_textarea_setting(st)
    val: Any = raw_val
    if isinstance(raw_val, str):
        stripped = raw_val.strip()
        if dtype in ("integer", "int") and re.fullmatch(r"[+-]?\d+", stripped):
            val = int(stripped)
        elif dtype in ("number", "float"):
            try:
                fval = float(stripped)
                if math.isfinite(fval):
                    val = fval
            except ValueError:
                pass
        elif dtype in ("boolean", "bool"):
            low = stripped.lower()
            if low in ("true", "1"):
                val = True
            elif low in ("false", "0"):
                val = False
        elif dtype in ("array", "list"):
            parsed = _parse_nested_struct(raw_val)
            if isinstance(parsed, list):
                val = [x.replace("{s-quote}", "'") if isinstance(x, str) else x for x in parsed]
        else:
            val = raw_val.replace("{s-quote}", "'")
    elif isinstance(raw_val, list):
        val = [x.replace("{s-quote}", "'") if isinstance(x, str) else x for x in raw_val]
    if trans:
        if isinstance(val, str):
            val = _decode_write_transformers(val, trans)
        elif isinstance(val, list):
            val = [_decode_write_transformers(x, trans) if isinstance(x, str) else x for x in val]
    if allow_nl and dtype == "string" and not is_env_overridden and isinstance(val, str):
        val = decode_textarea_escapes(val)
    return _redact_setting_value(val, parse_strings=dtype not in ("string", "array", "list"))


def _format_setting_literal(key: str, val: Any, meta: dict[str, Any]) -> tuple[str | None, str | None, list[Any] | None]:
    """Validate val against setting metadata and return its Python literal for app.conf."""
    st = _parse_set_type(meta)
    transformers = _input_transformers(st)
    dtype = str(st.get("dataType") or "").lower()
    if not dtype:
        cur = meta.get("setValue")
        dtype = (
            "boolean" if isinstance(cur, bool) else "integer" if isinstance(cur, int)
            else "number" if isinstance(cur, float) else "array" if isinstance(cur, list) else "string"
        )
    opts = _parse_set_options(meta)
    enforce_opts = _should_enforce_options(meta, opts)
    allow_nl = _is_textarea_setting(st)
    if dtype in ("integer", "int"):
        if not (isinstance(val, int) and not isinstance(val, bool)):
            return None, f"Setting '{key}' requires an integer (JSON number, not a quoted string).", None
        if enforce_opts and val not in opts and str(val) not in opts:
            return None, f"Setting '{key}' must be one of the allowed options.", opts
        return repr(val), None, None
    if dtype in ("number", "float"):
        try:
            ok_num = isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))
        except OverflowError:
            ok_num = False
        if not ok_num:
            return None, f"Setting '{key}' requires a finite number.", None
        if enforce_opts and val not in opts and str(val) not in opts:
            return None, f"Setting '{key}' must be one of the allowed options.", opts
        return repr(val), None, None
    if dtype in ("boolean", "bool"):
        if isinstance(val, bool):
            bval = val
        elif isinstance(val, int) and val in (0, 1):
            bval = bool(val)
        else:
            return None, f"Setting '{key}' requires a boolean.", None
        if enforce_opts and bval not in opts:
            return None, f"Setting '{key}' must be one of the allowed options.", opts
        return repr(bval), None, None
    if dtype in ("array", "list"):
        if not isinstance(val, list) or not all(isinstance(x, (str, int, float, bool)) for x in val):
            return None, f"Setting '{key}' requires a list of scalar values.", None
        for x in val:
            if isinstance(x, float) and not math.isfinite(x):
                return None, f"Setting '{key}' contains a non-finite float value.", None
            if isinstance(x, str):
                if "\x00" in x or "\r" in x or (not allow_nl and "\n" in x) or "{s-quote}" in x:
                    return None, f"Setting '{key}' contains forbidden control characters or '{{s-quote}}' literal.", None
            if enforce_opts and x not in opts and str(x) not in opts:
                return None, f"Setting '{key}' contains an invalid option.", opts
        return repr([_encode_write_transformers(x, transformers).replace("'", "{s-quote}") if isinstance(x, str) else x for x in val]), None, None
    if not isinstance(val, str) or "\x00" in val or "\r" in val or (not allow_nl and "\n" in val) or "{s-quote}" in val:
        return None, f"Setting '{key}' requires a valid string without NUL, CR/LF, or '{{s-quote}}' literals.", None
    if enforce_opts and val not in opts:
        return None, f"Setting '{key}' must be one of the allowed options.", opts
    encoded = (
        json.dumps(val, ensure_ascii=False)[1:-1]
        if (allow_nl and dtype == "string")
        else val
    )
    if transformers:
        encoded = _encode_write_transformers(encoded, transformers)
    return repr(encoded.replace("'", "{s-quote}")), None, None


def _verify_conf_ast(text: str) -> bool:
    """Return True when text parses exclusively as single-target literal Python assignments."""
    try:
        tree = ast.parse(text, mode="exec")
    except SyntaxError:
        return False
    for node in tree.body:
        if not isinstance(node, ast.Assign) or len(node.targets) != 1 or not isinstance(node.targets[0], ast.Name):
            return False
        try:
            ast.literal_eval(node.value)
        except Exception:
            return False
    return True


def _write_file_atomic_mode(path: str, content: str, mode: int) -> None:
    """Atomically write content without newline translation while preserving file mode and rejecting symlinks."""
    if os.path.islink(path):
        raise OSError(f"Refusing to overwrite symlink: {path}")
    nofollow = getattr(os, "O_NOFOLLOW", 0)
    nonblock = getattr(os, "O_NONBLOCK", 0)
    cloexec = getattr(os, "O_CLOEXEC", 0)
    stage_path = f"{path}.{os.getpid()}.{secrets.token_hex(6)}.stage"
    fd = os.open(stage_path, os.O_WRONLY | os.O_CREAT | os.O_EXCL | nofollow | nonblock | cloexec, mode)
    try:
        if not stat.S_ISREG(os.fstat(fd).st_mode):
            raise OSError(f"Staging path is not a regular file: {stage_path}")
        os.fchmod(fd, mode)
        file_obj = os.fdopen(fd, "w", encoding="utf-8", newline="")
        fd = -1
        with file_obj as fh:
            fh.write(content)
            fh.flush()
            os.fsync(fh.fileno())
        os.replace(stage_path, path)
    except Exception:
        if fd >= 0:
            os.close(fd)
        try:
            os.unlink(stage_path)
        except FileNotFoundError:
            pass
        raise


def _sanitize_probe_payload(val: Any, depth: int = 0) -> Any:
    """Recursively strip ANSI sequences and redact secrets across multi-line probe outputs."""
    if depth > 6:
        return "<redacted>"
    if isinstance(val, str):
        return "\n".join(redact_secrets(strip_ansi(val)).splitlines()[:200])
    if isinstance(val, list):
        head = val[:200]
        if head and all(isinstance(x, str) for x in head):
            if not any(x for x in head):
                return ["" for _ in head]
            return redact_secrets("\n".join(strip_ansi(x) for x in head)).splitlines()
        return [_sanitize_probe_payload(x, depth + 1) for x in head]
    if isinstance(val, dict):
        return {
            (redact_secrets(strip_ansi(k)) if isinstance(k, str) else k): _sanitize_probe_payload(v, depth + 1)
            for k, v in list(val.items())[:200]
        }
    return val


def _contains_bytes(obj: Any, depth: int = 0) -> bool:
    """Return True if a nested structure contains raw bytes or bytearray values."""
    if depth > 6:
        return True
    if isinstance(obj, (bytes, bytearray, memoryview)):
        return True
    if isinstance(obj, (list, tuple, set, frozenset)):
        return any(_contains_bytes(x, depth + 1) for x in obj)
    return False


def _redact_setting_value(raw_v: Any, depth: int = 0, parse_strings: bool = True) -> Any:
    """Recursively redact secret strings and dict entries within parsed setting values."""
    def _walk(val: Any, d: int, ps: bool) -> tuple[Any, bool]:
        """Return (redacted_value, changed) without conflating tuple/set conversion with redaction."""
        if d > 6:
            return "<redacted>", True
        if isinstance(val, (bytes, bytearray, memoryview)):
            return "<redacted>", True
        if isinstance(val, complex):
            return str(val), False
        if isinstance(val, str):
            stripped = val.strip()
            if ps and stripped.startswith(("{", "[", "(", '"', "'")):
                parsed = _parse_nested_struct(val)
                if isinstance(parsed, str):
                    red_s, chg_s = _walk(parsed, d + 1, True)
                    return red_s, chg_s or (red_s != val)
                if not isinstance(parsed, (dict, list, tuple, set, frozenset)):
                    return "<redacted>", True
                red_c, _ = _walk(parsed, d + 1, True)
                return json.dumps(red_c, separators=(",", ":"), default=str), True
            if not ps and stripped.startswith(("{", "[", "(", '"', "'")):
                parsed = _parse_nested_struct(val)
                if isinstance(parsed, (dict, list, tuple, set, frozenset)):
                    red_c, chg_c = _walk(parsed, d + 1, False)
                    if chg_c:
                        return json.dumps(red_c, separators=(",", ":"), default=str), True
                    plain = redact_secrets(val)
                    return plain, plain != val
                if isinstance(parsed, str) and parsed.strip().startswith(("{", "[", "(")):
                    inner = _parse_nested_struct(parsed)
                    if isinstance(inner, (dict, list, tuple, set, frozenset)):
                        red_i, chg_i = _walk(inner, d + 1, False)
                        if chg_i:
                            return json.dumps(red_i, separators=(",", ":"), default=str), True
                        plain = redact_secrets(val)
                        return plain, plain != val
                if stripped.startswith("{") and (len(val) > 32768 or _SECRET_KEY_RE.search(val)):
                    return "<redacted>", True
            plain = redact_secrets(val)
            return plain, plain != val
        if isinstance(val, (list, tuple, set, frozenset)):
            items: list[Any] = []
            any_chg = False
            for x in val:
                rx, cx = _walk(x, d + 1, ps)
                items.append(rx)
                any_chg = any_chg or cx
            return items, any_chg
        if isinstance(val, dict):
            out: dict[str, Any] = {}
            any_chg = False
            for k, v in val.items():
                if _contains_bytes(k):
                    out["<redacted>"] = "<redacted>"
                    any_chg = True
                    continue
                k_str = str(k)
                rk = redact_secrets(k_str)
                is_sec_k = k_str.lower() in _EXPLICIT_SECRET_KEYS_LOWER or bool(_SECRET_KEY_RE.search(k_str))
                if is_sec_k:
                    out[rk] = "<redacted>"
                    any_chg = True
                else:
                    rv, cv = _walk(v, d + 1, ps)
                    out[rk] = rv
                    any_chg = any_chg or cv or (rk != k_str)
            return out, any_chg
        return val, False

    return _walk(raw_v, depth, parse_strings)[0]


def _unwrap_named_totals(nt: Any) -> Any:
    """Extract the totals list from a named totals endpoint response when present."""
    raw = nt.json if hasattr(nt, "json") else (nt.data if hasattr(nt, "data") else nt)
    if isinstance(raw, dict) and isinstance(raw.get("data"), list) and raw["data"]:
        return raw["data"][0]
    return raw


def _unwrap_events_totals(et: Any) -> Any:
    """Extract the totals mapping from an events totals response tuple or dict."""
    if isinstance(et, (list, tuple)) and len(et) == 6:
        return dict(zip(_EVENT_TOTAL_KEYS, et))
    return et


class McpSurfaceAdapter:
    """Allowlisted 7-tool MCP adapter backed by in-process NetAlertX models."""

    def list_tools(self, base_url: str = "") -> list[dict[str, Any]]:
        """Return enabled allowlisted tool definitions, annotating network_overview with docs URLs."""
        suffix = f" Docs: netalertx://llms.txt | REST OpenAPI: {base_url.rstrip('/')}/openapi.json" if base_url else ""
        tools: list[dict[str, Any]] = []
        for spec in _TOOLS_SPEC:
            if _is_disabled(spec["name"]):
                continue
            item = dict(spec)
            if spec["name"] == "network_overview" and suffix:
                item["description"] = spec["description"] + suffix
            tools.append(item)
        return tools

    def call_tool(self, name: str, arguments: dict[str, Any] | None = None, session_key: str = "stateless") -> dict[str, Any]:
        """Dispatch an allowlisted MCP tool call with argument validation and error redaction."""
        if name not in _ALLOWED_TOOLS:
            raise ToolNotFoundError(name)
        args = {} if arguments is None else arguments
        if not isinstance(args, dict):
            return _err("invalid_arguments", "arguments must be a JSON object.")
        if _is_disabled(name):
            return _err("tool_disabled", f"Tool '{name}' is disabled by MCP_DISABLED_TOOLS.")
        try:
            return getattr(self, f"_handle_{name}")(args, session_key)
        except Exception as exc:
            msg = _PATH_RE.sub("<path>", redact_secrets(str(exc)))
            mylog("none", [f"[MCP] {name} failed: {msg}"])
            return _err("internal_error", f"Tool '{name}' failed: {msg}")

    def _handle_network_overview(self, _args: dict[str, Any], _session: str) -> dict[str, Any]:
        """Return a compact operational summary, omitting sections whose legacy operations are disabled."""
        repo = DeviceInstance()
        out: dict[str, Any] = {}
        if not _any_disabled("get_device_totals_named", "get_device_totals"):
            out["totals"] = _unwrap_named_totals(repo.getNamedTotals())
        if not _any_disabled("get_events_totals", "get_events_totals_named"):
            out["events_7d"] = _unwrap_events_totals(EventInstance().getEventsTotals("7 days"))
        if not _any_disabled("list_devices_by_status_api", "get_all_devices"):
            out["down_top5"] = [_summary_row(d) for d in (repo.getDown() or [])[:5]]
            out["new_top5"] = [_summary_row(d) for d in (repo.getByStatus("new") or [])[:5]]
        if not _any_disabled("check_health"):
            out["health"] = _call_endpoint(get_health_status)[0]
        out["app_state"] = _read_json_file(_api_path("app_state.json"), {})
        out["queue_tail"] = (UserEventsQueueInstance().read_log() or [])[-10:]
        if not _any_disabled("get_setting"):
            out["loaded_plugins"] = _live_setting("LOADED_PLUGINS")
        if not _any_disabled("get_all_devices"):
            all_devs = _get_all_view_devices(repo)
            out["groups"] = _distinct_clean(all_devs, "devGroup")
            out["locations"] = _distinct_clean(all_devs, "devLocation")
            out["types"] = _distinct_clean(all_devs, "devType")
        return _reply(out)

    def _handle_devices(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
        """Inspect one resolved device or return a filtered, paginated device list."""
        repo = DeviceInstance()
        has_target = "target" in args and args["target"] is not None
        if has_target and (not isinstance(args["target"], str) or not args["target"].strip()):
            return _err("invalid_target", "target must be a non-empty string.")
        lod_explicit = "lod" in args and args["lod"] is not None
        lod = args.get("lod") or ("standard" if has_target else "summary")
        if lod not in _VALID_LODS:
            return _err("invalid_lod", f"Invalid lod '{lod}'.", valid_choices=sorted(_VALID_LODS))
        limit, err = _int_param(args.get("limit"), 25, 1, 100, "limit")
        if err:
            return err
        offset, err = _int_param(args.get("offset"), 0, 0, 100000, "offset")
        if err:
            return err

        if has_target:
            if dis := _any_disabled("get_device_info"):
                return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
            res = resolve_device(args["target"], device_repo=repo, allow_latest=True)
            if not res.get("ok"):
                return _err(res.get("error", "device_not_found"), res.get("message", "Device not found."), candidates=res.get("candidates"))
            dev = res["device"]
            mac = str(dev.get("devMac") or "")
            all_rows = repo.getAll() or []
            pmac = str(dev.get("devParentMAC") or "")
            parent_str = ""
            if pmac and pmac not in _SENTINELS:
                pmap = {(k or "").lower(): v for k, v in (repo.getAllByMacs([pmac]) or {}).items()} if hasattr(repo, "getAllByMacs") else {}
                prow = pmap.get(pmac.lower()) or next((r for r in all_rows if (r.get("devMac") or "").lower() == pmac.lower()), None)
                parent_str = f"{clean_text((prow or {}).get('devName', ''), 40) or pmac} ({pmac})"
            children = [
                f"{clean_text(r.get('devName', ''), 40) or r.get('devMac', '')} ({r.get('devMac', '')})"
                for r in all_rows
                if (r.get("devParentMAC") or "").strip().lower() == mac.lower() and (r.get("devMac") or "").lower() != mac.lower()
            ]
            reply_data: dict[str, Any] = {
                "device": _strip_device(dev, lod if lod_explicit else "standard"),
                "matched_by": res.get("matched_by"),
                "parent": parent_str,
                "children": children[:15],
                "children_total": len(children),
            }
            if not _any_disabled("get_open_ports"):
                reply_data["open_ports"] = repo.getOpenPorts(mac) or []
            if not _any_disabled("get_all_events", "get_recent_events"):
                reply_data["recent_events"] = [
                    {
                        "time": e.get("eveDateTime", ""),
                        "type": e.get("eveEventType", ""),
                        "ip": e.get("eveIp") or e.get("eveIP") or "",
                        "info": redact_and_clean(e.get("eveAdditionalInfo", ""), 80),
                    }
                    for e in (EventInstance().getEvents(mac=mac, limit=5) or [])[:5]
                ]
            return _reply(reply_data)

        if dis := _any_disabled("get_all_devices"):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        all_rows = _get_all_view_devices(repo)
        query = str(args.get("query") or "")
        if query.strip().lower() == "help":
            return _reply({
                "statuses": sorted(_VALID_STATUSES), "groups": _distinct_clean(all_rows, "devGroup"),
                "locations": _distinct_clean(all_rows, "devLocation"), "types": _distinct_clean(all_rows, "devType"), "total": len(all_rows),
            })
        status = str(args.get("status") or "all").lower()
        if status not in _VALID_STATUSES:
            return _err("invalid_status", f"Unknown status '{status}'.", valid_choices=sorted(_VALID_STATUSES))
        read_legacy = []
        if status != "all":
            read_legacy.append("list_devices_by_status_api")
        if query.strip():
            read_legacy.append("search_devices_api")
        if read_legacy and (dis := _any_disabled(*read_legacy)):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        rows = repo.getByStatus(status) or []
        for field, col in (("group", "devGroup"), ("location", "devLocation")):
            if val := str(args.get(field) or "").strip():
                if len(val) > 512:
                    return _err("invalid_field_length", f"Field '{field}' exceeds maximum length of 512 characters.")
                val_norm = clean_text(val, None).lower()
                existing = _distinct_clean(all_rows, col, max_len=None)
                matched = [r for r in rows if clean_text(r.get(col, ""), None).lower() == val_norm]
                if not matched and not any(e.lower() == val_norm for e in existing):
                    return _reply({"count": 0, "items": [], "valid_choices": existing})
                rows = matched
        if parent := str(args.get("parent") or "").strip():
            pres = resolve_device(parent, device_repo=repo, allow_latest=False)
            if not pres.get("ok"):
                return _reply({"count": 0, "items": [], "valid_choices": _distinct_clean(all_rows, "devParentMAC")})
            pmac = str(pres["device"].get("devMac") or "").lower()
            rows = [r for r in rows if (r.get("devParentMAC") or "").strip().lower() == pmac]
        if q := query.strip().lower():
            rows = [r for r in rows if any(q in str(r.get(k) or "").lower() for k in ("devName", "devMac", "devLastIP", "devVendor", "devOwner", "devFQDN", "devComments"))]
        return _reply({"count": len(rows), "offset": offset, "items": [_strip_device(r, lod) for r in rows[offset : offset + limit]]})  # type: ignore[operator]

    def _handle_manage_device(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
        """Create or patch a device, manage field locks, and optionally send Wake-on-LAN."""
        if dis := _any_disabled("update_device", "update_device_column", "set_device_alias"):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        unlock_raw = args.get("unlock_fields")
        lock_raw = args.get("lock_fields")
        if unlock_raw is not None and not isinstance(unlock_raw, list):
            return _err("invalid_lock_field", "unlock_fields must be a list.", valid_choices=_LOCKABLE_CHOICES)
        if lock_raw is not None and not isinstance(lock_raw, list):
            return _err("invalid_lock_field", "lock_fields must be a list.", valid_choices=_LOCKABLE_CHOICES)
        for forbidden in _FORBIDDEN_LOCK_FIELDS:
            if forbidden in args or forbidden in (lock_raw or []) or forbidden in (unlock_raw or []):
                return _err("forbidden_field", f"'{forbidden}' cannot be modified via MCP.")
        unlock_norm: list[str] = []
        for fld in (unlock_raw or []):
            col = _DEVICE_COL_MAP.get(fld, fld) if isinstance(fld, str) else ""
            if col not in FIELD_SOURCE_MAP or col == "devMac" or col in _FORBIDDEN_LOCK_FIELDS:
                return _err("invalid_lock_field", f"Field '{fld}' is not lockable.", valid_choices=_LOCKABLE_CHOICES)
            unlock_norm.append(col)
        lock_norm: list[str] = []
        for fld in (lock_raw or []):
            col = _DEVICE_COL_MAP.get(fld, fld) if isinstance(fld, str) else ""
            if col not in FIELD_SOURCE_MAP or col == "devMac" or col in _FORBIDDEN_LOCK_FIELDS:
                return _err("invalid_lock_field", f"Field '{fld}' is not lockable.", valid_choices=_LOCKABLE_CHOICES)
            lock_norm.append(col)
        if unlock_norm and _is_disabled("unlock_device_fields"):
            return _err("tool_disabled", "Legacy operation 'unlock_device_fields' is disabled.")
        if lock_norm and _is_disabled("lock_device_field"):
            return _err("tool_disabled", "Legacy operation 'lock_device_field' is disabled.")
        for flag_k in ("wake", "create_new"):
            if flag_k in args and not isinstance(args[flag_k], bool):
                return _err("invalid_flag_value", f"Field '{flag_k}' must be a boolean.")
        if args.get("wake") is True and _is_disabled("wake_on_lan"):
            return _err("tool_disabled", "Legacy operation 'wake_on_lan' is disabled.")
        for arg_k, col in _DEVICE_COL_MAP.items():
            if col in _BOOL_INT_COLS and arg_k in args and args[arg_k] is not None and not isinstance(args[arg_k], bool):
                return _err("invalid_flag_value", f"Field '{arg_k}' must be a boolean.")
        sanitized_texts: dict[str, str] = {}
        for arg_k, col in _DEVICE_COL_MAP.items():
            if col in _TEXT_COLS and arg_k in args and args[arg_k] is not None:
                cleaned_val, text_err = _sanitize_device_write_text(args[arg_k], arg_k, 500 if col == "devComments" else 80)
                if text_err is not None:
                    return text_err
                sanitized_texts[arg_k] = cleaned_val  # type: ignore[assignment]

        target = args.get("target")
        if not isinstance(target, str) or not target.strip():
            return _err("invalid_target", "target is required.")
        repo = DeviceInstance()
        res = resolve_device(target, device_repo=repo, allow_latest=False)
        is_creating = False
        if not res.get("ok"):
            if args.get("create_new") is True and _MAC_RE.match(target.strip()):
                mac = target.strip().lower().replace("-", ":")
                is_creating = True
                existing: dict[str, Any] = {}
            else:
                return _err(res.get("error", "device_not_found"), res.get("message", "Device not found."), candidates=res.get("candidates"))
        else:
            mac = res["device"].get("devMac", "")
            existing = dict(repo.getDeviceData(mac) or {})

        initial_ip: str | None = None
        if "ip" in args and args["ip"] is not None:
            raw_ip = args["ip"]
            if not isinstance(raw_ip, str) or not raw_ip.strip():
                return _err("invalid_ip", f"Invalid IP address '{raw_ip}'.")
            try:
                parsed_ip = ipaddress.ip_address(raw_ip.strip())
            except ValueError:
                return _err("invalid_ip", f"Invalid IP address '{raw_ip}'.")
            if not is_creating:
                return _err("ip_only_on_create", "Initial 'ip' can only be set when create_new=true; existing device IPs are managed by scans.")
            initial_ip = str(parsed_ip)

        topology_guard = topology_write_lock() if args.get("parent") is not None else contextlib.nullcontext()
        with topology_guard, device_write_lock(mac):
            if not is_creating:
                fresh = repo.getDeviceData(mac)
                if not fresh:
                    return _err("device_not_found", f"Device '{mac}' no longer exists.")
                existing = dict(fresh)
            resolved_parent: str | None = None
            if "parent" in args and args["parent"] is not None:
                if mac.lower() == "internet":
                    return _err("invalid_parent", "The 'internet' root node cannot be assigned a parent.")
                pstr = str(args["parent"]).strip()
                if pstr == "":
                    resolved_parent = ""
                elif pstr.lower() == "internet":
                    resolved_parent = "internet"
                else:
                    pres = resolve_device(pstr, device_repo=repo, allow_latest=False)
                    if not pres.get("ok"):
                        return _err("invalid_parent", pres.get("message") or f"Parent '{pstr}' could not be resolved.", candidates=pres.get("candidates"))
                    resolved_parent = pres["device"].get("devMac", "")
                    if resolved_parent.lower() == mac.lower():
                        return _err("invalid_parent", "Device cannot be its own parent.")
                    parent_map = {
                        str(r.get("devMac") or "").strip().lower(): str(r.get("devParentMAC") or "").strip().lower()
                        for r in _get_all_view_devices(repo)
                        if isinstance(r, dict) and r.get("devMac")
                    }
                    visited = {mac.lower()}
                    cur = resolved_parent.lower()
                    for _ in range(32):
                        if cur in visited:
                            return _err("invalid_parent", f"Setting parent '{resolved_parent}' would create a topology cycle.")
                        if not cur or cur in _SENTINELS or cur in ("internet", "null"):
                            break
                        if cur not in parent_map:
                            break
                        visited.add(cur)
                        cur = parent_map[cur]
                    else:
                        if cur and cur not in _SENTINELS and cur not in ("internet", "null"):
                            return _err("invalid_parent", "Parent chain exceeds maximum topology depth (32).")
            if unlock_norm and not is_creating:
                for col in unlock_norm:
                    if err := _check_db_res(repo.unlockDeviceField(mac, col)):
                        return err
                fresh = repo.getDeviceData(mac)
                if not fresh:
                    return _err("device_not_found", f"Device '{mac}' no longer exists.")
                existing = dict(fresh)

            merged: dict[str, Any] = dict(existing)
            merged["createNew"] = bool(is_creating)
            updated: list[str] = ["createNew"] if is_creating else []
            skipped_locked: list[str] = []
            for arg_k, col in _DEVICE_COL_MAP.items():
                if arg_k not in args or args[arg_k] is None:
                    continue
                val = args[arg_k]
                if col == "devParentMAC":
                    val = resolved_parent
                elif col in _BOOL_INT_COLS:
                    val = 1 if val else 0
                elif col in _TEXT_COLS:
                    val = sanitized_texts[arg_k]
                src_col = FIELD_SOURCE_MAP.get(col)
                if not is_creating and src_col and str(existing.get(src_col) or "").upper() == "LOCKED":
                    skipped_locked.append(col)
                    merged[col] = existing.get(col)
                    continue
                if not is_creating:
                    unchanged = (
                        int(bool(val)) == int(existing.get(col) or 0)
                        if col in _BOOL_INT_COLS
                        else existing.get(col) == val
                    )
                    if unchanged:
                        continue
                merged[col] = val
                updated.append(col)

            if is_creating and not merged.get("devName"):
                merged["devName"] = clean_text(mac, 80)

            if initial_ip is not None:
                merged["devLastIP"] = initial_ip
                updated.append("devLastIP")

            if is_creating or updated:
                if err := _check_db_res(repo.setDeviceData(mac, merged)):
                    return err

            for col in lock_norm:
                if err := _check_db_res(repo.lockDeviceField(mac, col)):
                    return err

        out: dict[str, Any] = {
            "mac": mac,
            "ok": True,
            "updated": updated if len(updated) <= 4 else len(updated),
            "skipped_locked": skipped_locked if len(skipped_locked) <= 3 else len(skipped_locked),
        }
        if args.get("wake") is True:
            wol_res, wol_code = _call_endpoint(wakeonlan, mac)
            if wol_code >= 400 or (isinstance(wol_res, dict) and wol_res.get("success") is False):
                msg = str(wol_res.get("error") or "Wake-on-LAN failed.") if isinstance(wol_res, dict) else "Wake-on-LAN failed."
                return _err("wol_failed", msg)
            out["wol"] = True
        return _reply(out)

    def _handle_network_probe(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
        """Run bounded network diagnostics, trigger plugins, or pause and resume scans."""
        action = str(args.get("action") or "")
        if action not in _PROBE_ACTIONS:
            return _err("invalid_action", f"Unknown action '{action}'.", valid_choices=sorted(_PROBE_ACTIONS))
        legacy_map = {
            "nmap": ("run_nmap_scan",), "traceroute": ("perform_traceroute",), "nslookup": ("run_nslookup",),
            "internet_info": ("get_internet_info",), "interfaces": ("get_network_interfaces",),
            "trigger_plugin": ("run_plugin", "trigger_network_scan"), "scan_status": ("get_plugin_stats",),
            "pause_scans": ("pause_scan_scheduler",), "resume_scans": ("resume_scan_scheduler",),
        }
        if dis := _any_disabled(*legacy_map.get(action, ())):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")

        if action in ("nmap", "traceroute", "nslookup"):
            target = str(args.get("target") or "").strip()
            if not target:
                return _err("invalid_target", f"target is required for '{action}'.")
            try:
                ip_obj = ipaddress.ip_address(target)
                if _is_blocked_probe_ip(ip_obj):
                    return _err("invalid_target", "Unspecified, multicast, or link-local metadata IP address is not allowed.")
                ip_str = str(ip_obj)
            except ValueError:
                res = resolve_device(target, device_repo=DeviceInstance(), allow_latest=False)
                if not res.get("ok"):
                    if res.get("error") == "device_not_found" and action in ("nslookup", "traceroute"):
                        fqdn = _is_valid_external_fqdn(target)
                        if fqdn is not None:
                            if action == "nslookup":
                                cmd = ["nslookup", fqdn]
                                timeout_s = 15
                                try:
                                    proc = subprocess.run(cmd, capture_output=True, text=True, check=True, stdin=subprocess.DEVNULL, timeout=timeout_s)
                                    return _reply({"success": True, "output": [ln for ln in redact_secrets(strip_ansi(proc.stdout)).splitlines()[:200] if ln.strip()]})
                                except (subprocess.CalledProcessError, subprocess.TimeoutExpired, FileNotFoundError) as exc:
                                    return _err("probe_failed", f"{action} failed for '{fqdn}': {exc}")
                            payload, code = _call_endpoint_with_timeout(_run_external_traceroute, fqdn, budget_s=25.0, timeout_s=25.0)
                            if code == 200:
                                return _reply(payload)
                            return _err(str(payload.get("error_code") or "probe_failed"), str(payload.get("error") or f"traceroute failed for '{fqdn}'"))
                    return _err(res.get("error", "invalid_target"), res.get("message", "Unable to resolve target."), candidates=res.get("candidates"))
                dev = res["device"]
                ip_str = ""
                for cand in (dev.get("devLastIP"), dev.get("devPrimaryIPv4"), dev.get("devPrimaryIPv6")):
                    try:
                        ip_obj = ipaddress.ip_address(str(cand or "").strip())
                        if not _is_blocked_probe_ip(ip_obj):
                            ip_str = str(ip_obj)
                            break
                    except ValueError:
                        continue
                if not ip_str:
                    return _err("missing_ip", "Resolved device has no valid IP address.")
            if action == "nmap":
                mode = str(args.get("mode") or "fast")
                if mode not in _PROBE_MODES:
                    return _err("invalid_mode", f"Invalid nmap mode '{mode}'.", valid_choices=sorted(_PROBE_MODES))
                payload, code = _call_endpoint_with_timeout(nmap_scan, ip_str, mode, timeout_s=60.0)
                return _reply_endpoint(_sanitize_probe_payload(payload), code)
            probe_fn, probe_timeout = (traceroute, 45.0) if action == "traceroute" else (nslookup, 20.0)
            payload, code = _call_endpoint_with_timeout(probe_fn, ip_str, timeout_s=probe_timeout)
            return _reply_endpoint(_sanitize_probe_payload(payload), code)

        if action == "internet_info":
            payload, code = _call_endpoint_with_timeout(internet_info, timeout_s=20.0)
            return _reply_endpoint(_sanitize_probe_payload(payload), code)
        if action == "interfaces":
            payload, code = _call_endpoint(network_interfaces)
            return _reply_endpoint(_sanitize_probe_payload(payload), code)
        if action == "trigger_plugin":
            plugin = str(args.get("plugin") or "").strip()
            loaded = _live_setting("LOADED_PLUGINS") or []
            if isinstance(loaded, str):
                loaded = [p.strip() for p in loaded.split(",") if p.strip()]
            if not plugin or plugin not in loaded:
                return _err("invalid_plugin", f"Plugin '{plugin}' is not in LOADED_PLUGINS.", loaded_plugins=loaded)
            q_res = UserEventsQueueInstance().add_event(f"run|{plugin}")
            if isinstance(q_res, tuple) and len(q_res) >= 1 and q_res[0] is False:
                q_msg = str(q_res[1]) if len(q_res) > 1 and q_res[1] else f"Failed to queue plugin '{plugin}'."
                return _err("queue_failed", q_msg)
            return _reply({"ok": True, "queued": f"run|{plugin}"})
        if action == "scan_status":
            return _reply({
                "app_state": _read_json_file(_api_path("app_state.json"), {}),
                "queue": UserEventsQueueInstance().read_log() or [],
                "plugin_stats": PluginObjectInstance().getStats(),
            })
        if action == "pause_scans":
            mins, err = _int_param(args.get("pause_minutes"), 15, 1, 1440, "pause_minutes")
            if err:
                return err
            pause_until = (timeNowUTC(as_string=False) + timedelta(minutes=mins)).replace(microsecond=0).isoformat()  # type: ignore[arg-type]
            updateState(f"Process: Paused for {mins} min", pause_until=pause_until)
            return _reply({"ok": True, "state": "Paused", "pause_minutes": mins, "pause_until": pause_until})
        updateState("Process: Idle", pause_until="")
        return _reply({"ok": True, "state": "Idle"})

    def _handle_investigate_events(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
        """Query events, down alerts, sessions, notifications, or mark notifications read."""
        scope = str(args.get("scope") or "events")
        if scope not in _EVENT_SCOPES:
            return _err("invalid_scope", f"Unknown scope '{scope}'.", valid_choices=sorted(_EVENT_SCOPES))
        scope_legacy = {
            "events": ("get_all_events", "get_recent_events"), "down_alerts": ("list_devices_by_status_api", "get_all_devices"),
            "sessions": ("get_sessions",), "notifications": ("get_unread_notifications",),
            "mark_read": ("mark_notification_read",) if args.get("mark_read_guid") else ("mark_all_notifications_read",),
        }
        if dis := _any_disabled(*scope_legacy.get(scope, ())):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        hours, err = _int_param(args.get("hours"), 24, 1, 720, "hours")
        if err:
            return err
        limit, err = _int_param(args.get("limit"), 30, 1, 200, "limit")
        if err:
            return err
        repo = DeviceInstance()
        mac: str | None = None
        if isinstance(args.get("target"), str) and args["target"].strip():
            res = resolve_device(args["target"], device_repo=repo, allow_latest=True)
            if not res.get("ok"):
                return _err(res.get("error", "device_not_found"), res.get("message", "Device not found."))
            mac = res["device"].get("devMac")
        cutoff = (timeNowUTC(as_string=False) - timedelta(hours=hours)).strftime("%Y-%m-%d %H:%M:%S")  # type: ignore[arg-type]

        if scope == "events":
            rows = [dict(r) for r in (EventInstance().getEvents(mac=mac, limit=limit) or []) if not r.get("eveDateTime") or str(r.get("eveDateTime")) >= cutoff]
            macs = list({r.get("eveMac") for r in rows if r.get("eveMac")})
            dmap = {(k or "").lower(): v for k, v in (repo.getAllByMacs(macs) if macs else {}).items()}
            for r in rows:
                if (m := str(r.get("eveMac") or "").lower()) in dmap:
                    r["devName"] = clean_text(dmap[m].get("devName", ""), 60)
                if isinstance(r.get("eveAdditionalInfo"), str):
                    r["eveAdditionalInfo"] = redact_and_clean(r["eveAdditionalInfo"], None)
            return _reply({"hours": hours, "items": rows[:limit]})
        if scope == "down_alerts":
            rows = repo.getDown() or []
            if mac:
                rows = [r for r in rows if (r.get("devMac") or "").lower() == mac.lower()]
            return _reply({"items": [_summary_row(r) for r in rows[:limit]]})
        if scope == "sessions":
            sres, scode = _call_endpoint(get_sessions, mac=mac)
            if scode >= 400 or (isinstance(sres, dict) and sres.get("success") is False):
                return _reply_endpoint(sres, scode)
            def _session_in_window(s: Any) -> bool:
                """Return True when a session dict overlaps [cutoff, now] or omits timestamp fields."""
                if not isinstance(s, dict):
                    return False
                conn_ts = str(s.get("sesDateTimeConnection") or "").strip()
                disc_ts = str(s.get("sesDateTimeDisconnection") or "").strip()
                still_raw = s.get("sesStillConnected")
                if still_raw is True or str(still_raw or "").strip().lower() in ("1", "true"):
                    return True
                if conn_ts >= cutoff or disc_ts >= cutoff:
                    return True
                return not conn_ts and not disc_ts and still_raw is None
            def _newest_sessions(items: list[Any]) -> list[Any]:
                """Return up to limit overlapping session dicts ordered newest-first by latest activity timestamp."""
                overlapping = [s for s in items if _session_in_window(s)]
                return sorted(
                    overlapping,
                    key=lambda s: max(str(s.get("sesDateTimeConnection") or ""), str(s.get("sesDateTimeDisconnection") or "")),
                    reverse=True,
                )[:limit]
            if isinstance(sres, dict) and isinstance(sres.get("sessions"), list):
                return _reply({**sres, "sessions": _newest_sessions(sres["sessions"])})
            return _reply(_newest_sessions(sres) if isinstance(sres, list) else sres)
        if scope == "notifications":
            def _newest(items: Any) -> list[Any]:
                """Return up to limit notification dicts ordered newest-first with cleaned content."""
                rows_n = [n for n in (items or []) if isinstance(n, dict)]
                top = sorted(rows_n, key=lambda n: str(n.get("timestamp") or ""), reverse=True)[:limit]
                return [{**n, "content": redact_and_clean(n["content"], 500)} if isinstance(n.get("content"), str) else dict(n) for n in top]
            return _reply({"unread": _newest(get_unread_notifications()), "all": _newest(read_notifications_file())})
        guid = args.get("mark_read_guid")
        mres = mark_notification_as_read(guid) if guid else mark_all_notifications_read()
        if isinstance(mres, dict) and mres.get("success") is False:
            return _err("mark_read_failed", str(mres.get("error") or mres.get("message") or "Failed to mark notification(s) as read."))
        return _reply(mres)

    def _handle_manage_settings(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
        """Search, read with redaction, or AST-safely patch non-secret app.conf settings."""
        action = str(args.get("action") or "search")
        if action not in ("search", "get", "set"):
            return _err("invalid_action", f"Unknown action '{action}'.")
        q = str(args.get("query") or "").strip().lower() if action == "search" else ""
        if action == "get" or (action == "search" and q):
            if dis := _any_disabled("get_setting"):
                return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        tset_path = _api_path("table_settings.json")
        raw = _read_json_file(tset_path, {})
        rows = raw.get("data", []) if isinstance(raw, dict) else []
        by_key = {r["setKey"]: r for r in rows if isinstance(r, dict) and "setKey" in r and not str(r["setKey"]).endswith("__metadata")}
        pending_conf = _read_pending_conf_overrides() if action in ("search", "get") else {}

        def _effective_val(key: str, meta: dict[str, Any]) -> tuple[Any, bool]:
            """Return (typed redacted value, pending_reload) overlaying unimported app.conf writes."""
            if _is_secret_setting(key, meta):
                return "<redacted>", False
            is_env = int(meta.get("setOverriddenByEnv") or 0) == 1
            cur_val = _coerce_setting_value(meta.get("setValue"), meta, is_env_overridden=is_env)
            if not is_env and key in pending_conf:
                p_coerced = _coerce_setting_value(pending_conf[key], meta, is_env_overridden=False)
                if p_coerced != cur_val or type(p_coerced) is not type(cur_val):
                    return p_coerced, True
            return cur_val, False

        if action == "search":
            if not q:
                groups: dict[str, int] = {}
                for r in by_key.values():
                    g = str(r.get("setGroup") or "General")
                    groups[g] = groups.get(g, 0) + 1
                return _reply({"groups": groups, "total": len(by_key)})
            matches = []
            for k, r in by_key.items():
                if any(q in str(r.get(f) or "").lower() for f in ("setKey", "setName", "setGroup", "setDescription")):
                    val_out, is_pending = _effective_val(k, r)
                    item: dict[str, Any] = {"key": k, "group": r.get("setGroup", ""), "value": val_out}
                    if is_pending:
                        item["pending_reload"] = True
                    matches.append(item)
            return _reply({"count": len(matches), "items": matches[:50]}, preserve_keys=frozenset({"value"}))

        if action == "get":
            keys = args.get("keys")
            if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
                return _err("invalid_keys", "keys must be a non-empty list of strings.")
            out = {}
            for k in keys:
                if k not in by_key:
                    return _err("unknown_setting", f"Unknown setting '{k}'.")
                r = by_key[k]
                is_sec = _is_secret_setting(k, r)
                overridden = int(r.get("setOverriddenByEnv") or 0) == 1
                if is_sec:
                    out[k] = {
                        "value": "<redacted>",
                        "data_type": "<redacted>",
                        "readonly": True,
                        "overridden_by_env": overridden,
                    }
                    continue
                val_out, is_pending = _effective_val(k, r)
                st = _parse_set_type(r)
                inferred = (
                    "boolean" if isinstance(val_out, bool) else "integer" if isinstance(val_out, int)
                    else "number" if isinstance(val_out, float) else "array" if isinstance(val_out, list) else "string"
                )
                dtype = str(st.get("dataType") or inferred).lower()
                opts = _parse_set_options(r)
                entry: dict[str, Any] = {
                    "value": val_out,
                    "data_type": dtype,
                    "readonly": _is_immutable_setting(k, r),
                    "overridden_by_env": overridden,
                }
                if opts and opts != ["{value}"]:
                    entry["options"] = [_redact_setting_value(o) for o in opts]
                raw_desc = str(r.get("setDescription") or "").strip()
                desc = "" if raw_desc == "_GLOBAL_LANG_FILES_" else redact_and_clean(raw_desc, 160)
                if desc:
                    entry["description"] = desc
                if is_pending:
                    entry["pending_reload"] = True
                out[k] = entry
            return _reply({"settings": out}, preserve_keys=frozenset({"value"}))

        updates = args.get("updates")
        if not isinstance(updates, dict) or not updates:
            return _err("invalid_updates", "updates must be a non-empty object.")
        formatted: dict[str, str] = {}
        for k, v in updates.items():
            if not isinstance(k, str) or not _SETTING_KEY_RE.fullmatch(k):
                return _err("invalid_setting_key", f"Setting key '{k}' is not a valid identifier.")
            if k not in by_key:
                return _err("unknown_setting", f"Unknown setting '{k}'.")
            meta = by_key[k]
            if _is_immutable_setting(k, meta):
                return _err("immutable_setting", f"Setting '{k}' is immutable, readonly, or secret-protected.")
            if int(meta.get("setOverriddenByEnv") or 0) == 1:
                return _err("env_overridden", f"Setting '{k}' is overridden by environment.")
            raw_opts = meta.get("setOptions")
            if raw_opts is not None and raw_opts != "" and raw_opts != "{value}" and not isinstance(raw_opts, list):
                if not isinstance(raw_opts, str) or not isinstance(_parse_nested_struct(raw_opts), list):
                    return _err("immutable_setting", f"Setting '{k}' options metadata is malformed or exceeds safe inspection bound.")
            lit, verr, valid_choices = _format_setting_literal(k, v, meta)
            if verr:
                return _err("invalid_setting_value", verr, valid_choices=valid_choices)
            formatted[k] = lit  # type: ignore[assignment]

        conf_path = _conf_path()
        os.makedirs(os.path.dirname(conf_path), exist_ok=True)
        lock_flags = os.O_WRONLY | os.O_CREAT
        lock_flags |= getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_CLOEXEC", 0) | getattr(os, "O_NONBLOCK", 0)
        lock_fd = -1
        try:
            lock_fd = os.open(conf_path + ".lock", lock_flags, 0o600)
            if not stat.S_ISREG(os.fstat(lock_fd).st_mode):
                raise OSError("Lock path is not a regular file.")
            os.fchmod(lock_fd, 0o600)
            lock_obj = os.fdopen(lock_fd, "w", encoding="utf-8")
            lock_fd = -1
        except OSError:
            if lock_fd >= 0:
                os.close(lock_fd)
            return _err("invalid_config", "Refusing to lock symlinked, non-regular, or unreadable app.conf.lock.")
        with lock_obj as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            try:
                orig_mode = 0o600
                existing_text = ""
                c_had_file = False
                try:
                    c_flags = os.O_RDONLY | getattr(os, "O_NOFOLLOW", 0) | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_CLOEXEC", 0)
                    c_fd = os.open(conf_path, c_flags)
                except FileNotFoundError:
                    c_fd = -1
                except OSError:
                    return _err("invalid_config", "Refusing to read or replace symlinked or unreadable app.conf.")
                if c_fd >= 0:
                    c_had_file = True
                    try:
                        c_st = os.fstat(c_fd)
                        if not stat.S_ISREG(c_st.st_mode):
                            os.close(c_fd)
                            return _err("invalid_config", "app.conf is not a regular file.")
                        orig_mode = stat.S_IMODE(c_st.st_mode)
                        c_obj = os.fdopen(c_fd, "r", encoding="utf-8", newline="")
                        c_fd = -1
                        with c_obj as cf:
                            existing_text = cf.read()
                    except Exception:
                        if c_fd >= 0:
                            os.close(c_fd)
                        raise
                if c_had_file and not existing_text.strip():
                    return _err(
                        "config_busy",
                        "Existing app.conf read as empty (possible concurrent write); refusing to overwrite or replace app.conf.bak.",
                    )
                # Split on Python physical line endings (\r\n, \r, \n) without translating EOLs or splitting on U+2028/U+2029.
                lines = re.findall(r"[^\r\n]*(?:\r\n|\r|\n)|[^\r\n]+", existing_text)
                eol = "\n"
                for ln in lines:
                    if ln.endswith("\r\n"):
                        eol = "\r\n"
                        break
                    if ln.endswith("\r"):
                        eol = "\r"
                        break
                    if ln.endswith("\n"):
                        eol = "\n"
                        break
                spans: dict[str, tuple[int, int]] = {}
                if existing_text.strip():
                    try:
                        tree = ast.parse(existing_text, mode="exec")
                    except SyntaxError:
                        return _err("corrupt_config", "Existing app.conf has invalid Python syntax and cannot be safely patched.")
                    line_stmt_counts: Counter[int] = Counter()
                    for node in tree.body:
                        for ln in range(node.lineno, (node.end_lineno or node.lineno) + 1):
                            line_stmt_counts[ln] += 1
                        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                            spans[node.targets[0].id] = (node.lineno, node.end_lineno or node.lineno)
                    for k in formatted:
                        if k in spans:
                            start, end = spans[k]
                            if any(line_stmt_counts[ln] > 1 for ln in range(start, end + 1)):
                                return _err(
                                    "unsupported_config_layout",
                                    f"Setting '{k}' shares a physical line with another statement in app.conf and cannot be safely patched.",
                                )
                remaining = dict(formatted)
                new_lines: list[str] = []
                idx = 1
                while idx <= len(lines):
                    hit = next(((k, sp) for k, sp in spans.items() if k in remaining and sp[0] == idx), None)
                    if hit:
                        k, (start, end) = hit
                        new_lines.append(f"{k}={remaining.pop(k)}{eol}")
                        idx = end + 1
                    else:
                        new_lines.append(lines[idx - 1])
                        idx += 1
                if new_lines and not new_lines[-1].endswith(("\r\n", "\n", "\r")):
                    new_lines[-1] += eol
                for k, lit in remaining.items():
                    new_lines.append(f"{k}={lit}{eol}")
                candidate = "".join(new_lines)
                if not _verify_conf_ast(candidate):
                    return _err("ast_verification_failed", "Generated app.conf failed AST pure-literal verification.")
                if c_had_file and existing_text.strip():
                    _write_file_atomic_mode(conf_path + ".bak", existing_text, orig_mode)
                _write_file_atomic_mode(conf_path, candidate, orig_mode)
            finally:
                fcntl.flock(lf, fcntl.LOCK_UN)
        try:
            write_notification(f"[MCP] Updated settings: {', '.join(updates.keys())}", level="info")
        except Exception:
            pass
        return _reply({"ok": True, "updated": list(updates.keys()), "applied_to": "app.conf"})

    def _handle_purge_records(self, args: dict[str, Any], session_key: str) -> dict[str, Any]:
        """Execute two-stage HMAC-confirmed device and event deletions or resets."""
        stage = str(args.get("stage") or "")
        op = str(args.get("operation") or "")
        if stage not in ("request", "confirm"):
            return _err("invalid_stage", "stage must be 'request' or 'confirm'.")
        if op not in _PURGE_OPS:
            return _err("invalid_operation", f"Unknown operation '{op}'.", valid_choices=sorted(_PURGE_OPS))
        legacy_ops = {
            "delete_device": ("delete_device", "delete_devices"),
            "delete_unknown_devices": ("delete_unknown_devices", "delete_devices"),
            "delete_empty_macs": ("delete_empty_mac_devices", "delete_devices"),
            "delete_device_events": ("delete_device_events", "delete_events", "delete_all_events"),
            "delete_old_events": ("delete_old_events", "delete_events", "delete_all_events"),
            "reset_device_props": ("reset_device_props",),
        }
        if dis := _any_disabled(*legacy_ops[op]):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")

        if stage == "confirm":
            c_phrase = str(args.get("confirm_phrase") or "")
            prefix = f"PURGE {op} "
            cand_target = c_phrase[len(prefix):] if c_phrase.startswith(prefix) else ""
            chk = PURGE_STORE.consume(
                str(args.get("request_id") or ""), c_phrase, op, cand_target, session_key
            )
            if not chk.get("ok"):
                return _err(chk.get("error", "confirm_failed"), chk.get("message", "Confirmation failed."))
            verified_target = chk["entry"]["target_key"]
            repo = DeviceInstance()
        else:
            repo = DeviceInstance()
            if op in ("delete_device", "delete_device_events", "reset_device_props"):
                target = str(args.get("target") or "").strip()
                if not target:
                    return _err("invalid_target", f"target is required for '{op}'.")
                res = resolve_device(target, device_repo=repo, allow_latest=False)
                if not res.get("ok"):
                    return _err(res.get("error", "device_not_found"), res.get("message", "Device not found."))
                target_key = res["device"].get("devMac", "")
            elif op == "delete_old_events":
                days = args.get("older_than_days", 30)
                if isinstance(days, bool) or not isinstance(days, int) or days < 1:
                    return _err("invalid_days", "older_than_days must be an integer >= 1.")
                target_key = f"days:{days}"
            else:
                target_key = "all"
            return _reply(PURGE_STORE.issue(op, target_key, session_key, summary=f"{op} on {target_key}"))
        if op == "delete_device":
            with topology_write_lock(), device_write_lock(verified_target):
                mres = repo.deleteDeviceByMAC(verified_target)
        elif op == "delete_unknown_devices":
            with topology_write_lock(), device_write_locks(None):
                mres = repo.deleteUnknownDevices()
        elif op == "delete_empty_macs":
            with topology_write_lock(), device_write_locks(None):
                mres = repo.deleteAllWithEmptyMacs()
        elif op == "delete_device_events":
            mres = repo.deleteDeviceEvents(verified_target)
        elif op == "delete_old_events":
            mres = EventInstance().deleteEventsOlderThan(int(verified_target.split(":", 1)[1]))
        else:
            with topology_write_lock(), device_write_lock(verified_target):
                mres = repo.resetDeviceProps(verified_target)
        if isinstance(mres, dict) and mres.get("success") is False:
            return _err("purge_failed", str(mres.get("error") or f"Operation '{op}' failed."))
        return _reply({"ok": True, "target": verified_target, "result": mres})


MCP_ADAPTER = McpSurfaceAdapter()

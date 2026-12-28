"""7-tool intent-driven MCP surface adapter for NetAlertX."""

from __future__ import annotations

import ast
import fcntl
import ipaddress
import json
import math
import os
import re
from collections import deque
from datetime import timedelta
from typing import Any

from flask import Flask, has_app_context

from api_server.health_endpoint import get_health_status
from api_server.logs_endpoint import clean_log
from api_server.mcp_helpers import (
    PendingPurgeStore,
    clean_text,
    dump_compact_yaml,
    redact_secrets,
    resolve_device,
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
from helper import get_setting_value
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
_CLEANABLE_LOGS = frozenset({"app.log", "app_front.log", "IP_changes.log", "app.php_errors.log", "execution_queue.log", "db_is_locked.log"})
_EVENT_SCOPES = frozenset({"events", "down_alerts", "sessions", "notifications", "mark_read", "logs"})
_PURGE_OPS = frozenset(
    {"delete_device", "delete_unknown_devices", "delete_empty_macs", "delete_device_events", "delete_old_events", "reset_device_props", "clean_log"}
)
_SECRET_KEY_RE = re.compile(
    r"(?:^|_)(?:PASS|PASSWORD|PASSWD|PWD|SETPWD|TOKEN|SECRET|APIKEY|API_KEY|PRIVATE_KEY|CLIENT_SECRET|WEBHOOK|SHA256|BEARER|COOKIE)(?:_|$)",
    re.IGNORECASE,
)
_PATH_RE = re.compile(r"(?<![A-Za-z0-9:])/(?:[A-Za-z0-9._-]+/)+[A-Za-z0-9._-]*")
_IMMUTABLE_KEYS = frozenset({"API_TOKEN", "MCP_DISABLED_TOOLS", "CORS_ORIGINS", "GRAPHQL_PORT"})
_IMMUTABLE_PREFIXES = ("SETPWD_", "AUTH_", "LDAP_", "SYNC_")
_LOG_NAME_RE = re.compile(r"^[A-Za-z0-9._-]+\.log$")
_MAC_RE = re.compile(r"^(?:[0-9a-fA-F]{2}[:-]){5}[0-9a-fA-F]{2}$")
_STRIP_KEYS = frozenset({"devGUID", "devIcon", "devCustomProps", "devChildrenDynamic", "devChildrenNicsDynamic", "id", "title", "favorite"})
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


def _schema(props: dict[str, Any], req: list[str] | None = None) -> dict[str, Any]:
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
        "description": "Update device metadata, topology parent, alert flags, field locks, WoL, or create_new by MAC.",
        "inputSchema": _schema({
            "target": {"type": "string"}, "alias": {"type": "string"}, "owner": {"type": "string"},
            "device_type": {"type": "string"}, "vendor": {"type": "string"}, "group": {"type": "string"},
            "location": {"type": "string"}, "vlan": {"type": "string"}, "parent": {"type": "string"},
            "parent_port": {"type": "string"}, "favorite": {"type": "boolean"}, "alert_down": {"type": "boolean"},
            "alert_events": {"type": "boolean"}, "can_sleep": {"type": "boolean"}, "archived": {"type": "boolean"},
            "is_new": {"type": "boolean"}, "comments": {"type": "string"},
            "lock_fields": {"type": "array", "items": {"type": "string"}},
            "unlock_fields": {"type": "array", "items": {"type": "string"}},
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
        "description": "Query events, down_alerts, sessions, notifications, mark_read, or jailed log tails.",
        "inputSchema": _schema({
            "scope": {"type": "string", "enum": sorted(_EVENT_SCOPES)}, "target": {"type": "string"},
            "hours": {"type": "integer", "minimum": 1, "maximum": 720},
            "limit": {"type": "integer", "minimum": 1, "maximum": 200},
            "mark_read_guid": {"type": "string"}, "log_name": {"type": "string"},
        }),
    },
    {
        "name": "manage_settings",
        "description": "Search, get (secrets redacted), or safely set non-secret app.conf settings with AST literal verification.",
        "inputSchema": _schema({
            "action": {"type": "string", "enum": ["search", "get", "set"]},
            "query": {"type": "string"}, "keys": {"type": "array", "items": {"type": "string"}},
            "updates": {"type": "object"},
        }),
    },
    {
        "name": "purge_records",
        "description": "Two-stage HMAC-confirmed destructive cleanup (request then confirm with request_id and confirm_phrase).",
        "inputSchema": _schema({
            "stage": {"type": "string", "enum": ["request", "confirm"]},
            "operation": {"type": "string", "enum": sorted(_PURGE_OPS)}, "target": {"type": "string"},
            "older_than_days": {"type": "integer", "minimum": 1},
            "request_id": {"type": "string"}, "confirm_phrase": {"type": "string"},
        }, ["stage", "operation"]),
    },
)
_ALLOWED_TOOLS = frozenset(t["name"] for t in _TOOLS_SPEC)


def _reply(data: Any, is_error: bool = False) -> dict[str, Any]:
    return {"content": [{"type": "text", "text": dump_compact_yaml(data)}], "isError": is_error}


def _err(code: str, message: str, **extra: Any) -> dict[str, Any]:
    return _reply({"error": code, "message": redact_secrets(message), **extra}, is_error=True)


def _live_setting(key: str, default: Any = "") -> Any:
    try:
        return get_setting_value(key, default=default, use_cache=False)
    except TypeError:
        return get_setting_value(key)


def _configured_disabled_tools() -> set[str]:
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
    configured = _configured_disabled_tools()
    return any(is_tool_disabled(n) or n in configured for n in names)


def _any_disabled(*op_ids: str) -> str | None:
    configured = _configured_disabled_tools()
    return next((op for op in op_ids if is_tool_disabled(op) or op in configured), None)


def _call_endpoint(fn: Any, *args: Any, **kwargs: Any) -> tuple[Any, int]:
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
    if code >= 400 or (isinstance(payload, dict) and payload.get("success") is False):
        msg = str(payload.get("error") or payload.get("message") or f"Endpoint failed (HTTP {code}).") if isinstance(payload, dict) else f"Endpoint failed (HTTP {code})."
        return _err(err_code, msg, status=code)
    return _reply(payload)


def _check_db_res(res: Any) -> dict[str, Any] | None:
    if isinstance(res, dict) and res.get("success") is False:
        return _err("db_write_failed", str(res.get("error") or "Device update failed."))
    return None


def _int_param(val: Any, default: int, lo: int, hi: int, name: str) -> tuple[int | None, dict[str, Any] | None]:
    if val is None:
        return default, None
    if isinstance(val, bool) or not isinstance(val, int):
        return None, _err("invalid_parameter", f"'{name}' must be an integer.")
    return max(lo, min(hi, val)), None


def _api_path(filename: str) -> str:
    base = os.getenv("NETALERTX_API") or os.path.join(os.getenv("NETALERTX_TMP", "/tmp"), "api")
    return os.path.join(base, filename)


def _conf_path() -> str:
    base = os.getenv("NETALERTX_CONFIG") or os.path.join(os.getenv("NETALERTX_DATA", "/data"), "config")
    return os.path.join(base, "app.conf")


def _read_json_file(path: str, default: Any) -> Any:
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def _log_dir() -> str:
    return os.getenv("NETALERTX_LOG") or str(_live_setting("NETALERTX_LOG") or "/tmp/log")


def _jail_log_path(log_name: str) -> tuple[str | None, dict[str, Any] | None]:
    if not isinstance(log_name, str) or not _LOG_NAME_RE.match(log_name):
        return None, _err("invalid_log_name", "log_name must be a safe basename ending in .log.")
    base = os.path.realpath(_log_dir())
    candidate = os.path.realpath(os.path.join(base, log_name))
    if not candidate.startswith(base + os.sep) or os.path.isdir(candidate):
        return None, _err("path_outside_jail", "Log path escapes allowed log directory.")
    return candidate, None


def _distinct_clean(rows: list[dict[str, Any]], col: str) -> list[str]:
    return sorted({clean_text(r.get(col, ""), 40) for r in rows if (r.get(col) or "") not in _SENTINELS} - {""})


def _summary_row(r: dict[str, Any]) -> dict[str, Any]:
    return {
        "mac": r.get("devMac", ""), "ip": r.get("devLastIP", ""), "status": r.get("devStatus", ""),
        "name": clean_text(r.get("devName", ""), 80), "vendor": clean_text(r.get("devVendor", ""), 60),
        "group": clean_text(r.get("devGroup", ""), 40),
    }


def _strip_device(r: dict[str, Any], lod: str) -> dict[str, Any]:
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


def _is_secret_setting(key: str, meta: dict[str, Any]) -> bool:
    if _SECRET_KEY_RE.search(key):
        return True
    stype = str(meta.get("setType") or "").lower()
    return "password" in stype or "sha256" in stype


def _parse_set_type(meta: dict[str, Any]) -> dict[str, Any]:
    raw_type = meta.get("setType") or ""
    try:
        return json.loads(raw_type) if isinstance(raw_type, str) and raw_type.strip().startswith("{") else {}
    except Exception:
        return {}


def _is_readonly_setting(meta: dict[str, Any]) -> bool:
    st = _parse_set_type(meta)
    if not st:
        raw = str(meta.get("setType") or "")
        has_ro = bool(re.search(r'"readonly"\s*:\s*(?:"true"|true)', raw, re.IGNORECASE))
        has_ed = bool(re.search(r'"editable"\s*:\s*(?:"true"|true)', raw, re.IGNORECASE))
        return has_ro and not has_ed
    if str(st.get("readonly", "")).lower() == "true" and str(st.get("editable", "")).lower() != "true":
        return True
    elements = st.get("elements")
    if isinstance(elements, list) and elements:
        input_elems = [el for el in elements if isinstance(el, dict) and el.get("elementHasInputValue") == 1]
        active_el = input_elems[0] if input_elems else (elements[-1] if isinstance(elements[-1], dict) else {})
        opts = active_el.get("elementOptions") or []
        opt_list = opts if isinstance(opts, list) else [opts]
        has_ro = any(isinstance(o, dict) and str(o.get("readonly", "")).lower() == "true" for o in opt_list)
        has_ed = any(isinstance(o, dict) and str(o.get("editable", "")).lower() == "true" for o in opt_list)
        return has_ro and not has_ed
    return False


def _format_setting_literal(key: str, val: Any, meta: dict[str, Any]) -> tuple[str | None, str | None]:
    dtype = str(_parse_set_type(meta).get("dataType") or "").lower()
    if not dtype:
        cur = meta.get("setValue")
        dtype = (
            "boolean" if isinstance(cur, bool) else "integer" if isinstance(cur, int)
            else "number" if isinstance(cur, float) else "array" if isinstance(cur, list) else "string"
        )
    if dtype in ("integer", "int"):
        return (repr(val), None) if isinstance(val, int) and not isinstance(val, bool) else (None, f"Setting '{key}' requires an integer.")
    if dtype in ("number", "float"):
        ok_num = isinstance(val, (int, float)) and not isinstance(val, bool) and math.isfinite(float(val))
        return (repr(val), None) if ok_num else (None, f"Setting '{key}' requires a finite number.")
    if dtype in ("boolean", "bool"):
        if isinstance(val, bool):
            return repr(val), None
        if isinstance(val, int) and val in (0, 1):
            return repr(bool(val)), None
        return None, f"Setting '{key}' requires a boolean."
    if dtype in ("array", "list"):
        if not isinstance(val, list) or not all(isinstance(x, (str, int, float, bool)) for x in val):
            return None, f"Setting '{key}' requires a list of scalar values."
        return repr([x.replace("'", "{s-quote}") if isinstance(x, str) else x for x in val]), None
    if not isinstance(val, str) or "\x00" in val:
        return None, f"Setting '{key}' requires a valid string without NUL bytes."
    return repr(val.replace("'", "{s-quote}")), None


def _verify_conf_ast(text: str) -> bool:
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


def _unwrap_named_totals(nt: Any) -> Any:
    raw = nt.json if hasattr(nt, "json") else (nt.data if hasattr(nt, "data") else nt)
    if isinstance(raw, dict) and isinstance(raw.get("data"), list) and raw["data"]:
        return raw["data"][0]
    return raw


def _unwrap_events_totals(et: Any) -> Any:
    if isinstance(et, (list, tuple)) and len(et) == 6:
        return dict(zip(_EVENT_TOTAL_KEYS, et))
    return et


class McpSurfaceAdapter:
    """Allowlisted 7-tool MCP adapter backed by in-process NetAlertX models."""

    def list_tools(self, base_url: str = "") -> list[dict[str, Any]]:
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
        repo = DeviceInstance()
        all_devs = repo.getAll() or []
        return _reply({
            "totals": _unwrap_named_totals(repo.getNamedTotals()),
            "events_7d": _unwrap_events_totals(EventInstance().getEventsTotals("7 days")),
            "down_top5": [_summary_row(d) for d in (repo.getDown() or [])[:5]],
            "new_top5": [_summary_row(d) for d in (repo.getByStatus("new") or [])[:5]],
            "health": _call_endpoint(get_health_status)[0],
            "app_state": _read_json_file(_api_path("app_state.json"), {}),
            "queue_tail": (UserEventsQueueInstance().read_log() or [])[-10:],
            "loaded_plugins": _live_setting("LOADED_PLUGINS"),
            "groups": _distinct_clean(all_devs, "devGroup"),
            "locations": _distinct_clean(all_devs, "devLocation"),
            "types": _distinct_clean(all_devs, "devType"),
        })

    def _handle_devices(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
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
            ev_rows = [
                {
                    "time": e.get("eveDateTime", ""),
                    "type": e.get("eveEventType", ""),
                    "ip": e.get("eveIp") or e.get("eveIP") or "",
                    "info": clean_text(e.get("eveAdditionalInfo", ""), 80),
                }
                for e in (EventInstance().getEvents(mac=mac, limit=5) or [])[:5]
            ]
            return _reply({
                "device": _strip_device(dev, lod if lod_explicit else "standard"),
                "matched_by": res.get("matched_by"),
                "open_ports": repo.getOpenPorts(mac) or [],
                "parent": parent_str,
                "children": children[:15],
                "children_total": len(children),
                "recent_events": ev_rows,
            })

        all_rows = repo.getAll() or []
        query = str(args.get("query") or "")
        if query.strip().lower() == "help":
            return _reply({
                "statuses": sorted(_VALID_STATUSES), "groups": _distinct_clean(all_rows, "devGroup"),
                "locations": _distinct_clean(all_rows, "devLocation"), "types": _distinct_clean(all_rows, "devType"), "total": len(all_rows),
            })
        status = str(args.get("status") or "all").lower()
        if status not in _VALID_STATUSES:
            return _err("invalid_status", f"Unknown status '{status}'.", valid_choices=sorted(_VALID_STATUSES))
        rows = all_rows if status == "all" else (repo.getByStatus(status) or [])
        for field, col in (("group", "devGroup"), ("location", "devLocation")):
            if val := str(args.get(field) or "").strip():
                existing = _distinct_clean(all_rows, col)
                matched = [r for r in rows if clean_text(r.get(col, ""), 40).lower() == val.lower()]
                if not matched and not any(e.lower() == val.lower() for e in existing):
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
        if dis := _any_disabled("update_device", "update_device_column", "set_device_alias"):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        for forbidden in ("devIcon", "devCustomProps"):
            if forbidden in args or forbidden in (args.get("lock_fields") or []) or forbidden in (args.get("unlock_fields") or []):
                return _err("forbidden_field", f"'{forbidden}' cannot be modified via MCP.")
        unlock_norm: list[str] = []
        for fld in (args.get("unlock_fields") or []):
            col = _DEVICE_COL_MAP.get(fld, fld) if isinstance(fld, str) else ""
            if col not in FIELD_SOURCE_MAP:
                return _err("invalid_lock_field", f"Field '{fld}' is not lockable.")
            unlock_norm.append(col)
        lock_norm: list[str] = []
        for fld in (args.get("lock_fields") or []):
            col = _DEVICE_COL_MAP.get(fld, fld) if isinstance(fld, str) else ""
            if col not in FIELD_SOURCE_MAP:
                return _err("invalid_lock_field", f"Field '{fld}' is not lockable.")
            lock_norm.append(col)
        if unlock_norm and _is_disabled("unlock_device_fields"):
            return _err("tool_disabled", "Legacy operation 'unlock_device_fields' is disabled.")
        if lock_norm and _is_disabled("lock_device_field"):
            return _err("tool_disabled", "Legacy operation 'lock_device_field' is disabled.")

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

        if unlock_norm and not is_creating:
            for col in unlock_norm:
                if err := _check_db_res(repo.unlockDeviceField(mac, col)):
                    return err
            existing = dict(repo.getDeviceData(mac) or existing)

        merged: dict[str, Any] = dict(existing)
        merged["createNew"] = bool(is_creating)
        updated: list[str] = ["createNew"] if is_creating else []
        skipped_locked: list[str] = []
        for arg_k, col in _DEVICE_COL_MAP.items():
            if arg_k not in args or args[arg_k] is None:
                continue
            val = args[arg_k]
            if col == "devParentMAC":
                pstr = str(val).strip()
                if pstr.lower() == "internet":
                    val = "internet"
                else:
                    pres = resolve_device(pstr, device_repo=repo, allow_latest=False)
                    if not pres.get("ok"):
                        return _err("invalid_parent", f"Parent '{pstr}' could not be resolved.")
                    val = pres["device"].get("devMac", "")
                    if val.lower() == mac.lower():
                        return _err("invalid_parent", "Device cannot be its own parent.")
            elif col in _BOOL_INT_COLS:
                val = 1 if bool(val) else 0
            elif col in _TEXT_COLS:
                val = clean_text(val, 500 if col == "devComments" else 80)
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
            if _is_disabled("wake_on_lan"):
                return _err("tool_disabled", "Legacy operation 'wake_on_lan' is disabled.")
            wol_res, wol_code = _call_endpoint(wakeonlan, mac)
            if wol_code >= 400 or (isinstance(wol_res, dict) and wol_res.get("success") is False):
                msg = str(wol_res.get("error") or "Wake-on-LAN failed.") if isinstance(wol_res, dict) else "Wake-on-LAN failed."
                return _err("wol_failed", msg)
            out["wol"] = True
        return _reply(out)

    def _handle_network_probe(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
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
                if ip_obj.is_unspecified:
                    return _err("invalid_target", "Unspecified IP address is not allowed.")
                ip_str = str(ip_obj)
            except ValueError:
                res = resolve_device(target, device_repo=DeviceInstance(), allow_latest=False)
                if not res.get("ok"):
                    return _err(res.get("error", "device_not_found"), res.get("message", "Device not found."))
                dev = res["device"]
                ip_str = ""
                for cand in (dev.get("devLastIP"), dev.get("devPrimaryIPv4"), dev.get("devPrimaryIPv6")):
                    try:
                        ip_obj = ipaddress.ip_address(str(cand or "").strip())
                        if not ip_obj.is_unspecified:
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
                return _reply_endpoint(*_call_endpoint(nmap_scan, ip_str, mode))
            return _reply_endpoint(*_call_endpoint(traceroute if action == "traceroute" else nslookup, ip_str))

        if action == "internet_info":
            return _reply_endpoint(*_call_endpoint(internet_info))
        if action == "interfaces":
            return _reply_endpoint(*_call_endpoint(network_interfaces))
        if action == "trigger_plugin":
            plugin = str(args.get("plugin") or "").strip()
            loaded = _live_setting("LOADED_PLUGINS") or []
            if isinstance(loaded, str):
                loaded = [p.strip() for p in loaded.split(",") if p.strip()]
            if not plugin or plugin not in loaded:
                return _err("invalid_plugin", f"Plugin '{plugin}' is not in LOADED_PLUGINS.", loaded_plugins=loaded)
            UserEventsQueueInstance().add_event(f"run|{plugin}")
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
        scope = str(args.get("scope") or "events")
        if scope not in _EVENT_SCOPES:
            return _err("invalid_scope", f"Unknown scope '{scope}'.", valid_choices=sorted(_EVENT_SCOPES))
        scope_legacy = {
            "events": ("get_all_events", "get_recent_events"), "sessions": ("get_sessions",),
            "notifications": ("get_unread_notifications",), "mark_read": ("mark_notification_read", "mark_all_notifications_read"),
        }
        if dis := _any_disabled(*scope_legacy.get(scope, ())):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")
        hours, err = _int_param(args.get("hours"), 24, 1, 720, "hours")
        if err:
            return err
        limit, err = _int_param(args.get("limit"), 30, 1, 200 if scope == "logs" else 100, "limit")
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
            rows = [r for r in (EventInstance().getEvents(mac=mac, limit=limit) or []) if not r.get("eveDateTime") or str(r.get("eveDateTime")) >= cutoff]
            macs = list({r.get("eveMac") for r in rows if r.get("eveMac")})
            dmap = {(k or "").lower(): v for k, v in (repo.getAllByMacs(macs) if macs else {}).items()}
            for r in rows:
                if (m := str(r.get("eveMac") or "").lower()) in dmap:
                    r["devName"] = clean_text(dmap[m].get("devName", ""), 60)
            return _reply({"hours": hours, "items": rows[:limit]})
        if scope == "down_alerts":
            rows = repo.getDown() or []
            if mac:
                rows = [r for r in rows if (r.get("devMac") or "").lower() == mac.lower()]
            return _reply({"items": [_summary_row(r) for r in rows[:limit]]})
        if scope == "sessions":
            sres, scode = _call_endpoint(get_sessions, mac=mac, start_date=cutoff)
            if scode >= 400 or (isinstance(sres, dict) and sres.get("success") is False):
                return _reply_endpoint(sres, scode)
            if isinstance(sres, dict) and isinstance(sres.get("sessions"), list):
                return _reply({**sres, "sessions": sres["sessions"][:limit]})
            return _reply(sres[:limit] if isinstance(sres, list) else sres)
        if scope == "notifications":
            return _reply({"unread": get_unread_notifications(), "all": (read_notifications_file() or [])[:limit]})
        if scope == "mark_read":
            guid = args.get("mark_read_guid")
            return _reply(mark_notification_as_read(guid) if guid else mark_all_notifications_read())
        path, jerr = _jail_log_path(str(args.get("log_name") or "app.log"))
        if jerr:
            return jerr
        if not os.path.isfile(path):  # type: ignore[arg-type]
            return _err("log_not_found", f"Log '{os.path.basename(path)}' does not exist.")  # type: ignore[arg-type]
        with open(path, "r", encoding="utf-8", errors="replace") as f:  # type: ignore[arg-type]
            return _reply({"log": os.path.basename(path), "lines": [redact_secrets(ln.rstrip("\n")) for ln in deque(f, maxlen=limit)]})  # type: ignore[arg-type]

    def _handle_manage_settings(self, args: dict[str, Any], _session: str) -> dict[str, Any]:
        action = str(args.get("action") or "search")
        if action not in ("search", "get", "set"):
            return _err("invalid_action", f"Unknown action '{action}'.")
        raw = _read_json_file(_api_path("table_settings.json"), {})
        rows = raw.get("data", []) if isinstance(raw, dict) else []
        by_key = {r["setKey"]: r for r in rows if isinstance(r, dict) and "setKey" in r and not str(r["setKey"]).endswith("__metadata")}

        if action == "search":
            q = str(args.get("query") or "").strip().lower()
            if not q:
                groups: dict[str, int] = {}
                for r in by_key.values():
                    g = str(r.get("setGroup") or "General")
                    groups[g] = groups.get(g, 0) + 1
                return _reply({"groups": groups, "total": len(by_key)})
            matches = [
                {"key": k, "group": r.get("setGroup", ""), "value": "<redacted>" if _is_secret_setting(k, r) else r.get("setValue")}
                for k, r in by_key.items()
                if any(q in str(r.get(f) or "").lower() for f in ("setKey", "setName", "setGroup", "setDescription"))
            ]
            return _reply({"count": len(matches), "items": matches[:50]})

        if action == "get":
            keys = args.get("keys")
            if not isinstance(keys, list) or not keys or not all(isinstance(k, str) for k in keys):
                return _err("invalid_keys", "keys must be a non-empty list of strings.")
            out = {}
            for k in keys:
                if k not in by_key:
                    return _err("unknown_setting", f"Unknown setting '{k}'.")
                r = by_key[k]
                out[k] = {
                    "value": "<redacted>" if _is_secret_setting(k, r) else r.get("setValue"),
                    "type": r.get("setType"),
                    "overridden_by_env": int(r.get("setOverriddenByEnv") or 0) == 1,
                }
            return _reply({"settings": out})

        updates = args.get("updates")
        if not isinstance(updates, dict) or not updates:
            return _err("invalid_updates", "updates must be a non-empty object.")
        formatted: dict[str, str] = {}
        for k, v in updates.items():
            if k not in by_key:
                return _err("unknown_setting", f"Unknown setting '{k}'.")
            meta = by_key[k]
            is_ro = _is_readonly_setting(meta)
            if k in _IMMUTABLE_KEYS or k.startswith(_IMMUTABLE_PREFIXES) or _is_secret_setting(k, meta) or is_ro:
                return _err("immutable_setting", f"Setting '{k}' is immutable, readonly, or secret-protected.")
            if int(meta.get("setOverriddenByEnv") or 0) == 1:
                return _err("env_overridden", f"Setting '{k}' is overridden by environment.")
            lit, verr = _format_setting_literal(k, v, meta)
            if verr:
                return _err("invalid_setting_value", verr)
            formatted[k] = lit  # type: ignore[assignment]

        conf_path = _conf_path()
        os.makedirs(os.path.dirname(conf_path), exist_ok=True)
        with open(conf_path + ".lock", "w", encoding="utf-8") as lf:
            fcntl.flock(lf, fcntl.LOCK_EX)
            try:
                if os.path.exists(conf_path):
                    with open(conf_path, "r", encoding="utf-8") as cf:
                        existing_text = cf.read()
                else:
                    existing_text = ""
                lines = existing_text.splitlines(keepends=True)
                spans: dict[str, tuple[int, int]] = {}
                if existing_text.strip():
                    try:
                        tree = ast.parse(existing_text, mode="exec")
                    except SyntaxError:
                        return _err("corrupt_config", "Existing app.conf has invalid Python syntax and cannot be safely patched.")
                    for node in tree.body:
                        if isinstance(node, ast.Assign) and len(node.targets) == 1 and isinstance(node.targets[0], ast.Name):
                            spans[node.targets[0].id] = (node.lineno, node.end_lineno or node.lineno)
                remaining = dict(formatted)
                new_lines: list[str] = []
                idx = 1
                while idx <= len(lines):
                    hit = next(((k, sp) for k, sp in spans.items() if k in remaining and sp[0] == idx), None)
                    if hit:
                        k, (start, end) = hit
                        new_lines.append(f"{k}={remaining.pop(k)}\n")
                        idx = end + 1
                    else:
                        new_lines.append(lines[idx - 1])
                        idx += 1
                if new_lines and not new_lines[-1].endswith("\n"):
                    new_lines[-1] += "\n"
                for k, lit in remaining.items():
                    new_lines.append(f"{k}={lit}\n")
                candidate = "".join(new_lines)
                if not _verify_conf_ast(candidate):
                    return _err("ast_verification_failed", "Generated app.conf failed AST pure-literal verification.")
                if os.path.exists(conf_path):
                    with open(conf_path + ".bak", "w", encoding="utf-8") as bf:
                        bf.write(existing_text)
                tmp_conf = conf_path + ".tmp"
                with open(tmp_conf, "w", encoding="utf-8") as tf:
                    tf.write(candidate)
                    tf.flush()
                    os.fsync(tf.fileno())
                os.replace(tmp_conf, conf_path)
            finally:
                fcntl.flock(lf, fcntl.LOCK_UN)
        try:
            write_notification(f"[MCP] Updated settings: {', '.join(updates.keys())}", level="info")
        except Exception:
            pass
        return _reply({"ok": True, "updated": list(updates.keys())})

    def _handle_purge_records(self, args: dict[str, Any], session_key: str) -> dict[str, Any]:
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
            "clean_log": ("clean_log",),
        }
        if dis := _any_disabled(*legacy_ops[op]):
            return _err("tool_disabled", f"Legacy operation '{dis}' is disabled.")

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
        elif op == "clean_log":
            target = str(args.get("target") or "").strip()
            _, jerr = _jail_log_path(target)
            if jerr:
                return jerr
            if target not in _CLEANABLE_LOGS:
                return _err("invalid_log", f"Log '{target}' cannot be cleaned.", allowed_logs=sorted(_CLEANABLE_LOGS))
            target_key = f"log:{target}"
        else:
            target_key = "all"

        if stage == "request":
            return _reply(PURGE_STORE.issue(op, target_key, session_key, summary=f"{op} on {target_key}"))

        chk = PURGE_STORE.consume(str(args.get("request_id") or ""), str(args.get("confirm_phrase") or ""), op, target_key, session_key)
        if not chk.get("ok"):
            return _err(chk.get("error", "confirm_failed"), chk.get("message", "Confirmation failed."))
        if op == "clean_log":
            cres, ccode = _call_endpoint(clean_log, target_key.split(":", 1)[1])
            if ccode >= 400 or (isinstance(cres, dict) and cres.get("success") is False):
                return _reply_endpoint(cres, ccode, "purge_failed")
            return _reply({"ok": True, "result": cres})
        if op == "delete_device":
            mres = repo.deleteDeviceByMAC(target_key)
        elif op == "delete_unknown_devices":
            mres = repo.deleteUnknownDevices()
        elif op == "delete_empty_macs":
            mres = repo.deleteAllWithEmptyMacs()
        elif op == "delete_device_events":
            mres = repo.deleteDeviceEvents(target_key)
        elif op == "delete_old_events":
            mres = EventInstance().deleteEventsOlderThan(int(target_key.split(":", 1)[1]))
        else:
            mres = repo.resetDeviceProps(target_key)
        if isinstance(mres, dict) and mres.get("success") is False:
            return _err("purge_failed", str(mres.get("error") or f"Operation '{op}' failed."))
        return _reply({"ok": True, "result": mres})


MCP_ADAPTER = McpSurfaceAdapter()

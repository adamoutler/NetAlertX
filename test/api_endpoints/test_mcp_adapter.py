"""Comprehensive tests for server/api_server/mcp_adapter.py."""

from __future__ import annotations

import ast
import glob as _glob
import json
import json as _json
import os
import os as _os
import re as _re
import stat as _stat
import subprocess as _sp
import sys
import tempfile
import threading
import time
import warnings
from pathlib import Path
from unittest.mock import MagicMock

import pytest

# Seed minimal runtime dirs before importing NetAlertX modules that read app.conf at import time.
_BOOT_DIR = tempfile.mkdtemp(prefix="nax_mcp_boot_")
for _sub in ("data/config", "tmp/api", "log"):
    os.makedirs(os.path.join(_BOOT_DIR, _sub), exist_ok=True)
open(os.path.join(_BOOT_DIR, "data", "config", "app.conf"), "a", encoding="utf-8").close()
with open(os.path.join(_BOOT_DIR, "tmp", "api", "table_settings.json"), "w", encoding="utf-8") as _f:
    json.dump({"data": []}, _f)

os.environ.setdefault("NETALERTX_DATA", os.path.join(_BOOT_DIR, "data"))
os.environ.setdefault("NETALERTX_CONFIG", os.path.join(_BOOT_DIR, "data", "config"))
os.environ.setdefault("NETALERTX_CONFIG_FILE", os.path.join(_BOOT_DIR, "data", "config", "app.conf"))
os.environ.setdefault("NETALERTX_TMP", os.path.join(_BOOT_DIR, "tmp"))
os.environ.setdefault("NETALERTX_API", os.path.join(_BOOT_DIR, "tmp", "api"))
os.environ.setdefault("NETALERTX_LOG", os.path.join(_BOOT_DIR, "log"))

_REPO_ROOT = Path(__file__).resolve().parents[2]
for _p in (str(_REPO_ROOT), str(_REPO_ROOT / "test"), str(_REPO_ROOT / "server"), str(_REPO_ROOT / "server" / "plugins")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import conf  # noqa: E402
import helper  # noqa: E402
import api_server.logs_endpoint as logs_endpoint  # noqa: E402
import api_server.mcp_adapter as mcp_adapter  # noqa: E402
from api_server.mcp_adapter import MCP_ADAPTER, PURGE_STORE, ToolNotFoundError  # noqa: E402
from db.db_helper import json_obj  # noqa: E402
from db_test_helpers import make_device_dict, make_stateful_device_repo  # noqa: E402

with warnings.catch_warnings():
    warnings.simplefilter("ignore", DeprecationWarning)
    import api_server.api_server_start as api_server_start  # noqa: E402
    from initialise import read_config_file  # noqa: E402


@pytest.fixture
def nax_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    """Provide isolated temp data, config, tmp, API, and log directories for MCP adapter tests."""
    data_dir = tmp_path / "data"
    tmp_dir = tmp_path / "tmp"
    log_dir = tmp_path / "log"
    (data_dir / "config").mkdir(parents=True)
    (tmp_dir / "api").mkdir(parents=True)
    log_dir.mkdir(parents=True)

    conf_path = data_dir / "config" / "app.conf"
    # Multi-line list + trailing comment WITHOUT trailing newline
    conf_path.write_text("# NetAlertX config\nNEWDEV_ignored_IPs = [\n  '192.168.1.99'\n]\n#---IMPORTANT INFO---#", encoding="utf-8")

    settings_data = {
        "data": [
            {
                "setKey": "UI_LANG", "setName": "Language", "setGroup": "General",
                "setDescription": "UI language", "setValue": "en_us", "setType": '{"dataType":"string"}', "setOverriddenByEnv": 0,
            },
            {
                "setKey": "SCAN_CYCLE", "setName": "Scan Cycle", "setGroup": "General",
                "setDescription": "Interval", "setValue": 5, "setType": '{"dataType":"integer"}', "setOverriddenByEnv": 0,
            },
            {
                "setKey": "ALERT_ENABLED", "setName": "Alert", "setGroup": "General",
                "setDescription": "Enable", "setValue": True, "setType": '{"dataType":"boolean"}', "setOverriddenByEnv": 0,
            },
            {
                "setKey": "NEWDEV_ignored_IPs", "setName": "Ignored IPs", "setGroup": "General",
                "setDescription": "Subnets", "setValue": ["192.168.1.0/24"],
                "setType": '{"dataType": "array","elements": [{"elementType": "input","elementOptions": [{"placeholder": "192.168.1.0/24 --interface=eth1"},{"suffix": "_in"},{"cssClasses": "col-sm-10"},{"prefillValue": "null"}],"transformers": []},{"elementType": "button","elementOptions": [{"sourceSuffixes": ["_in"]},{"separator": ""},{"cssClasses": "col-xs-12"},{"onClick": "addList(this, false)"},{"getStringKey": "Gen_Add"}],"transformers": []},{"elementType": "select","elementHasInputValue": 1,"elementOptions": [{"multiple": "true"},{"readonly": "true"},{"editable": "true"}],"transformers": []},{"elementType": "button","elementOptions": [{"sourceSuffixes": []},{"separator": ""},{"cssClasses": "col-xs-6"},{"onClick": "removeAllOptions(this)"},{"getStringKey": "Gen_Remove_All"}],"transformers": []},{"elementType": "button","elementOptions": [{"sourceSuffixes": []},{"separator": ""},{"cssClasses": "col-xs-6"},{"onClick": "removeFromList(this)"},{"getStringKey": "Gen_Remove_Last"}],"transformers": []}]}',  # noqa: E501
                "setOverriddenByEnv": 0,
            },
            {
                "setKey": "API_TOKEN", "setName": "API Token", "setGroup": "API",
                "setDescription": "Token", "setValue": "t_" + "secret123", "setType": '{"dataType":"string"}', "setOverriddenByEnv": 0,
            },
            {
                "setKey": "SMTP_PASS", "setName": "SMTP Pass", "setGroup": "Email",
                "setDescription": "Pass", "setValue": "p_" + "secret123", "setType": '{"dataType":"password"}', "setOverriddenByEnv": 0,
            },
            {
                "setKey": "ENV_ONLY_KEY", "setName": "Env Key", "setGroup": "General",
                "setDescription": "Env", "setValue": "x", "setType": '{"dataType":"string"}', "setOverriddenByEnv": 1,
            },
            {
                "setKey": "RO_NESTED", "setName": "Readonly", "setGroup": "General",
                "setDescription": "RO", "setValue": "x",
                "setType": '{"dataType":"string","elements":[{"elementOptions":[{"readonly":"true"}]}]}',
                "setOverriddenByEnv": 0,
            },
        ]
    }
    (tmp_dir / "api" / "table_settings.json").write_text(json.dumps(settings_data), encoding="utf-8")
    (tmp_dir / "api" / "app_state.json").write_text(json.dumps({"currentState": "Running"}), encoding="utf-8")
    (log_dir / "app.log").write_text("line1\nAPI_TOKEN=t_" + "leak999\nline3\n", encoding="utf-8")

    monkeypatch.setenv("NETALERTX_DATA", str(data_dir))
    monkeypatch.setenv("NETALERTX_CONFIG", str(data_dir / "config"))
    monkeypatch.setenv("NETALERTX_CONFIG_FILE", str(conf_path))
    monkeypatch.setenv("NETALERTX_TMP", str(tmp_dir))
    monkeypatch.setenv("NETALERTX_API", str(tmp_dir / "api"))
    monkeypatch.setenv("NETALERTX_LOG", str(log_dir))
    return {"data": data_dir, "tmp": tmp_dir, "log": log_dir, "conf": conf_path}


def _make_repo():
    switch = {
        "devMac": "aa:bb:cc:dd:ee:01",
        "devName": "CoreSwitch",
        "devLastIP": "192.168.1.2",
        "devStatus": "On-line",
        "devPresentLastScan": 1,
        "devVendor": "Cisco",
        "devType": "Switch",
        "devGroup": "Infra",
        "devLocation": "Rack1",
        "devOwner": "Admin",
        "devFQDN": "sw.local",
        "devParentMAC": "internet",
        "devParentPort": "1",
        "devGUID": "guid-1",
        "devIcon": "data:image/svg+xml;base64," + ("A" * 4096),
        "devCustomProps": "{}",
        "devNameSource": "LOCKED",
        "devVendorSource": "USER",
        "devComments": "Main switch",
    }
    children = [
        {
            "devMac": f"aa:bb:cc:dd:ee:{i:02x}",
            "devName": f"Child-{i}",
            "devLastIP": f"192.168.1.{10 + i}",
            "devStatus": "On-line",
            "devPresentLastScan": 1,
            "devVendor": "Dell",
            "devGroup": "Servers",
            "devLocation": "Rack1",
            "devType": "Server",
            "devParentMAC": "aa:bb:cc:dd:ee:01",
        }
        for i in range(2, 12)
    ]
    all_devs = [switch, *children]
    repo = MagicMock()
    repo.getAll.return_value = all_devs
    repo.getNamedTotals.return_value = {"all": len(all_devs), "online": len(all_devs), "down": 0}
    repo.getDown.return_value = []
    repo.getByStatus.side_effect = (
        lambda s: all_devs
        if s is None
        else ([d for d in all_devs if not d.get("devIsArchived")] if s == "all" else (all_devs if s == "connected" else []))
    )
    repo.getDeviceData.side_effect = lambda m: next((d.copy() for d in all_devs if d["devMac"] == m), None)
    repo.getByMac.return_value = None
    repo.getAllByMacs.side_effect = lambda macs: {d["devMac"].lower(): d for d in all_devs if d["devMac"].lower() in {m.lower() for m in macs}}
    repo.getOpenPorts.return_value = [{"port": 22, "service": "ssh"}]
    return repo


def test_list_tools_and_wire_budget(nax_env, monkeypatch: pytest.MonkeyPatch):
    tools = MCP_ADAPTER.list_tools("http://192.168.1.10:20212")
    assert len(tools) == 7
    assert "Docs: netalertx://llms.txt" in tools[0]["description"]
    wire = json.dumps({"tools": tools}, separators=(",", ":"))
    assert len(wire) < 6000

    monkeypatch.setenv("MCP_DISABLED_TOOLS", "purge_records")
    tools_env = MCP_ADAPTER.list_tools()
    assert len(tools_env) == 6
    assert all(t["name"] != "purge_records" for t in tools_env)
    res = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_unknown_devices"})
    assert res["isError"] is True
    assert "tool_disabled" in res["content"][0]["text"]

    monkeypatch.delenv("MCP_DISABLED_TOOLS", raising=False)
    monkeypatch.setattr(mcp_adapter, "get_setting_value", lambda k: "manage_settings,network_probe" if k == "MCP_DISABLED_TOOLS" else "")
    tools_cfg = MCP_ADAPTER.list_tools()
    assert len(tools_cfg) == 5
    assert all(t["name"] not in {"manage_settings", "network_probe"} for t in tools_cfg)
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "get"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "scan_status"})["isError"] is True

    monkeypatch.setattr(mcp_adapter, "get_setting_value", lambda _k: "")
    monkeypatch.setenv("MCP_DISABLED_TOOLS", "delete_devices")
    res_op = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01"})
    assert res_op["isError"] is True
    assert "tool_disabled" in res_op["content"][0]["text"]


def test_live_setting_bypasses_secondary_cache(nax_env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.delenv("MCP_DISABLED_TOOLS", raising=False)
    monkeypatch.setattr(mcp_adapter, "get_setting_value", helper.get_setting_value)
    st_json = '{"dataType":"string","elements":[{"elementType":"input","elementOptions":[],"transformers":[]}]}'
    monkeypatch.setattr(conf, "mySettings", [("MCP_DISABLED_TOOLS", "", "", st_json, "", "manage_settings")], raising=False)
    monkeypatch.setattr(helper, "SETTINGS_SECONDARYCACHE", {"MCP_DISABLED_TOOLS": "manage_settings"}, raising=False)
    assert "manage_settings" in mcp_adapter._configured_disabled_tools()

    conf.mySettings = [("MCP_DISABLED_TOOLS", "", "", st_json, "", "network_probe")]
    disabled = mcp_adapter._configured_disabled_tools()
    assert "network_probe" in disabled
    assert "manage_settings" not in disabled


def test_is_readonly_setting_edge_cases():
    assert mcp_adapter._is_readonly_setting({"setType": '{"readonly": "true"}'}) is True
    assert mcp_adapter._is_readonly_setting({"setType": '{"readonly": "true", "editable": "true"}'}) is False
    assert mcp_adapter._is_readonly_setting({"setType": 'not-json "readonly": true'}) is True
    assert mcp_adapter._is_readonly_setting({"setType": 'not-json "readonly": true, "editable": true'}) is False


def test_allowlist_and_error_boundary(nax_env, monkeypatch: pytest.MonkeyPatch):
    for bad in ("dbquery_read", "dbquery_write", "get_setting", "login", "check_auth", "graphql_query", "sync_data_pull", "delete_devices", "delete_all_events", "import_devices"):
        with pytest.raises(ToolNotFoundError):
            MCP_ADAPTER.call_tool(bad, {})

    res = MCP_ADAPTER.call_tool("network_overview", ["not-a-dict"])  # type: ignore[arg-type]
    assert res["isError"] is True

    monkeypatch.setattr(mcp_adapter, "DeviceInstance", MagicMock(side_effect=RuntimeError("boom /data/config/app.conf API_TOKEN=t_" + "abc123")))
    err_res = MCP_ADAPTER.call_tool("network_overview", None)
    assert err_res["isError"] is True
    assert "abc123" not in err_res["content"][0]["text"]
    assert "/data/config/app.conf" not in err_res["content"][0]["text"]
    assert "<path>" in err_res["content"][0]["text"]
    assert "<redacted>" in err_res["content"][0]["text"]


def test_network_overview(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    repo.getNamedTotals.return_value = json_obj({"data": [{"all": 11, "online": 11, "down": 0}]}, 1)
    ev = MagicMock()
    ev.getEventsTotals.return_value = [10, 2, 1, 0, 3, 0]
    q = MagicMock()
    q.read_log.return_value = ["2026-01-01 run|NMAP"]
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    monkeypatch.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q)
    monkeypatch.setattr(mcp_adapter, "get_health_status", lambda: ({"status": "ok"}, 200))
    monkeypatch.setattr(mcp_adapter, "get_setting_value", lambda k: ["NMAP"] if k == "LOADED_PLUGINS" else "")

    res = MCP_ADAPTER.call_tool("network_overview", {})
    assert res["isError"] is False
    txt = res["content"][0]["text"]
    assert "online: 11" in txt
    assert "sessions: 2" in txt
    assert "Infra" in txt
    assert "NMAP" in txt


def test_devices_inspect_and_filter(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    ev = MagicMock()
    ev.getEvents.return_value = [
        {"eveMac": "aa:bb:cc:dd:ee:01", "eveIp": "192.168.1.2", "eveDateTime": f"2026-12-27 0{i}:00:00",
         "eveEventType": "Connected", "eveAdditionalInfo": "Port up", "evePendingAlertEmail": 0, "evePairEveRowid": i}
        for i in range(5)
    ]
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)

    # Single-target standard inspect with 10 children + 4KB base64 SVG icon + 5 full 7-col events must stay < 1500 B
    res = MCP_ADAPTER.call_tool("devices", {"target": "aa:bb:cc:dd:ee:01"})
    assert res["isError"] is False
    txt = res["content"][0]["text"]
    assert len(txt.encode("utf-8")) < 1500
    assert "devIcon" not in txt
    assert "children_total: 10" in txt
    assert MCP_ADAPTER.call_tool("devices", {"target": "   "})["isError"] is True

    # Full LOD includes locked_fields
    full_res = MCP_ADAPTER.call_tool("devices", {"target": "CoreSwitch", "lod": "full"})
    assert "locked_fields" in full_res["content"][0]["text"]

    # Help, fail-closed group/location/parent, invalid lod/status
    assert "statuses:" in MCP_ADAPTER.call_tool("devices", {"query": "help"})["content"][0]["text"]
    assert MCP_ADAPTER.call_tool("devices", {"lod": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("devices", {"status": "bogus"})["isError"] is True
    assert "valid_choices:" in MCP_ADAPTER.call_tool("devices", {"group": "NonExistent"})["content"][0]["text"]
    assert "valid_choices:" in MCP_ADAPTER.call_tool("devices", {"parent": "NoSuchParent"})["content"][0]["text"]
    list_res = MCP_ADAPTER.call_tool("devices", {"status": "connected", "group": "Servers", "query": "Child-2", "limit": 5, "offset": 0})
    assert "count: 1" in list_res["content"][0]["text"]


def test_manage_device(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "wakeonlan", lambda mac: {"ok": True, "mac": mac})

    assert MCP_ADAPTER.call_tool("manage_device", {"target": "CoreSwitch", "devIcon": "x"})["isError"] is True
    # Locked field skipped, unlocked field updated + wake=True, ack < 120 B
    res = MCP_ADAPTER.call_tool("manage_device", {
        "target": "aa:bb:cc:dd:ee:01",
        "alias": "NewName",
        "vendor": "Cisco Systems",
        "favorite": True,
        "parent": "internet",
        "wake": True,
        "lock_fields": ["devVendor"],
    })
    assert res["isError"] is False
    txt = res["content"][0]["text"]
    assert len(txt.encode("utf-8")) < 120
    assert "devName" in txt  # in skipped_locked
    repo.updateDeviceColumn.assert_not_called()
    merged_mac, merged_payload = repo.setDeviceData.call_args.args
    assert merged_mac == "aa:bb:cc:dd:ee:01"
    assert merged_payload["createNew"] is False
    assert merged_payload["devName"] == "CoreSwitch"  # locked, untouched
    assert merged_payload["devOwner"] == "Admin"  # omitted column preserved
    assert merged_payload["devVendor"] == "Cisco Systems"

    # Unchanged value preserves existing plugin *Source and is not listed in updated
    repo.setDeviceData.reset_mock()
    repo.getDeviceData.side_effect = lambda m: {
        **next(d for d in repo.getAll.return_value if d["devMac"] == m),
        "devLocationSource": "ARPSCAN",
    } if m == "aa:bb:cc:dd:ee:01" else None
    res_same = MCP_ADAPTER.call_tool("manage_device", {"target": "aa:bb:cc:dd:ee:01", "location": "Rack1"})
    assert res_same["isError"] is False
    assert "devLocation" not in res_same["content"][0]["text"]
    repo.setDeviceData.assert_not_called()

    # 10+ fields + wake=True ack < 120 B
    res10 = MCP_ADAPTER.call_tool("manage_device", {
        "target": "aa:bb:cc:dd:ee:01", "vendor": "Cisco", "owner": "Ops", "device_type": "Switch",
        "group": "Infra", "location": "Rack1", "vlan": "10", "parent": "internet",
        "parent_port": "1", "favorite": True, "alert_down": True, "wake": True,
    })
    assert res10["isError"] is False
    assert len(res10["content"][0]["text"].encode("utf-8")) < 120
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "aa:bb:cc:dd:ee:01", "parent": "aa:bb:cc:dd:ee:01"})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "aa:bb:cc:dd:ee:01", "lock_fields": ["bogus"]})["isError"] is True

    # Unlock + update in same call
    res2 = MCP_ADAPTER.call_tool("manage_device", {"target": "aa:bb:cc:dd:ee:01", "unlock_fields": ["devName"], "alias": "UnlockedName"})
    assert res2["isError"] is False
    repo.unlockDeviceField.assert_called_with("aa:bb:cc:dd:ee:01", "devName")

    # create_new by MAC issues a single setDeviceData call
    repo.setDeviceData.reset_mock()
    res3 = MCP_ADAPTER.call_tool("manage_device", {"target": "11:22:33:44:55:66", "create_new": True, "alias": "NewBox"})
    assert res3["isError"] is False
    repo.setDeviceData.assert_called_once()
    c_mac, c_payload = repo.setDeviceData.call_args.args
    assert c_mac == "11:22:33:44:55:66"
    assert c_payload["createNew"] is True
    assert c_payload["devName"] == "NewBox"


def test_network_probe(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    q = MagicMock()
    p = MagicMock()
    p.getStats.return_value = {"NMAP": 1}
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q)
    monkeypatch.setattr(mcp_adapter, "PluginObjectInstance", lambda: p)
    monkeypatch.setattr(mcp_adapter, "nmap_scan", lambda ip, mode: {"ip": ip, "mode": mode})
    monkeypatch.setattr(mcp_adapter, "traceroute", lambda ip: {"ip": ip})
    monkeypatch.setattr(mcp_adapter, "nslookup", lambda ip: {"ip": ip})
    monkeypatch.setattr(mcp_adapter, "internet_info", lambda: {"ip": "1.2.3.4"})
    monkeypatch.setattr(mcp_adapter, "network_interfaces", lambda: {"eth0": {}})
    monkeypatch.setattr(mcp_adapter, "get_setting_value", lambda k: ["NMAP"] if k == "LOADED_PLUGINS" else "")
    upd = MagicMock()
    monkeypatch.setattr(mcp_adapter, "updateState", upd)

    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "0.0.0.0"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "192.168.1.2", "mode": "fast"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "CoreSwitch"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nslookup", "target": "192.168.1.2"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "internet_info"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "interfaces"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "trigger_plugin", "plugin": "BAD"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "trigger_plugin", "plugin": "NMAP"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "scan_status"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "pause_scans", "pause_minutes": 10})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "resume_scans"})["isError"] is False


def test_investigate_events_and_log_jail(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    ev = MagicMock()
    ev_row = {"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Down", "eveAdditionalInfo": "API_TOKEN=t_ev_secret"}
    ev.getEvents.return_value = [ev_row]
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    monkeypatch.setattr(mcp_adapter, "get_sessions", lambda mac=None, start_date=None: {"success": True, "sessions": [{"sesMac": mac}, {"sesMac": "b"}, {"sesMac": "c"}]})
    monkeypatch.setattr(mcp_adapter, "get_unread_notifications", lambda: [])
    monkeypatch.setattr(mcp_adapter, "read_notifications_file", lambda: [])
    monkeypatch.setattr(mcp_adapter, "mark_all_notifications_read", lambda: {"ok": True})

    ev_res = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "target": "CoreSwitch"})
    assert ev_res["isError"] is False
    ev_txt = ev_res["content"][0]["text"]
    assert "t_ev_secret" not in ev_txt and "<redacted>" in ev_txt
    assert ev_row["eveAdditionalInfo"] == "API_TOKEN=t_ev_secret"
    dev_ev_res = MCP_ADAPTER.call_tool("devices", {"target": "aa:bb:cc:dd:ee:01"})
    assert dev_ev_res["isError"] is False
    dev_ev_txt = dev_ev_res["content"][0]["text"]
    assert "t_ev_secret" not in dev_ev_txt and "<redacted>" in dev_ev_txt

    # Review #12 Thread 33: redact before tag stripping and truncation in devices recent_events
    edge_events = [
        {"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Info", "eveAdditionalInfo": f'token="{"s" * 90}"'},
        {"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Info", "eveAdditionalInfo": f'{"a" * 65} token="{"z" * 50}"'},
        {"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Info", "eveAdditionalInfo": "x<br>token=abc123"},
        {"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Info", "eveAdditionalInfo": "token&#61;ent_secret_99"},
        {"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Info", "eveAdditionalInfo": "<b>tok</b>en=split_secret_99"},
    ]
    ev.getEvents.return_value = edge_events
    edge_dev_res = MCP_ADAPTER.call_tool("devices", {"target": "aa:bb:cc:dd:ee:01"})
    assert edge_dev_res["isError"] is False
    edge_txt = edge_dev_res["content"][0]["text"]
    for leaked in ("s" * 10, "z" * 5, "abc123", "ent_secret_99", "split_secret_99"):
        assert leaked not in edge_txt
    assert "<redacted>" in edge_txt
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "down_alerts"})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "sessions", "limit": 2})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "notifications"})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "mark_read"})["isError"] is False

    # Log jail: valid vs traversal
    log_res = MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "app.log", "limit": 5})
    assert log_res["isError"] is False
    assert "leak999" not in log_res["content"][0]["text"] and "<redacted>" in log_res["content"][0]["text"]
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "app.log", "limit": 200})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "../../etc/passwd"})["isError"] is True


def test_manage_settings_and_ast_safety(nax_env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(mcp_adapter, "write_notification", lambda *a, **kw: None)

    assert "groups:" in MCP_ADAPTER.call_tool("manage_settings", {"action": "search"})["content"][0]["text"]
    s_res = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "API_TOKEN"})
    assert "secret123" not in s_res["content"][0]["text"]
    assert "<redacted>" in s_res["content"][0]["text"]

    g_res = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["UI_LANG", "SMTP_PASS"]})
    assert "en_us" in g_res["content"][0]["text"]
    assert "secret123" not in g_res["content"][0]["text"]

    # Reject immutable, nested readonly, env-overridden, empty numeric, bad bool
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"API_TOKEN": "x"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"RO_NESTED": "y"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"ENV_ONLY_KEY": "x"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"SCAN_CYCLE": ""}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"SCAN_CYCLE": True}})["isError"] is True

    # Valid set + round-trip via real read_config_file (single-quote + multi-line list + trailing comment)
    ok_res = MCP_ADAPTER.call_tool("manage_settings", {
        "action": "set",
        "updates": {"UI_LANG": "en'us", "SCAN_CYCLE": 10, "ALERT_ENABLED": False, "NEWDEV_ignored_IPs": ["10.0.0.0/24"]},
    })
    assert ok_res["isError"] is False
    parsed = read_config_file(nax_env["conf"])
    assert parsed["UI_LANG"] == "en{s-quote}us"
    assert parsed["SCAN_CYCLE"] == 10
    assert parsed["ALERT_ENABLED"] is False
    assert parsed["NEWDEV_ignored_IPs"] == ["10.0.0.0/24"]


def test_purge_records_two_stage(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    repo.deleteDeviceByMAC.return_value = {"deleted": 1}
    repo.deleteUnknownDevices.return_value = {"deleted": 2}
    ev = MagicMock()
    ev.deleteEventsOlderThan.return_value = {"deleted": 5}
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    monkeypatch.setattr(mcp_adapter, "clean_log", lambda lf: {"cleaned": lf})

    req = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01"}, session_key="s1")
    assert req["isError"] is False
    lines = dict(ln.split(": ", 1) for ln in req["content"][0]["text"].splitlines() if ": " in ln)
    rid = lines["request_id"].strip('"')
    phrase = lines["confirm_phrase"].strip('"')

    # Cross-session rejected
    assert MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01",
        "request_id": rid, "confirm_phrase": phrase,
    }, session_key="s2")["isError"] is True

    # Valid confirm
    assert MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01",
        "request_id": rid, "confirm_phrase": phrase,
    }, session_key="s1")["isError"] is False

    # Replay rejected
    assert MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01",
        "request_id": rid, "confirm_phrase": phrase,
    }, session_key="s1")["isError"] is True

    # Clean up PURGE_STORE
    PURGE_STORE._entries.clear()


def test_edge_cases_and_validation_branches(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    ev = MagicMock()
    ev.deleteEventsOlderThan.return_value = {"deleted": 5}
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    monkeypatch.setattr(mcp_adapter, "clean_log", lambda lf: {"cleaned": lf})
    monkeypatch.setattr(mcp_adapter, "write_notification", MagicMock(side_effect=RuntimeError("no notif")))
    app = mcp_adapter.Flask(__name__)
    with app.app_context():
        assert mcp_adapter._call_endpoint(lambda: ({"ok": True}, 200)) == ({"ok": True}, 200)
    monkeypatch.setattr(mcp_adapter, "is_tool_disabled", lambda n: n == "run_nmap_scan")
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "192.168.1.2"})["isError"] is True
    monkeypatch.setattr(mcp_adapter, "is_tool_disabled", lambda _n: False)

    # _format_setting_literal & _verify_conf_ast
    assert mcp_adapter._format_setting_literal("F", 1.5, {"setValue": 1.0})[0] == "1.5"
    assert mcp_adapter._format_setting_literal("F", "bad", {"setValue": 1.0})[1] is not None
    assert mcp_adapter._format_setting_literal("B", 1, {"setValue": True})[0] == "True"
    assert mcp_adapter._format_setting_literal("B", "bad", {"setValue": True})[1] is not None
    assert mcp_adapter._format_setting_literal("A", "bad", {"setValue": ["x"]})[1] is not None
    assert mcp_adapter._format_setting_literal("S", "a\x00b", {"setValue": "x"})[1] is not None
    assert mcp_adapter._verify_conf_ast("x = (") is False
    assert mcp_adapter._verify_conf_ast("import os") is False
    assert mcp_adapter._verify_conf_ast("x = os.getpid()") is False

    # manage_settings edge cases
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": []})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["NO_SUCH"]})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"NO_SUCH": 1}})["isError"] is True
    # Append new key when not in app.conf
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"SCAN_CYCLE": 7}})["isError"] is False

    # devices edge cases
    assert MCP_ADAPTER.call_tool("devices", {"limit": True})["isError"] is True
    assert MCP_ADAPTER.call_tool("devices", {"offset": True})["isError"] is True
    assert MCP_ADAPTER.call_tool("devices", {"target": "NoSuchDevice"})["isError"] is True
    assert "count: 10" in MCP_ADAPTER.call_tool("devices", {"parent": "CoreSwitch"})["content"][0]["text"]

    # manage_device edge cases
    assert MCP_ADAPTER.call_tool("manage_device", {"target": ""})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "NoSuchDevice"})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "CoreSwitch", "parent": "NoSuch"})["isError"] is True
    monkeypatch.setattr(mcp_adapter, "is_tool_disabled", lambda n: n == "wake_on_lan")
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "CoreSwitch", "wake": True})["isError"] is True
    monkeypatch.setattr(mcp_adapter, "is_tool_disabled", lambda _n: False)

    # network_probe edge cases
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": ""})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "NoSuch"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "192.168.1.2", "mode": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "pause_scans", "pause_minutes": True})["isError"] is True

    # investigate_events edge cases
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"hours": True})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"limit": True})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"target": "NoSuch"})["isError"] is True
    monkeypatch.setattr(mcp_adapter, "mark_notification_as_read", lambda g: {"guid": g})
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "mark_read", "mark_read_guid": "g1"})["isError"] is False

    # purge_records edge cases
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "bogus", "operation": "delete_device"})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_device", "target": ""})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_device", "target": "NoSuch"})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_old_events", "older_than_days": 0})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "clean_log", "target": "../bad.log"})["isError"] is True

    # Additional purge operations for coverage
    for op, extra in [
        ("delete_unknown_devices", {}),
        ("delete_empty_macs", {}),
        ("delete_device_events", {"target": "aa:bb:cc:dd:ee:01"}),
        ("delete_old_events", {"older_than_days": 7}),
        ("reset_device_props", {"target": "aa:bb:cc:dd:ee:01"}),
        ("clean_log", {"target": "app.log"}),
    ]:
        r = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": op, **extra}, session_key="s1")
        assert r["isError"] is False
        kv = dict(ln.split(": ", 1) for ln in r["content"][0]["text"].splitlines() if ": " in ln)
        c = MCP_ADAPTER.call_tool("purge_records", {
            "stage": "confirm", "operation": op, "request_id": kv["request_id"].strip('"'), "confirm_phrase": kv["confirm_phrase"].strip('"'), **extra,
        }, session_key="s1")
        assert c["isError"] is False
    PURGE_STORE._entries.clear()


def test_r2_regression_fixes(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "write_notification", lambda *a, **kw: None)

    # 1. Mixed/uppercase eveMac & devParentMAC hydration against lowercase-keyed getAllByMacs()
    parent_upper = "aa:bb:cc:dd:ee:01".upper()
    ev = MagicMock()
    ev.getEvents.return_value = [{"eveMac": parent_upper, "eveDateTime": "2099-01-01 00:00:00", "eveEventType": "Connected"}]
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    ev_res = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events"})
    assert ev_res["isError"] is False
    assert "CoreSwitch" in ev_res["content"][0]["text"]

    child_upper = {
        "devMac": "aa:bb:cc:dd:ee:99",
        "devName": "UpperParentChild",
        "devLastIP": "192.168.1.99",
        "devParentMAC": parent_upper,
        "devStatus": "online",
    }
    repo.getAll.return_value = [*repo.getAll.return_value, child_upper]
    dev_res = MCP_ADAPTER.call_tool("devices", {"target": "UpperParentChild"})
    assert dev_res["isError"] is False
    assert f"CoreSwitch ({parent_upper})" in dev_res["content"][0]["text"]

    # 2. purge_records clean_log allowlist at stage=request & failure surfacing at stage=confirm
    req_bad_log = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "clean_log", "target": "stderr.log"}, session_key="s2")
    assert req_bad_log["isError"] is True
    assert "invalid_log" in req_bad_log["content"][0]["text"]

    req_ok_log = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "clean_log", "target": "app.log"}, session_key="s2")
    assert req_ok_log["isError"] is False
    kv_log = dict(line.split(": ", 1) for line in req_ok_log["content"][0]["text"].splitlines() if ": " in line)
    monkeypatch.setattr(mcp_adapter, "clean_log", lambda _f: ({"success": False, "error": "cannot clean"}, 500))
    conf_bad_log = MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm",
        "operation": "clean_log",
        "target": "app.log",
        "request_id": kv_log["request_id"].strip('"'),
        "confirm_phrase": kv_log["confirm_phrase"].strip('"'),
    }, session_key="s2")
    assert conf_bad_log["isError"] is True

    req_del = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_unknown_devices"}, session_key="s2")
    kv_del = dict(line.split(": ", 1) for line in req_del["content"][0]["text"].splitlines() if ": " in line)
    repo.deleteUnknownDevices.return_value = {"success": False, "error": "db busy"}
    conf_bad_del = MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm",
        "operation": "delete_unknown_devices",
        "request_id": kv_del["request_id"].strip('"'),
        "confirm_phrase": kv_del["confirm_phrase"].strip('"'),
    }, session_key="s2")
    assert conf_bad_del["isError"] is True
    PURGE_STORE._entries.clear()

    # 3. network_probe surfacing isError=True on HTTP >= 400
    monkeypatch.setattr(mcp_adapter, "nmap_scan", lambda _ip, _mode: ({"success": False, "error": "timeout"}, 504))
    probe_res = MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "192.168.1.2", "mode": "fast"})
    assert probe_res["isError"] is True
    assert "timeout" in probe_res["content"][0]["text"]

    # 4. manage_device surfacing isError=True on DB write failure
    repo.setDeviceData.return_value = {"success": False, "error": "DB locked"}
    md_err = MCP_ADAPTER.call_tool("manage_device", {"target": "CoreSwitch", "comments": "hello"})
    assert md_err["isError"] is True
    assert "DB locked" in md_err["content"][0]["text"]
    repo.updateDeviceColumn.return_value = {"success": True}

    repo.lockDeviceField.return_value = {"success": False, "error": "DB locked"}
    md_lock_err = MCP_ADAPTER.call_tool("manage_device", {"target": "CoreSwitch", "lock_fields": ["devName"]})
    assert md_lock_err["isError"] is True
    repo.lockDeviceField.return_value = {"success": True}

    # 5. manage_settings(action="set") returning corrupt_config without mutating app.conf
    conf_path = nax_env["conf"]
    corrupt_text = "BROKEN === ???\n"
    conf_path.write_text(corrupt_text, encoding="utf-8")
    ms_err = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"SCAN_CYCLE": 7}})
    assert ms_err["isError"] is True
    assert "corrupt_config" in ms_err["content"][0]["text"]
    assert conf_path.read_text(encoding="utf-8") == corrupt_text


def test_nax4_settings_ast_readonly_options_and_secrets(nax_env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(mcp_adapter, "write_notification", lambda *a, **kw: None)
    tset_path = nax_env["tmp"] / "api" / "table_settings.json"
    tset = _json.loads(tset_path.read_text(encoding="utf-8"))
    tset["data"].extend([
        {
            "setKey": "UI_ENABLE_NEWUI", "setName": "New UI", "setGroup": "UI",
            "setType": "{'dataType': 'boolean', 'elements': [{'elementType': 'select', 'elementOptions': [{'readonly': 'false'}]}]}",
            "setValue": True, "setOverriddenByEnv": 0,
        },
        {
            "setKey": "WORKFLOWS_AppEvents_hist", "setName": "Hist", "setGroup": "WF",
            "setType": "{'dataType': 'integer'}", "setOptions": "['10', '20']",
            "setValue": 10, "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_THEME_CHOICE", "setName": "Theme", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setOptions": ["dark", "light"],
            "setValue": "dark", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_EDITABLE_SELECT", "setName": "EditSel", "setGroup": "UI",
            "setType": {"dataType": "string", "elements": [{"elementOptions": [{"editable": "true"}]}]},
            "setOptions": ["a", "b"], "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_NOTES_AREA", "setName": "Notes", "setGroup": "UI",
            "setType": {"dataType": "string", "elements": [{"elementType": "textarea"}]},
            "setValue": "", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "RO_SINGLE_QUOTE", "setName": "RO", "setGroup": "UI",
            "setType": "{'readonly': 'true', 'bad': ", "setValue": "x", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "TELEGRAM_URL", "setName": "TG", "setGroup": "Notify",
            "setType": {"dataType": "string"}, "setValue": "https://tg.example/tok_demo_123", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "PLUGIN_SHA_FIELD", "setName": "Sha", "setGroup": "Plug",
            "setType": {"dataType": "string", "elements": [{"transformers": ["sha256"]}]},
            "setValue": "abc", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "PLUGIN_POPUP_SECRET", "setName": "Popup", "setGroup": "Plug",
            "setType": {"dataType": "string", "elements": [{"popupForm": [{"function": "API_KEY"}]}]},
            "setValue": "pw_demo_123", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_LIST_OPT", "setName": "ListOpt", "setGroup": "UI",
            "setType": {"dataType": "array"}, "setOptions": ["x", "y"],
            "setValue": ["x"], "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_SAFE_BANNER", "setName": "Banner", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "Bearer tok_demo_123", "setOverriddenByEnv": 0,
        },
    ])
    tset_path.write_text(_json.dumps(tset), encoding="utf-8")

    # Secret redaction in search & get (non-vacuous assertions)
    s_tg = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "TELEGRAM_URL"})
    assert s_tg["isError"] is False
    assert "count: 1" in s_tg["content"][0]["text"]
    assert "tok_demo_123" not in s_tg["content"][0]["text"]
    assert "<redacted>" in s_tg["content"][0]["text"]
    g_sec = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["PLUGIN_SHA_FIELD", "PLUGIN_POPUP_SECRET", "UI_SAFE_BANNER"]})
    assert g_sec["isError"] is False
    txt = g_sec["content"][0]["text"]
    assert "pw_demo_123" not in txt
    assert "tok_demo_123" not in txt
    assert txt.count("<redacted>") >= 3

    # Immutability & key format guards
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"BAD-KEY!": "x"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"SCAN_SUBNETS": ["10.0.0.0/24"]}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"MCP_FOO": "x"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"CUSTOM_CMD": "id"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"RO_SINGLE_QUOTE": "y"}})["isError"] is True

    # Control chars & {s-quote} rejected, textarea allows \n
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_LANG": "a\nb"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_LANG": "a{s-quote}b"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NOTES_AREA": "line1\nline2"}})["isError"] is False

    # Option enforcement & editable bypass
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_THEME_CHOICE": "neon"}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_THEME_CHOICE": "light"}})["isError"] is False
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_LIST_OPT": ["z"]}})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_LIST_OPT": ["x", "y"]}})["isError"] is False
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_EDITABLE_SELECT": "custom"}})["isError"] is False
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_ENABLE_NEWUI": False}})["isError"] is False
    # Single-quoted integer setOptions ['10', '20'] must allow int 10 and reject int 99
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"WORKFLOWS_AppEvents_hist": 10}})["isError"] is False
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"WORKFLOWS_AppEvents_hist": 99}})["isError"] is True
    # JSON-string setOptions parsing & unhashable literal TypeError handling
    assert mcp_adapter._parse_set_options({"setOptions": '["a", "b"]'}) == ["a", "b"]
    assert mcp_adapter._parse_set_options({"setOptions": "[{[]: 1}]"}) == []
    assert mcp_adapter._parse_set_type({"setType": "{[]: 1}"}) == {}
    # dataType=password/secret fallback, element-level dataType, recursive nested popupForm, depth>4 fail-closed, & child sha256
    assert mcp_adapter._is_secret_setting("CUSTOM_LOGIN_CRED", {"setType": {"dataType": "password"}}) is True
    assert mcp_adapter._is_secret_setting("CUSTOM_SECRET_RAW", {"setType": "secret"}) is True
    assert mcp_adapter._is_secret_setting("ELEM_SECRET", {"setType": {"elements": [{"dataType": "secret"}]}}) is True
    assert mcp_adapter._is_secret_setting(
        "DEEP_POPUP",
        {"setType": {"elements": [{"popupForm": [{"popupForm": [{"function": "NESTED_API_KEY"}]}]}]}},
    ) is True
    assert mcp_adapter._is_secret_setting(
        "DICT_POPUP_ELEMS",
        {"setType": {"elements": [{"popupForm": {"elements": [{"dataType": "password"}]}}]}},
    ) is True
    # Deeply nested schema hits _has_secret_element depth > 4 fail-closed guard
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_items",
        {
            "setType": {
                "dataType": "array",
                "elements": [
                    {
                        "elementType": "select",
                        "elementOptions": [
                            {
                                "popupForm": [
                                    {
                                        "function": "MYPLUG_cred",
                                        "type": {
                                            "dataType": "string",
                                            "elements": [
                                                {"elementOptions": [{"type": "password"}], "transformers": ["sha256"]}
                                            ],
                                        },
                                    }
                                ]
                            }
                        ],
                    }
                ],
            }
        },
    ) is True
    # Pure dict chain hitting _dict_has_secret depth > 4 fail-closed guard, plus empty/non-list _has_secret_element
    assert mcp_adapter._dict_has_secret({"type": {"type": {"type": {"type": {"type": {"dataType": "string"}}}}}}, 0) is True
    assert mcp_adapter._has_secret_element([], 0) is False
    assert mcp_adapter._has_secret_element("not-a-list", 0) is False
    # Shallow leaf check (depth <= 4) verifies leaf type=password and sha256 without hitting depth > 4
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_shallow_leaf",
        {"setType": {"dataType": "string", "elements": [{"elementOptions": [{"type": "password"}], "transformers": ["sha256"]}]}},
    ) is True
    # Hyphenated, camelCase, digit-suffixed, password/prefix camelCase, lowercase explicit secret keys, elementType/dict/str schemas, oversized/malformed setType, non-list elements
    for sk in (
        "X-API-Key", "X-Auth-Token", "AUTHORIZATION", "apiToken", "clientSecret",
        "privateKey", "passwordHash", "apiToken_id", "clientSecret_backup",
        "privateKey_pem", "passwordHash_old", "authToken_v2", "refreshToken",
        "bearerToken", "sessionToken", "botToken", "userKey", "encryptionKey",
        "API_TOKEN1", "SMTP_PASS2", "API_TOKEN1_BACKUP", "SMTP_PASS2_OLD", "smtpPassword", "dbPassword", "jwtSecret",
        "ApiToken", "SmtpPassword", "ClientSecret", "SMTPPASS", "DBPASSWORD", "xApiKey", "awsSecretKey",
        "oauthToken", "csrfToken", "masterKey", "signingKey", "sshKey",
        "appSecret", "discordToken", "slackToken", "telegramToken", "githubToken",
        "apiTokenId", "clientSecretValue", "privateKeyPem", "passwordHashOld",
        "authTokenV2", "webhookUrl", "webhookUrlBackup",
        "accessKey", "sessionCookie", "hmacKey", "redisPass", "smtpPwd",
        "passphrase", "privkey", "credential", "mysqlpass", "ftppass", "sshpass", "adminpwd", "userpwd", "mailpwd",
        "telegram_url", "apprise_url", "unifiapi_sites",
    ):
        assert mcp_adapter._is_secret_setting(sk, {"setType": {"dataType": "string"}}) is True
    assert mcp_adapter._is_secret_setting("UI_EL_PW", {"setType": {"elements": [{"elementType": "password"}]}}) is True
    assert mcp_adapter._is_secret_setting("UI_EL_TUP_STR", {"setType": {"elements": "({'dataType': 'password'},)"}}) is True
    assert mcp_adapter._is_secret_setting("UI_EL_TUP_SAFE", {"setType": {"elements": "({'dataType': 'string'},)"}}) is False
    assert mcp_adapter._is_secret_setting("UI_PF_TUP_STR", {"setType": {"popupForm": "({'function': 'API_TOKEN'},)"}}) is True
    assert mcp_adapter._dict_has_secret({"transformers": frozenset({"sha256"})}, 0) is True
    assert mcp_adapter._has_secret_element(frozenset({'{"dataType": "password"}'}), 0) is True
    assert mcp_adapter._is_secret_setting("UI_FZ_SEC", {"setType": frozenset({'{"dataType": "password"}'})}) is True
    assert mcp_adapter._is_secret_setting("UI_FZ_SAFE", {"setType": frozenset({'{"dataType": "string"}'})}) is False
    assert mcp_adapter._is_secret_setting("UI_EL_STR", {"setType": {"elements": ['{"dataType": "password"}']}}) is True
    assert mcp_adapter._is_secret_setting("UI_EL_NEST", {"setType": {"elements": [[{"dataType": "password"}]]}}) is True
    assert mcp_adapter._is_secret_setting("UI_EL_BAD", {"setType": {"elements": ["[bad"]}}) is True
    assert mcp_adapter._is_secret_setting("UI_FN_EXP", {"setType": {"elements": [{"function": "TELEGRAM_URL"}]}}) is True
    assert mcp_adapter._is_secret_setting("UI_STR_SHA", {"setType": {"transformers": "sha256"}}) is True
    assert mcp_adapter._is_secret_setting("UI_LIST_SHA", {"setType": {"transformers": ["hash_sha256"]}}) is True
    assert mcp_adapter._is_secret_setting("UI_DICT_SHA", {"setType": {"transformers": {"sha256": True}}}) is True
    assert mcp_adapter._is_secret_setting("UI_DICT_ELEMS", {"setType": {"elements": {"dataType": "password"}}}) is True
    assert mcp_adapter._is_secret_setting("UI_STR_TYPE_BAD", {"setType": {"type": "[bad"}}) is True
    assert mcp_adapter._is_secret_setting("UI_STR_PF_BAD", {"setType": {"popupForm": "[bad"}}) is True
    assert mcp_adapter._is_secret_setting("UI_DBL_ENC", {"setType": {"popupForm": '"hello"'}}) is True
    assert mcp_adapter._is_secret_setting("UI_DBL_SET_TYPE", {"setType": '"[{\\"function\\":\\"API_TOKEN\\"}]"'}) is True
    assert mcp_adapter._is_secret_setting("UI_TUP_SET_TYPE", {"setType": ({"dataType": "password"},)}) is True
    assert mcp_adapter._is_secret_setting("UI_EMPTY_OBJ", {"setType": "{}"}) is False
    assert mcp_adapter._is_secret_setting("UI_LIST_SET_TYPE", {"setType": '[{"function": "API_TOKEN"}]'}) is True
    assert mcp_adapter._is_secret_setting("UI_LIST_SET_RAW", {"setType": [{"function": "UI_SAFE"}]}) is False
    assert mcp_adapter._is_secret_setting("UI_MALFORMED_LIST", {"setType": "[bad"}) is True
    assert mcp_adapter._is_secret_setting("UI_MALFORMED_OBJ", {"setType": "{bad"}) is True
    assert mcp_adapter._is_secret_setting("UI_BIG_TYPE", {"setType": "x" * 32769}) is True
    assert mcp_adapter._should_enforce_options({"setType": {"elements": "not-a-list"}}, ["a", "b"]) is True
    assert mcp_adapter._is_textarea_setting({"elements": "not-a-list"}) is False
    redacted_json = mcp_adapter._redact_setting_value('{"apiToken":"tok_json_11","telegram_url":"https://t.example/x"}')
    assert "tok_json_11" not in redacted_json and "t.example" not in redacted_json and "<redacted>" in redacted_json
    redacted_py = mcp_adapter._redact_setting_value("{'apiToken': 'tok_py_22', 'X-API-Key': 'hdr_py_33'}")
    assert "tok_py_22" not in redacted_py and "hdr_py_33" not in redacted_py and "<redacted>" in redacted_py
    redacted_tup_k = mcp_adapter._redact_setting_value("{('apiToken', 1): 'tok_tk_55', 'c': 1+2j, 'b': b'raw_b'}")
    assert "tok_tk_55" not in redacted_tup_k and "raw_b" not in redacted_tup_k and "(1+2j)" in redacted_tup_k and "<redacted>" in redacted_tup_k
    redacted_tup_b1 = mcp_adapter._redact_setting_value("{('PASS', 1): 'tok_p', ('API_KEY', 1): 'tok_ak', ('PRIVATE_KEY', 1): 'tok_pk', ('PWD', 1): 'tok_pw', ('COMMUNITY', 1): 'tok_cm'}")
    for leaked in ("tok_p", "tok_ak", "tok_pk", "tok_pw", "tok_cm"):
        assert leaked not in redacted_tup_b1
    assert redacted_tup_b1.count("<redacted>") == 5
    assert mcp_adapter._redact_setting_value(bytearray(b"sec_ba")) == "<redacted>"
    assert mcp_adapter._redact_setting_value(memoryview(b"sec_mv")) == "<redacted>"
    redacted_punct = mcp_adapter._redact_setting_value({"db.pass": "p1", "http.api_key": "p2", "ssh.private_key": "p3", "snmp.community": "p4"})
    for leaked in ("p1", "p2", "p3", "p4"):
        assert leaked not in str(redacted_punct)
    redacted_bk = mcp_adapter._redact_setting_value({b"raw_k_secret": "v1", (b"raw_tk_secret", 1): "v2"})
    assert "raw_k_secret" not in str(redacted_bk) and "raw_tk_secret" not in str(redacted_bk) and "v1" not in str(redacted_bk) and "v2" not in str(redacted_bk)
    assert mcp_adapter._redact_setting_value(frozenset({"API_TOKEN=tok_fz_1"})) == ["API_TOKEN=<redacted>"]
    redacted_dbl = mcp_adapter._redact_setting_value('"{\\"apiToken\\":\\"tok_dbl_66\\"}"')
    assert "tok_dbl_66" not in redacted_dbl and "<redacted>" in redacted_dbl
    redacted_tup_lit = mcp_adapter._redact_setting_value("('ok', {'apiToken': 'tok_tl_77'})")
    assert "tok_tl_77" not in redacted_tup_lit and "<redacted>" in redacted_tup_lit
    assert mcp_adapter._redact_setting_value(('a', {'apiToken': 'tok_ts_88'})) == ['a', {'apiToken': '<redacted>'}]
    assert mcp_adapter._redact_setting_value({'API_TOKEN=tok_set_99'}) == ['API_TOKEN=<redacted>']
    assert mcp_adapter._redact_setting_value('{"a":' * 8 + '1' + '}' * 8) == '{"a":{"a":{"a":{"a":{"a":{"a":"<redacted>"}}}}}}'
    assert mcp_adapter._redact_setting_value('[bad') == "<redacted>"
    assert mcp_adapter._redact_setting_value('{"apiToken": "tok_bad_44", bad') == "<redacted>"
    assert mcp_adapter._redact_setting_value('{"a": "' + ("x" * 32769) + '"}') == "<redacted>"
    redacted_dict = mcp_adapter._redact_setting_value({
        "TELEGRAM_URL": "https://tg.example/raw",
        "telegram_url": "https://tg.example/lower",
        "https://u:key_pw_99@h/": "ok",
        "apiToken": "tok_camel_88",
        "apiToken_id": "tok_suffix_66",
        "X-API-Key": "hdr_key_77",
    })
    assert redacted_dict["TELEGRAM_URL"] == "<redacted>"
    assert redacted_dict["telegram_url"] == "<redacted>"
    assert redacted_dict["apiToken"] == "<redacted>"
    assert redacted_dict["apiToken_id"] == "<redacted>"
    assert redacted_dict["X-API-Key"] == "<redacted>"
    assert "key_pw_99" not in " ".join(redacted_dict.keys())
    assert "tok_camel_88" not in str(redacted_dict)
    assert "tok_suffix_66" not in str(redacted_dict)
    assert "hdr_key_77" not in str(redacted_dict)
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_dict_opf",
        {"setType": {"elements": [{"elementOptions": [{"popupForm": {"dataType": "string", "elements": [{"dataType": "password"}]}}]}]}},
    ) is True
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_nested_type_pw",
        {"setType": {"elements": [{"type": {"dataType": "password"}}]}},
    ) is True
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_top_sha_with_elems",
        {"setType": {"dataType": "string", "transformers": ["sha256"], "elements": [{"elementType": "input"}]}},
    ) is True
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_opt_dt_pw",
        {"setType": {"elements": [{"elementOptions": [{"dataType": "password"}]}]}},
    ) is True
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_str_type_pw",
        {"setType": {"elements": [{"function": "MYPLUG_cred", "type": "password"}]}},
    ) is True
    assert mcp_adapter._is_secret_setting(
        "MYPLUG_dict_pf_dt",
        {"setType": {"elements": [{"popupForm": {"dataType": "secret", "elements": [{"function": "BENIGN"}]}}]}},
    ) is True
    deep_chain: dict = {"function": "BENIGN_LEAF"}
    for _ in range(6):
        deep_chain = {"popupForm": [deep_chain]}
    assert mcp_adapter._is_secret_setting("OVER_DEPTH_POPUP", {"setType": {"elements": [deep_chain]}}) is True
    assert mcp_adapter._is_secret_setting(
        "POPUP_SHA",
        {"setType": {"elements": [{"popupForm": [{"function": "DISPLAY_NAME", "transformers": ["sha256"]}]}]}},
    ) is True
    # Float setOptions enforcement, OverflowError, and non-finite float inside array
    assert mcp_adapter._format_setting_literal("F", 99.9, {"setType": {"dataType": "float"}, "setOptions": [1.5, 2.5]})[1] is not None
    assert mcp_adapter._format_setting_literal("F", 10**400, {"setType": {"dataType": "float"}})[1] is not None
    assert mcp_adapter._format_setting_literal("A", [float("nan")], {"setType": {"dataType": "array"}})[1] is not None
    # Non-secret search redaction for str (list[str] tested in test_nax4_coverage_over_95)
    s_ban = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "UI_SAFE_BANNER"})
    assert s_ban["isError"] is False
    assert "count: 1" in s_ban["content"][0]["text"]
    assert "tok_demo_123" not in s_ban["content"][0]["text"]
    assert "<redacted>" in s_ban["content"][0]["text"]


def test_nax4_topology_cycles_lock_choices_and_wire_schema(nax_env, monkeypatch: pytest.MonkeyPatch):
    repo = _make_repo()
    devs = repo.getAll()
    # Create a 2-hop cycle candidate: dev[0] -> dev[1], try setting dev[1].parent = dev[0]
    devs[0]["devParentMAC"] = devs[1]["devMac"]
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)

    cyc = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "parent": devs[0]["devMac"]})
    assert cyc["isError"] is True
    assert "cycle" in cyc["content"][0]["text"].lower()

    # Valid non-cyclic 2-hop parent walk (dev[1].parent = dev[2] -> f0 -> internet) with distinct MACs
    devs.append({**devs[0], "devMac": "aa:bb:cc:dd:ee:f0", "devName": "UpstreamSW", "devParentMAC": "internet"})
    devs[2]["devParentMAC"] = "aa:bb:cc:dd:ee:f0"
    ok_p = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "parent": devs[2]["devMac"]})
    assert ok_p["isError"] is False
    # Valid parent walk stopping on unknown parent node (not in parent_map, covers break branch)
    devs[2]["devParentMAC"] = "aa:bb:cc:dd:ee:fe"
    ok_p2 = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "parent": devs[2]["devMac"]})
    assert ok_p2["isError"] is False
    # Non-list lock_fields / unlock_fields rejected cleanly as invalid_lock_field
    assert MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "lock_fields": 123})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "unlock_fields": "alias"})["isError"] is True

    # Unresolved & ambiguous parent (must return invalid_parent + both candidate MACs)
    bad_p = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "parent": "NoSuchParent"})
    assert bad_p["isError"] is True
    devs.append({**devs[0], "devMac": "aa:bb:cc:dd:ee:09", "devName": devs[0]["devName"]})
    amb_p = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "parent": devs[0]["devName"]})
    assert amb_p["isError"] is True
    amb_txt = amb_p["content"][0]["text"]
    assert "invalid_parent" in amb_txt and "candidates" in amb_txt and devs[0]["devMac"] in amb_txt and "aa:bb:cc:dd:ee:09" in amb_txt

    # DevicesView status="all" excludes archived rows & strips title/id/favorite on full LOD
    devs[0].update({"id": 99, "title": "<b>Star</b>", "favorite": 1, "devStatus": "Online"})
    devs.append({**devs[0], "devMac": "aa:bb:cc:dd:ee:88", "devName": "ArchivedNode", "devIsArchived": 1})
    repo.getByStatus.side_effect = lambda s: [d for d in devs if not d.get("devIsArchived")] if s == "all" else devs
    full_res = MCP_ADAPTER.call_tool("devices", {"status": "all", "lod": "full"})
    assert full_res["isError"] is False
    repo.getByStatus.assert_any_call("all")
    full_txt = full_res["content"][0]["text"]
    assert "ArchivedNode" not in full_txt
    assert not _re.search(r"(?:^|[\s,{])(?:title|favorite|id):", full_txt)

    # devMac rejected in lock_fields / unlock_fields with valid_choices
    bad_lock = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "lock_fields": ["devMac"]})
    assert bad_lock["isError"] is True
    assert "valid_choices" in bad_lock["content"][0]["text"]
    bad_unlock = MCP_ADAPTER.call_tool("manage_device", {"target": devs[1]["devMac"], "unlock_fields": ["devMac"]})
    assert bad_unlock["isError"] is True

    # Wire schema size < 6000 bytes
    wire_bytes = len(_json.dumps(MCP_ADAPTER.list_tools(), separators=(",", ":")))
    assert wire_bytes < 6000


def test_nax4_logs_symlinks_probes_and_toctou_purge(nax_env, monkeypatch: pytest.MonkeyPatch):
    log_dir = nax_env["log"]
    (log_dir / "plugins").mkdir(exist_ok=True)
    (log_dir / "plugins" / "ok.log").write_text("\x1b[31mred line API_TOKEN=tok_oklog_1\x1b[0m\n", encoding="utf-8")
    (log_dir / "plugins" / "sym.log").symlink_to(log_dir / "app.log")

    ok_log = MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "plugins/ok.log"})
    ok_txt = ok_log["content"][0]["text"]
    assert ok_log["isError"] is False
    assert "red line" in ok_txt and "tok_oklog_1" not in ok_txt and "<redacted>" in ok_txt
    assert "\x1b[" not in ok_txt and "\\u001b" not in ok_txt and "[31m" not in ok_txt

    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "plugins/sym.log"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "app.encoded.log"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "app.ENCODED.log"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "app.Decoded.log"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "plugins/.log"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "../etc/passwd.log"})["isError"] is True

    # Real FIFO rejected without blocking (O_NONBLOCK + stat.S_ISREG) & verify dir_fd + O_NOFOLLOW flags
    fifo_path = log_dir / "pipe.log"
    _os.mkfifo(str(fifo_path))
    fifo_res = MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "pipe.log"})
    assert fifo_res["isError"] is True and "not a regular file" in fifo_res["content"][0]["text"]
    open_calls: list[tuple[str, int, dict]] = []
    real_open = _os.open

    def _spy_open(p, flags, *args, **kw):
        open_calls.append((str(p), flags, kw))
        return real_open(p, flags, *args, **kw)

    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.os, "open", _spy_open)
        f_obj, f_err = mcp_adapter._open_jailed_log("plugins/ok.log")
        assert f_err is None
        f_obj.close()
    assert len(open_calls) == 3
    assert open_calls[0][1] & _os.O_DIRECTORY and open_calls[0][1] & _os.O_NOFOLLOW and open_calls[0][1] & _os.O_CLOEXEC
    assert open_calls[1][0] == "plugins" and "dir_fd" in open_calls[1][2] and open_calls[1][1] & _os.O_DIRECTORY
    assert open_calls[2][0] == "ok.log" and "dir_fd" in open_calls[2][2] and open_calls[2][1] & _os.O_NONBLOCK and open_calls[2][1] & _os.O_NOFOLLOW

    # External DNS probes & IP guards (including scope_id, fe80::1, FQDN resolution block, & resolved-device metadata IP)
    repo = _make_repo()
    repo.getAll().append({
        "devMac": "aa:bb:cc:dd:ee:77", "devName": "MetaHost", "devLastIP": "169.254.169.254",
        "devPrimaryIPv4": "::ffff:169.254.169.254", "devPrimaryIPv6": "fd00:ec2::254%eth0",
    })
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "169.254.169.254"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "::ffff:169.254.169.254"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "fd00:ec2::254"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "fd00:ec2::254%eth0"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "127.0.0.1"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "::1"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "64:ff9b::169.254.169.254"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "2002:a9fe:a9fe::1"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "::169.254.169.254"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "::ffff:0:169.254.169.254"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "0.1.2.3"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "255.255.255.255"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "100.100.100.200"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "2001:0000:a9fe:a9fe::5601:5601"})["isError"] is True
    san_k = mcp_adapter._sanitize_probe_payload({"\x1b[31mAPI_TOKEN=tok_dk_1\x1b[0m": "\x1b[32mAPI_TOKEN=tok_dv_2\x1b[0m"})
    san_s = str(san_k)
    assert "\x1b[" not in san_s and "tok_dk_1" not in san_s and "tok_dv_2" not in san_s and san_s.count("<redacted>") == 2
    deep_p = {"a": {"b": {"c": {"d": {"e": {"f": {"g": {"h": "leaf"}}}}}}}}
    assert "<redacted>" in str(mcp_adapter._sanitize_probe_payload(deep_p))
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "nslookup", lambda _ip: ({"success": True, "output": ["\x1b[31mAPI_TOKEN=tok_ip_99\x1b[0m"] + [f"r-{i}" for i in range(250)]}, 200))
        ip_ns = MCP_ADAPTER.call_tool("network_probe", {"action": "nslookup", "target": "192.168.1.2"})
        assert ip_ns["isError"] is False
        ip_ns_txt = ip_ns["content"][0]["text"]
        assert "\x1b[" not in ip_ns_txt and "\\u001b" not in ip_ns_txt and "tok_ip_99" not in ip_ns_txt and "r-198" in ip_ns_txt and "r-205" not in ip_ns_txt
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "traceroute", lambda _ip: ({"success": True, "output": ["\x1b[32mhop 1 API_TOKEN=tok_tr_1\x1b[0m"]}, 200))
        ip_tr = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "192.168.1.2"})
        ip_tr_txt = ip_tr["content"][0]["text"]
        assert ip_tr["isError"] is False and "\x1b[" not in ip_tr_txt and "\\u001b" not in ip_tr_txt and "tok_tr_1" not in ip_tr_txt and "<redacted>" in ip_tr_txt
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "nmap_scan", lambda _ip, _m: ({"success": True, "output": ["\x1b[31mbanner API_TOKEN=tok_nm_1\x1b[0m"]}, 200))
        nm_res = MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "192.168.1.2", "mode": "fast"})
        nm_txt = nm_res["content"][0]["text"]
        assert nm_res["isError"] is False and "\x1b[" not in nm_txt and "\\u001b" not in nm_txt and "tok_nm_1" not in nm_txt and "<redacted>" in nm_txt
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "fe80::1"})["isError"] is True
    meta_dev_res = MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "aa:bb:cc:dd:ee:77"})
    assert meta_dev_res["isError"] is True and "missing_ip" in meta_dev_res["content"][0]["text"]
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "example.com"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nslookup", "target": "-option.com"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nslookup", "target": "localhost"})["isError"] is True

    calls: list[tuple[list[str], dict]] = []

    class _FakeProc:
        stdout = "\x1b[31mName: example.com\x1b[0m\nAddress: 93.184.216.34\nAPI_TOKEN=tok_demo_123\n" + "".join(f"line-{i}\n" for i in range(250))

    def _capture_run(cmd, **kw):
        calls.append((cmd, kw))
        return _FakeProc()

    monkeypatch.setattr(mcp_adapter.subprocess, "run", _capture_run)
    monkeypatch.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(2, 1, 6, "", ("93.184.216.34", 0))])
    ns_ok = MCP_ADAPTER.call_tool("network_probe", {"action": "nslookup", "target": "example.com"})
    assert ns_ok["isError"] is False
    ns_txt = ns_ok["content"][0]["text"]
    assert "93.184.216.34" in ns_txt and "tok_demo_123" not in ns_txt and "<redacted>" in ns_txt
    assert "\x1b[" not in ns_txt and "\\u001b" not in ns_txt and "[31m" not in ns_txt
    assert "line-196" in ns_txt and "line-197" not in ns_txt and "line-249" not in ns_txt
    assert calls[-1][0] == ["nslookup", "example.com"]
    assert calls[-1][1]["timeout"] == 15 and calls[-1][1]["stdin"] is _sp.DEVNULL
    assert calls[-1][1]["capture_output"] is True and calls[-1][1]["text"] is True and calls[-1][1]["check"] is True
    tr_ok = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "example.com"})
    tr_ok_txt = tr_ok["content"][0]["text"]
    assert tr_ok["isError"] is False
    assert "\x1b[" not in tr_ok_txt and "\\u001b" not in tr_ok_txt and "[31m" not in tr_ok_txt
    assert "tok_demo_123" not in tr_ok_txt and "<redacted>" in tr_ok_txt
    assert calls[-1][0] == ["traceroute", "-w", "2", "-q", "1", "--", "93.184.216.34"]
    assert calls[-1][1]["timeout"] == 25 and calls[-1][1]["stdin"] is _sp.DEVNULL
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(2, 1, 6, "", ("192.168.1.50", 0))])
        tr_priv = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "lan.example.com"})
        assert tr_priv["isError"] is True and "blocked IP" in tr_priv["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(10, 1, 6, "", ("64:ff9b::192.168.1.1", 0))])
        tr_nat64 = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "nat64-lan.example.com"})
        assert tr_nat64["isError"] is True and "blocked IP" in tr_nat64["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(10, 1, 6, "", ("64:ff9b:1::93.184.216.34", 0))])
        tr_nat64l = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "nat64-local.example.com"})
        assert tr_nat64l["isError"] is True and "blocked IP" in tr_nat64l["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(2, 1, 6, "", ("93.184.216.34", 0)), (2, 1, 6, "", ("169.254.169.254", 0))])
        tr_mixed = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "mixed.example.com"})
        assert tr_mixed["isError"] is True and "blocked IP" in tr_mixed["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(2, 1, 6, "", ("169.254.169.254", 0))])
        tr_meta = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "evil-imds.example.com"})
        assert tr_meta["isError"] is True and "blocked IP" in tr_meta["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: (_ for _ in ()).throw(OSError("dns down")))
        tr_dns_err = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "unreachable.example.com"})
        assert tr_dns_err["isError"] is True and "blocked IP" in tr_dns_err["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [])
        assert mcp_adapter._fqdn_resolves_to_blocked_ip("empty.example.com") is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.socket, "getaddrinfo", lambda *_a, **_kw: [(2, 1, 6, "", ("not-an-ip", 0))])
        assert mcp_adapter._fqdn_resolves_to_blocked_ip("badip.example.com") is True

    def _fail_run(*_a, **_kw):
        raise _sp.TimeoutExpired(cmd="traceroute", timeout=25)

    monkeypatch.setattr(mcp_adapter.subprocess, "run", _fail_run)
    tr_err = MCP_ADAPTER.call_tool("network_probe", {"action": "traceroute", "target": "example.com"})
    assert tr_err["isError"] is True
    assert "probe_failed" in tr_err["content"][0]["text"]

    # TOCTOU-free purge_records confirm (conflicting explicit target ignored in favor of HMAC-verified entry)
    PURGE_STORE._entries.clear()
    repo.deleteDeviceByMAC.return_value = {"deleted": 1}
    req = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01"}, session_key="s1")
    kv = dict(ln.split(": ", 1) for ln in req["content"][0]["text"].splitlines() if ": " in ln)
    conf1 = MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:99",
        "request_id": kv["request_id"].strip('"'), "confirm_phrase": kv["confirm_phrase"].strip('"'),
    }, session_key="s1")
    assert conf1["isError"] is False
    assert "target: \"aa:bb:cc:dd:ee:01\"" in conf1["content"][0]["text"]
    repo.deleteDeviceByMAC.assert_called_with("aa:bb:cc:dd:ee:01")
    # Remove target and replay same token -> must fail with not_found (not device_not_found)
    repo.getAll()[:] = [d for d in repo.getAll() if d["devMac"] != "aa:bb:cc:dd:ee:01"]
    conf_replay = MCP_ADAPTER.call_tool("purge_records", {
        "stage": "confirm", "operation": "delete_device", "target": "aa:bb:cc:dd:ee:01",
        "request_id": kv["request_id"].strip('"'), "confirm_phrase": kv["confirm_phrase"].strip('"'),
    }, session_key="s1")
    assert conf_replay["isError"] is True
    assert "not_found" in conf_replay["content"][0]["text"]


def test_nax4_coverage_branches(nax_env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(mcp_adapter, "write_notification", lambda *a, **kw: None)

    # _get_all_view_devices fallback to getAll()
    repo = _make_repo()
    repo.getByStatus.side_effect = lambda s: [] if s is None else repo.getAll()
    assert len(mcp_adapter._get_all_view_devices(repo)) == len(repo.getAll())

    # _parse_set_type & _parse_set_options edge cases
    assert mcp_adapter._parse_set_type({"setType": {"dataType": "string"}}) == {"dataType": "string"}
    assert mcp_adapter._parse_set_type({"setType": "[1, 2]"}) == {}
    assert mcp_adapter._parse_set_type({"setType": "{bad"}) == {}
    assert mcp_adapter._parse_set_options({"setOptions": "{1: 2}"}) == []
    assert mcp_adapter._parse_set_options({"setOptions": "[bad"}) == []
    assert mcp_adapter._should_enforce_options({}, ["{value}"]) is False
    assert mcp_adapter._should_enforce_options({}, [{"a": 1}]) is False

    # _format_setting_literal float, bool int, option enforcement
    assert mcp_adapter._format_setting_literal("F", 1.5, {"setType": {"dataType": "float"}, "setOptions": [1.5, 2.5]})[0] == "1.5"
    assert mcp_adapter._format_setting_literal("F", "bad", {"setType": {"dataType": "float"}})[1] is not None
    assert mcp_adapter._format_setting_literal("B", 1, {"setType": {"dataType": "bool"}, "setOptions": [True]})[0] == "True"
    assert mcp_adapter._format_setting_literal("B", False, {"setType": {"dataType": "bool"}, "setOptions": [True]})[1] is not None
    assert mcp_adapter._format_setting_literal("I", 99, {"setType": {"dataType": "int"}, "setOptions": [1, 2]})[1] is not None

    # 32-hop parent depth limit exceeded
    chain = [{"devMac": f"aa:00:00:00:00:{i:02x}", "devParentMAC": f"aa:00:00:00:00:{i + 1:02x}", "devName": f"D{i}"} for i in range(35)]
    repo_chain = _make_repo()
    repo_chain.getAll.return_value = chain
    repo_chain.getByStatus.side_effect = lambda s: chain if s is None else chain
    repo_chain.getDeviceData.side_effect = None
    repo_chain.getDeviceData.return_value = chain[0]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: repo_chain)
        m.setattr(mcp_adapter, "resolve_device", lambda t, **_kw: {"ok": True, "device": next(d for d in chain if d["devMac"] == t)})
        deep = MCP_ADAPTER.call_tool("manage_device", {"target": chain[0]["devMac"], "parent": chain[1]["devMac"]})
        assert deep["isError"] is True
        assert "32" in deep["content"][0]["text"]

    # Logs: missing file, symlinked plugins dir
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "missing.log"})["isError"] is True
    sym_plug = nax_env["log"] / "sym_plugins"
    sym_plug.mkdir(exist_ok=True)
    plug_dir = nax_env["log"] / "plugins"
    if plug_dir.exists() and not plug_dir.is_symlink():
        for p in plug_dir.iterdir():
            p.unlink()
        plug_dir.rmdir()
    plug_dir.symlink_to(sym_plug)
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "plugins/ok.log"})["isError"] is True

    # Settings list redaction in search/get
    tset_path = nax_env["tmp"] / "api" / "table_settings.json"
    tset = _json.loads(tset_path.read_text(encoding="utf-8"))
    tset["data"].append({
        "setKey": "UI_LIST_BANNER", "setName": "ListBanner", "setGroup": "UI",
        "setType": {"dataType": "array"}, "setValue": ["Bearer tok_demo_123"], "setOverriddenByEnv": 0,
    })
    tset_path.write_text(_json.dumps(tset), encoding="utf-8")
    g_lb = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["UI_LIST_BANNER"]})
    assert g_lb["isError"] is False and "<redacted>" in g_lb["content"][0]["text"] and "tok_demo_123" not in g_lb["content"][0]["text"]

    # Purge internet target & delete_empty_macs / reset_device_props
    PURGE_STORE._entries.clear()
    repo.deleteDeviceEvents.return_value = {"deleted": 1}
    repo.deleteAllWithEmptyMacs.return_value = {"deleted": 1}
    repo.resetDeviceProps.return_value = {"reset": 1}
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    for op, tgt in (("delete_device_events", "aa:bb:cc:dd:ee:01"), ("delete_empty_macs", None), ("reset_device_props", "aa:bb:cc:dd:ee:01")):
        args_req = {"stage": "request", "operation": op}
        if tgt:
            args_req["target"] = tgt
        r = MCP_ADAPTER.call_tool("purge_records", args_req, session_key="s1")
        kv = dict(ln.split(": ", 1) for ln in r["content"][0]["text"].splitlines() if ": " in ln)
        args_conf = {"stage": "confirm", "operation": op, "request_id": kv["request_id"].strip('"'), "confirm_phrase": kv["confirm_phrase"].strip('"')}
        if tgt:
            args_conf["target"] = tgt
        c = MCP_ADAPTER.call_tool("purge_records", args_conf, session_key="s1")
        assert c["isError"] is False


def test_nax4_reach_95_coverage(nax_env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(mcp_adapter, "write_notification", lambda *a, **kw: None)

    # _open_jailed_log non-regular file & fdopen error
    (nax_env["log"] / "reg.log").write_text("hi\n", encoding="utf-8")
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.stat, "S_ISREG", lambda _mode: False)
        _, err = mcp_adapter._open_jailed_log("reg.log")
        assert err is not None and err["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.os, "fdopen", lambda *_a, **_kw: (_ for _ in ()).throw(OSError("fd err")))
        with pytest.raises(OSError):
            mcp_adapter._open_jailed_log("reg.log")

    # _is_secret_setting & _is_readonly_setting & _should_enforce_options & _format_setting_literal
    assert mcp_adapter._is_secret_setting("X", {"setType": {"elements": [{"elementOptions": [{"type": "password"}]}]}}) is True
    assert mcp_adapter._is_secret_setting("X", {"setType": {"elements": [{"popupForm": [{"elementOptions": [{"type": "password"}]}]}]}}) is True
    assert mcp_adapter._is_secret_setting("X", {"setType": "password"}) is True
    assert mcp_adapter._is_readonly_setting({"setType": {"readonly": "true"}}) is True
    assert mcp_adapter._should_enforce_options({}, ["{custom}"]) is False
    assert mcp_adapter._format_setting_literal("F", float("nan"), {"setType": {"dataType": "float"}})[1] is not None
    assert mcp_adapter._format_setting_literal("A", [{"bad": 1}], {"setType": {"dataType": "array"}})[1] is not None
    assert mcp_adapter._format_setting_literal("A", ["a\x00b"], {"setType": {"dataType": "array"}})[1] is not None

    # manage_device create_new & wake
    repo = _make_repo()
    repo.setDeviceData.return_value = {"success": True}
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "wakeonlan", lambda _mac: ({"success": True}, 200))
    res_new = MCP_ADAPTER.call_tool("manage_device", {"target": "11:22:33:44:55:66", "create_new": True, "wake": True})
    assert res_new["isError"] is False

    # network_probe actions (exact nettools_endpoint.py:387-398,407 shapes + ANSI/secret scrub)
    monkeypatch.setattr(mcp_adapter, "internet_info", lambda: ({"success": True, "output": {"ip": "1.2.3.4", "note": "\x1b[31mAPI_TOKEN=tok_ii_1\x1b[0m"}}, 200))
    monkeypatch.setattr(mcp_adapter, "network_interfaces", lambda: ({"success": True, "interfaces": {"eth0\x1b[32mAPI_TOKEN=tok_ifk\x1b[0m": {"name": "eth0", "short": "\x1b[32mAPI_TOKEN=tok_if_1\x1b[0m", "type": "ethernet", "state": "up", "mtu": 1500, "mac": "aa:bb:cc:dd:ee:01", "ipv4": ["192.168.1.2/24"], "ipv6": [], "rx_bytes": 1, "tx_bytes": 2}}}, 200))
    monkeypatch.setattr(mcp_adapter, "_live_setting", lambda k: ["ARP"] if k == "LOADED_PLUGINS" else "")
    q_mock = MagicMock()
    monkeypatch.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q_mock)
    monkeypatch.setattr(mcp_adapter, "PluginObjectInstance", lambda: MagicMock(getStats=lambda: {}))
    monkeypatch.setattr(mcp_adapter, "updateState", lambda *a, **kw: None)
    ii_res = MCP_ADAPTER.call_tool("network_probe", {"action": "internet_info"})
    ii_txt = ii_res["content"][0]["text"]
    assert ii_res["isError"] is False and "tok_ii_1" not in ii_txt and "\x1b[" not in ii_txt and "\\u001b" not in ii_txt and "[31m" not in ii_txt and "<redacted>" in ii_txt
    if_res = MCP_ADAPTER.call_tool("network_probe", {"action": "interfaces"})
    if_txt = if_res["content"][0]["text"]
    assert if_res["isError"] is False and "tok_ifk" not in if_txt and "tok_if_1" not in if_txt and "\x1b[" not in if_txt and "\\u001b" not in if_txt and "[32m" not in if_txt and if_txt.count("<redacted>") >= 2
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "trigger_plugin", "plugin": "NOPE"})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "trigger_plugin", "plugin": "ARP"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "scan_status"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "pause_scans", "pause_minutes": 5})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "resume_scans"})["isError"] is False
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "bogus"})["isError"] is True
    with monkeypatch.context() as m:
        ev_stub = MagicMock()
        ev_stub.getEvents.return_value = []
        m.setattr(mcp_adapter, "EventInstance", lambda: ev_stub)
        bad_h = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "hours": 0})
        assert bad_h["isError"] is True and "invalid_parameter" in bad_h["content"][0]["text"]
        bad_l = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "limit": 0})
        assert bad_l["isError"] is True and "invalid_parameter" in bad_l["content"][0]["text"]
        bad_t = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "hours": "bad"})
        assert bad_t["isError"] is True and "invalid_parameter" in bad_t["content"][0]["text"]
        ev_stub.getEvents.assert_not_called()
        ok_150 = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "limit": 150})
        assert ok_150["isError"] is False
        bad_201 = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "limit": 201})
        assert bad_201["isError"] is True and "invalid_parameter" in bad_201["content"][0]["text"]
    bad_p = MCP_ADAPTER.call_tool("network_probe", {"action": "pause_scans", "pause_minutes": 0})
    assert bad_p["isError"] is True and "invalid_parameter" in bad_p["content"][0]["text"]
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "target": "NoSuchDevice"})["isError"] is True
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "down_alerts", "target": "aa:bb:cc:dd:ee:01"})["isError"] is False
    monkeypatch.setattr(mcp_adapter, "get_sessions", lambda **_kw: ({"sessions": [{"id": 1}]}, 200))
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "sessions"})["isError"] is False
    monkeypatch.setattr(mcp_adapter, "get_unread_notifications", lambda: [])
    monkeypatch.setattr(mcp_adapter, "read_notifications_file", lambda: [])
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "notifications"})["isError"] is False
    monkeypatch.setattr(mcp_adapter, "mark_all_notifications_read", lambda: {"ok": True})
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "mark_read"})["isError"] is False
    assert MCP_ADAPTER.call_tool("manage_settings", {"action": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "bogus", "operation": "delete_unknown_devices"})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "bogus"})["isError"] is True
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_old_events", "older_than_days": 0})["isError"] is True
    assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "192.168.1.2", "mode": "bogus"})["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "wakeonlan", lambda _mac: ({"success": False, "error": "wol err"}, 500))
        assert MCP_ADAPTER.call_tool("manage_device", {"target": "11:22:33:44:55:66", "create_new": True, "wake": True})["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_verify_conf_ast", lambda _t: False)
        assert MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"SCAN_CYCLE": 11}})["isError"] is True
    assert MCP_ADAPTER.call_tool("devices", {"target": ""})["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_device", {"target": ""})["isError"] is True
    repo.unlockDeviceField.return_value = {"success": False, "error": "unlock err"}
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "aa:bb:cc:dd:ee:01", "unlock_fields": ["devName"]})["isError"] is True
    repo.unlockDeviceField.return_value = {"success": True}
    assert MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "clean_log", "target": "not_allowed.log"})["isError"] is True
    r_cl = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "clean_log", "target": "app.log"}, session_key="s1")
    kv_cl = dict(ln.split(": ", 1) for ln in r_cl["content"][0]["text"].splitlines() if ": " in ln)
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "clean_log", lambda _lf: ({"success": False, "error": "fail"}, 500))
        assert MCP_ADAPTER.call_tool(
            "purge_records",
            {
                "stage": "confirm", "operation": "clean_log", "target": "app.log",
                "request_id": kv_cl["request_id"].strip('"'), "confirm_phrase": kv_cl["confirm_phrase"].strip('"'),
            },
            session_key="s1",
        )["isError"] is True
    repo.deleteUnknownDevices.return_value = {"success": False, "error": "fail"}
    r_du = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "delete_unknown_devices"}, session_key="s1")
    kv_du = dict(ln.split(": ", 1) for ln in r_du["content"][0]["text"].splitlines() if ": " in ln)
    assert MCP_ADAPTER.call_tool(
        "purge_records",
        {
            "stage": "confirm", "operation": "delete_unknown_devices",
            "request_id": kv_du["request_id"].strip('"'), "confirm_phrase": kv_du["confirm_phrase"].strip('"'),
        },
        session_key="s1",
    )["isError"] is True
    assert MCP_ADAPTER.call_tool("manage_device", {"target": "aa:bb:cc:dd:ee:01", "devIcon": "x"})["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "get_sessions", lambda **_kw: ({"success": False, "error": "sess err"}, 400))
        assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "sessions"})["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "resolve_device", lambda *_a, **_kw: {"ok": True, "device": {"devMac": "aa:bb:cc:dd:ee:99"}})
        assert MCP_ADAPTER.call_tool("network_probe", {"action": "nmap", "target": "aa:bb:cc:dd:ee:99"})["isError"] is True


def test_nax4_coverage_over_95(nax_env, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setattr(mcp_adapter, "write_notification", lambda *a, **kw: None)

    # _parse_set_type / _parse_set_options / _is_secret_setting / _is_valid_external_fqdn
    assert mcp_adapter._is_valid_external_fqdn("example.com.") == "example.com"
    assert mcp_adapter._is_valid_external_fqdn("singlelabel") is None
    assert mcp_adapter._is_valid_external_fqdn("bad..example.com") is None
    assert mcp_adapter._is_valid_external_fqdn("192.168.1.999") is None
    assert mcp_adapter._is_secret_setting("X", {"setType": {"elements": ["bad", {"popupForm": ["bad", {"function": "MY_TOKEN"}]}]}}) is True
    assert mcp_adapter._should_enforce_options({"setType": {"elements": ["bad", {"elementOptions": [{"editable": "true"}]}]}}, ["a", "b"]) is False
    assert mcp_adapter._format_setting_literal("S", "bad{s-quote}x", {"setType": {"dataType": "string"}})[1] is not None

    # _jail_log_path / _open_jailed_log error paths
    monkeypatch.setenv("NETALERTX_LOG", str(nax_env["log"] / "does_not_exist"))
    assert mcp_adapter._jail_log_path("app.log")[1]["isError"] is True
    monkeypatch.setenv("NETALERTX_LOG", str(nax_env["log"]))
    (nax_env["log"] / "open_err.log").write_text("x\n", encoding="utf-8")
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter.os, "open", lambda *_a, **_kw: (_ for _ in ()).throw(OSError("denied")))
        assert "Cannot open log" in mcp_adapter._open_jailed_log("open_err.log")[1]["content"][0]["text"]

    # _configured_disabled_tools list/exception/env branches
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_live_setting", lambda _k: ["t1", " t2 "])
        monkeypatch.setenv("MCP_DISABLED_TOOLS", "t3, t4")
        assert {"t1", "t2", "t3", "t4"} <= mcp_adapter._configured_disabled_tools()
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_live_setting", lambda _k: (_ for _ in ()).throw(RuntimeError("boom")))
        monkeypatch.delenv("MCP_DISABLED_TOOLS", raising=False)
        assert mcp_adapter._configured_disabled_tools() == set()

    # _call_endpoint None json, _unwrap helpers, _int_param bad type
    resp = MagicMock()
    resp.get_json.return_value = None
    assert mcp_adapter._call_endpoint(lambda: (resp, 204)) == ({"status": 204}, 204)
    assert mcp_adapter._unwrap_named_totals({"k": 1}) == {"k": 1}
    assert mcp_adapter._unwrap_events_totals({"k": 1}) == {"k": 1}

    # manage_settings list redaction on search, env_overridden, and missing app.conf create
    tset_path = nax_env["tmp"] / "api" / "table_settings.json"
    tset = _json.loads(tset_path.read_text(encoding="utf-8"))
    tset["data"].extend([
        {"setKey": "UI_ENV_RO", "setName": "EnvRo", "setGroup": "UI", "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 1},
        {"setKey": "UI_NEW_CONF", "setName": "NewConf", "setGroup": "UI", "setType": {"dataType": "string"}, "setValue": "a", "setOptions": ["a", "b"]},
    ])
    tset_path.write_text(_json.dumps(tset), encoding="utf-8")
    sr = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "UI_ENV_RO"})
    assert sr["isError"] is False and "count: 1" in sr["content"][0]["text"]
    tset["data"].append({
        "setKey": "UI_SEARCH_LIST", "setName": "SearchList", "setGroup": "UI",
        "setType": {"dataType": "array"}, "setValue": ["Bearer tok_demo_123"], "setOverriddenByEnv": 0,
    })
    tset["data"].append({
        "setKey": "UI_INT_NONSEC", "setName": "IntNonSec", "setGroup": "UI",
        "setType": {"dataType": "integer"}, "setValue": 42, "setOverriddenByEnv": 0,
    })
    tset["data"].append({
        "setKey": "UI_DICT_NONSEC", "setName": "DictNonSec", "setGroup": "UI",
        "setType": {"dataType": "object"},
        "setValue": {"nested": [{"url": "https://u:pw_demo_123@h/", "api_token": "raw_demo_456"}]},
        "setOverriddenByEnv": 0,
    })
    tset_path.write_text(_json.dumps(tset), encoding="utf-8")
    sr_l = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "UI_SEARCH_LIST"})
    assert "count: 1" in sr_l["content"][0]["text"] and "tok_demo_123" not in sr_l["content"][0]["text"] and "<redacted>" in sr_l["content"][0]["text"]
    sr_d = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "UI_DICT_NONSEC"})
    assert "pw_demo_123" not in sr_d["content"][0]["text"] and "raw_demo_456" not in sr_d["content"][0]["text"] and "<redacted>" in sr_d["content"][0]["text"]
    gr_d = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["UI_DICT_NONSEC"]})
    assert "pw_demo_123" not in gr_d["content"][0]["text"] and "raw_demo_456" not in gr_d["content"][0]["text"] and "<redacted>" in gr_d["content"][0]["text"]
    sr_i = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "UI_INT_NONSEC"})
    assert sr_i["isError"] is False and "42" in sr_i["content"][0]["text"]
    gr_i = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["UI_INT_NONSEC"]})
    assert gr_i["isError"] is False and "42" in gr_i["content"][0]["text"]
    tset["data"].extend([
        {
            "setKey": "UI_BIG_OPTS", "setName": "BigOpts", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOptions": "x" * 32769, "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_BAD_OPTS", "setName": "BadOpts", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOptions": "dark,light", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "pluginCmd", "setName": "CamelCmd", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "CUSTOM_CMD1", "setName": "DigitCmd", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "pluginArg", "setName": "CamelArg", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "checkUrls", "setName": "CamelUrls", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "cmdLine", "setName": "LowerCmd", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "APIURL", "setName": "CapsUrl", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "scan_subnets", "setName": "LowerScan", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "auth_foo", "setName": "LowerAuth", "setGroup": "UI",
            "setType": {"dataType": "string"}, "setValue": "a", "setOverriddenByEnv": 0,
        },
        {
            "setKey": "UI_SEC_META", "setName": "SecMeta", "setGroup": "UI",
            "setType": {"dataType": "password", "hint": "meta_secret_leak"}, "setValue": "s3cr3t", "setOverriddenByEnv": 0,
        },
    ])
    tset_path.write_text(_json.dumps(tset), encoding="utf-8")
    r_big_opts = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_BIG_OPTS": "b"}})
    assert r_big_opts["isError"] is True and "immutable_setting" in r_big_opts["content"][0]["text"]
    r_bad_opts = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_BAD_OPTS": "b"}})
    assert r_bad_opts["isError"] is True and "immutable_setting" in r_bad_opts["content"][0]["text"]
    for lk in ("scan_subnets", "auth_foo", "pluginCmd", "CUSTOM_CMD1", "pluginArg", "checkUrls", "cmdLine", "APIURL"):
        r_lk = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {lk: "b"}})
        assert r_lk["isError"] is True and "immutable_setting" in r_lk["content"][0]["text"]
    r_sec_get = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["UI_SEC_META"]})
    assert r_sec_get["isError"] is False and "meta_secret_leak" not in r_sec_get["content"][0]["text"] and "<redacted>" in r_sec_get["content"][0]["text"]
    er = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_ENV_RO": "b"}})
    assert er["isError"] is True and "env_overridden" in er["content"][0]["text"]
    conf_p = nax_env["conf"]
    if conf_p.exists():
        conf_p.unlink()
    old_umask = _os.umask(0o022)
    try:
        # Newly created app.conf must get mode 0o600 and must not create app.conf.bak
        ok_new = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "b"}})
        assert ok_new["isError"] is False
        assert conf_p.read_text(encoding="utf-8") == "UI_NEW_CONF='b'\n"
        assert _stat.S_IMODE(_os.stat(conf_p).st_mode) == 0o600
        assert not _os.path.exists(str(conf_p) + ".bak")
        # Existing 0o660 app.conf and .bak preserve 0o660 even under umask 0o022
        _os.chmod(conf_p, 0o660)
        ok_660 = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
        assert ok_660["isError"] is False
        assert _stat.S_IMODE(_os.stat(conf_p).st_mode) == 0o660
        assert _stat.S_IMODE(_os.stat(str(conf_p) + ".bak").st_mode) == 0o660
        # Stale world-readable 0o644 app.conf.bak and app.conf.lock are both forced back to 0o600
        _os.chmod(conf_p, 0o600)
        stale_bak = str(conf_p) + ".bak"
        lock_p = str(conf_p) + ".lock"
        _os.chmod(stale_bak, 0o644)
        _os.chmod(lock_p, 0o644)
        ok_600 = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "b"}})
        assert ok_600["isError"] is False
        assert _stat.S_IMODE(_os.stat(conf_p).st_mode) == 0o600
        assert _stat.S_IMODE(_os.stat(stale_bak).st_mode) == 0o600
        assert _stat.S_IMODE(_os.stat(lock_p).st_mode) == 0o600
        # Failure during _write_file_atomic_mode closes fd, unlinks stage file, and leaves existing target intact
        fail_target = str(conf_p) + ".failbak"
        with open(fail_target, "w", encoding="utf-8") as fh_ft:
            fh_ft.write("keep-me")
        closed_fds: list[int] = []
        real_close = _os.close
        with monkeypatch.context() as m:
            m.setattr(mcp_adapter.os, "fchmod", lambda *_a, **_kw: (_ for _ in ()).throw(OSError("fchmod boom")))
            m.setattr(mcp_adapter.os, "close", lambda fd: (closed_fds.append(fd), real_close(fd))[1])
            with pytest.raises(OSError, match="fchmod boom"):
                mcp_adapter._write_file_atomic_mode(fail_target, "bad", 0o600)
        assert len(closed_fds) == 1
        with open(fail_target, "r", encoding="utf-8") as fh_ft:
            assert fh_ft.read() == "keep-me"
        assert not _glob.glob(f"{fail_target}.*.stage")
        # Non-regular stage_path in _write_file_atomic_mode closes fd, unlinks stage, and raises OSError
        stage_closed: list[int] = []
        with monkeypatch.context() as m:
            m.setattr(mcp_adapter.stat, "S_ISREG", lambda _mode: False)
            m.setattr(mcp_adapter.os, "close", lambda fd: (stage_closed.append(fd), real_close(fd))[1])
            with pytest.raises(OSError, match="not a regular file"):
                mcp_adapter._write_file_atomic_mode(fail_target, "bad", 0o600)
        assert len(stage_closed) == 1
        assert not _glob.glob(f"{fail_target}.*.stage")
        # Already-absent stage_path during cleanup swallows FileNotFoundError
        with monkeypatch.context() as m:
            def _unlink_and_fail(src, dst):
                _os.unlink(src)
                raise OSError("replace boom")
            m.setattr(mcp_adapter.os, "replace", _unlink_and_fail)
            with pytest.raises(OSError, match="replace boom"):
                mcp_adapter._write_file_atomic_mode(fail_target, "bad", 0o600)
        # O_NOFOLLOW / islink rejects symlinked app.conf.bak without touching symlink target or app.conf
        sym_bak = str(conf_p) + ".bak"
        tset_before = tset_path.read_text(encoding="utf-8")
        conf_before = conf_p.read_text(encoding="utf-8")
        _os.unlink(sym_bak)
        _os.symlink(str(tset_path), sym_bak)
        r_sym_bak = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
        assert r_sym_bak["isError"] is True and "symlink" in r_sym_bak["content"][0]["text"].lower()
        assert tset_path.read_text(encoding="utf-8") == tset_before
        assert conf_p.read_text(encoding="utf-8") == conf_before
        _os.unlink(sym_bak)
        # Symlinked app.conf is rejected via O_NOFOLLOW without modifying symlink target
        saved_conf = conf_p.read_text(encoding="utf-8")
        _os.unlink(conf_p)
        _os.symlink(str(tset_path), conf_p)
        r_sym_conf = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
        assert r_sym_conf["isError"] is True and "invalid_config" in r_sym_conf["content"][0]["text"]
        assert tset_path.read_text(encoding="utf-8") == tset_before
        _os.unlink(conf_p)
        with open(conf_p, "w", encoding="utf-8") as fh_c:
            fh_c.write(saved_conf)
        _os.chmod(conf_p, 0o600)
        # Non-regular app.conf (S_ISREG False) is rejected via invalid_config
        real_isreg = _stat.S_ISREG
        with monkeypatch.context() as m:
            call_count = {"n": 0}
            def _isreg_second_false(mode):
                call_count["n"] += 1
                return False if call_count["n"] == 2 else real_isreg(mode)
            m.setattr(mcp_adapter.stat, "S_ISREG", _isreg_second_false)
            r_nr_conf = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
            assert r_nr_conf["isError"] is True and "not a regular file" in r_nr_conf["content"][0]["text"]
        # Symlinked app.conf.lock is rejected via O_NOFOLLOW with invalid_config
        _os.unlink(lock_p)
        _os.symlink(str(tset_path), lock_p)
        r_sym_lock = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
        assert r_sym_lock["isError"] is True and "invalid_config" in r_sym_lock["content"][0]["text"]
        assert tset_path.read_text(encoding="utf-8") == tset_before
        _os.unlink(lock_p)
        # Non-regular app.conf.lock closes lock_fd and returns invalid_config
        lock_closed: list[int] = []
        with monkeypatch.context() as m:
            m.setattr(mcp_adapter.stat, "S_ISREG", lambda _mode: False)
            m.setattr(mcp_adapter.os, "close", lambda fd: (lock_closed.append(fd), real_close(fd))[1])
            r_nr_lock = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
            assert r_nr_lock["isError"] is True and "invalid_config" in r_nr_lock["content"][0]["text"]
        assert len(lock_closed) == 1
        # Lock fchmod failure closes lock_fd cleanly and returns invalid_config
        lock_closed.clear()
        with monkeypatch.context() as m:
            m.setattr(mcp_adapter.os, "fchmod", lambda *_a, **_kw: (_ for _ in ()).throw(OSError("lock fchmod fail")))
            m.setattr(mcp_adapter.os, "close", lambda fd: (lock_closed.append(fd), real_close(fd))[1])
            r_fchmod_lock = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NEW_CONF": "a"}})
            assert r_fchmod_lock["isError"] is True and "invalid_config" in r_fchmod_lock["content"][0]["text"]
        assert len(lock_closed) == 1
    finally:
        _os.umask(old_umask)

    # purge_records confirm authenticates & consumes BEFORE instantiating DeviceInstance (TOCTOU-free, target optional)
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: (_ for _ in ()).throw(AssertionError("DeviceInstance must not run before PURGE_STORE.consume")))
        r_no_db = MCP_ADAPTER.call_tool("purge_records", {
            "stage": "confirm", "operation": "delete_device",
            "request_id": "bad", "confirm_phrase": "PURGE delete_device aa:bb:cc:dd:ee:ff",
        }, session_key="s1")
        assert r_no_db["isError"] is True and "not_found" in r_no_db["content"][0]["text"]

    # purge_records clean_log re-checks _jail_log_path at confirm stage (blocks symlink swap after request)
    swappable = nax_env["log"] / "app.log"
    swappable.write_text("hi\n", encoding="utf-8")
    PURGE_STORE._entries.clear()
    cl_req = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "clean_log", "target": "app.log"}, session_key="s_swap")
    cl_kv = dict(ln.split(": ", 1) for ln in cl_req["content"][0]["text"].splitlines() if ": " in ln)
    swappable.unlink()
    swappable.symlink_to(tset_path)
    cl_before = tset_path.read_text(encoding="utf-8")
    cl_mock = MagicMock(side_effect=AssertionError("clean_log must not run on symlink swap"))
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "clean_log", cl_mock)
        cl_conf = MCP_ADAPTER.call_tool("purge_records", {
            "stage": "confirm", "operation": "clean_log",
            "request_id": cl_kv["request_id"].strip('"'), "confirm_phrase": cl_kv["confirm_phrase"].strip('"'),
        }, session_key="s_swap")
    assert cl_conf["isError"] is True and "symlink" in cl_conf["content"][0]["text"].lower()
    assert tset_path.read_text(encoding="utf-8") == cl_before and cl_mock.call_count == 0
    swappable.unlink()

    # manage_device disabled lock/unlock & network_probe string LOADED_PLUGINS
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_is_disabled", lambda n: n == "unlock_device_fields")
        assert MCP_ADAPTER.call_tool("manage_device", {"target": "x", "unlock_fields": ["alias"]})["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_is_disabled", lambda n: n == "lock_device_field")
        assert MCP_ADAPTER.call_tool("manage_device", {"target": "x", "lock_fields": ["alias"]})["isError"] is True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_live_setting", lambda _k: "ARPSCAN, NMAP")
        m.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: MagicMock())
        assert MCP_ADAPTER.call_tool("network_probe", {"action": "trigger_plugin", "plugin": "ARPSCAN"})["isError"] is False


def test_pr3_coderabbit_fixes(nax_env, monkeypatch: pytest.MonkeyPatch):
    """Verify concurrency, timeout, downstream-error, AST line-boundary, and disabled-tool review fixes."""
    # Thread 2: concurrent partial manage_device updates serialize per MAC without losing either column
    mac_a = "aa:bb:cc:dd:ee:01"
    mac_b = "aa:bb:cc:dd:ee:02"
    t2_rows = {
        mac_a: make_device_dict(
            mac=mac_a,
            devName="Orig",
            devOwner="OrigOwner",
            devParentMAC="internet",
        )
    }
    backing = t2_rows[mac_a]
    shared_repo = make_stateful_device_repo(t2_rows, delay_s=0.02)
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: shared_repo)
    ev_empty = MagicMock()
    ev_empty.getEvents.return_value = []
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev_empty)

    results = []
    t1 = threading.Thread(target=lambda: results.append(MCP_ADAPTER.call_tool("manage_device", {"target": mac_a, "alias": "NewAlias"})))
    t2 = threading.Thread(target=lambda: results.append(MCP_ADAPTER.call_tool("manage_device", {"target": mac_a, "owner": "NewOwner"})))
    t1.start()
    t2.start()
    t1.join(timeout=5)
    t2.join(timeout=5)
    assert len(results) == 2 and all(r["isError"] is False for r in results)
    assert backing["devName"] == "NewAlias" and backing["devOwner"] == "NewOwner"

    # Thread 12 & Review #6 Thread 23: deterministic REST+MCP serialization with full-row replacement semantics
    rest_rows = {
        mac_a: make_device_dict(
            mac=mac_a,
            devName="Orig",
            devOwner="OrigOwner",
            devLocation="Home",
            devParentMAC="internet",
        )
    }
    rest_repo = make_stateful_device_repo(rest_rows, delay_s=0.0, full_row_replace=True)
    orig_set_row = rest_repo.setDeviceData.side_effect
    rest_in_write = threading.Event()
    allow_rest_commit = threading.Event()
    rest_entered = False

    def _gated_set_row(mac: str, data: dict) -> dict:
        """Pause the first REST write inside the lock so MCP contends deterministically."""
        nonlocal rest_entered
        if not rest_entered:
            rest_entered = True
            rest_in_write.set()
            allow_rest_commit.wait(timeout=5)
        return orig_set_row(mac, data)

    rest_repo.setDeviceData.side_effect = _gated_set_row
    rest_payload = {
        "devName": "Orig",
        "devOwner": "RestOwner",
        "devLocation": "Home",
    }
    rm_results = []
    rm_lock = threading.Lock()

    def _run_mcp_update(payload: dict) -> None:
        """Invoke an MCP manage_device update and record its response."""
        out = MCP_ADAPTER.call_tool("manage_device", payload)
        with rm_lock:
            rm_results.append(("mcp", out))

    def _run_rest_set_device() -> None:
        """Invoke REST api_set_device with a full editable row in a Flask request context."""
        with api_server_start.app.test_request_context(
            f"/device/{mac_a}",
            method="POST",
            json=rest_payload,
            headers={"Authorization": "Bearer t_secret123"},
        ):
            resp = api_server_start.api_set_device(mac_a)
        with rm_lock:
            rm_results.append(("rest", resp.get_json()))

    def _run_rest_update_column() -> None:
        """Invoke REST api_device_update_column in a Flask request context."""
        body = {"columnName": "devLocation", "columnValue": "Lab"}
        with api_server_start.app.test_request_context(
            f"/device/{mac_a}/update-column",
            method="POST",
            json=body,
            headers={"Authorization": "Bearer t_secret123"},
        ):
            resp = api_server_start.api_device_update_column(mac_a)
        with rm_lock:
            rm_results.append(("rest_col", resp.get_json()))

    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: rest_repo)
        m.setattr(api_server_start, "DeviceInstance", lambda: rest_repo)
        m.setattr(api_server_start, "get_setting_value", lambda _k: "t_secret123")
        m.setattr(api_server_start, "check_mcp_auth", lambda **_kw: True)
        rt_rest = threading.Thread(target=_run_rest_set_device)
        rt_rest.start()
        assert rest_in_write.wait(timeout=5)
        rt_mcp = threading.Thread(target=_run_mcp_update, args=({"target": mac_a, "alias": "McpAlias"},))
        rt_mcp.start()
        time.sleep(0.05)
        assert rt_mcp.is_alive()
        allow_rest_commit.set()
        rt_rest.join(timeout=5)
        rt_mcp.join(timeout=5)
    assert len(rm_results) == 2
    assert dict(rm_results)["mcp"]["isError"] is False
    assert dict(rm_results)["rest"]["success"] is True
    assert rest_rows[mac_a]["devName"] == "McpAlias"
    assert rest_rows[mac_a]["devOwner"] == "RestOwner"

    # Second direction: MCP holds lock across full-row write while REST update-column waits
    rest_repo.setDeviceData.side_effect = orig_set_row
    orig_get_row = rest_repo.getDeviceData.side_effect
    mcp_locked = threading.Event()
    allow_mcp_commit = threading.Event()

    def _gated_get_row(mac: str):
        """Pause the locked MCP reread so REST update-column contends on the shared stripe."""
        row = orig_get_row(mac)
        if not mcp_locked.is_set() and mcp_adapter.device_write_lock(mac_a).locked():
            mcp_locked.set()
            allow_mcp_commit.wait(timeout=5)
        return row

    rest_repo.getDeviceData.side_effect = _gated_get_row
    rm_results = []
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: rest_repo)
        m.setattr(api_server_start, "DeviceInstance", lambda: rest_repo)
        m.setattr(api_server_start, "get_setting_value", lambda _k: "t_secret123")
        m.setattr(api_server_start, "check_mcp_auth", lambda **_kw: True)
        rt_mcp2 = threading.Thread(target=_run_mcp_update, args=({"target": mac_a, "owner": "McpOwner"},))
        rt_mcp2.start()
        assert mcp_locked.wait(timeout=5)
        rt_col = threading.Thread(target=_run_rest_update_column)
        rt_col.start()
        time.sleep(0.05)
        assert rt_col.is_alive()
        allow_mcp_commit.set()
        rt_mcp2.join(timeout=5)
        rt_col.join(timeout=5)
    assert len(rm_results) == 2
    assert dict(rm_results)["mcp"]["isError"] is False
    assert dict(rm_results)["rest_col"]["success"] is True
    assert rest_rows[mac_a]["devOwner"] == "McpOwner"
    assert rest_rows[mac_a]["devLocation"] == "Lab"

    # Thread 3: bounded deadline on in-process probes returns 504 timeout error
    def _hang(*_a, **_kw):
        """Simulate a stalled probe endpoint exceeding the caller deadline."""
        time.sleep(0.5)
        return {"success": True}, 200

    p_to, c_to = mcp_adapter._call_endpoint_with_timeout(_hang, timeout_s=0.05)
    assert c_to == 504 and p_to["success"] is False and "timed out" in p_to["error"]

    # Thread 4: trigger_plugin surfaces add_event (False, msg) failure
    q_fail = MagicMock()
    q_fail.add_event.return_value = (False, "queue full")
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "_live_setting", lambda _k: ["ARPSCAN"])
        m.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q_fail)
        qp = MCP_ADAPTER.call_tool("network_probe", {"action": "trigger_plugin", "plugin": "ARPSCAN"})
        assert qp["isError"] is True and "queue_failed" in qp["content"][0]["text"] and "queue full" in qp["content"][0]["text"]

    # Thread 5: mark_read surfaces {"success": False} as isError=True
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "mark_notification_as_read", lambda _g: {"success": False, "error": "not found"})
        mr1 = MCP_ADAPTER.call_tool("investigate_events", {"scope": "mark_read", "mark_read_guid": "g1"})
        assert mr1["isError"] is True and "mark_read_failed" in mr1["content"][0]["text"]
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "mark_all_notifications_read", lambda: {"success": False, "error": "db busy"})
        mr2 = MCP_ADAPTER.call_tool("investigate_events", {"scope": "mark_read"})
        assert mr2["isError"] is True and "mark_read_failed" in mr2["content"][0]["text"]

    # Thread 6 (MAJOR): shared-line assignments in app.conf fail closed without deleting neighbor settings
    shared_line_conf = "UI_LANG='en'; API_TOKEN='tok_keep_1'\n"
    nax_env["conf"].write_text(shared_line_conf, encoding="utf-8")
    sl_res = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_LANG": "fr"}})
    assert sl_res["isError"] is True and "unsupported_config_layout" in sl_res["content"][0]["text"]
    assert nax_env["conf"].read_text(encoding="utf-8") == shared_line_conf

    # Additional #7: MCP_DISABLED_TOOLS=get_all_devices blocks list reads while help & target lookup stay available
    with monkeypatch.context() as m:
        m.setenv("MCP_DISABLED_TOOLS", "get_all_devices")
        list_dis = MCP_ADAPTER.call_tool("devices", {})
        assert list_dis["isError"] is True and "tool_disabled" in list_dis["content"][0]["text"]
        assert MCP_ADAPTER.call_tool("devices", {"query": "help"})["isError"] is False
        assert MCP_ADAPTER.call_tool("devices", {"target": "aa:bb:cc:dd:ee:01"})["isError"] is False

    # Review #2 Thread 11: concurrent A->B and B->A parent updates serialize via topology_write_lock() without creating a cycle
    rows = {
        mac_a: make_device_dict(mac=mac_a, devName="DevA", devParentMAC="internet"),
        mac_b: make_device_dict(mac=mac_b, devName="DevB", devParentMAC="internet"),
    }
    cycle_repo = make_stateful_device_repo(rows, delay_s=0.02)

    barrier = threading.Barrier(2)
    cycle_results = []
    res_lock = threading.Lock()

    def _reparent(target_mac, parent_mac):
        """Wait at the barrier then invoke manage_device to assign a parent MAC."""
        barrier.wait(timeout=5)
        out = MCP_ADAPTER.call_tool("manage_device", {"target": target_mac, "parent": parent_mac})
        with res_lock:
            cycle_results.append(out)

    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: cycle_repo)
        ta = threading.Thread(target=_reparent, args=(mac_a, mac_b))
        tb = threading.Thread(target=_reparent, args=(mac_b, mac_a))
        ta.start()
        tb.start()
        ta.join(timeout=5)
        tb.join(timeout=5)

    assert len(cycle_results) == 2
    ok_res = [r for r in cycle_results if r["isError"] is False]
    err_res = [r for r in cycle_results if r["isError"] is True]
    assert len(ok_res) == 1 and len(err_res) == 1
    assert "invalid_parent" in err_res[0]["content"][0]["text"]
    assert not (rows[mac_a]["devParentMAC"] == mac_b and rows[mac_b]["devParentMAC"] == mac_a)

    # Review #2 Thread 13 (MAJOR): U+2028 inside a comment must not shift AST line indices or clobber API_TOKEN
    u2028_conf = "# comment\u2028continued\nAPI_TOKEN='tok_keep_2028'\nUI_LANG='en'\n"
    nax_env["conf"].write_text(u2028_conf, encoding="utf-8")
    u2028_res = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_LANG": "fr"}})
    assert u2028_res["isError"] is False
    updated_conf = nax_env["conf"].read_text(encoding="utf-8")
    assert "# comment\u2028continued" in updated_conf
    assert "API_TOKEN='tok_keep_2028'" in updated_conf
    assert "UI_LANG='fr'" in updated_conf
    assert "UI_LANG='en'" not in updated_conf
    ast.parse(updated_conf, mode="exec")

    # Review #3 Thread 15: reject assigning a parent to 'internet' while keeping normal parenting to 'internet'
    rows["internet"] = make_device_dict(mac="internet", devName="Internet", devParentMAC="")
    rows[mac_a]["devParentMAC"] = "internet"
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: cycle_repo)
        inet_res = MCP_ADAPTER.call_tool("manage_device", {"target": "internet", "parent": mac_a})
        assert inet_res["isError"] is True and "invalid_parent" in inet_res["content"][0]["text"]
        assert rows["internet"]["devParentMAC"] == ""
        norm_res = MCP_ADAPTER.call_tool("manage_device", {"target": mac_a, "parent": "internet"})
        assert norm_res["isError"] is False
        assert rows[mac_a]["devParentMAC"] == "internet"

    # Review #4 Thread 16: string textarea values use JSON-string-body escaping for decode_textarea_escapes()
    ts_path = nax_env["tmp"] / "api" / "table_settings.json"
    ts_data = json.loads(ts_path.read_text(encoding="utf-8"))
    ta_type = {
        "dataType": "string",
        "elements": [{"elementType": "textarea", "elementHasInputValue": 1, "transformers": []}],
    }
    ts_data["data"].append({
        "setKey": "UI_NOTES_AREA",
        "setName": "Notes",
        "setGroup": "General",
        "setDescription": "Notes textarea",
        "setValue": "",
        "setType": json.dumps(ta_type),
        "setOverriddenByEnv": 0,
    })
    ts_path.write_text(json.dumps(ts_data), encoding="utf-8")
    for raw_ta in (r"C:\new_folder", "line1\nline2"):
        ta_res = MCP_ADAPTER.call_tool("manage_settings", {"action": "set", "updates": {"UI_NOTES_AREA": raw_ta}})
        assert ta_res["isError"] is False
        parsed_ta = read_config_file(nax_env["conf"])
        assert helper.setting_value_to_python_type(ta_type, parsed_ta["UI_NOTES_AREA"]) == raw_ta

    # Review #5 Thread 17 (MAJOR): enforce legacy MCP_DISABLED_TOOLS across all composed reads
    q_stub = MagicMock()
    q_stub.read_log.return_value = ["ok"]
    with monkeypatch.context() as m:
        m.setenv("MCP_DISABLED_TOOLS", "get_setting")
        m.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q_stub)
        orig_read = mcp_adapter._read_json_file
        read_spy = MagicMock(side_effect=orig_read)
        m.setattr(mcp_adapter, "_read_json_file", read_spy)
        g_dis = MCP_ADAPTER.call_tool("manage_settings", {"action": "get", "keys": ["UI_LANG"]})
        assert g_dis["isError"] is True and "tool_disabled" in g_dis["content"][0]["text"]
        s_dis = MCP_ADAPTER.call_tool("manage_settings", {"action": "search", "query": "UI_LANG"})
        assert s_dis["isError"] is True and "tool_disabled" in s_dis["content"][0]["text"]
        assert not any("table_settings.json" in str(c.args[0]) for c in read_spy.call_args_list)
        assert MCP_ADAPTER.call_tool("manage_settings", {"action": "search"})["isError"] is False
        assert any("table_settings.json" in str(c.args[0]) for c in read_spy.call_args_list)
        ov_no_set = MCP_ADAPTER.call_tool("network_overview", {})
        assert ov_no_set["isError"] is False and "loaded_plugins" not in ov_no_set["content"][0]["text"]

    for ev_flag in ("get_all_events", "get_recent_events"):
        ev_guard = MagicMock()
        with monkeypatch.context() as m:
            m.setenv("MCP_DISABLED_TOOLS", ev_flag)
            m.setattr(mcp_adapter, "EventInstance", lambda: ev_guard)
            dev_no_ev = MCP_ADAPTER.call_tool("devices", {"target": "aa:bb:cc:dd:ee:01"})
            assert dev_no_ev["isError"] is False and "recent_events" not in dev_no_ev["content"][0]["text"]
            ev_guard.getEvents.assert_not_called()

    shared_repo.getOpenPorts.reset_mock()
    with monkeypatch.context() as m:
        m.setenv("MCP_DISABLED_TOOLS", "get_open_ports")
        dev_no_ports = MCP_ADAPTER.call_tool("devices", {"target": "aa:bb:cc:dd:ee:01"})
        assert dev_no_ports["isError"] is False and "open_ports" not in dev_no_ports["content"][0]["text"]
        shared_repo.getOpenPorts.assert_not_called()

    with monkeypatch.context() as m:
        m.setenv("MCP_DISABLED_TOOLS", "list_devices_by_status_api")
        m.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q_stub)
        da_dis = MCP_ADAPTER.call_tool("investigate_events", {"scope": "down_alerts"})
        assert da_dis["isError"] is True and "tool_disabled" in da_dis["content"][0]["text"]
        ov_no_status = MCP_ADAPTER.call_tool("network_overview", {})
        ov_no_status_txt = ov_no_status["content"][0]["text"]
        assert ov_no_status["isError"] is False
        assert "down_top5" not in ov_no_status_txt and "new_top5" not in ov_no_status_txt

    with monkeypatch.context() as m:
        m.setenv("MCP_DISABLED_TOOLS", "get_device_totals_named,get_events_totals,check_health,get_all_devices")
        m.setattr(mcp_adapter, "UserEventsQueueInstance", lambda: q_stub)
        ov_min = MCP_ADAPTER.call_tool("network_overview", {})
        ov_min_txt = ov_min["content"][0]["text"]
        assert ov_min["isError"] is False
        for omitted in ("totals:", "events_7d:", "health:", "down_top5:", "new_top5:", "groups:", "locations:", "types:"):
            assert omitted not in ov_min_txt
        assert "app_state:" in ov_min_txt or "queue_tail:" in ov_min_txt

    # Review #6 Thread 18: manage_device returns device_not_found if deleted before locked reread; bulk delete locks cleanly
    del_rows = {mac_a: make_device_dict(mac=mac_a, devName="Gone", devParentMAC="internet")}
    del_repo = make_stateful_device_repo(del_rows, full_row_replace=True)
    orig_del_get = del_repo.getDeviceData.side_effect
    del_done = False

    def _delete_before_reread(mac: str):
        """Simulate concurrent deletion between initial resolution and locked reread."""
        nonlocal del_done
        if not del_done and mcp_adapter.device_write_lock(mac_a).locked():
            del_done = True
            del_rows.pop(mac.lower(), None)
        return orig_del_get(mac)

    del_repo.getDeviceData.side_effect = _delete_before_reread
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: del_repo)
        gone_res = MCP_ADAPTER.call_tool("manage_device", {"target": mac_a, "alias": "TooLate"})
        assert gone_res["isError"] is True and "device_not_found" in gone_res["content"][0]["text"]
    bulk_rows = {mac_a: make_device_dict(mac=mac_a, devName="BulkDel")}
    bulk_repo = make_stateful_device_repo(bulk_rows)
    with monkeypatch.context() as m:
        m.setattr(api_server_start, "DeviceInstance", lambda: bulk_repo)
        m.setattr(api_server_start, "get_setting_value", lambda _k: "t_secret123")
        m.setattr(api_server_start, "check_mcp_auth", lambda **_kw: True)
        with api_server_start.app.test_request_context(
            "/devices",
            method="DELETE",
            json={"macs": [mac_a], "confirm_delete_all": False},
            headers={"Authorization": "Bearer t_secret123"},
        ):
            bulk_resp = api_server_start.api_devices_delete()
        assert bulk_resp.get_json()["deleted_count"] == 1 and mac_a not in bulk_rows
        bulk_all_resp = bulk_repo.deleteDevices(None)
        assert bulk_all_resp == {"success": True, "deleted": "all"}

    # Review #6 Thread 19: preserve CRLF line endings on app.conf and app.conf.bak
    crlf_raw = b"# hdr\r\nAPI_TOKEN='tok_crlf'\r\nUI_LANG='en'\r\n"
    nax_env["conf"].write_bytes(crlf_raw)
    crlf_res = MCP_ADAPTER.call_tool(
        "manage_settings",
        {"action": "set", "updates": {"UI_LANG": "fr", "UI_NOTES_AREA": "hi"}},
    )
    assert crlf_res["isError"] is False
    assert Path(str(nax_env["conf"]) + ".bak").read_bytes() == crlf_raw
    patched_raw = nax_env["conf"].read_bytes()
    assert patched_raw == b"# hdr\r\nAPI_TOKEN='tok_crlf'\r\nUI_LANG='fr'\r\nUI_NOTES_AREA='hi'\r\n"

    # Review #6 Thread 20: confirmed reset_device_props acquires shared device lock against manage_device
    rst_rows = {mac_a: make_device_dict(mac=mac_a, devName="Rst", devCustomProps="keep=1", devParentMAC="internet")}
    rst_repo = make_stateful_device_repo(rst_rows, full_row_replace=True)
    orig_reset = rst_repo.resetDeviceProps.side_effect
    reset_entered = threading.Event()
    allow_reset = threading.Event()

    def _gated_reset(mac: str) -> dict:
        """Pause inside locked resetDeviceProps so manage_device contends on the stripe."""
        reset_entered.set()
        allow_reset.wait(timeout=5)
        return orig_reset(mac)

    rst_repo.resetDeviceProps.side_effect = _gated_reset
    rst_results = []
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "DeviceInstance", lambda: rst_repo)
        issued = MCP_ADAPTER.call_tool("purge_records", {"stage": "request", "operation": "reset_device_props", "target": mac_a})
        issued_txt = issued["content"][0]["text"]
        rid = _re.search(r'request_id:\s*"?([0-9a-f]+)"?', issued_txt).group(1)
        phrase = _re.search(r'confirm_phrase:\s*"?([^"\n]+)"?', issued_txt).group(1)
        t_rst = threading.Thread(
            target=lambda: rst_results.append(
                ("reset", MCP_ADAPTER.call_tool("purge_records", {"stage": "confirm", "operation": "reset_device_props", "request_id": rid, "confirm_phrase": phrase}))
            )
        )
        t_rst.start()
        assert reset_entered.wait(timeout=5)
        t_upd = threading.Thread(
            target=lambda: rst_results.append(
                ("upd", MCP_ADAPTER.call_tool("manage_device", {"target": mac_a, "alias": "PostReset"}))
            )
        )
        t_upd.start()
        time.sleep(0.05)
        assert t_upd.is_alive()
        allow_reset.set()
        t_rst.join(timeout=5)
        t_upd.join(timeout=5)
    assert dict(rst_results)["reset"]["isError"] is False
    assert dict(rst_results)["upd"]["isError"] is False
    assert rst_rows[mac_a]["devCustomProps"] == ""
    assert rst_rows[mac_a]["devName"] == "PostReset"

    # Review #7 Thread 24: internet_info uses bounded timeout and returns 504 on stall
    def _slow_inet():
        """Simulate a stalled internet_info probe exceeding the caller wait."""
        time.sleep(0.2)
        return {"success": True}, 200

    orig_call_to = mcp_adapter._call_endpoint_with_timeout
    with monkeypatch.context() as m:
        m.setattr(mcp_adapter, "internet_info", _slow_inet)
        m.setattr(
            mcp_adapter,
            "_call_endpoint_with_timeout",
            lambda fn, *a, timeout_s=60.0, **kw: orig_call_to(fn, *a, timeout_s=0.05, **kw),
        )
        inet_to = MCP_ADAPTER.call_tool("network_probe", {"action": "internet_info"})
        assert inet_to["isError"] is True and "timed out" in inet_to["content"][0]["text"].lower()
    with monkeypatch.context() as m:
        m.setattr(
            "api_server.nettools_endpoint.subprocess.run",
            MagicMock(side_effect=_sp.TimeoutExpired(cmd="curl", timeout=15)),
        )
        with api_server_start.app.app_context():
            to_resp, to_code = mcp_adapter.internet_info()
        assert to_code == 504 and to_resp.get_json()["success"] is False

    # Review #7 Outside-diff Major: api_import_csv acquires shared write locks
    imp_repo = MagicMock()
    imp_repo.importCSV.return_value = {"success": True, "imported": 1}
    imp_entered = threading.Event()
    allow_imp = threading.Event()

    def _gated_import(**_kw):
        """Pause inside locked importCSV so manage_device contends on the shared stripe."""
        imp_entered.set()
        allow_imp.wait(timeout=5)
        return {"success": True, "imported": 1}

    imp_repo.importCSV.side_effect = _gated_import
    with monkeypatch.context() as m:
        m.setattr(api_server_start, "DeviceInstance", lambda: imp_repo)
        m.setattr(mcp_adapter, "DeviceInstance", lambda: rst_repo)
        m.setattr(api_server_start, "get_setting_value", lambda _k: "t_secret123")
        m.setattr(api_server_start, "check_mcp_auth", lambda **_kw: True)
        imp_out = []

        def _run_imp():
            """Invoke REST api_import_csv inside a Flask JSON request context."""
            with api_server_start.app.test_request_context(
                "/devices/import",
                method="POST",
                json={"content": "devMac,devName\naa:bb:cc:dd:ee:01,Imp\n"},
                headers={"Authorization": "Bearer t_secret123"},
            ):
                resp = api_server_start.api_import_csv()
                imp_out.append(resp.get_json())

        ti = threading.Thread(target=_run_imp)
        ti.start()
        assert imp_entered.wait(timeout=5)
        tu = threading.Thread(target=lambda: MCP_ADAPTER.call_tool("manage_device", {"target": mac_a, "alias": "AfterImp"}))
        tu.start()
        time.sleep(0.05)
        assert tu.is_alive()
        allow_imp.set()
        ti.join(timeout=5)
        tu.join(timeout=5)
        assert imp_out and imp_out[0]["success"] is True

    # Review #7 Additional Major (CWE-367): logs_endpoint.clean_log truncates via dir_fd and rejects symlinks
    log_dir = nax_env["log"]
    reg_log = log_dir / "app.log"
    reg_log.write_text("old line\n", encoding="utf-8")
    outside_target = nax_env["tmp"] / "victim.log"
    outside_target.write_text("do not touch\n", encoding="utf-8")
    sym_log = log_dir / "app_front.log"
    if sym_log.exists() or sym_log.is_symlink():
        sym_log.unlink()
    os.symlink(outside_target, sym_log)
    with monkeypatch.context() as m:
        m.setattr(logs_endpoint, "logPath", str(log_dir))
        m.setattr(logs_endpoint, "write_notification", lambda *_a, **_kw: None)
        with api_server_start.app.app_context():
            ok_resp, ok_code = logs_endpoint.clean_log("app.log")
            bad_resp, bad_code = logs_endpoint.clean_log("app_front.log")
        assert ok_code == 200 and ok_resp.get_json()["success"] is True
        assert reg_log.read_text(encoding="utf-8") == "File manually purged\n"
        assert bad_code == 500 and bad_resp.get_json()["success"] is False
        assert outside_target.read_text(encoding="utf-8") == "do not touch\n"

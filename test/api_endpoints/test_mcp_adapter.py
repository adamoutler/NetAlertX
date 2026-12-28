"""Comprehensive tests for server/api_server/mcp_adapter.py."""

from __future__ import annotations

import json
import os
import sys
import tempfile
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
os.environ.setdefault("NETALERTX_TMP", os.path.join(_BOOT_DIR, "tmp"))
os.environ.setdefault("NETALERTX_LOG", os.path.join(_BOOT_DIR, "log"))

_REPO_ROOT = Path(__file__).resolve().parents[2]
for _p in (str(_REPO_ROOT / "server"), str(_REPO_ROOT / "server" / "plugins")):
    if _p not in sys.path:
        sys.path.insert(0, _p)

import api_server.mcp_adapter as mcp_adapter  # noqa: E402
from api_server.mcp_adapter import MCP_ADAPTER, PURGE_STORE, ToolNotFoundError  # noqa: E402
from db.db_helper import json_obj  # noqa: E402

with warnings.catch_warnings():
    warnings.simplefilter("ignore", DeprecationWarning)
    from initialise import read_config_file  # noqa: E402


@pytest.fixture
def nax_env(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    data_dir = tmp_path / "data"
    tmp_dir = tmp_path / "tmp"
    log_dir = tmp_path / "log"
    (data_dir / "config").mkdir(parents=True)
    (tmp_dir / "api").mkdir(parents=True)
    log_dir.mkdir(parents=True)

    conf_path = data_dir / "config" / "app.conf"
    # Multi-line list + trailing comment WITHOUT trailing newline
    conf_path.write_text("# NetAlertX config\nSCAN_SUBNETS = [\n  '192.168.1.0/24'\n]\n#---IMPORTANT INFO---#", encoding="utf-8")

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
                "setKey": "SCAN_SUBNETS", "setName": "Subnets", "setGroup": "General",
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
    monkeypatch.setenv("NETALERTX_TMP", str(tmp_dir))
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
    repo.getByStatus.side_effect = lambda s: all_devs if s == "connected" else []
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
    import conf
    import helper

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
    ev.getEvents.return_value = [{"eveMac": "aa:bb:cc:dd:ee:01", "eveEventType": "Down"}]
    monkeypatch.setattr(mcp_adapter, "DeviceInstance", lambda: repo)
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    monkeypatch.setattr(mcp_adapter, "get_sessions", lambda mac=None, start_date=None: {"success": True, "sessions": [{"sesMac": mac}, {"sesMac": "b"}, {"sesMac": "c"}]})
    monkeypatch.setattr(mcp_adapter, "get_unread_notifications", lambda: [])
    monkeypatch.setattr(mcp_adapter, "read_notifications_file", lambda: [])
    monkeypatch.setattr(mcp_adapter, "mark_all_notifications_read", lambda: {"ok": True})

    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "events", "target": "CoreSwitch"})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "down_alerts"})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "sessions", "limit": 2})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "notifications"})["isError"] is False
    assert MCP_ADAPTER.call_tool("investigate_events", {"scope": "mark_read"})["isError"] is False

    # Log jail: valid vs traversal
    log_res = MCP_ADAPTER.call_tool("investigate_events", {"scope": "logs", "log_name": "app.log", "limit": 5})
    assert log_res["isError"] is False
    assert "leak999" not in log_res["content"][0]["text"]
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
        "updates": {"UI_LANG": "en'us", "SCAN_CYCLE": 10, "ALERT_ENABLED": False, "SCAN_SUBNETS": ["10.0.0.0/24"]},
    })
    assert ok_res["isError"] is False
    parsed = read_config_file(nax_env["conf"])
    assert parsed["UI_LANG"] == "en{s-quote}us"
    assert parsed["SCAN_CYCLE"] == 10
    assert parsed["ALERT_ENABLED"] is False
    assert parsed["SCAN_SUBNETS"] == ["10.0.0.0/24"]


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
    ev = MagicMock()
    ev.getEvents.return_value = [{"eveMac": "AA:BB:CC:DD:EE:01", "eveDateTime": "2099-01-01 00:00:00", "eveEventType": "Connected"}]
    monkeypatch.setattr(mcp_adapter, "EventInstance", lambda: ev)
    ev_res = MCP_ADAPTER.call_tool("investigate_events", {"scope": "events"})
    assert ev_res["isError"] is False
    assert "CoreSwitch" in ev_res["content"][0]["text"]

    child_upper = {
        "devMac": "aa:bb:cc:dd:ee:99",
        "devName": "UpperParentChild",
        "devLastIP": "192.168.1.99",
        "devParentMAC": "AA:BB:CC:DD:EE:01",
        "devStatus": "online",
    }
    repo.getAll.return_value = [*repo.getAll.return_value, child_upper]
    dev_res = MCP_ADAPTER.call_tool("devices", {"target": "UpperParentChild"})
    assert dev_res["isError"] is False
    assert "CoreSwitch (AA:BB:CC:DD:EE:01)" in dev_res["content"][0]["text"]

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

"""Unit tests for api_server.mcp_helpers."""

from __future__ import annotations

import threading
import time
from unittest.mock import MagicMock

import pytest

from api_server.mcp_helpers import (
    PendingPurgeStore,
    clean_text,
    dump_compact_yaml,
    prune_empty,
    redact_secrets,
    resolve_device,
)


class TestPruneEmpty:
    def test_preserves_falsy_numbers_and_bools(self):
        data = {
            "zero": 0,
            "zero_f": 0.0,
            "false_b": False,
            "true_b": True,
            "none_v": None,
            "empty_s": "",
            "empty_l": [],
            "empty_d": {},
            "df": "dont_force",
            "def": "default",
            "unk": "(unknown)",
            "nested": {"a": 0, "b": "", "c": [None, "default", 1]},
        }
        assert prune_empty(data) == {
            "zero": 0,
            "zero_f": 0.0,
            "false_b": False,
            "true_b": True,
            "nested": {"a": 0, "c": [1]},
        }

    def test_scalars_and_tuples(self):
        assert prune_empty(0) == 0
        assert prune_empty(False) is False
        assert prune_empty(None) is None
        assert prune_empty("dont_force") is None
        assert prune_empty(("a", "", None, 0)) == ["a", 0]


class TestDumpCompactYaml:
    def test_empty_returns_braces_or_brackets(self):
        assert dump_compact_yaml({}) == "{}"
        assert dump_compact_yaml([]) == "[]"
        assert dump_compact_yaml({"a": None, "b": ""}) == "{}"

    def test_quoting_and_scalars(self):
        out = dump_compact_yaml({
            "mac": "aa:bb:cc:dd:ee:ff",
            "ip": "192.168.1.5",
            "num_str": "123",
            "bool_str": "true",
            "yes_str": "Yes",
            "special": "a#b",
            "ws": " lead",
            "flag": True,
            "count": 0,
        })
        assert 'mac: "aa:bb:cc:dd:ee:ff"' in out
        assert "ip: 192.168.1.5" in out
        assert 'num_str: "123"' in out
        assert 'bool_str: "true"' in out
        assert 'yes_str: "Yes"' in out
        assert 'special: "a#b"' in out
        assert 'ws: " lead"' in out
        assert "flag: true" in out
        assert "count: 0" in out

    def test_inline_list_and_summary_rows_and_multiline(self):
        out = dump_compact_yaml({
            "tags": ["lan", "iot"],
            "rows": [
                {"mac": "aa:bb:cc:dd:ee:ff", "ip": "192.168.1.5", "status": "online", "name": "Router"},
            ],
            "notes": "line1\nline2",
        })
        assert "tags: [lan, iot]" in out
        assert '- {mac: "aa:bb:cc:dd:ee:ff", ip: 192.168.1.5, status: online, name: Router}' in out
        assert "notes: |\n  line1\n  line2" in out

    def test_long_list_falls_back_to_block(self):
        long_items = [f"item_{i}_" + "x" * 20 for i in range(6)]
        out = dump_compact_yaml({"items": long_items})
        assert "items:\n  - item_0_" in out

    def test_nested_dicts_and_multiline_list_items(self):
        out = dump_compact_yaml({
            "nested": {"a": 1, "b": False, "c": None},
            "multi": ["line1\nline2", {"k1": "v1", "k2": "v2", "k3": "v3", "k4": "v4", "k5": "v5", "k6": "v6", "k7": "v7"}],
        })
        assert "nested:\n  a: 1\n  b: false" in out
        assert "  - |\n    line1\n    line2" in out
        assert "- k1: v1" in out

    def test_multiline_indented_blank_lines_and_control_chars(self):
        out = dump_compact_yaml({
            "indented": "  indented\nnormal",
            "blank_mid": "a\n\nb",
            "ctrl": "a\r\nb\x00c",
            "items": ["  lead\nline2", "x\r\ny"],
        })
        assert "indented: |2\n    indented\n  normal" in out
        assert "blank_mid: |\n  a\n\n  b" in out
        assert 'ctrl: "a\\r\\nb\\u0000c"' in out
        assert "  - |2\n      lead\n    line2" in out
        assert '  - "x\\r\\ny"' in out


class TestCleanText:
    def test_strips_html_scripts_uris_and_truncates(self):
        assert clean_text(None) == ""
        raw = '<span class="text-yellow">&#9733</span>&nbsp;Router<script>alert(1)</script><style>body{}</style>'
        assert clean_text(raw) == "Router"
        assert clean_text("<svg><title>evil</title></svg>Safe") == "Safe"
        assert clean_text("jav\x00ascript:alert(1) on\x00click=evil() data:text/html,hi  hello\r\n\tworld", max_len=50) == "evil() hello\n\tworld"
        assert clean_text("a" * 600, max_len=50) == "a" * 50


class TestRedactSecrets:
    def test_redacts_urls_queries_headers_and_assignments(self):
        assert redact_secrets(None) == ""
        tok = "t_" + "sample123"
        pw = "p_" + "sample456"
        url = f"https://admin:{pw}@example.com/api?token={tok}&ok=1"
        res = redact_secrets(url)
        assert pw not in res
        assert tok not in res
        assert "https://admin:<redacted>@example.com/api?token=<redacted>&ok=1" == res

        hdr = f"Authorization: Bearer {tok}"
        assert redact_secrets(hdr) == "Authorization: Bearer <redacted>"

        cfg = f"API_TOKEN={tok} MY_PASS='{pw}'"
        red_cfg = redact_secrets(cfg)
        assert tok not in red_cfg
        assert pw not in red_cfg
        assert "API_TOKEN=<redacted>" in red_cfg
        assert "MY_PASS='<redacted>'" in red_cfg

        json_cfg = f'{{"API_TOKEN": "{tok}", "ok": 1}}'
        assert redact_secrets(json_cfg) == '{"API_TOKEN": "<redacted>", "ok": 1}'

        mqtt = f"mqtt://user:{pw}@broker.lan:1883"
        assert redact_secrets(mqtt) == "mqtt://user:<redacted>@broker.lan:1883"

    def test_redacts_bare_keys_json_and_composite_bearer(self):
        sec = "sec" + "ret123"
        comp = "nax:" + "composite_" + sec + "|123"
        assert redact_secrets(f"PASSWORD={sec} PASS={sec} TOKEN={sec} SECRET={sec}") == (
            "PASSWORD=<redacted> PASS=<redacted> TOKEN=<redacted> SECRET=<redacted>"
        )
        assert redact_secrets(f'{{"password": "{sec}", "token": "{sec}"}}') == (
            '{"password": "<redacted>", "token": "<redacted>"}'
        )
        assert redact_secrets(f"Authorization: Bearer {comp}") == "Authorization: Bearer <redacted>"
        assert redact_secrets(f"Authorization: Basic {comp}") == "Authorization: Basic <redacted>"
        assert redact_secrets(f'{{"password": "{sec} with spaces, ok"}}') == '{"password": "<redacted>"}'
        assert redact_secrets(f"SMTP_PASS='{sec} two words'") == "SMTP_PASS='<redacted>'"
        assert redact_secrets("BYPASS=0") == "BYPASS=0"


class TestResolveDevice:
    def _repo(self):
        repo = MagicMock()
        rows = [
            {"devMac": "aa:bb:cc:dd:ee:01", "devName": "<span>Router</span>", "devFQDN": "router.lan", "devLastIP": "192.168.1.1", "devPresentLastScan": 1},
            {"devMac": "aa:bb:cc:dd:ee:02", "devName": "NAS", "devFQDN": "nas.lan", "devLastIP": "192.168.1.10", "devPresentLastScan": 0},
            {"devMac": "aa:bb:cc:dd:ee:03", "devName": "NAS", "devFQDN": "nas2.lan", "devLastIP": "192.168.1.10", "devPresentLastScan": 0},
        ]
        repo.getAll.return_value = rows
        repo.getLatest.return_value = rows[0]
        repo.getDeviceData.side_effect = lambda m: next((r for r in rows if r["devMac"] == m), None)
        repo.getByMac.return_value = None
        return repo

    def test_invalid_and_latest(self):
        repo = self._repo()
        assert resolve_device("", repo)["error"] == "invalid_target"
        assert resolve_device("latest", repo, allow_latest=False)["error"] == "latest_not_allowed"
        res = resolve_device("LATEST", repo)
        assert res["ok"] is True and res["matched_by"] == "latest"

    def test_mac_ip_name_and_substring(self):
        repo = self._repo()
        assert resolve_device("AA-BB-CC-DD-EE-01", repo)["matched_by"] == "mac"
        assert resolve_device("aa:bb:cc:dd:ee:99", repo)["error"] == "device_not_found"
        assert resolve_device("192.168.1.1", repo)["matched_by"] == "ip"
        amb_ip = resolve_device("192.168.1.10", repo)
        assert amb_ip["error"] == "ambiguous_target" and len(amb_ip["candidates"]) == 2
        assert resolve_device("Router", repo)["matched_by"] == "name"
        assert resolve_device("NAS", repo)["error"] == "ambiguous_target"
        assert resolve_device("nas2", repo)["matched_by"] == "substring"
        assert resolve_device("nas", repo)["error"] == "ambiguous_target"
        assert resolve_device("192.168.1.254", repo)["error"] == "device_not_found"
        assert resolve_device("nonexistent", repo)["error"] == "device_not_found"

        repo.getLatest.return_value = None
        assert resolve_device("latest", repo)["error"] == "device_not_found"

    def test_ipv6_internet_ip_ties_and_candidate_cap(self):
        repo = MagicMock()
        rows = [
            {"devMac": "internet", "devName": "Internet", "devLastIP": "1.1.1.1", "devPresentLastScan": 1},
            {"devMac": "aa:00:00:00:00:01", "devName": "V6", "devPrimaryIPv6": "fe80:0:0:0:0:0:0:1", "devPresentLastScan": 1},
            {"devMac": "aa:00:00:00:00:02", "devName": "TieOn", "devLastIP": "10.0.0.5", "devPresentLastScan": 1},
            {"devMac": "aa:00:00:00:00:03", "devName": "TieOff", "devLastIP": "10.0.0.5", "devPresentLastScan": 0},
            {"devMac": "aa:00:00:00:00:04", "devName": "DupOn1", "devLastIP": "10.0.0.6", "devPresentLastScan": 1},
            {"devMac": "aa:00:00:00:00:05", "devName": "DupOn2", "devLastIP": "10.0.0.6", "devPresentLastScan": 1},
        ] + [
            {"devMac": f"bb:00:00:00:00:0{i}", "devName": f"Cam{i}", "devLastIP": f"10.0.1.{i}", "devPresentLastScan": 1}
            for i in range(6)
        ]
        repo.getAll.return_value = rows
        repo.getDeviceData.side_effect = lambda m: next((r for r in rows if r["devMac"] == m), None)
        repo.getByMac.return_value = None

        assert resolve_device("internet", repo)["matched_by"] == "mac"
        assert resolve_device("FE80::1", repo)["matched_by"] == "ip"
        assert resolve_device("10.0.0.5", repo)["device"]["devMac"] == "aa:00:00:00:00:02"
        assert resolve_device("10.0.0.6", repo)["error"] == "ambiguous_target"
        cam_amb = resolve_device("Cam", repo)
        assert cam_amb["error"] == "ambiguous_target" and len(cam_amb["candidates"]) == 5

    def test_sentinel_guard_hydration_all_steps_and_name_online_tie(self):
        repo = MagicMock()
        rows = [
            {"devMac": "aa:11:22:33:44:01", "devName": "Router", "devLastIP": "192.168.1.1", "devPresentLastScan": 1},
            {"devMac": "aa:11:22:33:44:02", "devName": "Printer", "devLastIP": "192.168.1.2", "devPresentLastScan": 1},
            {"devMac": "aa:11:22:33:44:03", "devName": "Printer", "devLastIP": "192.168.1.3", "devPresentLastScan": 0},
            {"devMac": "aa:11:22:33:44:04", "devName": "(unknown)", "devFQDN": "unk.lan", "devLastIP": "192.168.1.4", "devPresentLastScan": 1},
        ]
        repo.getAll.return_value = rows
        repo.getLatest.return_value = rows[0]
        repo.getDeviceData.side_effect = lambda m: {**next(r for r in rows if r["devMac"] == m), "hydrated": True}
        repo.getByMac.return_value = None

        assert resolve_device("(unknown)", repo)["error"] == "invalid_target"
        assert resolve_device("dont_force", repo)["error"] == "invalid_target"
        assert resolve_device("default", repo)["error"] == "invalid_target"

        assert resolve_device("latest", repo)["device"]["hydrated"] is True
        assert resolve_device("aa:11:22:33:44:01", repo)["device"]["hydrated"] is True
        assert resolve_device("192.168.1.1", repo)["device"]["hydrated"] is True
        prn = resolve_device("Printer", repo)
        assert prn["ok"] is True and prn["matched_by"] == "name" and prn["device"]["devMac"] == "aa:11:22:33:44:02"
        assert prn["device"]["hydrated"] is True
        sub = resolve_device("unk", repo)
        assert sub["ok"] is True and sub["matched_by"] == "substring" and sub["device"]["hydrated"] is True
        assert resolve_device("unknown", repo)["error"] == "device_not_found"


class TestPendingPurgeStore:
    def test_issue_consume_and_replay_protection(self):
        store = PendingPurgeStore(max_pending=2, ttl_seconds=60)
        c1 = store.issue("delete", "aa:bb:cc:dd:ee:01", "sess1", "summary")
        assert c1["confirm_phrase"] == "PURGE delete aa:bb:cc:dd:ee:01"

        bad_sess = store.consume(c1["request_id"], c1["confirm_phrase"], "delete", "aa:bb:cc:dd:ee:01", "sess2")
        assert bad_sess["ok"] is False and bad_sess["error"] == "mismatch"

        ok = store.consume(c1["request_id"], c1["confirm_phrase"], "delete", "aa:bb:cc:dd:ee:01", "sess1")
        assert ok["ok"] is True

        replay = store.consume(c1["request_id"], c1["confirm_phrase"], "delete", "aa:bb:cc:dd:ee:01", "sess1")
        assert replay["ok"] is False and replay["error"] == "not_found"

    def test_ttl_expiry_and_eviction(self):
        store = PendingPurgeStore(max_pending=2, ttl_seconds=0)
        c1 = store.issue("delete", "m1", "s1")
        time.sleep(0.01)
        exp = store.consume(c1["request_id"], c1["confirm_phrase"], "delete", "m1", "s1")
        assert exp["ok"] is False and exp["error"] == "expired"

        store2 = PendingPurgeStore(max_pending=2, ttl_seconds=60)
        a = store2.issue("d", "1", "s")
        store2.issue("d", "2", "s")
        store2.issue("d", "3", "s")
        assert store2.consume(a["request_id"], a["confirm_phrase"], "d", "1", "s")["error"] == "not_found"

    def test_thread_safety(self):
        store = PendingPurgeStore(max_pending=64, ttl_seconds=60)
        results = []

        def worker(i: int) -> None:
            c = store.issue("purge", f"m{i}", "s")
            results.append(store.consume(c["request_id"], c["confirm_phrase"], "purge", f"m{i}", "s")["ok"])

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(10)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert all(results) and len(results) == 10

    def test_bounds_non_string_safety_and_sig_stripped(self):
        with pytest.raises(ValueError):
            PendingPurgeStore(max_pending=0)
        with pytest.raises(ValueError):
            PendingPurgeStore(ttl_seconds=-1)
        store = PendingPurgeStore(max_pending=4, ttl_seconds=60)
        c1 = store.issue("delete", "m1", "s1")
        assert store.consume(None, c1["confirm_phrase"], "delete", "m1", "s1")["error"] == "invalid_input"
        assert store.consume(c1["request_id"], 123, "delete", "m1", "s1")["error"] == "invalid_input"
        ok = store.consume(c1["request_id"], c1["confirm_phrase"], "delete", "m1", "s1")
        assert ok["ok"] is True and "sig" not in ok["entry"]

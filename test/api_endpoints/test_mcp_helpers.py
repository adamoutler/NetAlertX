"""Unit tests for api_server.mcp_helpers."""

from __future__ import annotations

import threading
import time
from unittest.mock import MagicMock

import pytest

try:
    import yaml
except ModuleNotFoundError:
    yaml = None

from api_server.mcp_helpers import (
    PendingPurgeStore,
    clean_text,
    device_write_lock,
    device_write_locks,
    dump_compact_yaml,
    prune_empty,
    redact_and_clean,
    redact_secrets,
    resolve_device,
    strip_ansi,
    topology_write_lock,
)


class TestPruneEmpty:
    def test_preserves_falsy_numbers_and_bools(self):
        """Verify prune_empty removes sentinels and empty containers while keeping 0 and bools."""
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

    def test_preserves_empty_result_list_keys_only_when_list(self):
        """Verify prune_empty retains designated empty result keys only when they are lists."""
        data = {
            "items": [],
            "lines": [],
            "sessions": [],
            "unread": [],
            "all": [],
            "valid_choices": [],
            "candidates": [],
            "tags": [],
        }
        assert prune_empty(data) == {
            "items": [],
            "lines": [],
            "sessions": [],
            "unread": [],
            "all": [],
            "valid_choices": [],
            "candidates": [],
        }
        assert prune_empty({"candidates": None, "items": "", "lines": {}}) == {}

    def test_scalars_and_tuples(self):
        """Verify prune_empty handles scalar values, sentinels, and tuple conversion."""
        assert prune_empty(0) == 0
        assert prune_empty(False) is False
        assert prune_empty(None) is None
        assert prune_empty("dont_force") is None
        assert prune_empty(("a", "", None, 0)) == ["a", 0]


class TestDumpCompactYaml:
    def test_empty_returns_braces_or_brackets(self):
        """Verify dump_compact_yaml emits {} or [] for fully pruned inputs."""
        assert dump_compact_yaml({}) == "{}"
        assert dump_compact_yaml([]) == "[]"
        assert dump_compact_yaml({"a": None, "b": ""}) == "{}"
        assert dump_compact_yaml({"items": [], "tags": []}) == "items: []"

    def test_quoting_and_scalars(self):
        """Verify Compact YAML quotes ambiguous, special, whitespace, underscore-numeric, and Unicode line-separator scalars."""
        out = dump_compact_yaml({
            "mac": "aa:bb:cc:dd:ee:ff",
            "ip": "192.168.1.5",
            "num_str": "123",
            "u_int": "1_000",
            "u_float": "1_000.5",
            "u_neg": "-2_500",
            "u_exp": "1_0e2",
            "bool_str": "true",
            "yes_str": "Yes",
            "special": "a#b",
            "ws": " lead",
            "flag": True,
            "count": 0,
        })
        assert 'u_int: "1_000"' in out
        assert 'u_float: "1_000.5"' in out
        assert 'u_neg: "-2_500"' in out
        assert 'u_exp: "1_0e2"' in out
        assert 'mac: "aa:bb:cc:dd:ee:ff"' in out
        assert "ip: 192.168.1.5" in out
        assert 'num_str: "123"' in out
        assert 'bool_str: "true"' in out
        assert 'yes_str: "Yes"' in out
        assert 'special: "a#b"' in out
        assert 'ws: " lead"' in out
        assert "flag: true" in out
        assert "count: 0" in out
        uni = dump_compact_yaml({"name": "Desk\u2028next", "note": "A\u2029B"})
        assert '"Desk\\u2028next"' in uni
        assert '"A\\u2029B"' in uni

    @pytest.mark.skipif(yaml is None, reason="PyYAML not installed")
    def test_underscore_numeric_scalars_roundtrip_as_strings(self):
        """Parse Compact YAML output with PyYAML and verify numeric-looking scalars remain strings."""
        payload = {
            "u_int": "1_000",
            "u_float": "1_000.5",
            "u_neg": "-2_500",
            "u_exp": "1_0e2",
            "num_str": "123",
            "trail_dot": "1.",
            "plus_trail_dot": "+1.",
            "dot_exp": "1.e2",
            "plus_inf": "+.inf",
            "plus_inf_cap": "+.Inf",
            "minus_inf": "-.inf",
            "nan_str": ".nan",
            "plus_nan": "+.nan",
            "nel": "a\u0085b",
            "nel_multi": "a\u0085b\nc",
            "del_ch": "a\x7fb",
            "ls": "Desk\u2028next",
            "ls_multi": "a\u2028b\nc",
            "ps": "A\u2029B",
            "mac": "aa:bb:cc:dd:ee:ff",
            "flag": True,
            "count": 0,
        }
        dumped = dump_compact_yaml(payload)
        for raw_bad in ("\u0085", "\u2028", "\u2029", "\x7f"):
            assert raw_bad not in dumped
        parsed = yaml.safe_load(dumped)
        assert parsed == payload
        for key in (
            "u_int", "u_float", "u_neg", "u_exp", "num_str", "trail_dot", "plus_trail_dot",
            "dot_exp", "plus_inf", "plus_inf_cap", "minus_inf", "nan_str", "plus_nan",
            "nel", "nel_multi", "del_ch", "ls", "ls_multi", "ps", "mac",
        ):
            assert type(parsed[key]) is str
        assert type(parsed["flag"]) is bool
        assert type(parsed["count"]) is int

    def test_inline_list_and_summary_rows_and_multiline(self):
        """Verify inline lists, compact summary dict rows, and multiline block scalars."""
        out = dump_compact_yaml({
            "tags": ["lan", "iot"],
            "rows": [
                {"mac": "aa:bb:cc:dd:ee:ff", "ip": "192.168.1.5", "status": "online", "name": "Router"},
            ],
            "notes": "line1\nline2",
        })
        assert "tags: [lan, iot]" in out
        assert '- {mac: "aa:bb:cc:dd:ee:ff", ip: 192.168.1.5, status: online, name: Router}' in out
        assert "notes: |-\n  line1\n  line2" in out

    def test_long_list_falls_back_to_block(self):
        """Verify lists exceeding the inline width threshold emit block YAML items."""
        long_items = [f"item_{i}_" + "x" * 20 for i in range(6)]
        out = dump_compact_yaml({"items": long_items})
        assert "items:\n  - item_0_" in out

    def test_nested_dicts_and_multiline_list_items(self):
        """Verify nested mappings and multiline or wide dict list items format cleanly."""
        out = dump_compact_yaml({
            "nested": {"a": 1, "b": False, "c": None},
            "multi": ["line1\nline2", {"k1": "v1", "k2": "v2", "k3": "v3", "k4": "v4", "k5": "v5", "k6": "v6", "k7": "v7"}],
        })
        assert "nested:\n  a: 1\n  b: false" in out
        assert "  - |-\n    line1\n    line2" in out
        assert "- k1: v1" in out

    def test_multiline_indented_blank_lines_and_control_chars(self):
        """Verify indented block indicators, preserved blank lines, and JSON-quoted control chars."""
        out = dump_compact_yaml({
            "indented": "  indented\nnormal",
            "blank_mid": "a\n\nb",
            "ctrl": "a\r\nb\x00c",
            "items": ["  lead\nline2", "x\r\ny"],
        })
        assert "indented: |2-\n    indented\n  normal" in out
        assert "blank_mid: |-\n  a\n\n  b" in out
        assert 'ctrl: "a\\r\\nb\\u0000c"' in out
        assert "  - |2-\n      lead\n    line2" in out
        assert '  - "x\\r\\ny"' in out

    @pytest.mark.skipif(yaml is None, reason="PyYAML not installed")
    def test_multiline_roundtrip_with_following_fields_and_trailing_blank_lines(self):
        """Verify multiline strings round-trip identically with following fields and trailing blank lines."""
        cases = [
            {"notes": "a\nb", "other": "tail"},
            {"notes": "a\nb"},
            {"value": "line1\nline2\n", "type": "string"},
            {"value": "line1\nline2\n\n", "type": "string"},
            {"lead": "\nleading", "indent": "  indented\nnormal", "space_line": "  \nsecond", "only_nl": "\n\n", "other": "tail"},
            {"items": ["a\nb", "c\nd\n\n", "  lead\nline2", "tail"]},
        ]
        for obj in cases:
            assert yaml.safe_load(dump_compact_yaml(obj)) == obj


class TestCleanText:
    def test_strips_html_scripts_uris_and_truncates(self):
        """Verify clean_text strips badges, scripts, SVGs, dangerous URIs, and truncates."""
        assert clean_text(None) == ""
        raw = '<span class="text-yellow">&#9733</span>&nbsp;Router<script>alert(1)</script><style>body{}</style>'
        assert clean_text(raw) == "Router"
        assert clean_text("<svg><title>evil</title></svg>Safe") == "Safe"
        assert clean_text("jav\x00ascript:alert(1) on\x00click=evil() data:text/html,hi  hello\r\n\tworld", max_len=50) == "evil() hello\nworld"
        assert clean_text("a" * 600, max_len=50) == "a" * 50

    def test_strip_ansi_and_control_ordering(self):
        """Verify strip_ansi and clean_text remove CSI/OSC/entity ANSI and control characters."""
        assert strip_ansi(None) == ""
        assert strip_ansi(123) == "123"
        assert strip_ansi("\x1b[35m\x1b[1m[Config]\x1b[0m") == "[Config]"
        assert strip_ansi("\x1b]0;title\x07ok\x1b]2;st\x1b\\!") == "ok!"
        assert strip_ansi("\x1bMup\x1b_app") == "upapp"
        assert strip_ansi("&#x1b;[31mEntityAnsi&#27;[0m") == "EntityAnsi"
        assert clean_text("\x1b[31mred\x1b[0m\x85\x9f line1 \r\n \t line2  ") == "red line1\nline2"
        assert clean_text("Root switch \x07\nline2") == "Root switch\nline2"
        assert clean_text("&#7;&#x1b;[31mAlert\x1b[0m") == "Alert"
        assert clean_text("\x9b31mC1Alert\x9b0m") == "C1Alert"
        assert "\u0007" not in dump_compact_yaml({"comments": clean_text("Root switch \x07\nline2")})
        yaml_out = dump_compact_yaml({"msg": clean_text("line1  \r\n  line2\t ")})
        assert yaml_out == "msg: |-\n  line1\n  line2"


class TestRedactSecrets:
    def test_redacts_urls_queries_headers_and_assignments(self):
        """Verify redact_secrets scrubs URL userinfo, query tokens, auth headers, and assignments."""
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

    def test_redact_and_clean_preserves_redaction_across_tags_entities_and_truncation(self):
        """Verify redact_and_clean decodes entities first, keeps tag-boundary protection, and truncates last."""
        assert redact_and_clean(None) == ""
        assert len(clean_text("x" * 600, None)) == 600
        long_q = f'token="{"s" * 90}"'
        assert redact_and_clean(long_q, 80) == 'token="<redacted>"'
        assert redact_and_clean(long_q, None) == 'token="<redacted>"'
        assert redact_and_clean("x<br>token=abc123", 80) == "xtoken=<redacted>"
        assert redact_and_clean("token&#61;ent_secret_99", 80) == "token=<redacted>"
        assert redact_and_clean("<b>tok</b>en=split_secret_99", 80) == "token=<redacted>"
        shifted = f'{"a" * 65} token="{"z" * 50}"'
        shifted_out = redact_and_clean(shifted, 80)
        assert "z" * 5 not in shifted_out and len(shifted_out) == 80
        # Paired plain and HTML-entity-encoded Bearer and Basic credentials (Review #13 Thread 34)
        for sample in (
            "Authorization: Bearer plain_cred_123",
            "Authorization: Bearer &#65;credential_tail_987",
            "Authorization: Bearer &amp;#65;credential_tail_987",
            "Authorization: Bearer abc<b>def</b>ghi_tail",
            "Authorization: Bearer <b>&#65;</b>credential_tail_987",
        ):
            out = redact_and_clean(sample, 80)
            assert out == "Authorization: Bearer <redacted>", (sample, out)
        for sample in (
            "Authorization: Basic plain_basic_456",
            "Authorization: Basic &#65;credential_tail_987",
            "Authorization: Basic &amp;#65;credential_tail_987",
            "Authorization: Basic <b>&#65;</b>credential_tail_987",
        ):
            out = redact_and_clean(sample, 80)
            assert out == "Authorization: Basic <redacted>", (sample, out)
        assert redact_and_clean("x<br>token=abc<b>def</b>ghi ok", 80) == "xtoken=<redacted> ok"
        assert redact_and_clean("https://admin:pw123@example.com/api?token=tok456&ok=1", 80) == (
            "https://admin:<redacted>@example.com/api?token=<redacted>&ok=1"
        )

    def test_redacts_bare_keys_json_and_composite_bearer(self):
        """Verify redact_secrets scrubs bare key names, JSON strings, and composite bearer tokens."""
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

    def test_redacts_notification_uris_expanded_query_and_ansi_wrapped(self):
        """Verify redact_secrets scrubs notification URIs, query params, and ANSI-stripped tokens."""
        apprise = "mailto://user@host?from=a&pass=pw_demo_123&pwd=pw_demo_456&api_key=tok_demo_123&auth=tok_demo_456"
        red_apprise = redact_secrets(apprise)
        assert "pw_demo_123" not in red_apprise
        assert "pw_demo_456" not in red_apprise
        assert "tok_demo_123" not in red_apprise
        assert "tok_demo_456" not in red_apprise
        assert "pass=<redacted>&pwd=<redacted>&api_key=<redacted>&auth=<redacted>" in red_apprise

        assert redact_secrets("tgram://tok_demo_123/chat_1") == "tgram://<redacted>"
        assert redact_secrets("discord://wh_demo_123/tok_demo_123") == "discord://<redacted>"
        assert redact_secrets("slack://tok_demo_123/chan") == "slack://<redacted>"
        assert redact_secrets("https://api.telegram.org/bot12345:tok_demo_123/sendMessage") == (
            "https://api.telegram.org/bot<redacted>/sendMessage"
        )
        assert redact_secrets(strip_ansi("API_TOKEN=\x1b[32mtok_demo_123\x1b[0m")) == "API_TOKEN=<redacted>"

    def test_redacts_with_value_override_and_plugin_option_logs(self):
        """Verify redact_secrets scrubs prose with-value overrides and nested token assignments."""
        # Real initialise.py:720 override lines (incl. spaces, SYNC_encryption_key, TELEGRAM_URL)
        assert redact_secrets("15:03:42 [Config] Setting override API_TOKEN with value: tok_demo_99") == (
            "15:03:42 [Config] Setting override API_TOKEN with value: <redacted>"
        )
        assert redact_secrets("15:03:42 [Config] Setting override SYNC_encryption_key with value: enc key demo") == (
            "15:03:42 [Config] Setting override SYNC_encryption_key with value: <redacted>"
        )
        assert redact_secrets("15:03:42 [Config] Setting override TELEGRAM_URL with value: 123456:tok_demo_bot") == (
            "15:03:42 [Config] Setting override TELEGRAM_URL with value: <redacted>"
        )
        # Real omada_sdn_openapi/script.py:312,333 lines (quoted key + multi-word + AccessToken=)
        assert redact_secrets("Initialized option 'password' with value: 'demo phrase val'") == (
            "Initialized option 'password' with value: <redacted>"
        )
        assert redact_secrets('Initialized option "client_secret" with value: cs_demo_123') == (
            'Initialized option "client_secret" with value: <redacted>'
        )
        assert redact_secrets("Generated headers: {'Authorization': 'AccessToken=omada_demo_99'}") == (
            "Generated headers: {'Authorization': 'AccessToken=<redacted>'}"
        )
        # Multiline buffer: scrubs only the secret line and leaves non-secret lines untouched
        multi = (
            "15:03:42 [Config] Setting override SMTP_PASS with value: pw_demo_99\n"
            "15:03:42 [Config] Setting override SCAN_SUBNETS with value: ['192.168.1.0/24']\n"
            "15:03:42 [Plugin utils]  display_name :  Set password"
        )
        assert redact_secrets(multi) == (
            "15:03:42 [Config] Setting override SMTP_PASS with value: <redacted>\n"
            "15:03:42 [Config] Setting override SCAN_SUBNETS with value: ['192.168.1.0/24']\n"
            "15:03:42 [Plugin utils]  display_name :  Set password"
        )


class TestResolveDevice:
    def test_redact_secrets_linear_time_and_nested_assignments(self):
        """Verify secret-key matching runs in linear time and still catches nested secret assignments."""
        payload = ("A_TOKEN" * 4000) + "X"
        t0 = time.monotonic()
        assert redact_secrets(payload) == payload
        assert (time.monotonic() - t0) < 0.1
        assert redact_secrets('msg="token=secret123"') == 'msg="token=<redacted>"'
        assert redact_secrets("BYPASS=0") == "BYPASS=0"
        camel = redact_and_clean('{"apiToken":"tok_camel_123","sessionToken":"sess_camel_456"}', None)
        assert "tok_camel_123" not in camel and "sess_camel_456" not in camel and camel.count("<redacted>") == 2
        # PR #5 Thread 5093211148: password-only and user+password URLs redact without altering path @
        assert redact_secrets("redis://:pw_only_123@cache.lan:6379") == "redis://:<redacted>@cache.lan:6379"
        assert redact_secrets("redis://user:pw_user_123@cache.lan:6379") == "redis://user:<redacted>@cache.lan:6379"
        assert redact_secrets("http://example.com:8080/path@x") == "http://example.com:8080/path@x"
        # PR #5 Thread 5093211154: hyphenated and prefixed camelCase secret keys vs non-secret keys
        assert redact_and_clean("x-api-key: hdr_key_123", None) == "x-api-key: <redacted>"
        assert redact_and_clean('"my-api-key": "json_key_123"', None) == '"my-api-key": "<redacted>"'
        assert redact_and_clean("smtpPassword=mail_pw_123 clientSecret=cs_123 myApiKey=ak_123", None) == (
            "smtpPassword=<redacted> clientSecret=<redacted> myApiKey=<redacted>"
        )
        assert redact_and_clean("monkey=banana foreignKey=abc BYPASS=0", None) == (
            "monkey=banana foreignKey=abc BYPASS=0"
        )
        # PR #5 Thread 5093691638: CLI-prefixed secret flags and hyphenated keys redact cleanly
        assert redact_and_clean("--password=demo_value", None) == "--password=<redacted>"
        assert redact_and_clean("--api-token=demo_value", None) == "--api-token=<redacted>"
        assert redact_and_clean("-password=demo_value", None) == "-password=<redacted>"
        assert redact_and_clean("my-password=demo_value", None) == "my-password=<redacted>"
        assert redact_and_clean('{"--password": "demo_value"}', None) == '{"--password": "<redacted>"}'
        assert redact_and_clean('cmd="curl --api-token=secret123 --user=bob"', None) == (
            'cmd="curl --api-token=<redacted> --user=bob"'
        )
        assert redact_and_clean("--monkey=banana --foreignKey=abc --bypass=0", None) == (
            "--monkey=banana --foreignKey=abc --bypass=0"
        )

    def _repo(self):
        """Return a mock device repository populated with sample router and duplicate NAS rows."""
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
        """Verify resolve_device handles invalid input, latest_not_allowed, and latest lookup."""
        repo = self._repo()
        assert resolve_device("", repo)["error"] == "invalid_target"
        assert resolve_device("latest", repo, allow_latest=False)["error"] == "latest_not_allowed"
        res = resolve_device("LATEST", repo)
        assert res["ok"] is True and res["matched_by"] == "latest"

    def test_mac_ip_name_and_substring(self):
        """Verify resolve_device matches MAC, IP, exact name, and substring targets and flags ambiguities."""
        repo = self._repo()
        assert resolve_device("aa-bb-cc-dd-ee-01".upper(), repo)["matched_by"] == "mac"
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
        """Verify resolve_device handles IPv6, internet sentinel, online tie-breaks, and candidate cap."""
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
        """Verify sentinel rejection, full-row hydration, and exact-name online tie-breaking."""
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
        """Verify PendingPurgeStore enforces binding checks and single-use replay protection."""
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
        """Verify PendingPurgeStore expires stale entries and evicts oldest at capacity."""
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
        """Verify concurrent issue and consume operations remain race-free."""
        store = PendingPurgeStore(max_pending=64, ttl_seconds=60)
        results = []

        def worker(i: int) -> None:
            """Issue and consume one confirmation token on a worker thread."""
            c = store.issue("purge", f"m{i}", "s")
            results.append(store.consume(c["request_id"], c["confirm_phrase"], "purge", f"m{i}", "s")["ok"])

        threads = [threading.Thread(target=worker, args=(i,)) for i in range(10)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        assert all(results) and len(results) == 10

    def test_concurrent_single_token_redemption(self):
        """Verify two threads racing on one confirmation token result in exactly one success."""
        store = PendingPurgeStore(max_pending=8, ttl_seconds=60)
        token = store.issue("delete", "aa:bb:cc:dd:ee:01", "sess-race")
        barrier = threading.Barrier(2)
        outcomes = []

        def consumer() -> None:
            """Wait at barrier and attempt to redeem the shared confirmation token."""
            barrier.wait()
            outcomes.append(
                store.consume(token["request_id"], token["confirm_phrase"], "delete", "aa:bb:cc:dd:ee:01", "sess-race")["ok"]
            )

        t1 = threading.Thread(target=consumer)
        t2 = threading.Thread(target=consumer)
        t1.start()
        t2.start()
        t1.join()
        t2.join()
        assert outcomes.count(True) == 1 and outcomes.count(False) == 1

    def test_pr6_helpers_scaling_compound_secrets_and_preserve_keys(self):
        """Verify bounded sanitization, compound-secret redaction, prose-log redaction, and preservation of empty setting values."""
        # Linear-time scaling on pathological inputs (5121356882, 5121356887)
        t0 = time.monotonic()
        assert clean_text("<" * 20000, max_len=None) == "<" * 20000
        assert clean_text("<script>" * 4000, max_len=None) == ""
        assert clean_text("<script>" * 4000 + "</b>", max_len=None) == ""
        assert clean_text("hi <script>x</script> there", max_len=None) == "hi there"
        assert clean_text("<\u017fcript>x</\u017fcript>ok", max_len=None) == "xok"
        assert clean_text("<\u017fcript></div>x", max_len=None) == "x"
        assert clean_text("<script\u00e9>server</script\u00e9><script>x</script> router", max_len=None) == "server router"
        assert clean_text("<span " * 4000, max_len=None) == ("<span " * 4000).strip()
        assert clean_text("<span " * 4000 + "text-yellow", max_len=None) == "<span " * 4000 + "text-yellow"
        assert redact_secrets("A" * 20000) == "A" * 20000
        long_url = redact_secrets("A" * 20000 + " https://user:secretpw@example.com")
        assert "secretpw" not in long_url and "<redacted>" in long_url
        assert (time.monotonic() - t0) < 0.25

        # Full balanced compound value redaction after secret keys (5121356891)
        prefixed = redact_secrets('Credentials: {"password":["dummy_a","dummy_b"]}')
        assert "dummy_a" not in prefixed and "dummy_b" not in prefixed and prefixed == 'Credentials: {"password":<redacted>}'
        standalone = redact_secrets('{"password":["dummy_a","dummy_b"]}')
        assert "dummy_a" not in standalone and "dummy_b" not in standalone and standalone == '{"password":<redacted>}'
        nested = redact_secrets('cfg={"token": {"a": "x]y", "b": ["sec1", "sec2"]}} ok=1')
        assert "sec1" not in nested and "sec2" not in nested and "ok=1" in nested
        unclosed = redact_secrets('password={"a":["unclosed_sec')
        assert "unclosed_sec" not in unclosed
        prose_opt = redact_secrets("Setting override SMTP_PASS with value: [prefix]dummy_suffix")
        assert "prefix" not in prose_opt and "dummy_suffix" not in prose_opt and "<redacted>" in prose_opt

        # YAML block scalar redaction (5122390986)
        blk_top = redact_secrets("password: |\n  example-secret\nuser: alice")
        assert "example-secret" not in blk_top and blk_top == "password: <redacted>\nuser: alice"
        blk_indent = redact_secrets("auth:\n  token: |-\n    tok_line_1\n    tok_line_2\n  role: admin")
        assert "tok_line_1" not in blk_indent and "tok_line_2" not in blk_indent
        assert blk_indent == "auth:\n  token: <redacted>\n  role: admin"
        blk_blank = redact_secrets("api_key: >+\n  part_one\n\n  part_two\n\nnext: ok")
        assert "part_one" not in blk_blank and "part_two" not in blk_blank
        assert blk_blank == "api_key: <redacted>\n\nnext: ok"
        blk_list = redact_secrets("  - password: |\n      list_secret\n    user: bob")
        assert "list_secret" not in blk_list and "user: bob" in blk_list
        blk_empty = redact_secrets("password: |\nuser: alice")
        assert blk_empty == "password: <redacted>\nuser: alice"

        # Compact sequence explicit indentation (5122660487) and linear CR/LF scan
        seq_ind2 = redact_secrets("- password: |2\n    private\n  user: bob\n")
        assert "private" not in seq_ind2 and seq_ind2 == "- password: <redacted>\n  user: bob\n"
        seq_ind1 = redact_secrets("- password: |1\n   private\n  user: bob\n")
        assert "private" not in seq_ind1 and seq_ind1 == "- password: <redacted>\n  user: bob\n"
        seq_ind1_col4 = redact_secrets("  - password: |1\n     private\n    user: bob\n")
        assert "private" not in seq_ind1_col4 and seq_ind1_col4 == "  - password: <redacted>\n    user: bob\n"
        seq_empty = redact_secrets("- password: |\n  user: bob\n")
        assert seq_empty == "- password: <redacted>\n  user: bob\n"
        blk_crlf = redact_secrets("password: |\r\n  crlf_secret\r\nuser: alice\r\n")
        assert "crlf_secret" not in blk_crlf and blk_crlf == "password: <redacted>\r\nuser: alice\r\n"
        t_blk = time.monotonic()
        blk_many = redact_secrets("password: |\n" + "  x\n" * 60000)
        assert blk_many == "password: <redacted>\n"
        assert (time.monotonic() - t_blk) < 0.25
        # Failing YAML sequence prefix must stay linear (5122948353)
        t_seq = time.monotonic()
        bad_seq_prefix = "unmatched\n" + "-  " * 200 + "x password: |\n  dummy\n"
        redacted_bad_seq = redact_secrets(bad_seq_prefix)
        assert "dummy" not in redacted_bad_seq
        assert (time.monotonic() - t_seq) < 0.25

        # preserve_keys keeps "", [], and "default" on setting value fields (5121356867)
        sample = {"a": {"value": ""}, "b": {"value": []}, "c": {"value": "default"}, "drop": ""}
        pruned = prune_empty(sample, preserve_keys=frozenset({"value"}))
        assert pruned == {"a": {"value": ""}, "b": {"value": []}, "c": {"value": "default"}}
        dumped = dump_compact_yaml(sample, preserve_keys=frozenset({"value"}))
        assert 'value: ""' in dumped and "value: []" in dumped and "value: default" in dumped and "drop:" not in dumped

        # Preserved empty mappings render as unquoted {} (5122390985)
        empty_map_yaml = dump_compact_yaml({"value": {}}, preserve_keys=frozenset({"value"}))
        assert empty_map_yaml == "value: {}"
        nested_map_yaml = dump_compact_yaml({"value": {"empty": {}, "list_empty": [{}, []]}}, preserve_keys=frozenset({"value"}))
        assert "empty: {}" in nested_map_yaml and "- {}" in nested_map_yaml and "- []" in nested_map_yaml
        if yaml is not None:
            assert yaml.safe_load(empty_map_yaml) == {"value": {}}
            assert yaml.safe_load(nested_map_yaml) == {"value": {"empty": {}, "list_empty": [{}, []]}}

    def test_bounds_non_string_safety_and_sig_stripped(self):
        """Verify constructor bounds, non-string rejection, and stripped HMAC signatures."""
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


class TestSharedWriteLocks:
    """Tests for shared per-MAC and topology mutex helpers."""

    def test_normalization_multi_lock_and_topology_lock(self):
        """Verify MAC normalization, multi-MAC ordered locking, all-stripe locking, and topology lock identity."""
        mac_colon = "aa:bb:cc:dd:ee:01"
        mac_dash = "aa-bb-cc-dd-ee-01".upper()
        mac_compact = "aabbccddee01"
        mac_dotted = "aabb.ccdd.ee01"
        assert device_write_lock(mac_colon) is device_write_lock(mac_dash)
        assert device_write_lock(mac_colon) is device_write_lock(mac_compact)
        assert device_write_lock(mac_colon) is device_write_lock(mac_dotted)
        assert device_write_lock("0:1:2:3:4:5") is device_write_lock("00:01:02:03:04:05")
        assert topology_write_lock() is topology_write_lock()
        with device_write_locks("aa:bb:cc:dd:ee:01"):
            pass
        with device_write_locks(["aa:bb:cc:dd:ee:02", "aa:bb:cc:dd:ee:01", ""]):
            pass
        with device_write_locks(None):
            pass

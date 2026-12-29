import errno
import io
import json
import os
import queue
import re
import threading
import warnings
from pathlib import Path
from unittest.mock import MagicMock, patch
from urllib.parse import urlparse

import pytest
import requests as real_requests
from flask import g
from werkzeug.test import EnvironBuilder
from werkzeug.wrappers import Request

from api_server import mcp_endpoint
from api_server.openapi.schemas import DeviceSearchRequest
from helper import get_setting_value

with warnings.catch_warnings():
    warnings.filterwarnings("ignore", category=DeprecationWarning, module=r"ldap3\..*")
    from api_server.api_server_start import app


@pytest.fixture(scope="session", autouse=True)
def _sanitize_nax_env():
    """Ensure NETALERTX_CONFIG and NETALERTX_API do not override NETALERTX_DATA in tests."""
    os.environ.pop("NETALERTX_CONFIG", None)
    os.environ.pop("NETALERTX_API", None)


@pytest.fixture(scope="module")
def api_token():
    """Provide a synthetic API_TOKEN scoped to this module so tests never rely on installed config."""
    synthetic_token = "synthetic_mcp_test_token_12345"

    def _get_setting(key):
        if key == "API_TOKEN":
            return synthetic_token
        if key == "GRAPHQL_PORT":
            return "20212"
        return get_setting_value(key)

    with patch("api_server.mcp_endpoint.get_setting_value", side_effect=_get_setting), \
         patch("api_server.api_server_start.get_setting_value", side_effect=_get_setting):
        yield synthetic_token


@pytest.fixture(autouse=True)
def clear_mcp_sessions():
    """Ensure MCP session state is clean before and after every test."""
    with mcp_endpoint._sessions_lock:
        mcp_endpoint._mcp_sessions.clear()
    yield
    with mcp_endpoint._sessions_lock:
        mcp_endpoint._mcp_sessions.clear()


@pytest.fixture
def client():
    """Yield a Flask test client for the API server."""
    with app.test_client() as client:
        yield client


def auth_headers(api_token, **extra):
    headers = {"Authorization": f"Bearer {api_token}"}
    headers.update(extra)
    return headers


def init_params(version="2025-03-26"):
    """Build a valid MCP initialize params payload for the requested protocol version."""
    return {
        "protocolVersion": version,
        "capabilities": {},
        "clientInfo": {"name": "pytest", "version": "1.0.0"},
    }


def _index_batch_by_id(replies):
    """Index JSON-RPC batch replies by ID after asserting no boolean IDs are masquerading as ints."""
    indexed = {}
    for item in replies:
        rid = item.get("id")
        assert rid is None or type(rid) in (int, str), f"Unexpected JSON-RPC reply ID type: {type(rid).__name__}"
        indexed[rid] = item
    return indexed


@pytest.mark.parametrize("legacy_path, method", [
    ("/mcp/sse", "GET"),
    ("/mcp/sse", "POST"),
    ("/mcp/messages", "POST"),
    ("/sse", "GET"),
    ("/sse", "POST"),
])
def test_legacy_sse_endpoints_removed(client, api_token, legacy_path, method):
    """Legacy SSE endpoints (/mcp/sse, /mcp/messages, /sse) are removed and return 404."""
    req_fn = getattr(client, method.lower())
    resp = req_fn(legacy_path, headers=auth_headers(api_token))
    assert resp.status_code == 404


# =============================================================================
# STREAMABLE HTTP (/mcp) TESTS
# =============================================================================

@pytest.mark.parametrize("client_version, expected_version", [
    ("2025-03-26", "2025-03-26"),
    ("2025-06-18", "2025-06-18"),
    ("2024-11-05", "2024-11-05"),
    ("2099-01-01", "2025-06-18"),
])
def test_mcp_streamable_http_initialize_version_negotiation(client, api_token, client_version, expected_version):
    """POST /mcp initialize negotiates protocolVersion and issues Mcp-Session-Id header."""
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": client_version,
            "capabilities": {},
            "clientInfo": {"name": "pytest-client", "version": "1.0.0"}
        }
    }
    resp = client.post("/mcp", json=payload, headers=auth_headers(api_token))
    assert resp.status_code == 200
    session_id = resp.headers.get("Mcp-Session-Id")
    assert session_id is not None
    assert mcp_endpoint.is_valid_session_id(session_id)
    assert resp.headers.get("MCP-Protocol-Version") == expected_version

    body = resp.get_json()
    assert body["jsonrpc"] == "2.0"
    assert type(body["id"]) is int and body["id"] == 1
    assert body["result"]["protocolVersion"] == expected_version
    assert body["result"]["serverInfo"]["name"] == "NetAlertX"


def test_mcp_streamable_http_initialize_rejects_preset_session_id(client, api_token):
    """POST /mcp initialize must reject a client-supplied Mcp-Session-Id (404 for unknown/terminated, 400 for live)."""
    preset_id = "a" * 32
    payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": init_params("2025-03-26")
    }
    resp = client.post(
        "/mcp",
        json=payload,
        headers=auth_headers(api_token, **{"Mcp-Session-Id": preset_id})
    )
    assert resp.status_code == 404
    body = resp.get_json()
    assert body["error"]["code"] == -32001
    assert mcp_endpoint.get_session(preset_id) is None


def test_mcp_streamable_http_rejects_unsupported_protocol_header(client, api_token):
    """Requests with an unsupported MCP-Protocol-Version header must return 400."""
    payload = {"jsonrpc": "2.0", "id": 1, "method": "ping"}
    resp = client.post(
        "/mcp",
        json=payload,
        headers=auth_headers(api_token, **{"MCP-Protocol-Version": "1999-01-01"})
    )
    assert resp.status_code == 400


def test_mcp_streamable_http_stateful_lifecycle(client, api_token):
    """Full stateful lifecycle: initialize -> notifications/initialized (202) -> ping -> DELETE /mcp (200) -> 404."""
    # 1. Initialize
    init_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-03-26")},
        headers=auth_headers(api_token)
    )
    assert init_resp.status_code == 200
    session_id = init_resp.headers["Mcp-Session-Id"]

    # 2. Send notifications/initialized -> 202 Accepted with empty body
    notif_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": session_id})
    )
    assert notif_resp.status_code == 202
    assert notif_resp.get_data(as_text=True) == ""

    # 3. Stateful ping
    ping_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 2, "method": "ping"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": session_id})
    )
    assert ping_resp.status_code == 200
    assert ping_resp.get_json()["result"] == {}
    assert ping_resp.headers.get("Mcp-Session-Id") == session_id

    # 4. Terminate session via DELETE /mcp
    del_resp = client.delete(
        "/mcp",
        headers=auth_headers(api_token, **{"Mcp-Session-Id": session_id})
    )
    assert del_resp.status_code == 200
    assert del_resp.get_json()["status"] == "terminated"

    # 5. Subsequent DELETE or POST with terminated session_id returns 404
    del_again = client.delete(
        "/mcp",
        headers=auth_headers(api_token, **{"Mcp-Session-Id": session_id})
    )
    assert del_again.status_code == 404

    post_after_del = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 3, "method": "ping"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": session_id})
    )
    assert post_after_del.status_code == 404


def test_mcp_streamable_http_session_id_validation(client, api_token):
    """Malformed Mcp-Session-Id returns 400; unknown valid-format Mcp-Session-Id returns 404."""
    # Malformed session ID
    bad_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": "not-a-valid-hex-id!"})
    )
    assert bad_resp.status_code == 400

    # Unknown 32-char hex session ID
    unknown_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": "0" * 32})
    )
    assert unknown_resp.status_code == 404

    # DELETE without Mcp-Session-Id header -> 400
    del_missing = client.delete("/mcp", headers=auth_headers(api_token))
    assert del_missing.status_code == 400


@pytest.mark.parametrize("method", ["tools/list", "resources/list", "prompts/list", "ping"])
def test_mcp_streamable_http_stateless_methods(client, api_token, method):
    """Stateless POST /mcp calls without Mcp-Session-Id succeed directly."""
    resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 10, "method": method},
        headers=auth_headers(api_token)
    )
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["jsonrpc"] == "2.0"
    assert type(body["id"]) is int and body["id"] == 10
    assert "error" not in body
    result = body["result"]
    assert isinstance(result, dict)
    if method == "ping":
        assert result == {}
    else:
        list_key = method.split("/", 1)[0]
        assert isinstance(result.get(list_key), list)


@patch("api_server.mcp_endpoint.MCP_ADAPTER.call_tool")
def test_mcp_streamable_http_stateless_tools_call(mock_call_tool, client, api_token):
    """Stateless POST /mcp tools/call dispatches to MCP_ADAPTER.call_tool with isolated session_key."""
    expected_result = {"content": [{"type": "text", "text": "devices:\n  total: 3\n"}], "isError": False}
    mock_call_tool.return_value = expected_result
    supplied_args = {"lod": "summary"}
    resp = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 11,
            "method": "tools/call",
            "params": {"name": "devices", "arguments": supplied_args}
        },
        headers=auth_headers(api_token)
    )
    assert resp.status_code == 200
    assert mock_call_tool.call_count == 1
    call_args, call_kwargs = mock_call_tool.call_args
    assert call_args == ("devices", supplied_args)
    assert call_kwargs["session_key"].startswith("auth:")
    body = resp.get_json()
    assert body["result"] == expected_result


def test_mcp_streamable_http_jsonrpc_batching(client, api_token):
    """POST /mcp supports JSON-RPC batch arrays and enforces batch constraints."""
    # 1. Valid mixed batch (requests + notification)
    batch_payload = [
        {"jsonrpc": "2.0", "id": 1, "method": "ping"},
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "id": 2, "method": "prompts/list"},
    ]
    resp = client.post("/mcp", json=batch_payload, headers=auth_headers(api_token))
    assert resp.status_code == 200
    results = resp.get_json()
    assert isinstance(results, list)
    assert len(results) == 2
    by_id = _index_batch_by_id(results)
    assert set(by_id.keys()) == {1, 2}
    assert by_id[1] == {"jsonrpc": "2.0", "id": 1, "result": {}}
    assert by_id[2]["jsonrpc"] == "2.0"
    assert "error" not in by_id[2]
    assert "prompts" in by_id[2]["result"]
    assert isinstance(by_id[2]["result"]["prompts"], list)

    # 2. Notifications-only batch -> 202
    notif_batch = [
        {"jsonrpc": "2.0", "method": "notifications/initialized"},
        {"jsonrpc": "2.0", "method": "notifications/cancelled", "params": {"requestId": 1}},
    ]
    notif_resp = client.post("/mcp", json=notif_batch, headers=auth_headers(api_token))
    assert notif_resp.status_code == 202
    assert notif_resp.get_data(as_text=True) == ""

    # 3. Empty batch [] -> 400
    empty_resp = client.post("/mcp", json=[], headers=auth_headers(api_token))
    assert empty_resp.status_code == 400

    # 4. Oversized batch (> MAX_BATCH_SIZE) -> 400
    oversized = [{"jsonrpc": "2.0", "id": i, "method": "ping"} for i in range(mcp_endpoint.MAX_BATCH_SIZE + 1)]
    over_resp = client.post("/mcp", json=oversized, headers=auth_headers(api_token))
    assert over_resp.status_code == 400

    # 5. Batch containing initialize mixed with another request -> 400
    mixed_init = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-03-26")},
        {"jsonrpc": "2.0", "id": 2, "method": "ping"},
    ]
    mixed_resp = client.post("/mcp", json=mixed_init, headers=auth_headers(api_token))
    assert mixed_resp.status_code == 400


def test_mcp_streamable_http_payload_size_limit(client, api_token):
    """POST /mcp payloads exceeding MAX_MCP_BODY_BYTES return 413 (both declared and chunked)."""
    oversized_body = json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "ping",
        "params": {"padding": "x" * (mcp_endpoint.MAX_MCP_BODY_BYTES + 1024)}
    })
    resp = client.post(
        "/mcp",
        data=oversized_body,
        content_type="application/json",
        headers=auth_headers(api_token)
    )
    assert resp.status_code == 413

    # Also exercise bounded stream reading when Content-Length is genuinely omitted (chunked/terminated stream)
    with patch.object(mcp_endpoint, "MAX_MCP_BODY_BYTES", 64):
        base = '{"jsonrpc":"2.0","id":1,"method":"ping","params":{"p":"'
        suffix = '"}}'
        exact_pad = "a" * (64 - len(base) - len(suffix))
        exact_bytes = (base + exact_pad + suffix).encode("utf-8")
        assert len(exact_bytes) == 64

        exact_stream = io.BytesIO(exact_bytes)
        exact_env = EnvironBuilder(
            path="/mcp",
            method="POST",
            headers=auth_headers(api_token),
            content_type="application/json",
            input_stream=exact_stream,
            environ_base={"wsgi.input_terminated": True},
        ).get_environ()
        exact_env.pop("CONTENT_LENGTH", None)
        exact_env.pop("HTTP_CONTENT_LENGTH", None)
        exact_resp = client.open(Request(exact_env))
        assert exact_resp.status_code == 200
        assert exact_stream.tell() == 64

        over_bytes = (base + exact_pad + ("b" * 64) + suffix).encode("utf-8")
        assert len(over_bytes) == 128
        over_stream = io.BytesIO(over_bytes)
        over_env = EnvironBuilder(
            path="/mcp",
            method="POST",
            headers=auth_headers(api_token),
            content_type="application/json",
            input_stream=over_stream,
            environ_base={"wsgi.input_terminated": True},
        ).get_environ()
        over_env.pop("CONTENT_LENGTH", None)
        over_env.pop("HTTP_CONTENT_LENGTH", None)
        over_resp = client.open(Request(over_env))
        assert over_resp.status_code == 413
        assert 0 < over_stream.tell() <= 65


def _normalize_sse_bytes(raw: bytes) -> bytes:
    """Normalize valid SSE line endings (CRLF, CR, LF) to LF without altering U+2028/U+2029."""
    return raw.replace(b"\r\n", b"\n").replace(b"\r", b"\n")


def _read_sse_frame(response_iter, max_chunks: int = 20) -> str:
    """Accumulate bounded SSE response chunks as raw bytes until the first blank-line frame delimiter."""
    buf = bytearray()
    for _ in range(max_chunks):
        chunk = next(response_iter)
        if isinstance(chunk, str):
            chunk = chunk.encode("utf-8")
        buf.extend(chunk)
        normalized = _normalize_sse_bytes(bytes(buf))
        if b"\n\n" in normalized:
            return normalized.split(b"\n\n", 1)[0].decode("utf-8")
    raise AssertionError(f"Incomplete SSE frame after {max_chunks} chunks: {bytes(buf)!r}")


def test_mcp_streamable_http_get_standalone_sse_stream(client, api_token):
    """GET /mcp streams queued JSON-RPC messages without emitting the legacy endpoint event."""
    # Create session via initialize with a pinned 2-slot queue capacity
    current_get_setting = mcp_endpoint.get_setting_value

    def _get_setting_with_queue_capacity(key):
        """Return a 2-slot MCP queue capacity and delegate all other settings."""
        if key == "MCP_QUEUE_MAXSIZE":
            return "2"
        return current_get_setting(key)

    with patch("api_server.mcp_endpoint.get_setting_value", side_effect=_get_setting_with_queue_capacity):
        init_resp = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-03-26")},
            headers=auth_headers(api_token)
        )
    session_id = init_resp.headers["Mcp-Session-Id"]

    # Enqueue a server message followed by the close sentinel using non-blocking put_nowait
    session = mcp_endpoint.get_session(session_id)
    queued_msg = {"jsonrpc": "2.0", "method": "notifications/message", "params": {"data": "hello"}}
    session["queue"].put_nowait(queued_msg)
    session["queue"].put_nowait(mcp_endpoint._SESSION_CLOSED)

    response = client.get(
        "/mcp",
        headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": session_id}),
        buffered=False
    )
    try:
        assert response.status_code == 200
        assert response.mimetype == "text/event-stream"
        assert "Connection" not in response.headers
        buf = bytearray()
        for _ in range(20):
            chunk = next(response.response)
            buf.extend(chunk if isinstance(chunk, bytes) else chunk.encode("utf-8"))
            if b"\n\n" in _normalize_sse_bytes(bytes(buf)):
                break
        else:
            raise AssertionError(f"Incomplete SSE frame: {bytes(buf)!r}")
        # Stream must end immediately after the single queued frame (no extra frames or trailing bytes)
        with pytest.raises(StopIteration):
            next(response.response)
    finally:
        response.close()

    decoded_stream = _normalize_sse_bytes(bytes(buf)).decode("utf-8")
    assert decoded_stream.endswith("\n\n")
    frames = [f for f in decoded_stream.split("\n\n") if f]
    assert len(frames) == 1
    parsed_fields = []
    for line in frames[0].split("\n"):
        field, sep, raw_val = line.partition(":")
        assert sep == ":", f"Malformed SSE field line without colon: {line!r}"
        val = raw_val[1:] if raw_val.startswith(" ") else raw_val
        parsed_fields.append((field, val))
    assert all(not (f == "event" and v == "endpoint") for f, v in parsed_fields)
    assert parsed_fields[0] == ("event", "message")
    data_lines = [val for field, val in parsed_fields[1:] if field == "data"]
    assert len(data_lines) == len(parsed_fields) - 1 and len(data_lines) >= 1
    assert json.loads("\n".join(data_lines)) == queued_msg


def test_mcp_streamable_http_get_rejects_non_sse_accept(client, api_token):
    """GET /mcp with Accept: application/json (excluding text/event-stream) returns 406."""
    resp = client.get(
        "/mcp",
        headers=auth_headers(api_token, Accept="application/json")
    )
    try:
        assert resp.status_code == 406
    finally:
        resp.close()


def test_mcp_max_active_sessions_cap(client, api_token):
    """Creating more than MAX_ACTIVE_SESSIONS concurrent sessions returns 503."""
    for i in range(mcp_endpoint.MAX_ACTIVE_SESSIONS):
        r = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": i + 1, "method": "initialize", "params": init_params("2025-03-26")},
            headers=auth_headers(api_token)
        )
        assert r.status_code == 200

    overflow = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 999, "method": "initialize", "params": init_params("2025-03-26")},
        headers=auth_headers(api_token)
    )
    assert overflow.status_code == 503


def test_mcp_prompts_and_resources_handlers(client, api_token, tmp_path):
    """Test prompts/get, resources/list, resources/read, and unknown method handling via POST /mcp."""
    # 1. prompts/get for all 3 built-in prompts + unknown + missing name
    for prompt_name, args in [
        ("analyze_network_health", {}),
        ("investigate_device", {"device_identifier": "aa:bb:cc:dd:ee:ff"}),
        ("troubleshoot_connectivity", {"target_ip": "192.168.1.1"}),
    ]:
        r = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 50, "method": "prompts/get", "params": {"name": prompt_name, "arguments": args}},
            headers=auth_headers(api_token)
        )
        assert r.status_code == 200
        assert "messages" in r.get_json()["result"]

    unknown_prompt = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 50, "method": "prompts/get", "params": {"name": "unknown_prompt", "arguments": {}}},
        headers=auth_headers(api_token)
    )
    assert unknown_prompt.status_code == 200
    unknown_body = unknown_prompt.get_json()
    if "error" in unknown_body:
        assert unknown_body["error"]["code"] == -32602
    else:
        assert "messages" in unknown_body["result"]

    missing_prompt = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 51, "method": "prompts/get", "params": {}},
        headers=auth_headers(api_token)
    )
    assert missing_prompt.get_json()["error"]["code"] == -32602

    # 2. resources/list and resources/read with temporary log dir
    log_dir = tmp_path / "logs"
    plugin_dir = log_dir / "plugins"
    plugin_dir.mkdir(parents=True)
    (log_dir / "app.log").write_text("line1\nline2\n", encoding="utf-8")
    (plugin_dir / "arpscan.log").write_text("plugin log line\n", encoding="utf-8")

    with patch.dict("os.environ", {"NETALERTX_LOG": str(log_dir)}):
        res_list = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 52, "method": "resources/list"},
            headers=auth_headers(api_token)
        )
        uris = [item["uri"] for item in res_list.get_json()["result"]["resources"]]
        assert "netalertx://llms.txt" in uris
        assert "netalertx://logs/app.log" in uris
        assert "netalertx://logs/plugins/arpscan.log" in uris

        # Read llms.txt resource
        read_llms = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 53, "method": "resources/read", "params": {"uri": "netalertx://llms.txt"}},
            headers=auth_headers(api_token)
        )
        assert read_llms.status_code == 200
        assert "Documentation Index" in read_llms.get_json()["result"]["contents"][0]["text"]

        # Read app.log resource
        read_log = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 54, "method": "resources/read", "params": {"uri": "netalertx://logs/app.log"}},
            headers=auth_headers(api_token)
        )
        assert "line1" in read_log.get_json()["result"]["contents"][0]["text"]

        # Path traversal attempt outside log dir
        traversal = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 55, "method": "resources/read", "params": {"uri": "netalertx://logs/../../etc/passwd"}},
            headers=auth_headers(api_token)
        )
        assert "Access denied" in traversal.get_json()["result"]["contents"][0]["text"]

        # Non-existent log file
        not_found = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 56, "method": "resources/read", "params": {"uri": "netalertx://logs/missing.log"}},
            headers=auth_headers(api_token)
        )
        assert not_found.get_json()["result"]["contents"][0]["text"] == "File not found"

        # Unknown resource scheme
        unknown_uri = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 57, "method": "resources/read", "params": {"uri": "netalertx://unknown/item"}},
            headers=auth_headers(api_token)
        )
        assert unknown_uri.get_json()["result"]["contents"][0]["text"] == "Unknown resource type"

    # Missing resource URI
    missing_uri = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 58, "method": "resources/read", "params": {}},
        headers=auth_headers(api_token)
    )
    assert missing_uri.get_json()["error"]["code"] == -32602

    # Unknown method with id -> -32601
    unknown_method = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 59, "method": "nonexistent/method"},
        headers=auth_headers(api_token)
    )
    assert unknown_method.get_json()["error"]["code"] == -32601


@patch("api_server.mcp_endpoint.requests")
def test_mcp_execute_tool_http_methods_and_errors(mock_requests, client, api_token):
    """Verify loopback POST URL/body forwarding, tool lookup errors, batch init rejection, and ephemeral GET cleanup."""
    mock_resp = mock_requests.post.return_value
    mock_resp.status_code = 200
    mock_resp.json.return_value = {"success": True}

    route_post = {
        "path": "/device/{mac}",
        "method": "POST",
        "operation_id": "update_device",
        "request_model": None,
    }
    with patch("api_server.mcp_endpoint.is_tool_disabled", return_value=False), \
         app.test_request_context(headers={"Authorization": f"Bearer {api_token}"}):
        res_direct = mcp_endpoint._execute_tool(route_post, {"mac": "00:11:22:33:44:55", "devName": "Node"})
        assert res_direct["isError"] is False
        assert mock_requests.post.call_count == 1
        call_url = mock_requests.post.call_args[0][0]
        call_json = mock_requests.post.call_args[1]["json"]
        assert urlparse(call_url).path == "/device/00%3A11%3A22%3A33%3A44%3A55"
        assert call_json == {"devName": "Node"}
        assert "mac" not in call_json

    # Missing tool name & unknown tool
    no_name = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 61, "method": "tools/call", "params": {}},
        headers=auth_headers(api_token)
    )
    assert no_name.get_json()["error"]["code"] == -32602

    unknown_tool = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 62, "method": "tools/call", "params": {"name": "does_not_exist_tool"}},
        headers=auth_headers(api_token)
    )
    assert unknown_tool.get_json()["error"]["code"] == -32601

    # Single-element batch initialize is rejected with 400 (initialize cannot be sent in a batch)
    batch_init = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "id": 63, "method": "initialize", "params": init_params("2025-03-26")}],
        headers=auth_headers(api_token)
    )
    assert batch_init.status_code == 400
    assert "Mcp-Session-Id" not in batch_init.headers

    bad_json = client.post(
        "/mcp",
        data="{bad json",
        content_type="application/json",
        headers=auth_headers(api_token)
    )
    assert bad_json.status_code == 400
    assert bad_json.get_json()["error"]["code"] == -32700

    opt_resp = client.options("/mcp")
    assert opt_resp.status_code == 200

    # Ephemeral GET /mcp (without Mcp-Session-Id) and GET /mcp with unknown session_id
    unknown_get = client.get(
        "/mcp",
        headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": "0" * 32}),
        buffered=False,
    )
    try:
        assert unknown_get.status_code == 404
    finally:
        unknown_get.close()
    with patch.object(mcp_endpoint, "SSE_KEEPALIVE_INTERVAL", 0.01):
        eph_resp = client.get("/mcp", headers=auth_headers(api_token, Accept="text/event-stream"), buffered=False)
        eph_sid = None
        try:
            assert eph_resp.status_code == 200
            eph_sid = eph_resp.headers.get("Mcp-Session-Id")
            assert mcp_endpoint.is_valid_session_id(eph_sid)
            keepalive_frame = _read_sse_frame(eph_resp.response)
            assert keepalive_frame.strip() == ": keep-alive"
        finally:
            eph_resp.close()
        assert mcp_endpoint.get_session(eph_sid) is None
        assert mcp_endpoint._active_sse_streams == 0

    # Non-dict JSON body on POST /mcp (e.g. string/integer) and invalid batch element
    assert client.post("/mcp", data='"just a string"', content_type="application/json", headers=auth_headers(api_token)).status_code == 400
    invalid_batch_resp = client.post("/mcp", json=[{"not_jsonrpc": True}], headers=auth_headers(api_token))
    assert invalid_batch_resp.status_code == 200
    assert invalid_batch_resp.get_json()[0]["error"]["code"] == -32600
    assert client.post("/mcp", json={"jsonrpc": "1.0", "id": 1, "method": "ping"}, headers=auth_headers(api_token)).status_code == 400

    # openapi_spec() route handler with X-Forwarded-Prefix
    with app.test_request_context("/openapi.json", headers={"X-Forwarded-Prefix": "/app"}):
        spec_resp = mcp_endpoint.openapi_spec()
        assert spec_resp.status_code == 200
        assert spec_resp.get_json()["servers"][0]["url"] == "/app"

    # Expired session eviction in get_session() (clock override scoped to test thread so sweeper cannot race)
    exp_sid = mcp_endpoint.create_session()
    test_tid = threading.get_ident()
    real_monotonic = mcp_endpoint.time.monotonic
    future_now = real_monotonic() + mcp_endpoint.SESSION_TIMEOUT + 10

    def _thread_scoped_monotonic():
        return future_now if threading.get_ident() == test_tid else real_monotonic()

    with patch.object(mcp_endpoint.time, "monotonic", side_effect=_thread_scoped_monotonic):
        assert exp_sid in mcp_endpoint._mcp_sessions
        assert mcp_endpoint.get_session(exp_sid) is None
        assert exp_sid not in mcp_endpoint._mcp_sessions


def test_mcp_notifications_identified_by_missing_id(client, api_token):
    """Any JSON-RPC request without an 'id' field is a notification and gets HTTP 202 empty body."""
    resp = client.post("/mcp", json={"jsonrpc": "2.0", "method": "ping"}, headers=auth_headers(api_token))
    assert resp.status_code == 202
    assert resp.get_data(as_text=True) == ""

    # In a batch, a non-notifications/* notification must not produce a response entry
    batch = [
        {"jsonrpc": "2.0", "id": 1, "method": "ping"},
        {"jsonrpc": "2.0", "method": "ping"},
    ]
    batch_resp = client.post("/mcp", json=batch, headers=auth_headers(api_token))
    assert batch_resp.status_code == 200
    body = batch_resp.get_json()
    assert len(body) == 1
    assert type(body[0]["id"]) is int and body[0]["id"] == 1


def test_mcp_initialize_error_releases_session(client, api_token):
    """Invalid initialize params return -32602 without retaining a session or returning Mcp-Session-Id."""
    with mcp_endpoint._sessions_lock:
        before_count = len(mcp_endpoint._mcp_sessions)

    resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": [1]},
        headers=auth_headers(api_token),
    )
    assert resp.status_code == 200
    assert resp.get_json()["error"]["code"] == -32602
    assert "Mcp-Session-Id" not in resp.headers

    with mcp_endpoint._sessions_lock:
        after_count = len(mcp_endpoint._mcp_sessions)
    assert after_count == before_count


def test_mcp_origin_header_validation(client, api_token, monkeypatch):
    """/mcp validates Origin against explicit allowed origins (ignoring wildcard '*') and allows missing Origin."""
    monkeypatch.setenv("CORS_ORIGINS", "https://allowed.example.com,*")

    # No Origin header (non-browser client) is allowed
    ok_no_origin = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token),
    )
    assert ok_no_origin.status_code == 200

    # Explicitly configured Origin is allowed
    ok_origin = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 2, "method": "ping"},
        headers=auth_headers(api_token, Origin="https://allowed.example.com"),
    )
    assert ok_origin.status_code == 200

    # Disallowed Origin is rejected with 403 even without auth or with wildcard in CORS_ORIGINS
    bad_origin = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 3, "method": "ping"},
        headers={"Origin": "https://evil.example.com"},
    )
    assert bad_origin.status_code == 403
    bad_origin_body = bad_origin.get_json()
    assert "id" not in bad_origin_body
    assert "Origin not allowed" in bad_origin_body["error"]["message"]


def test_mcp_get_stream_terminates_on_session_delete(client, api_token):
    """GET /mcp SSE stream terminates cleanly when its session is deleted via DELETE /mcp."""
    init_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-03-26")},
        headers=auth_headers(api_token),
    )
    sid = init_resp.headers["Mcp-Session-Id"]

    with patch.object(mcp_endpoint, "SSE_KEEPALIVE_INTERVAL", 0.05):
        stream_resp = client.get(
            "/mcp",
            headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": sid}),
            buffered=False,
        )
        t = None
        try:
            assert stream_resp.status_code == 200
            first_frame = _read_sse_frame(stream_resp.response)
            assert first_frame.strip() == ": keep-alive"

            # Send real HTTP DELETE /mcp on a separate test client in a worker thread
            # so its Flask request context stays isolated from the open stream context.
            delete_status = []
            delete_errors = []

            def _send_delete():
                try:
                    with app.test_client() as del_client:
                        del_resp = del_client.delete(
                            "/mcp",
                            headers=auth_headers(api_token, **{"Mcp-Session-Id": sid}),
                        )
                        delete_status.append(del_resp.status_code)
                except BaseException as exc:
                    delete_errors.append(exc)

            t = threading.Thread(target=_send_delete, daemon=True)
            t.start()
            t.join(timeout=5)
            assert not t.is_alive(), "DELETE worker stalled"
            assert not delete_errors, f"DELETE worker raised: {delete_errors!r}"
            assert delete_status == [200]

            # Next read must raise StopIteration immediately instead of yielding further keepalives
            with pytest.raises(StopIteration):
                next(stream_resp.response)
        finally:
            try:
                stream_resp.close()
            finally:
                if t is not None and t.is_alive():
                    t.join(timeout=15)
                    assert not t.is_alive(), "DELETE worker stalled during teardown"


def test_mcp_batch_per_item_invalid_element_errors(client, api_token):
    """Invalid elements in a JSON-RPC batch return per-item -32600 errors while valid items still execute."""
    batch = [
        {"jsonrpc": "2.0", "id": 1, "method": "ping"},
        42,
        {"jsonrpc": "1.0", "method": "initialize", "id": 2},
    ]
    resp = client.post("/mcp", json=batch, headers=auth_headers(api_token))
    assert resp.status_code == 200
    body = resp.get_json()
    assert len(body) == 3
    by_id = _index_batch_by_id(body)
    assert by_id[1] == {"jsonrpc": "2.0", "id": 1, "result": {}}
    assert None in by_id
    assert by_id[None]["id"] is None
    assert by_id[None]["error"]["code"] == -32600
    assert type(by_id[2]["id"]) is int and by_id[2]["id"] == 2
    assert by_id[2]["error"]["code"] == -32600

    # Batching is rejected under MCP-Protocol-Version: 2025-06-18
    v2025_06_resp = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "id": 1, "method": "ping"}],
        headers=auth_headers(api_token, **{"MCP-Protocol-Version": "2025-06-18"}),
    )
    assert v2025_06_resp.status_code == 400
    assert v2025_06_resp.get_json()["error"]["code"] == -32600


def test_mcp_jsonrpc_edge_cases_and_security(client, api_token, monkeypatch):
    """Cover non-ASCII query token, shared auth fail-closed, falsy params, invalid IDs, expired DELETE, and notification errors."""
    # 1. Valid Bearer token succeeds even when query ?token has non-ASCII characters
    non_ascii_resp = client.post(
        "/mcp?token=%E2%9C%93",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token),
    )
    assert non_ascii_resp.status_code == 200

    # 2. Explicitly supplied falsy non-object params (e.g. false) are rejected on initialize and release session
    with mcp_endpoint._sessions_lock:
        before = len(mcp_endpoint._mcp_sessions)
    false_init = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": False},
        headers=auth_headers(api_token),
    )
    assert false_init.status_code == 200
    assert false_init.get_json()["error"]["code"] == -32602
    assert "Mcp-Session-Id" not in false_init.headers
    with mcp_endpoint._sessions_lock:
        assert len(mcp_endpoint._mcp_sessions) == before

    # 3. Object/boolean IDs are rejected with -32600 and null response id; id=0 is preserved
    bad_id = client.post("/mcp", json={"jsonrpc": "2.0", "id": {}, "method": "ping"}, headers=auth_headers(api_token))
    assert bad_id.status_code == 400
    assert bad_id.get_json()["id"] is None
    assert bad_id.get_json()["error"]["code"] == -32600

    zero_id_notif = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 0, "method": "notifications/unknown"},
        headers=auth_headers(api_token),
    )
    assert zero_id_notif.status_code == 200
    zero_notif_id = zero_id_notif.get_json()["id"]
    assert type(zero_notif_id) is int and zero_notif_id == 0
    assert zero_id_notif.get_json()["error"]["code"] == -32601

    # 4. DELETE /mcp and delete_session() on an expired-but-unswept session return 404 / False
    #    using a thread-scoped monotonic clock override (independent of container uptime / clock origin).
    test_tid = threading.get_ident()
    real_monotonic = mcp_endpoint.time.monotonic

    exp_sid_helper = mcp_endpoint.create_session()
    future_helper = real_monotonic() + mcp_endpoint.SESSION_TIMEOUT + 10
    with patch.object(
        mcp_endpoint.time,
        "monotonic",
        side_effect=lambda: future_helper if threading.get_ident() == test_tid else real_monotonic(),
    ):
        assert exp_sid_helper in mcp_endpoint._mcp_sessions
        assert mcp_endpoint.delete_session(exp_sid_helper) is False
        assert exp_sid_helper not in mcp_endpoint._mcp_sessions

    exp_sid = mcp_endpoint.create_session()
    future_http = real_monotonic() + mcp_endpoint.SESSION_TIMEOUT + 10
    with patch.object(
        mcp_endpoint.time,
        "monotonic",
        side_effect=lambda: future_http if threading.get_ident() == test_tid else real_monotonic(),
    ), patch("api_server.mcp_endpoint._get_session_protocol_version", return_value=None):
        assert exp_sid in mcp_endpoint._mcp_sessions
        del_exp = client.delete("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": exp_sid}))
    assert del_exp.status_code == 404
    assert exp_sid not in mcp_endpoint._mcp_sessions

    # 5. Notification dispatch raising an internal exception returns HTTP 500 with empty body (no JSON-RPC id)
    with patch("api_server.mcp_endpoint.process_mcp_request", side_effect=RuntimeError("boom")):
        err_notif = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "method": "ping"},
            headers=auth_headers(api_token),
        )
        assert err_notif.status_code == 500
        assert err_notif.get_data(as_text=True) == ""

    # 6. check_auth() always fails closed when API_TOKEN is unset or shorter than min_token_len
    with patch("api_server.mcp_endpoint.get_setting_value", return_value=""):
        assert mcp_endpoint.check_auth() is False
    with patch("api_server.mcp_endpoint.get_setting_value", return_value="x"), \
         app.test_request_context("/mcp", headers={"Authorization": "Bearer x"}):
        assert mcp_endpoint.check_auth() is False
        assert mcp_endpoint.check_auth(min_token_len=1) is True


def test_mcp_origin_and_id_validation(client, api_token):
    """Verify empty Origin rejection, strict MCP ID validation, HEAD 405, and NaN rejection."""
    empty_origin = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token, Origin=""),
    )
    assert empty_origin.status_code == 403

    for bad_id in (None, 1.5, True):
        r = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": bad_id, "method": "ping"},
            headers=auth_headers(api_token),
        )
        assert r.status_code == 400
        assert r.get_json()["error"]["code"] == -32600

    assert client.head("/mcp", headers=auth_headers(api_token)).status_code == 405

    nan_resp = client.post(
        "/mcp",
        data='{"jsonrpc":"2.0","id":1,"method":"ping","params":{"x":NaN}}',
        content_type="application/json",
        headers=auth_headers(api_token),
    )
    assert nan_resp.status_code == 400
    assert nan_resp.get_json()["error"]["code"] == -32700


def test_mcp_session_version_and_notification_hardening(client, api_token):
    """Verify session version persistence/mismatch, ID-less initialize, and client response object handling."""
    init_06 = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token),
    )
    assert init_06.status_code == 200
    sid_06 = init_06.headers["Mcp-Session-Id"]
    try:
        batch_without_header = client.post(
            "/mcp",
            json=[{"jsonrpc": "2.0", "id": 2, "method": "ping"}],
            headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_06}),
        )
        assert batch_without_header.status_code == 400
        assert batch_without_header.get_json()["error"]["code"] == -32600

        mismatch_v = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 2, "method": "ping"},
            headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_06, "MCP-Protocol-Version": "2025-03-26"}),
        )
        assert mismatch_v.status_code == 400

        vm_notif = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "method": "notifications/initialized"},
            headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_06, "MCP-Protocol-Version": "2025-03-26"}),
        )
        assert vm_notif.status_code == 400
        assert vm_notif.get_data(as_text=True) == ""
    finally:
        mcp_endpoint.delete_session(sid_06)

    with mcp_endpoint._sessions_lock:
        before = len(mcp_endpoint._mcp_sessions)
    idless_init = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "initialize", "params": init_params("2025-03-26")},
        headers=auth_headers(api_token),
    )
    assert idless_init.status_code == 400
    assert idless_init.get_data(as_text=True) == ""
    with mcp_endpoint._sessions_lock:
        assert len(mcp_endpoint._mcp_sessions) == before

    mixed_idless_batch = client.post(
        "/mcp",
        json=[
            {"jsonrpc": "2.0", "method": "initialize", "params": init_params("2025-03-26")},
            {"jsonrpc": "2.0", "id": 7, "method": "ping"},
        ],
        headers=auth_headers(api_token),
    )
    assert mixed_idless_batch.status_code == 200
    mixed_body = mixed_idless_batch.get_json()
    assert len(mixed_body) == 1
    mixed_by_id = _index_batch_by_id(mixed_body)
    assert mixed_by_id[7] == {"jsonrpc": "2.0", "id": 7, "result": {}}

    notif_404 = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": "a" * 32}),
    )
    assert notif_404.status_code == 404
    assert notif_404.get_data(as_text=True) == ""

    batch_notif_404 = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "method": "notifications/initialized"}],
        headers=auth_headers(api_token, **{"Mcp-Session-Id": "c" * 32}),
    )
    assert batch_notif_404.status_code == 404
    assert batch_notif_404.get_data(as_text=True) == ""

    dead_batch_06 = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "id": 1, "method": "ping"}],
        headers=auth_headers(api_token, **{"Mcp-Session-Id": "d" * 32, "MCP-Protocol-Version": "2025-06-18"}),
    )
    assert dead_batch_06.status_code == 404

    client_resp_obj = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 99, "result": {}},
        headers=auth_headers(api_token),
    )
    assert client_resp_obj.status_code == 400
    assert client_resp_obj.get_data(as_text=True) == ""

    dead_client_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 99, "result": {}},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": "e" * 32}),
    )
    assert dead_client_resp.status_code == 404
    assert dead_client_resp.get_data(as_text=True) == ""

    # Item with result but no id is a malformed request (-32600), not a client response
    idless_result = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "result": {}}],
        headers=auth_headers(api_token),
    )
    assert idless_result.status_code == 200
    assert idless_result.get_json()[0]["error"]["code"] == -32600

    # Unsupported MCP-Protocol-Version on notification returns empty HTTP 400
    unsup_notif = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
        headers=auth_headers(api_token, **{"MCP-Protocol-Version": "1999-01-01"}),
    )
    assert unsup_notif.status_code == 400
    assert unsup_notif.get_data(as_text=True) == ""

    # Batch where every item is rejected (e.g. only ID-less initialize) returns empty 400, not 202
    rejected_batch = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "method": "initialize", "params": init_params("2025-03-26")}],
        headers=auth_headers(api_token),
    )
    assert rejected_batch.status_code == 400
    assert rejected_batch.get_data(as_text=True) == ""

    # Notification with invalid non-object params returns empty 400 (not 202) both standalone and in a batch
    bad_notif = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "ping", "params": [1]},
        headers=auth_headers(api_token),
    )
    assert bad_notif.status_code == 400
    assert bad_notif.get_data(as_text=True) == ""

    bad_notif_batch = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "method": "ping", "params": [1]}],
        headers=auth_headers(api_token),
    )
    assert bad_notif_batch.status_code == 400
    assert bad_notif_batch.get_data(as_text=True) == ""

    # Malformed response containing BOTH result and error gets -32600 in a batch
    both_res_err = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "id": 5, "result": {}, "error": {"code": -1, "message": "x"}}],
        headers=auth_headers(api_token),
    )
    assert both_res_err.status_code == 200
    assert both_res_err.get_json()[0]["error"]["code"] == -32600

    # 2025-06-18 unsupported notification-only batch returns empty 400 (no JSON-RPC id)
    v06_notif_batch = client.post(
        "/mcp",
        json=[{"jsonrpc": "2.0", "method": "notifications/initialized"}],
        headers=auth_headers(api_token, **{"MCP-Protocol-Version": "2025-06-18"}),
    )
    assert v06_notif_batch.status_code == 400
    assert v06_notif_batch.get_data(as_text=True) == ""


def test_mcp_accept_header_negotiation(client, api_token):
    """Verify RFC 9110 Accept quality, parameter specificity, quoted commas, and charset checks."""
    for accept in (
        "text/event-stream;q=0, */*;q=1",
        "text/event-stream; charset=iso-8859-1",
        "text/event-stream;charset=utf-8;q=0, text/event-stream;q=1",
        'text/event-stream;charset="utf\\-8";q=0, text/event-stream;q=1',
        "text/event-stream; q=0; charset=utf-8, text/event-stream; q=1",
        "text/event-stream; version=2",
        "text/event-stream; q=0.9; charset=iso-8859-1",
        'text/plain; note="a,text/event-stream;q=1,b"',
    ):
        resp = client.get("/mcp", headers=auth_headers(api_token, Accept=accept))
        try:
            assert resp.status_code == 406, f"Expected 406 for Accept: {accept}"
        finally:
            resp.close()

    # Terminated session returns 404 on GET /mcp even with unsupported Accept header
    dead_accept = client.get(
        "/mcp",
        headers=auth_headers(api_token, Accept="application/json", **{"Mcp-Session-Id": "f" * 32}),
    )
    try:
        assert dead_accept.status_code == 404
    finally:
        dead_accept.close()


def test_mcp_auth_and_recent_events_compat(client, api_token, monkeypatch):
    """Verify /auth and /graphql fail-closed auth, 1-char token compat, non-ASCII query token, and /events/recent POST."""
    # Direct HTTP checks for /auth and POST /graphql with unset API_TOKEN (even with MCP_TEST_MODE=1)
    monkeypatch.setenv("MCP_TEST_MODE", "1")
    with patch("api_server.api_server_start.get_setting_value", return_value=""), \
         patch("api_server.mcp_endpoint.get_setting_value", return_value=""), \
         patch("api_server.api_server_start.write_notification") as mock_notify:
        assert client.get("/auth").status_code == 403
        assert client.post("/graphql", json={"query": "{ __typename }"}).status_code == 403
        assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}).status_code == 403
        mock_notify.assert_not_called()

    # Non-ASCII Bearer header or query token without a valid token returns 403 (never HTTP 500)
    non_ascii_bearer = client.get("/mcp", headers={"Authorization": "Bearer tökén", "Accept": "text/event-stream"})
    try:
        assert non_ascii_bearer.status_code == 403
    finally:
        non_ascii_bearer.close()
    non_ascii_no_bearer = client.post(
        "/mcp",
        query_string={"token": "bad-\u2713-token"},
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
    )
    assert non_ascii_no_bearer.status_code == 403

    # 1-char API_TOKEN succeeds on shared /auth route but is rejected on /mcp even with MCP_TEST_MODE=1
    with patch("api_server.api_server_start.get_setting_value", return_value="x"), \
         patch("api_server.mcp_endpoint.get_setting_value", return_value="x"):
        assert client.get("/auth", headers={"Authorization": "Bearer x"}).status_code == 200
        assert client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
            headers={"Authorization": "Bearer x"},
        ).status_code == 403

    padded_q = client.post(
        "/mcp",
        query_string={"token": f"{api_token} "},
        json={"jsonrpc": "2.0", "id": 1, "method": "ping"},
    )
    assert padded_q.status_code == 200

    with patch("api_server.api_server_start.api_events_recent", return_value=({"success": True, "hours": 2}, 200)) as mock_recent:
        ev_resp = client.post("/events/recent?hours=6", json={"hours": 2}, headers=auth_headers(api_token))
        assert ev_resp.status_code == 200
        mock_recent.assert_called_once_with(2)

    with patch("api_server.api_server_start.api_events_recent", return_value=({"success": True, "hours": 6}, 200)) as mock_recent_q:
        ev_q_resp = client.post("/events/recent?hours=6", json={}, headers=auth_headers(api_token))
        assert ev_q_resp.status_code == 200
        mock_recent_q.assert_called_once_with(6)


def test_mcp_sse_stream_capacity_and_route_parity(client, api_token):
    """Verify POST-first route parity in both registration orders, concurrent SSE bounds, and exception slot cleanup."""
    # Match OpenAPI introspection: unsuffixed route has original_operation_id=None
    get_first_registry = [
        {"operation_id": "get_recent_events", "original_operation_id": None, "method": "GET", "path": "/events/recent"},
        {"operation_id": "get_recent_events_post", "original_operation_id": "get_recent_events", "method": "POST", "path": "/events/recent"},
    ]
    post_first_registry = [
        {"operation_id": "get_recent_events", "original_operation_id": None, "method": "POST", "path": "/events/recent"},
        {"operation_id": "get_recent_events_get", "original_operation_id": "get_recent_events", "method": "GET", "path": "/events/recent"},
    ]
    fake_spec = {
        "paths": {
            "/events/recent": {
                "get": {
                    "operationId": "get_recent_events",
                    "x-original-operationId": "get_recent_events",
                    "parameters": [{"name": "get_only_param", "in": "query", "schema": {"type": "string"}}],
                },
                "post": {
                    "operationId": "get_recent_events_post",
                    "x-original-operationId": "get_recent_events",
                    "requestBody": {
                        "content": {
                            "application/json": {
                                "schema": {"type": "object", "properties": {"post_only_hours": {"type": "integer"}}}
                            }
                        }
                    },
                },
            }
        }
    }
    advertised_matches = [t for t in mcp_endpoint.map_openapi_to_mcp_tools(fake_spec) if t["name"] == "get_recent_events"]
    assert len(advertised_matches) == 1
    assert "post_only_hours" in advertised_matches[0]["inputSchema"]["properties"]
    assert "get_only_param" not in advertised_matches[0]["inputSchema"]["properties"]

    # Also verify unsuffixed POST (no x-original-operationId) advertises POST properties via operationId fallback
    post_first_spec = {
        "paths": {
            "/events/recent": {
                "post": {
                    "operationId": "get_recent_events",
                    "requestBody": {
                        "content": {
                            "application/json": {
                                "schema": {"type": "object", "properties": {"post_only_hours": {"type": "integer"}}}
                            }
                        }
                    },
                },
                "get": {
                    "operationId": "get_recent_events_get",
                    "x-original-operationId": "get_recent_events",
                    "parameters": [{"name": "get_only_param", "in": "query", "schema": {"type": "string"}}],
                },
            }
        }
    }
    post_first_matches = [t for t in mcp_endpoint.map_openapi_to_mcp_tools(post_first_spec) if t["name"] == "get_recent_events"]
    assert len(post_first_matches) == 1
    assert "post_only_hours" in post_first_matches[0]["inputSchema"]["properties"]
    assert "get_only_param" not in post_first_matches[0]["inputSchema"]["properties"]
    with patch("api_server.mcp_endpoint.get_registry", return_value=get_first_registry):
        assert mcp_endpoint.find_route_for_tool("get_recent_events")["method"] == "POST"
        assert mcp_endpoint.find_route_for_tool("get_recent_events_post")["method"] == "POST"
    with patch("api_server.mcp_endpoint.get_registry", return_value=post_first_registry):
        assert mcp_endpoint.find_route_for_tool("get_recent_events")["method"] == "POST"
        assert mcp_endpoint.find_route_for_tool("get_recent_events_get")["method"] == "GET"

    # Tied POST routes on different paths must follow OpenAPI earliest-seen path order
    post_on_second_path_registry = [
        {"operation_id": "get_recent_events", "original_operation_id": None, "method": "GET", "path": "/events/recent"},
        {"operation_id": "get_recent_events_other", "original_operation_id": "get_recent_events", "method": "POST", "path": "/events/other"},
        {"operation_id": "get_recent_events_post", "original_operation_id": "get_recent_events", "method": "POST", "path": "/events/recent"},
    ]
    with patch("api_server.mcp_endpoint.get_registry", return_value=post_on_second_path_registry):
        selected = mcp_endpoint.find_route_for_tool("get_recent_events")
        assert selected["method"] == "POST"
        assert selected["path"] == "/events/recent"

    # Oversized notification-only batch returns empty HTTP 400 (no JSON-RPC id)
    oversized_notifs = [
        {"jsonrpc": "2.0", "method": "notifications/initialized"}
        for _ in range(mcp_endpoint.MAX_BATCH_SIZE + 1)
    ]
    over_notif_resp = client.post("/mcp", json=oversized_notifs, headers=auth_headers(api_token))
    assert over_notif_resp.status_code == 400
    assert over_notif_resp.get_data(as_text=True) == ""

    with patch.object(mcp_endpoint, "MAX_ACTIVE_SSE_STREAMS", 0):
        dead_get = client.get(
            "/mcp",
            headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": "b" * 32}),
            buffered=False,
        )
        try:
            assert dead_get.status_code == 404
        finally:
            dead_get.close()

    with patch("api_server.mcp_endpoint.create_session", side_effect=OSError("settings vanished")):
        err_get = client.get("/mcp", headers=auth_headers(api_token, Accept="text/event-stream"), buffered=False)
        try:
            assert err_get.status_code == 500
        finally:
            err_get.close()
    assert mcp_endpoint._active_sse_streams == 0

    init_s = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-03-26")},
        headers=auth_headers(api_token),
    )
    sid_s = init_s.headers["Mcp-Session-Id"]
    with patch.object(mcp_endpoint, "MAX_ACTIVE_SSE_STREAMS", 2), \
         patch.object(mcp_endpoint, "SSE_KEEPALIVE_INTERVAL", 0.05):
        s2_ready = threading.Event()
        release_s2 = threading.Event()
        s2_status = []
        s3_status = []
        worker_errors = []

        def _hold_second_stream():
            try:
                with app.test_client() as c2:
                    r2 = c2.get(
                        "/mcp",
                        headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": sid_s}),
                        buffered=False,
                    )
                    try:
                        s2_status.append(r2.status_code)
                        s2_ready.set()
                        release_s2.wait()
                    finally:
                        r2.close()
            except BaseException as exc:
                worker_errors.append(("t2", exc))
                s2_ready.set()

        def _check_third_stream():
            try:
                with app.test_client() as c3:
                    r3 = c3.get(
                        "/mcp",
                        headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": sid_s}),
                        buffered=False,
                    )
                    try:
                        s3_status.append(r3.status_code)
                    finally:
                        r3.close()
            except BaseException as exc:
                worker_errors.append(("t3", exc))

        s1 = client.get("/mcp", headers=auth_headers(api_token, Accept="text/event-stream", **{"Mcp-Session-Id": sid_s}), buffered=False)
        t2 = threading.Thread(target=_hold_second_stream, daemon=True)
        t3 = threading.Thread(target=_check_third_stream, daemon=True)
        try:
            assert s1.status_code == 200
            t2.start()
            assert s2_ready.wait(timeout=5)
            t3.start()
            t3.join(timeout=5)
            assert not t3.is_alive(), "Third SSE worker stalled"
            # Closing s1 repeatedly while t2 still holds r2 must decrement active count once to 1 and preserve sid_s
            s1.close()
            assert mcp_endpoint._active_sse_streams == 1
            s1.close()
            assert mcp_endpoint._active_sse_streams == 1
            assert mcp_endpoint._is_session_active(sid_s)
        finally:
            release_s2.set()
            try:
                s1.close()
            finally:
                if t2.is_alive():
                    t2.join(timeout=15)
                if t3.is_alive():
                    t3.join(timeout=15)
                assert not t2.is_alive(), "Second SSE worker stalled during teardown"
                assert not t3.is_alive(), "Third SSE worker stalled during teardown"
        assert not worker_errors, f"SSE worker thread(s) raised: {worker_errors!r}"
        assert s2_status == [200]
        assert s3_status == [503]
    mcp_endpoint.delete_session(sid_s)
    assert mcp_endpoint._active_sse_streams == 0


def test_mcp_round13_regression_guards(client, api_token):
    """Verify delete_session log resilience, invalid batch response ID, ID-less tools/call, and 404 before 400."""
    # 1. delete_session() succeeds even if deletion logging raises OSError
    sid_del = mcp_endpoint.create_session()
    with patch.object(mcp_endpoint, "mylog", side_effect=OSError("disk full")):
        assert mcp_endpoint.delete_session(sid_del) is True
    assert mcp_endpoint.delete_session(sid_del) is False

    # 2. Batch item with object-valued response id={} reaches per-item -32600 instead of being skipped
    batch_resp = client.post(
        "/mcp",
        json=[
            {"jsonrpc": "2.0", "id": {}, "result": {}},
            {"jsonrpc": "2.0", "id": 1, "method": "ping"},
        ],
        headers=auth_headers(api_token, **{"MCP-Protocol-Version": "2025-03-26"}),
    )
    assert batch_resp.status_code == 200
    batch_body = batch_resp.get_json()
    assert len(batch_body) == 2
    by_id = _index_batch_by_id(batch_body)
    assert None in by_id and by_id[None]["id"] is None
    assert by_id[None]["error"]["code"] == -32600
    assert by_id[1] == {"jsonrpc": "2.0", "id": 1, "result": {}}

    # 3. ID-less tools/call is rejected with 400 before dispatching the tool; id=0 is preserved
    with patch("api_server.mcp_endpoint.MCP_ADAPTER.call_tool", return_value={"content": [{"type": "text", "text": "ok"}], "isError": False}) as mock_call:
        no_id_call = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "method": "tools/call", "params": {"name": "network_overview", "arguments": {}}},
            headers=auth_headers(api_token),
        )
        assert no_id_call.status_code == 400
        assert no_id_call.get_data(as_text=True) == ""
        mock_call.assert_not_called()

        zero_id_call = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 0, "method": "tools/call", "params": {"name": "network_overview", "arguments": {}}},
            headers=auth_headers(api_token),
        )
        assert zero_id_call.status_code == 200
        zero_call_id = zero_id_call.get_json()["id"]
        assert type(zero_call_id) is int and zero_call_id == 0
        assert mock_call.call_count == 1

    # 4. Terminated session returns 404 before rejecting malformed single-message envelope; live session returns 400
    init_r = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token),
    )
    live_sid = init_r.headers["Mcp-Session-Id"]
    bad_live = client.post(
        "/mcp",
        json={"jsonrpc": "1.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": live_sid}),
    )
    assert bad_live.status_code == 400
    assert client.delete("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": live_sid})).status_code == 200
    bad_dead = client.post(
        "/mcp",
        json={"jsonrpc": "1.0", "id": 1, "method": "ping"},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": live_sid}),
    )
    assert bad_dead.status_code == 404


def test_mcp_round14_regression_guards(client, api_token):
    """Verify mark_session_initialized eviction, authenticated loopback credential forwarding, and initialize 404/400."""
    # 1. mark_session_initialized() evicts an expired session instead of refreshing its activity
    exp_sid = mcp_endpoint.create_session()
    test_tid = threading.get_ident()
    real_monotonic = mcp_endpoint.time.monotonic
    future_now = real_monotonic() + mcp_endpoint.SESSION_TIMEOUT + 10

    def _thread_scoped_monotonic():
        return future_now if threading.get_ident() == test_tid else real_monotonic()

    with patch.object(mcp_endpoint.time, "monotonic", side_effect=_thread_scoped_monotonic):
        assert exp_sid in mcp_endpoint._mcp_sessions
        mcp_endpoint.mark_session_initialized(exp_sid, protocol_version="2025-06-18")
        assert exp_sid not in mcp_endpoint._mcp_sessions

    # 2. Stale Bearer header + valid trimmed query token authenticates and isolates session_key
    synth_token = "synthetic_mcp_token_98765"
    with (
        patch(
            "api_server.mcp_endpoint.get_setting_value",
            side_effect=lambda k, **kw: synth_token if k == "API_TOKEN" else ("20212" if k == "GRAPHQL_PORT" else get_setting_value(k)),
        ),
        patch("api_server.mcp_endpoint.MCP_ADAPTER.call_tool", return_value={"content": [{"type": "text", "text": "ok"}], "isError": False}) as mock_call,
    ):
        r_tool = client.post(
            "/mcp",
            query_string={"token": f" {synth_token} "},
            json={"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": {"name": "devices", "arguments": {}}},
            headers={"Authorization": "Bearer synthetic_stale_token_00000"},
        )
        assert r_tool.status_code == 200
        assert r_tool.get_json()["result"]["isError"] is False
        mock_call.assert_called_once()
        assert mock_call.call_args[1]["session_key"].startswith("auth:")

    # 3. initialize with live session ID -> 400; initialize with terminated session ID -> 404
    init_ok = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token),
    )
    assert init_ok.status_code == 200
    sid = init_ok.headers["Mcp-Session-Id"]

    reinit_live = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid}),
    )
    assert reinit_live.status_code == 400
    assert reinit_live.get_json()["error"]["code"] == -32600

    assert client.delete("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": sid})).status_code == 200

    reinit_dead = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 3, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid}),
    )
    assert reinit_dead.status_code == 404
    assert reinit_dead.get_json()["error"]["code"] == -32001


def test_mcp_round15_regression_guards(client, api_token):
    """Verify initialize handshake validation before session creation, MCP Bearer token checks, and ID-free 413."""
    # 1. Incomplete initialize params return -32602 without calling create_session()
    with patch("api_server.mcp_endpoint.create_session", wraps=mcp_endpoint.create_session) as spy_create:
        for bad_params in [
            {},
            {"protocolVersion": "2025-06-18"},
            {"protocolVersion": "2025-06-18", "capabilities": {}},
            {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "only-name"}},
            {"protocolVersion": "", "capabilities": {}, "clientInfo": {"name": "c", "version": "1"}},
        ]:
            resp = client.post(
                "/mcp",
                json={"jsonrpc": "2.0", "id": 10, "method": "initialize", "params": bad_params},
                headers=auth_headers(api_token),
            )
            assert resp.status_code == 200
            assert resp.get_json()["error"]["code"] == -32602
            assert "Mcp-Session-Id" not in resp.headers
        spy_create.assert_not_called()

    # 2. Non-latin-1 and whitespace-containing API_TOKENs are rejected on /mcp (403);
    #    general routes (/auth) also reject URL query-string tokens (403) per header-only policy
    for bad_mcp_token in ("測試_token_12345", "token with spaces"):
        with patch("api_server.mcp_endpoint.get_setting_value", return_value=bad_mcp_token), \
             patch("api_server.api_server_start.get_setting_value", return_value=bad_mcp_token):
            r_mcp = client.post(
                "/mcp",
                query_string={"token": bad_mcp_token},
                json={"jsonrpc": "2.0", "id": 11, "method": "ping"},
            )
            assert r_mcp.status_code == 403
            r_rest = client.get("/auth", query_string={"token": bad_mcp_token})
            assert r_rest.status_code == 403
    assert client.get("/auth", query_string={"token": api_token}).status_code == 403

    # 3. Oversized notification returns empty HTTP 413 (no JSON-RPC id)
    with patch.object(mcp_endpoint, "MAX_MCP_BODY_BYTES", 32):
        r_413 = client.post(
            "/mcp",
            data=json.dumps({"jsonrpc": "2.0", "method": "notifications/message", "params": {"pad": "x" * 64}}),
            content_type="application/json",
            headers=auth_headers(api_token),
        )
        assert r_413.status_code == 413
        assert r_413.get_data(as_text=True) == ""

    # 4. Batch notification dispatch exception returns empty 500 (not 400)
    with patch("api_server.mcp_endpoint.process_mcp_request", side_effect=RuntimeError("boom")):
        r_batch_err = client.post(
            "/mcp",
            json=[{"jsonrpc": "2.0", "method": "ping"}],
            headers=auth_headers(api_token, **{"MCP-Protocol-Version": "2025-03-26"}),
        )
        assert r_batch_err.status_code == 500
        assert r_batch_err.get_data(as_text=True) == ""

    # 5. ID-less initialize with terminated session returns empty 404; live session returns empty 400
    init_live = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 12, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token),
    )
    sid_16 = init_live.headers["Mcp-Session-Id"]
    r_live_notif = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_16}),
    )
    assert r_live_notif.status_code == 400
    assert r_live_notif.get_data(as_text=True) == ""

    assert client.delete("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_16})).status_code == 200
    r_dead_notif = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_16}),
    )
    assert r_dead_notif.status_code == 404
    assert r_dead_notif.get_data(as_text=True) == ""

    # 6. Non-object result in batch response item gets -32600; cancelled without requestId gets 400;
    #    malformed JSON or null body on terminated session gets 404 before 400
    bad_res_batch = client.post(
        "/mcp",
        json=[
            {"jsonrpc": "2.0", "id": 2, "result": False},
            {"jsonrpc": "2.0", "id": 1, "method": "ping"},
        ],
        headers=auth_headers(api_token, **{"MCP-Protocol-Version": "2025-03-26"}),
    )
    assert bad_res_batch.status_code == 200
    bad_res_body = bad_res_batch.get_json()
    assert len(bad_res_body) == 2
    by_id = _index_batch_by_id(bad_res_body)
    assert by_id[2]["error"]["code"] == -32600
    assert by_id[1] == {"jsonrpc": "2.0", "id": 1, "result": {}}

    bad_cancel = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "method": "notifications/cancelled"},
        headers=auth_headers(api_token),
    )
    assert bad_cancel.status_code == 400
    assert bad_cancel.get_data(as_text=True) == ""

    dead_null = client.post(
        "/mcp",
        data="null",
        content_type="application/json",
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_16, "MCP-Protocol-Version": "2025-06-18"}),
    )
    assert dead_null.status_code == 404
    dead_bad_json = client.post(
        "/mcp",
        data="{invalid",
        content_type="application/json",
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_16, "MCP-Protocol-Version": "2025-06-18"}),
    )
    assert dead_bad_json.status_code == 404

    # 7. Oversized POST with terminated session returns 404 before 413; create_session OSError returns -32603 with id
    with patch.object(mcp_endpoint, "MAX_MCP_BODY_BYTES", 32):
        dead_413 = client.post(
            "/mcp",
            data=json.dumps({"jsonrpc": "2.0", "id": 13, "method": "ping", "params": {"pad": "x" * 64}}),
            content_type="application/json",
            headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_16, "MCP-Protocol-Version": "2025-06-18"}),
        )
        assert dead_413.status_code == 404

    with patch("api_server.mcp_endpoint.create_session", side_effect=OSError("boom")):
        init_err = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 14, "method": "initialize", "params": init_params("2025-06-18")},
            headers=auth_headers(api_token),
        )
        assert init_err.status_code == 500
        init_err_id = init_err.get_json()["id"]
        assert type(init_err_id) is int and init_err_id == 14
        assert init_err.get_json()["error"]["code"] == -32603


# =============================================================================
# NAX-3: INTENT MCP CUTOVER, DYNAMIC DISCOVERY, LLMS.TXT & SESSION ISOLATION
# =============================================================================

def test_nax3_initialize_and_tools_list_dynamic_host(client, api_token):
    """initialize and tools/list advertise dynamic Host header and stay under 6000 compact bytes."""
    headers = auth_headers(api_token, Host="192.168.50.10:20212")

    init_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 101, "method": "initialize", "params": init_params("2025-06-18")},
        headers=headers,
    )
    assert init_resp.status_code == 200
    instructions = init_resp.get_json()["result"]["instructions"]
    assert "http://192.168.50.10:20212/openapi.json" in instructions
    assert "netalertx://llms.txt" in instructions

    list_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 102, "method": "tools/list"},
        headers=headers,
    )
    assert list_resp.status_code == 200
    result = list_resp.get_json()["result"]
    tools = result["tools"]
    assert len(tools) == 7
    compact_bytes = len(json.dumps(result, separators=(",", ":")).encode("utf-8"))
    assert compact_bytes < 6000
    overview = next(t for t in tools if t["name"] == "network_overview")
    assert "http://192.168.50.10:20212/openapi.json" in overview["description"]


def test_nax3_llms_txt_resource_and_links_integrity(client, api_token):
    """netalertx://llms.txt works without NETALERTX_LOG, substitutes host, and all doc links exist."""
    repo_root = Path(__file__).resolve().parents[2]
    llms_file = repo_root / "front" / "llms.txt"
    lines = llms_file.read_text(encoding="utf-8").splitlines()
    assert len(lines) <= 80

    doc_urls = re.findall(r"https://raw\.githubusercontent\.com/netalertx/NetAlertX/main/docs/([A-Za-z0-9_.-]+\.md)", "\n".join(lines))
    assert len(doc_urls) == 24
    for filename in doc_urls:
        assert (repo_root / "docs" / filename).is_file(), f"Missing doc file: docs/{filename}"

    with patch.dict("os.environ", {"NETALERTX_LOG": ""}):
        resp = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 103, "method": "resources/read", "params": {"uri": "netalertx://llms.txt"}},
            headers=auth_headers(api_token, Host="192.168.50.10:20212"),
        )
    assert resp.status_code == 200
    text = resp.get_json()["result"]["contents"][0]["text"]
    assert "http://192.168.50.10:20212/mcp" in text
    assert "http://192.168.50.10:20212/openapi.json" in text
    assert "<HOST>:<GRAPHQL_PORT>" not in text


def test_nax3_forwarded_headers_and_host_validation(client, api_token):
    """Trusted loopback honors X-Forwarded-Proto/Prefix; untrusted or malformed Host falls back."""
    # Trusted loopback (127.0.0.1)
    trusted_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 104, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(
            api_token,
            Host="192.168.50.10:20212",
            **{"X-Forwarded-Proto": "https", "X-Forwarded-Prefix": "/app"},
        ),
        environ_base={"REMOTE_ADDR": "127.0.0.1"},
    )
    assert trusted_resp.status_code == 200
    assert "https://192.168.50.10:20212/app/openapi.json" in trusted_resp.get_json()["result"]["instructions"]

    # Trusted IPv6 loopback (::1)
    trusted_v6_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 106, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(
            api_token,
            Host="192.168.50.10:20212",
            **{"X-Forwarded-Proto": "https", "X-Forwarded-Prefix": "/app"},
        ),
        environ_base={"REMOTE_ADDR": "::1"},
    )
    assert trusted_v6_resp.status_code == 200
    assert "https://192.168.50.10:20212/app/openapi.json" in trusted_v6_resp.get_json()["result"]["instructions"]

    # Untrusted remote ignores X-Forwarded-*
    untrusted_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 105, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(
            api_token,
            Host="192.168.50.10:20212",
            **{"X-Forwarded-Proto": "https", "X-Forwarded-Prefix": "/evil"},
        ),
        environ_base={"REMOTE_ADDR": "10.9.8.7"},
    )
    assert untrusted_resp.status_code == 200
    instr = untrusted_resp.get_json()["result"]["instructions"]
    assert "http://192.168.50.10:20212/openapi.json" in instr
    assert "/evil" not in instr

    # Malformed / hostile Host headers fall back to localhost:20212
    for bad_host in ("evil.com/path", "evil:badport", "evil:1:2", "-flag", "a..b"):
        with app.test_request_context(), patch.object(mcp_endpoint.request, "host", bad_host):
            assert mcp_endpoint._get_request_api_base() == "http://localhost:20212"


@pytest.mark.parametrize("dangerous_tool", [
    "dbquery_read",
    "dbquery_write",
    "dbquery_update",
    "dbquery_delete",
    "get_setting",
    "login",
    "delete_devices",
    "import_devices",
])
def test_nax3_unbound_dangerous_tools_return_32601(client, api_token, dangerous_tool):
    """Unbound legacy/dangerous tools return JSON-RPC -32601 Method/Tool not found."""
    resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 107, "method": "tools/call", "params": {"name": dangerous_tool, "arguments": {}}},
        headers=auth_headers(api_token),
    )
    assert resp.status_code == 200
    body = resp.get_json()
    assert body["error"]["code"] == -32601


def test_nax3_logs_redact_secrets_and_block_traversal(client, api_token, tmp_path):
    """netalertx://logs/* scrubs credentials via redact_secrets() and blocks ../../ traversal."""
    log_dir = tmp_path / "logs"
    log_dir.mkdir()
    secret_val = "".join(["super", "_secret_", "999"])
    (log_dir / "app.log").write_text(
        f"API_TOKEN={secret_val}\nGET /mcp?token={secret_val}\nAuthorization: Bearer {secret_val}\n",
        encoding="utf-8",
    )
    with patch.dict("os.environ", {"NETALERTX_LOG": str(log_dir)}):
        resp = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 108, "method": "resources/read", "params": {"uri": "netalertx://logs/app.log"}},
            headers=auth_headers(api_token),
        )
        assert resp.status_code == 200
        text = resp.get_json()["result"]["contents"][0]["text"]
        assert secret_val not in text

        trav = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 109, "method": "resources/read", "params": {"uri": "netalertx://logs/../../etc/passwd"}},
            headers=auth_headers(api_token),
        )
        assert "Access denied" in trav.get_json()["result"]["contents"][0]["text"]


def test_nax3_purge_records_session_isolation(client, api_token):
    """Stateful Mcp-Session-Id isolates 2-stage purge_records confirmation tokens."""
    init_a = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 110, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token),
    )
    sid_a = init_a.headers["Mcp-Session-Id"]

    init_b = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 111, "method": "initialize", "params": init_params("2025-06-18")},
        headers=auth_headers(api_token),
    )
    sid_b = init_b.headers["Mcp-Session-Id"]

    # Stage 1 in session A
    stage1 = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 112,
            "method": "tools/call",
            "params": {"name": "purge_records", "arguments": {"stage": "request", "operation": "delete_old_events"}},
        },
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_a}),
    )
    assert stage1.status_code == 200
    stage1_text = stage1.get_json()["result"]["content"][0]["text"]
    assert "request_id" in stage1_text
    m = re.search(r'request_id:\s*"?([A-Za-z0-9_.-]+)"?', stage1_text)
    assert m is not None
    req_id_a = m.group(1)
    mp = re.search(r'confirm_phrase:\s*"?([^"\n]+)"?', stage1_text)
    assert mp is not None
    confirm_phrase_a = mp.group(1).strip()

    # Session B cannot redeem Session A's request_id even with valid confirm_phrase
    stage2_b = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 113,
            "method": "tools/call",
            "params": {
                "name": "purge_records",
                "arguments": {
                    "stage": "confirm",
                    "operation": "delete_old_events",
                    "request_id": req_id_a,
                    "confirm_phrase": confirm_phrase_a,
                },
            },
        },
        headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_b}),
    )
    assert stage2_b.status_code == 200
    stage2_b_res = stage2_b.get_json()["result"]
    assert stage2_b_res["isError"] is True
    assert "mismatch" in stage2_b_res["content"][0]["text"]

    # Deterministic all-digit request_id is YAML-quoted and parsed cleanly
    with patch("api_server.mcp_helpers.secrets.token_hex", return_value="1234567890123456"):
        stage1_num = client.post(
            "/mcp",
            json={
                "jsonrpc": "2.0",
                "id": 114,
                "method": "tools/call",
                "params": {"name": "purge_records", "arguments": {"stage": "request", "operation": "delete_old_events"}},
            },
            headers=auth_headers(api_token, **{"Mcp-Session-Id": sid_a}),
        )
    assert stage1_num.status_code == 200
    stage1_num_text = stage1_num.get_json()["result"]["content"][0]["text"]
    assert '"1234567890123456"' in stage1_num_text
    m_num = re.search(r'request_id:\s*"?([A-Za-z0-9_.-]+)"?', stage1_num_text)
    assert m_num is not None and m_num.group(1) == "1234567890123456"


def test_nax3_mcp_endpoint_coverage_boost(client, api_token, tmp_path):
    """Cover host/port edge cases, stateless dispatch, resource errors, and _execute_tool methods."""
    # 1. _get_safe_graphql_port TypeError and invalid port fallback
    with patch("api_server.mcp_endpoint.get_setting_value", side_effect=[TypeError("no kw"), "invalid"]):
        assert mcp_endpoint._get_safe_graphql_port() == 20212

    # 2. _is_valid_host_header IPv6 & _get_request_api_base outside request context
    assert mcp_endpoint._is_valid_host_header("[::1]:20212") is True
    assert mcp_endpoint._is_valid_host_header("[::1]:99999") is False
    assert mcp_endpoint._is_valid_host_header("[bad") is False
    assert mcp_endpoint._get_request_host_port().startswith("localhost:")
    assert mcp_endpoint._get_request_api_base().startswith("http://localhost:")

    # 3. tools/call validation & stateless fallback
    bad_name = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 201, "method": "tools/call", "params": {"name": 123, "arguments": {}}},
        headers=auth_headers(api_token),
    )
    assert bad_name.get_json()["error"]["code"] == -32602

    bad_args = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 202, "method": "tools/call", "params": {"name": "devices", "arguments": "not-dict"}},
        headers=auth_headers(api_token),
    )
    assert bad_args.get_json()["error"]["code"] == -32602

    with patch("api_server.mcp_endpoint.MCP_ADAPTER.call_tool", return_value={"content": [], "isError": False}) as mock_call:
        res = mcp_endpoint._dispatch_mcp_method("tools/call", 203, {"name": "devices", "arguments": {}}, None, "2025-06-18")
        assert res["result"]["isError"] is False
        assert mock_call.call_args[1]["session_key"].startswith("auth:")

    # 4. get_log_dir & _read_resource edge cases
    def _no_kw_empty(key, *args, **kwargs):
        if kwargs:
            raise TypeError("no kw")
        return ""

    with patch.dict("os.environ", {"NETALERTX_LOG": ""}), \
         patch("api_server.mcp_endpoint.get_setting_value", side_effect=_no_kw_empty):
        assert mcp_endpoint.get_log_dir() == ""
        assert "not configured" in mcp_endpoint._read_resource("netalertx://logs/app.log")[0]["text"]

    assert "Unknown resource type" in mcp_endpoint._read_resource("netalertx://unknown/thing")[0]["text"]

    # 5. _execute_tool GET/PUT/DELETE/error paths
    with app.test_request_context(headers={"Authorization": f"Bearer {api_token}"}), \
         patch("api_server.mcp_endpoint.is_tool_disabled", return_value=False), \
         patch("api_server.mcp_endpoint.requests") as mock_req:
        mock_req.Timeout = real_requests.Timeout
        mock_req.get.return_value.status_code = 200
        mock_req.get.return_value.json.return_value = {"ok": True}
        mock_req.put.return_value.status_code = 200
        mock_req.put.return_value.json.return_value = {"ok": True}
        mock_req.delete.return_value.status_code = 200
        mock_req.delete.return_value.json.return_value = {"ok": True}

        assert mcp_endpoint._execute_tool({"path": "/devices", "method": "GET", "operation_id": "d_get"}, {})["isError"] is False
        assert mcp_endpoint._execute_tool({"path": "/devices", "method": "PUT", "operation_id": "d_put"}, {"a": 1})["isError"] is False
        assert mcp_endpoint._execute_tool({"path": "/devices", "method": "DELETE", "operation_id": "d_del"}, {})["isError"] is False

        mock_req.get.side_effect = RuntimeError("boom")
        assert mcp_endpoint._execute_tool({"path": "/devices", "method": "GET", "operation_id": "d_err"}, {})["isError"] is True


def test_nax3_execute_tool_and_openapi_edge_branches(api_token):
    """Cover _execute_tool, get_openapi_spec, and map_openapi_to_mcp_tools edge branches."""
    # Disabled tool
    with patch("api_server.mcp_endpoint.is_tool_disabled", return_value=True):
        res_dis = mcp_endpoint._execute_tool({"path": "/devices", "method": "GET", "operation_id": "d_dis"}, {})
        assert res_dis["isError"] is True
        assert "is disabled" in res_dis["content"][0]["text"]

    # Missing GRAPHQL_PORT
    with patch("api_server.mcp_endpoint.is_tool_disabled", return_value=False), \
         patch("api_server.mcp_endpoint.get_setting_value", return_value=""):
        res_port = mcp_endpoint._execute_tool({"path": "/devices", "method": "GET", "operation_id": "d_port"}, {})
        assert res_port["isError"] is True
        assert "GRAPHQL_PORT not configured" in res_port["content"][0]["text"]

    # g.mcp_auth_token, Pydantic ValidationError, PATCH, plain-text fallback, and Timeout
    with app.test_request_context("/mcp?token=qtok123"):
        g.mcp_auth_token = "tok123"
        with patch("api_server.mcp_endpoint.is_tool_disabled", return_value=False), \
             patch("api_server.mcp_endpoint.requests") as mock_req:
            mock_req.Timeout = real_requests.Timeout
            # ValidationError
            res_val = mcp_endpoint._execute_tool(
                {"path": "/devices/search", "method": "POST", "operation_id": "d_val", "request_model": DeviceSearchRequest},
                {"query": ""},
            )
            assert res_val["isError"] is True

            # PATCH + plain-text response fallback
            mock_req.patch.return_value.status_code = 200
            mock_req.patch.return_value.json.side_effect = ValueError("not json")
            mock_req.patch.return_value.text = "plain metrics"
            res_patch = mcp_endpoint._execute_tool({"path": "/devices", "method": "PATCH", "operation_id": "d_patch"}, {"a": 1})
            assert res_patch["isError"] is False
            assert "plain metrics" in res_patch["content"][0]["text"]

            # Timeout
            mock_req.get.side_effect = real_requests.Timeout("slow")
            res_to = mcp_endpoint._execute_tool({"path": "/devices", "method": "GET", "operation_id": "d_to"}, {})
            assert res_to["isError"] is True

    # get_openapi_spec fallback on RuntimeError
    with patch("api_server.mcp_endpoint.generate_openapi_spec", side_effect=RuntimeError("boom")):
        spec = mcp_endpoint.get_openapi_spec(force_refresh=True)
        assert spec["openapi"] == "3.1.0"

    # map_openapi_to_mcp_tools edge cases
    assert mcp_endpoint.map_openapi_to_mcp_tools({}) == []
    edge_spec = {
        "paths": {
            "/x": {
                "get": {"summary": "no op id"},
                "post": {
                    "operationId": "op_defs",
                    "parameters": [{"in": "query"}],
                    "requestBody": {"content": {"application/json": {"schema": {"$defs": {"A": {"type": "string"}}, "type": "object"}}}},
                },
            }
        }
    }
    with patch("api_server.mcp_endpoint.is_tool_disabled", return_value=False):
        mapped = mcp_endpoint.map_openapi_to_mcp_tools(edge_spec)
        assert len(mapped) == 1
        assert mapped[0]["name"] == "op_defs"


def test_nax3_session_resource_jsonrpc_http_edges(client, api_token, tmp_path):
    """Cover session, resource, JSON-RPC, host, Accept, and HTTP method edge branches."""
    # _signal_session_closed on full queue
    q = queue.Queue(maxsize=1)
    q.put({"a": 1})
    mcp_endpoint._signal_session_closed(q)

    # is_valid_session_id / get_session / create_session queue maxsize
    assert mcp_endpoint.is_valid_session_id(None) is False
    assert mcp_endpoint.get_session("bad") is None
    with patch("api_server.mcp_endpoint.get_setting_value", side_effect=lambda k, **kw: "0" if k == "MCP_QUEUE_MAXSIZE" else None):
        sid_zero = mcp_endpoint.create_session()
        if sid_zero:
            mcp_endpoint.delete_session(sid_zero)
    with patch("api_server.mcp_endpoint.get_setting_value", side_effect=lambda k, **kw: "bad" if k == "MCP_QUEUE_MAXSIZE" else None):
        sid_bad = mcp_endpoint.create_session()
        if sid_bad:
            mcp_endpoint.delete_session(sid_bad)

    # _get_allowed_mcp_origins with empty CORS_ORIGINS
    with patch("api_server.mcp_endpoint.get_setting_value", return_value=""):
        assert "http://localhost:20212" in mcp_endpoint._get_allowed_mcp_origins()

    # _list_resources with empty log_dir and OSError on plugins dir
    with patch("api_server.mcp_endpoint.get_log_dir", return_value=""):
        assert len(mcp_endpoint._list_resources()) == 1
    log_dir = tmp_path / "logs"
    (log_dir / "plugins").mkdir(parents=True)
    with patch("api_server.mcp_endpoint.get_log_dir", return_value=str(log_dir)), \
         patch("api_server.mcp_endpoint.os.listdir", side_effect=OSError("perm")):
        assert len(mcp_endpoint._list_resources()) >= 1

    # _read_resource OSError on llms.txt and log file (module-scoped open mock avoids logger thread race)
    with patch("api_server.mcp_endpoint.open", create=True, side_effect=OSError("read err")):
        assert "Error: llms.txt" in mcp_endpoint._read_resource("netalertx://llms.txt")[0]["text"]
    with patch("api_server.mcp_endpoint.get_log_dir", return_value=str(log_dir)), \
         patch("api_server.mcp_endpoint.os.open", side_effect=OSError("read err")):
        assert "Error reading file" in mcp_endpoint._read_resource("netalertx://logs/app.log")[0]["text"]

    # _is_jsonrpc_response_object & process_mcp_request edges
    assert mcp_endpoint._is_jsonrpc_response_object("not-dict") is False
    assert mcp_endpoint._is_jsonrpc_response_object({"jsonrpc": "2.0"}) is False
    assert mcp_endpoint._is_jsonrpc_response_object({"jsonrpc": "2.0", "id": 1, "error": {"code": True, "message": "x"}}) is False
    assert mcp_endpoint._is_jsonrpc_response_object({"jsonrpc": "2.0", "id": 1, "error": {"code": -1, "message": 5}}) is False

    assert mcp_endpoint.process_mcp_request("not-dict")["error"]["code"] == -32600
    assert mcp_endpoint.process_mcp_request({"jsonrpc": "2.0", "id": True, "method": "ping"})["error"]["code"] == -32600
    assert mcp_endpoint.process_mcp_request({"jsonrpc": "1.0", "id": 1, "method": "ping"})["error"]["code"] == -32600
    assert mcp_endpoint.process_mcp_request({"jsonrpc": "2.0", "id": 1, "method": "ping", "params": [1]})["error"]["code"] == -32602
    assert not isinstance(mcp_endpoint.process_mcp_request({"jsonrpc": "2.0", "method": "ping", "params": [1]}), dict)

    # _is_valid_host_header & _accepts_event_stream edges
    assert mcp_endpoint._is_valid_host_header("bad$host") is False
    assert mcp_endpoint._is_valid_host_header("a:b:c") is False
    assert mcp_endpoint._is_valid_host_header(":20212") is False
    assert mcp_endpoint._is_valid_host_header("host:abc") is False
    assert mcp_endpoint._is_valid_host_header("host:0") is False
    assert mcp_endpoint._accepts_event_stream("") is True
    assert mcp_endpoint._accepts_event_stream(" , text/*;q=bad, text/event-stream;charset=\"utf-8\"") is True

    # HTTP auth, GET /mcp, and PUT /mcp edges
    assert client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "ping"}).status_code in (401, 403)
    assert client.get("/mcp", headers=auth_headers(api_token, **{"MCP-Protocol-Version": "1999-01-01"})).status_code == 400
    assert client.get("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": "bad"})).status_code == 400

    init_r = client.post("/mcp", json={"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": init_params("2025-06-18")}, headers=auth_headers(api_token))
    sid = init_r.headers["Mcp-Session-Id"]
    assert client.get("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": sid, "MCP-Protocol-Version": "2024-11-05"})).status_code == 400
    mcp_endpoint.delete_session(sid)
    assert client.get("/mcp", headers=auth_headers(api_token, **{"Mcp-Session-Id": sid})).status_code == 404

    with app.test_request_context("/mcp", method="PUT", headers=auth_headers(api_token)):
        resp_put = mcp_endpoint.mcp_streamable_http()
        status = resp_put[1] if isinstance(resp_put, tuple) else resp_put.status_code
        assert status == 405

    # Extra coverage: _get_safe_graphql_port out-of-range, _is_valid_host_header ipv6 bad port, process_mcp_request batch
    with patch("api_server.mcp_endpoint.get_setting_value", return_value="99999"):
        assert mcp_endpoint._get_safe_graphql_port() == 20212
    assert mcp_endpoint._is_valid_host_header("[::1]:0") is False
    assert mcp_endpoint._is_valid_host_header("a..b") is False
    assert mcp_endpoint._is_valid_host_header("-bad") is False


def test_nax3_r2_hardening_and_param_validation(client, api_token):
    """Verify r2 host/prefix hardening, forwarded llms.txt rendering, and JSON-RPC param validation."""
    # 1. Host header hardening: reject CRLF, newline, mid-string brackets, invalid IPv6; accept valid IPv6
    for bad_host in ("evil.com\r\nInjected: 1", "evil.com\n", "evil[1].com:20212", "[::::]:20212"):
        assert mcp_endpoint._is_valid_host_header(bad_host) is False
        with app.test_request_context(), patch.object(mcp_endpoint.request, "host", bad_host):
            assert mcp_endpoint._get_request_api_base() == "http://localhost:20212"

    assert mcp_endpoint._is_valid_host_header("[::1]") is True
    assert mcp_endpoint._is_valid_host_header("[::1]:20212") is True

    # 2. Dot-segment X-Forwarded-Prefix rejected to ""
    for dot_prefix in ("/.", "/./app"):
        with app.test_request_context(
            headers={"Host": "192.168.50.10:20212", "X-Forwarded-Proto": "https", "X-Forwarded-Prefix": dot_prefix},
            environ_base={"REMOTE_ADDR": "127.0.0.1"},
        ):
            assert mcp_endpoint._get_request_api_base() == "https://192.168.50.10:20212"

    # 3. resources/read netalertx://llms.txt with trusted loopback forwarded headers
    llms_resp = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 301, "method": "resources/read", "params": {"uri": "netalertx://llms.txt"}},
        headers=auth_headers(
            api_token,
            Host="192.168.50.10:20212",
            **{"X-Forwarded-Proto": "https", "X-Forwarded-Prefix": "/app"},
        ),
        environ_base={"REMOTE_ADDR": "127.0.0.1"},
    )
    assert llms_resp.status_code == 200
    llms_text = llms_resp.get_json()["result"]["contents"][0]["text"]
    assert "https://192.168.50.10:20212/app/mcp" in llms_text
    assert "https://192.168.50.10:20212/app/openapi.json" in llms_text

    # 4. prompts/get, resources/read, tools/call param validation
    p_none = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 302, "method": "prompts/get", "params": {"name": "analyze_network_health", "arguments": None}},
        headers=auth_headers(api_token),
    )
    assert p_none.status_code == 200
    assert "messages" in p_none.get_json()["result"]

    p_bad_args = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 303, "method": "prompts/get", "params": {"name": "analyze_network_health", "arguments": "bad"}},
        headers=auth_headers(api_token),
    )
    assert p_bad_args.get_json()["error"]["code"] == -32602

    p_bad_name = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 304, "method": "prompts/get", "params": {"name": 123}},
        headers=auth_headers(api_token),
    )
    assert p_bad_name.get_json()["error"]["code"] == -32602

    r_bad_uri = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 305, "method": "resources/read", "params": {"uri": 123}},
        headers=auth_headers(api_token),
    )
    assert r_bad_uri.get_json()["error"]["code"] == -32602

    with patch("api_server.mcp_endpoint.MCP_ADAPTER.call_tool", return_value={"content": [], "isError": False}):
        t_none = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 306, "method": "tools/call", "params": {"name": "network_overview", "arguments": None}},
            headers=auth_headers(api_token),
        )
        assert t_none.status_code == 200
        assert t_none.get_json()["result"]["isError"] is False


def test_mcp_logs_strip_ansi_and_redact_mid_token_secrets(client, api_token, tmp_path, monkeypatch):
    """resources/read on logs strips CSI/OSC ANSI sequences before secret redaction."""
    log_dir = tmp_path / "log"
    plugins_dir = log_dir / "plugins"
    plugins_dir.mkdir(parents=True)
    (log_dir / "app.log").write_text(
        "\x1b[31mINFO\x1b[0m startup\n"
        "\x1b]0;title\x07API_TOKEN=\x1b[32mtok_demo_123\x1b[0m\n",
        encoding="utf-8",
    )
    (plugins_dir / "last_result.ARPSCAN.log").write_text(
        "\x1b[33mWARN\x1b[0m scan complete\n",
        encoding="utf-8",
    )
    monkeypatch.setenv("NETALERTX_LOG", str(log_dir))

    res_app = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 401, "method": "resources/read", "params": {"uri": "netalertx://logs/app.log"}},
        headers=auth_headers(api_token),
    )
    app_text = res_app.get_json()["result"]["contents"][0]["text"]
    assert "\x1b" not in app_text
    assert "INFO startup" in app_text
    assert "tok_demo_123" not in app_text
    assert "API_TOKEN=<redacted>" in app_text

    res_plugin = client.post(
        "/mcp",
        json={
            "jsonrpc": "2.0",
            "id": 402,
            "method": "resources/read",
            "params": {"uri": "netalertx://logs/plugins/last_result.ARPSCAN.log"},
        },
        headers=auth_headers(api_token),
    )
    plugin_text = res_plugin.get_json()["result"]["contents"][0]["text"]
    assert "\x1b" not in plugin_text
    assert "WARN scan complete" in plugin_text


def test_mcp_logs_reject_symlinks_temp_files_and_traversal(client, api_token, tmp_path, monkeypatch):
    """Symlinked logs and .encoded./.decoded. temp files are excluded from list and denied on read."""
    log_dir = tmp_path / "log"
    plugins_dir = log_dir / "plugins"
    plugins_dir.mkdir(parents=True)
    secret_file = tmp_path / "outside.log"
    secret_file.write_text("secret-outside", encoding="utf-8")

    (log_dir / "app.log").symlink_to(secret_file)
    (plugins_dir / "sym.log").symlink_to(secret_file)
    (plugins_dir / "script.encoded.log").write_text("encoded", encoding="utf-8")
    (plugins_dir / "script.decoded.log").write_text("decoded", encoding="utf-8")
    (plugins_dir / "valid.log").write_text("ok", encoding="utf-8")
    monkeypatch.setenv("NETALERTX_LOG", str(log_dir))

    res_list = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 403, "method": "resources/list"},
        headers=auth_headers(api_token),
    )
    uris = [item["uri"] for item in res_list.get_json()["result"]["resources"]]
    assert "netalertx://logs/app.log" not in uris
    assert "netalertx://logs/plugins/sym.log" not in uris
    assert "netalertx://logs/plugins/script.encoded.log" not in uris
    assert "netalertx://logs/plugins/script.decoded.log" not in uris
    assert "netalertx://logs/plugins/valid.log" in uris

    for bad_uri, expected in (
        ("netalertx://logs/app.log", "symlink not allowed"),
        ("netalertx://logs/.log", "path outside log directory"),
        ("netalertx://logs/plugins/sym.log", "symlink not allowed"),
        ("netalertx://logs/plugins/script.encoded.log", "path outside log directory"),
        ("netalertx://logs/plugins/script.ENCODED.log", "path outside log directory"),
        ("netalertx://logs/plugins/script.Decoded.log", "path outside log directory"),
        ("netalertx://logs/plugins/.log", "path outside log directory"),
        ("netalertx://logs/plugins/.hidden.log", "path outside log directory"),
        ("netalertx://logs/plugins/a..b.log", "path outside log directory"),
        (f"netalertx://logs/plugins/{'a' * 129}.log", "path outside log directory"),
        ("netalertx://logs/../../etc/passwd", "path outside log directory"),
    ):
        res_read = client.post(
            "/mcp",
            json={"jsonrpc": "2.0", "id": 404, "method": "resources/read", "params": {"uri": bad_uri}},
            headers=auth_headers(api_token),
        )
        assert expected in res_read.get_json()["result"]["contents"][0]["text"]

    # _list_resources excludes uppercase temp files, leading-dot files, double-dot files, FIFOs, non-regular top-level app.log, regular-file plugins, and symlinked plugins/
    (plugins_dir / "upper.ENCODED.log").write_text("x\n", encoding="utf-8")
    (plugins_dir / "mixed.Decoded.log").write_text("x\n", encoding="utf-8")
    (plugins_dir / ".log").write_text("x\n", encoding="utf-8")
    (plugins_dir / ".hidden.log").write_text("x\n", encoding="utf-8")
    (plugins_dir / "a..b.log").write_text("x\n", encoding="utf-8")
    (plugins_dir / "ansi_sec.log").write_text("\x1b[31mAPI_TOKEN=tok_ep_1\x1b[0m\n", encoding="utf-8")
    fifo_p = plugins_dir / "pipe.log"
    os.mkfifo(fifo_p)
    top_fifo_dir = tmp_path / "top_fifo_log"
    top_fifo_dir.mkdir()
    os.mkfifo(top_fifo_dir / "app.log")
    (top_fifo_dir / "plugins").write_text("not-a-dir", encoding="utf-8")
    monkeypatch.setenv("NETALERTX_LOG", str(top_fifo_dir))
    top_uris = [r["uri"] for r in mcp_endpoint._list_resources()]
    assert "netalertx://logs/app.log" not in top_uris
    assert "symlink or non-directory path not allowed" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]

    monkeypatch.setenv("NETALERTX_LOG", str(log_dir))
    list_uris = [r["uri"] for r in mcp_endpoint._list_resources()]
    for excluded in (
        "netalertx://logs/plugins/upper.ENCODED.log",
        "netalertx://logs/plugins/mixed.Decoded.log",
        "netalertx://logs/plugins/.log",
        "netalertx://logs/plugins/.hidden.log",
        "netalertx://logs/plugins/a..b.log",
        "netalertx://logs/plugins/pipe.log",
    ):
        assert excluded not in list_uris

    # Combined ANSI + secret scrubbing in plugins/ansi_sec.log & real FIFO rejection
    res_as = mcp_endpoint._read_resource("netalertx://logs/plugins/ansi_sec.log")[0]["text"]
    assert "\x1b[" not in res_as and "[31m" not in res_as and "tok_ep_1" not in res_as and "<redacted>" in res_as
    assert "not a regular file" in mcp_endpoint._read_resource("netalertx://logs/plugins/pipe.log")[0]["text"]

    # Symlinked plugins/ directory excluded from both resources/list and resources/read
    sym_plugins_root = tmp_path / "sym_log"
    sym_plugins_root.mkdir()
    (sym_plugins_root / "plugins").symlink_to(plugins_dir)
    monkeypatch.setenv("NETALERTX_LOG", str(sym_plugins_root))
    assert not any(r["uri"].startswith("netalertx://logs/plugins/") for r in mcp_endpoint._list_resources())
    res_sym_dir = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 406, "method": "resources/read", "params": {"uri": "netalertx://logs/plugins/valid.log"}},
        headers=auth_headers(api_token),
    )
    assert "symlink or non-directory path not allowed" in res_sym_dir.get_json()["result"]["contents"][0]["text"]

    # ELOOP, ENOTDIR, non-regular S_ISREG fstat, os.fdopen exception, and cleanup-error edges
    monkeypatch.setenv("NETALERTX_LOG", str(log_dir))
    assert "File not found" in mcp_endpoint._read_resource("netalertx://logs/missing_xyz.log")[0]["text"]
    assert "Unknown resource" in mcp_endpoint._read_resource("netalertx://other/x")[0]["text"]
    with patch("api_server.mcp_endpoint.get_log_dir", return_value=""):
        assert "not configured" in mcp_endpoint._read_resource("netalertx://logs/app.log")[0]["text"]
    with patch("api_server.mcp_endpoint.os.open", side_effect=OSError(errno.ELOOP, "symlink")):
        assert "symlink not allowed" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]
    with patch("api_server.mcp_endpoint.os.open", side_effect=OSError(errno.ENOTDIR, "not dir")):
        assert "symlink or non-directory path not allowed" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]
    with patch("api_server.mcp_endpoint.os.open", side_effect=OSError(errno.EACCES, "perm")), \
         patch("api_server.mcp_endpoint.mylog", side_effect=RuntimeError("log err")):
        assert "Error reading file" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]
    with patch("api_server.mcp_endpoint.os.open", side_effect=[101, 102, 999]), \
         patch("api_server.mcp_endpoint.os.fstat", return_value=MagicMock(st_mode=0)), \
         patch("api_server.mcp_endpoint.os.close") as mock_close:
        assert "Access denied" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]
        assert [c.args for c in mock_close.call_args_list] == [(999,), (102,), (101,)]
    with patch("api_server.mcp_endpoint.os.open", side_effect=[201, 202, 998]), \
         patch("api_server.mcp_endpoint.os.fstat", return_value=MagicMock(st_mode=0o100644)), \
         patch("api_server.mcp_endpoint.os.fdopen", side_effect=OSError("fdopen err")), \
         patch("api_server.mcp_endpoint.os.close", side_effect=OSError("close err")) as mock_close_fd:
        assert "Error reading file" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]
        assert [c.args for c in mock_close_fd.call_args_list] == [(998,), (202,), (201,)]
    with patch("api_server.mcp_endpoint.os.open", side_effect=[301, 302, 997]), \
         patch("api_server.mcp_endpoint.os.fstat", return_value=MagicMock(st_mode=0o100644)), \
         patch("api_server.mcp_endpoint.os.fdopen", side_effect=RuntimeError("boom")), \
         patch("api_server.mcp_endpoint.mylog", side_effect=RuntimeError("log err")), \
         patch("api_server.mcp_endpoint.os.close") as mock_close_rt:
        assert "Error reading file" in mcp_endpoint._read_resource("netalertx://logs/plugins/valid.log")[0]["text"]
        assert [c.args for c in mock_close_rt.call_args_list] == [(997,), (302,), (301,)]


def test_mcp_session_cleanup_helpers():
    """Session queue signaling, expiry logging error handling, and cleanup loop exit cleanly."""
    q_full = queue.Queue(maxsize=1)
    q_full.put_nowait("item")
    with patch.object(q_full, "get_nowait", side_effect=queue.Empty):
        mcp_endpoint._signal_session_closed(q_full)
    assert q_full.qsize() == 1
    with patch("api_server.mcp_endpoint.mylog", side_effect=RuntimeError("log fail")) as mock_log:
        mcp_endpoint._log_evicted_sessions(["sid1"])
    mock_log.assert_called_once()
    with patch("api_server.mcp_endpoint._cleanup_stop_event") as stop_ev, \
         patch("api_server.mcp_endpoint._evict_expired_sessions_locked", side_effect=RuntimeError("evict boom")) as mock_evict:
        stop_ev.is_set.side_effect = [False, True, True]
        mcp_endpoint._cleanup_sessions()
    mock_evict.assert_called_once()


def test_mcp_llms_txt_compatibility_notes_and_size_bounds(client, api_token):
    """netalertx://llms.txt includes client config/YAML notes, 24 doc links, and stays compact."""
    raw_text = (Path(__file__).resolve().parents[2] / "front" / "llms.txt").read_text(encoding="utf-8")
    assert len(raw_text.splitlines()) <= 65
    assert len(raw_text.encode("utf-8")) < 5000
    res = client.post(
        "/mcp",
        json={"jsonrpc": "2.0", "id": 405, "method": "resources/read", "params": {"uri": "netalertx://llms.txt"}},
        headers={**auth_headers(api_token), "Host": "192.168.1.50:20212"},
    )
    assert res.status_code == 200
    text = res.get_json()["result"]["contents"][0]["text"]
    assert "http://192.168.1.50:20212/mcp" in text
    assert "<HOST>:<GRAPHQL_PORT>" not in text
    assert '"serverUrl"' in text
    assert '"type": "http"' in text
    assert "loopback" in text.lower() and "lan ip" in text.lower()
    assert "items: []" in text
    assert text.count("https://raw.githubusercontent.com/netalertx/NetAlertX/main/docs/") == 24
    assert len(text.splitlines()) <= 65
    assert len(text.encode("utf-8")) < 5000

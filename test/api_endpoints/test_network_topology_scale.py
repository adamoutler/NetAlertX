"""Unit and API tests for deterministic 1-to-30,000 node synthetic topology generation."""

import base64
import hashlib
import json
import random
import time

import pytest

from api_server.api_server_start import app
from helper import get_setting_value
from models.device_instance import DeviceInstance
from utils.synthetic_topology import (
    SYNTHETIC_REL_TYPES,
    SYNTHETIC_SSIDS,
    SYNTHETIC_STATUSES,
    SYNTHETIC_VLANS,
    UI_ICONS,
    clamp_synthetic_count,
    generate_synthetic_devices,
    generate_synthetic_topology,
)

REQUIRED_TOPOLOGY_FIELDS = {
    "devMac",
    "devName",
    "devParentMAC",
    "devParentPort",
    "devParentRelType",
    "devSSID",
    "devVlan",
    "devType",
    "devVendor",
    "devLastIP",
    "devIcon",
    "devPresentLastScan",
    "devAlertDown",
    "devFlapping",
    "devIsSleeping",
    "devIsArchived",
    "devIsNew",
    "devIsNetworkNodeDynamic",
}


@pytest.fixture(scope="session")
def api_token():
    """Retrieve the configured API token for authenticated endpoint requests."""
    return get_setting_value("API_TOKEN")


@pytest.fixture
def client():
    """Provide a Flask test client for API endpoint tests."""
    with app.test_client() as test_client:
        yield test_client


def auth_headers(token: str) -> dict[str, str]:
    """Build Bearer authorization headers for API requests."""
    return {"Authorization": f"Bearer {token}"}


def _hash_devices(devices: list[dict]) -> str:
    """Compute a deterministic SHA-256 digest over a list of device dicts."""
    serialized = json.dumps(devices, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(serialized.encode("utf-8")).hexdigest()


@pytest.mark.parametrize("count", [1, 100, 1000, 30000])
def test_generate_synthetic_devices_counts_and_determinism(count: int):
    """Verify exact node counts, root internet node, required fields, and deterministic hashes."""
    first_run = generate_synthetic_devices(count, seed=42)
    second_run = generate_synthetic_devices(count, seed=42)

    assert len(first_run) == count
    assert len(second_run) == count

    root = first_run[0]
    assert root["devMac"] == "internet"
    assert root["devParentMAC"] == ""
    assert root["devType"] == "Internet"
    assert root["devPresentLastScan"] == 1
    assert root["devIsNetworkNodeDynamic"] == 1
    assert REQUIRED_TOPOLOGY_FIELDS.issubset(root.keys())

    # Compare deterministic hashes (sample full list for <=1000, first/last slices for 30000 to keep test fast)
    if count <= 1000:
        assert _hash_devices(first_run) == _hash_devices(second_run)
        if count > 1:
            different_seed = generate_synthetic_devices(count, seed=99)
            assert _hash_devices(first_run) != _hash_devices(different_seed)
    else:
        assert first_run == second_run
        assert _hash_devices(first_run[:250] + first_run[-250:]) == _hash_devices(
            second_run[:250] + second_run[-250:]
        )


def test_generate_synthetic_devices_tiers_ports_ssids_vlans_statuses_and_icons():
    """Verify multi-tier hierarchy attributes, ports 1..48, SSIDs, VLANs, relTypes, statuses, and icons."""
    devices = generate_synthetic_devices(100, seed=42)
    assert len(devices) == 100

    for dev in devices:
        assert REQUIRED_TOPOLOGY_FIELDS.issubset(dev.keys())
        assert dev["devIcon"] in UI_ICONS
        if dev["devParentPort"] != "":
            port_num = int(dev["devParentPort"])
            assert 1 <= port_num <= 48

    non_root = devices[1:]
    observed_ssids = {d["devSSID"] for d in non_root if d["devSSID"]}
    observed_vlans = {d["devVlan"] for d in non_root if d["devVlan"]}
    observed_rel_types = {d["devParentRelType"] for d in non_root}
    observed_statuses = {d["status"] for d in non_root}
    observed_types = {d["devType"] for d in non_root}

    assert observed_ssids == set(SYNTHETIC_SSIDS)
    assert observed_vlans == set(SYNTHETIC_VLANS)
    assert observed_rel_types == set(SYNTHETIC_REL_TYPES)
    assert observed_statuses == set(SYNTHETIC_STATUSES)
    assert "Switch" in observed_types
    assert any(t in observed_types for t in ("Router", "Firewall", "Gateway"))
    assert any(t in observed_types for t in ("AP", "Access Point", "WLAN"))


def test_generate_synthetic_30000_speed_and_acyclic_connected_tree():
    """Verify 30,000 nodes generate in < 500 ms and form a single connected tree with zero cycles."""
    start = time.perf_counter()
    devices = generate_synthetic_devices(30000, seed=42)
    elapsed_ms = (time.perf_counter() - start) * 1000.0

    assert len(devices) == 30000
    assert elapsed_ms < 500.0, f"Expected < 500 ms for 30,000 nodes, took {elapsed_ms:.2f} ms"

    parent_by_mac = {d["devMac"]: d["devParentMAC"] for d in devices}
    assert len(parent_by_mac) == 30000
    assert parent_by_mac["internet"] == ""

    # Every node must reach 'internet' with zero cycles and bounded depth
    verified_reaching_root = {"internet"}
    for mac in parent_by_mac:
        if mac in verified_reaching_root:
            continue
        visited_chain = []
        curr = mac
        steps = 0
        while curr not in verified_reaching_root:
            assert curr in parent_by_mac, f"Dangling parent MAC {curr}"
            assert curr not in visited_chain, f"Cycle detected involving {curr}"
            visited_chain.append(curr)
            curr = parent_by_mac[curr]
            steps += 1
            assert steps <= 16, f"Exceeded maximum hierarchy depth from {mac}"
        verified_reaching_root.update(visited_chain)

    assert len(verified_reaching_root) == 30000


@pytest.mark.parametrize("bad_count", [-5, -1, 0, 30001, 999999, "100", None, True, False])
def test_generate_synthetic_devices_rejects_invalid_counts(bad_count):
    """Verify negative, zero, excessive, or non-integer counts raise ValueError safely."""
    with pytest.raises(ValueError, match="synthetic_count must be between 1 and 30000"):
        generate_synthetic_devices(bad_count)


@pytest.mark.parametrize("bad_seed", ["42", None, True, False, 3.14])
def test_generate_synthetic_devices_rejects_invalid_seed(bad_seed):
    """Verify non-integer seeds raise ValueError."""
    with pytest.raises(ValueError, match="seed must be an integer"):
        generate_synthetic_devices(10, seed=bad_seed)


def test_clamp_synthetic_count_helper():
    """Verify clamp_synthetic_count bounds valid integers and rejects non-integers."""
    assert clamp_synthetic_count(-50) == 1
    assert clamp_synthetic_count(0) == 1
    assert clamp_synthetic_count(1) == 1
    assert clamp_synthetic_count(1000) == 1000
    assert clamp_synthetic_count(999999) == 30000
    with pytest.raises(ValueError):
        clamp_synthetic_count(True)


def test_generate_synthetic_devices_hostile_xss_payloads():
    """Verify include_hostile=True injects adversarial XSS payloads across target fields."""
    devices = generate_synthetic_devices(20, seed=42, include_hostile=True)
    assert len(devices) == 20
    assert devices[0]["devMac"] == "internet"

    hostile_node = devices[1]
    assert "<script>" in hostile_node["devName"] or "onload=" in hostile_node["devName"]
    assert "onload=" in hostile_node["devSSID"] or "<script>" in hostile_node["devSSID"]
    assert "<script>" in hostile_node["devParentPort"] or "onclick=" in hostile_node["devParentPort"]
    assert "onload=" in hostile_node["devVendor"] or "onerror=" in hostile_node["devVendor"]

    decoded_icon = base64.b64decode(hostile_node["devIcon"]).decode("utf-8")
    assert "<svg onload=alert(1)>" in decoded_icon

    single_hostile = generate_synthetic_devices(1, seed=42, include_hostile=True)
    assert single_hostile[0]["devMac"] == "internet"
    assert "<svg onload=alert(1)>" in base64.b64decode(single_hostile[0]["devIcon"]).decode("utf-8")


def test_generate_synthetic_topology_structure():
    """Verify generate_synthetic_topology returns nodes, links, and devices."""
    topo = generate_synthetic_topology(10, seed=42)
    assert topo["success"] is True
    assert len(topo["nodes"]) == 10
    assert len(topo["devices"]) == 10
    assert len(topo["links"]) == 9
    assert all(link["source"] and link["target"] for link in topo["links"])


def test_api_network_topology_synthetic_and_live_db(client, api_token):
    """Verify GET /devices/network/topology supports synthetic fixtures and preserves live DB state."""
    # Record initial DB device count to verify synthetic mode never writes to app.db
    initial_devices = DeviceInstance().getAll()
    initial_count = len(initial_devices)

    resp = client.get(
        "/devices/network/topology?synthetic_count=100&seed=42",
        headers=auth_headers(api_token),
    )
    assert resp.status_code == 200
    data = resp.get_json()
    assert data["success"] is True
    assert len(data["nodes"]) == 100
    assert len(data["devices"]) == 100
    assert len(data["links"]) == 99
    assert data["devices"][0]["devMac"] == "internet"
    assert REQUIRED_TOPOLOGY_FIELDS.issubset(data["devices"][0].keys())

    # Confirm app.db was not modified by synthetic topology generation
    after_devices = DeviceInstance().getAll()
    assert len(after_devices) == initial_count

    # Verify hostile flag on API endpoint
    resp_hostile = client.get(
        "/devices/network/topology?synthetic_count=10&seed=42&include_hostile=true",
        headers=auth_headers(api_token),
    )
    assert resp_hostile.status_code == 200
    hostile_data = resp_hostile.get_json()
    decoded_icon = base64.b64decode(hostile_data["devices"][1]["devIcon"]).decode("utf-8")
    assert "<svg onload=alert(1)>" in decoded_icon

    # Verify live DB mode returns full topology attributes alongside backward-compatible nodes/links
    test_mac = "aa:bb:cc:" + ":".join(f"{random.randint(0, 255):02x}" for _ in range(3))
    client.post(
        f"/device/{test_mac}",
        json={
            "createNew": True,
            "devName": "ScaleTestSwitch",
            "devType": "Switch",
            "devVendor": "Cisco",
            "devParentMAC": "internet",
            "devParentPort": "12",
            "devParentRelType": "child",
            "devVlan": "10",
        },
        headers=auth_headers(api_token),
    )
    try:
        live_resp = client.get("/devices/network/topology", headers=auth_headers(api_token))
        assert live_resp.status_code == 200
        live_data = live_resp.get_json()
        assert "nodes" in live_data
        assert "links" in live_data
        assert "devices" in live_data
        matched = [d for d in live_data["devices"] if d["devMac"].lower() == test_mac]
        assert len(matched) == 1
        dev_obj = matched[0]
        assert REQUIRED_TOPOLOGY_FIELDS.issubset(dev_obj.keys())
        assert dev_obj["devName"] == "ScaleTestSwitch"
        assert dev_obj["devIsNetworkNodeDynamic"] == 1
    finally:
        client.delete("/devices", json={"macs": [test_mac]}, headers=auth_headers(api_token))


@pytest.mark.parametrize(
    "query_string",
    [
        "synthetic_count=-5",
        "synthetic_count=0",
        "synthetic_count=999999",
        "synthetic_count=not_an_int",
        "synthetic_count=",
        "synthetic_count=10&seed=invalid_seed",
        "synthetic_count=10&include_hostile=not_a_bool",
    ],
)
def test_api_network_topology_rejects_invalid_params_with_400(client, api_token, query_string):
    """Verify invalid synthetic_count, seed, or include_hostile query parameters return HTTP 400."""
    resp = client.get(
        f"/devices/network/topology?{query_string}",
        headers=auth_headers(api_token),
    )
    assert resp.status_code == 400
    body = resp.get_json()
    assert body["success"] is False
    assert "error" in body

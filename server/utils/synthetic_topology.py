"""Deterministic synthetic network topology generator for scale benchmarking and QA."""

from __future__ import annotations

import base64
import random

MIN_SYNTHETIC_COUNT = 1
MAX_SYNTHETIC_COUNT = 30000

UI_ICONS: tuple[str, ...] = (
    "PGkgY2xhc3M9ImZhIGZhLWNvbXB1dGVyIj48L2k+",
    "PGkgY2xhc3M9ImZhIGZhLWV0aGVybmV0Ij48L2k+",
    "PGkgY2xhc3M9ImZhIGZhLWdhbWVwYWQiPjwvaT4=",
    "PGkgY2xhc3M9ImZhIGZhLWdsb2JlIj48L2k+",
    "PGkgY2xhc3M9ImZhIGZhLWxhcHRvcCI+PC9pPg==",
    "PGkgY2xhc3M9ImZhIGZhLWxpZ2h0YnVsYiI+PC9pPg==",
    "PGkgY2xhc3M9ImZhIGZhLXNoaWVsZCI+PC9pPg==",
    "PGkgY2xhc3M9ImZhIGZhLXdpZmkiPjwvaT4=",
    "PGkgY2xhc3M9ImZhLXNvbGlkIGZhLXByaW50Ij48L2k+",
    "PGkgY2xhc3M9ImZhLXNvbGlkIGZhLW1vYmlsZSI+PC9pPg==",
    "PGkgY2xhc3M9ImZhLXNvbGlkIGZhLWhhcmQtZHJpdmUiPjwvaT4=",
    "PGkgY2xhc3M9ImZhLXNvbGlkIGZhLXNlcnZlciI+PC9pPg==",
    "PGkgY2xhc3M9ImZhLWJyYW5kcyBmYS1hbmRyb2lkIj48L2k+",
)

ROOT_GLOBE_ICON = "PGkgY2xhc3M9ImZhIGZhLWdsb2JlIj48L2k+"

SYNTHETIC_SSIDS: tuple[str, ...] = (
    "Garage wifi",
    "guest net wifi",
    "living room wifi",
    "office wifi",
)

SYNTHETIC_VLANS: tuple[str, ...] = (
    "1",
    "10",
    "20",
    "100",
)

SYNTHETIC_REL_TYPES: tuple[str, ...] = (
    "child",
    "nic",
    "virtual",
    "logical",
)

SYNTHETIC_STATUSES: tuple[str, ...] = (
    "online",
    "flapping",
    "sleeping",
    "archived",
    "down",
    "offline",
    "new",
)

# Pre-computed status tuple:
# (status_key, devStatus, devPresentLastScan, devAlertDown, devFlapping, devIsSleeping, devIsArchived, devIsNew)
_STATUS_PROFILES: tuple[tuple[str, str, int, int, int, int, int, int], ...] = (
    ("online", "On-line", 1, 0, 0, 0, 0, 0),
    ("flapping", "Flapping", 1, 0, 1, 0, 0, 0),
    ("sleeping", "Sleeping", 0, 0, 0, 1, 0, 0),
    ("archived", "Archived", 0, 0, 0, 0, 1, 0),
    ("down", "Down", 0, 1, 0, 0, 0, 0),
    ("offline", "Off-line", 0, 0, 0, 0, 0, 0),
    ("new", "New", 1, 0, 0, 0, 0, 1),
)

_CORE_TYPES: tuple[str, ...] = ("Router", "Firewall", "Gateway")
_AP_TYPES: tuple[str, ...] = ("AP", "Access Point", "WLAN")
_WIRED_LEAF_TYPES: tuple[str, ...] = ("Desktop", "Server", "NAS", "Printer", "Camera", "TV", "Hypervisor")
_WIFI_LEAF_TYPES: tuple[str, ...] = ("Laptop", "Phone", "Smartphone", "IoT", "Tablet")

_VENDORS: tuple[str, ...] = (
    "Cisco Systems",
    "Ubiquiti Inc.",
    "Arista Networks",
    "Juniper Networks",
    "Apple, Inc.",
    "Dell Inc.",
    "Intel Corporate",
    "Samsung Electronics",
    "Espressif Inc.",
    "Raspberry Pi Trading",
)

_OUI_PREFIXES: tuple[str, ...] = (
    "fa:ce:01",
    "fa:ce:02",
    "fa:ce:03",
    "fa:ce:04",
    "fa:ce:05",
    "fa:ce:06",
    "fa:ce:07",
    "fa:ce:08",
)

_HEX_BYTE: tuple[str, ...] = tuple(f"{b:02x}" for b in range(256))
_PORT_STRINGS: tuple[str, ...] = tuple(str(p) for p in range(1, 49))

HOSTILE_PAYLOADS: tuple[dict[str, str], ...] = (
    {
        "devName": "<script>alert('xss-name')</script><img src=x onerror=alert(1)>",
        "devSSID": "\" onmouseover=\"alert('xss-ssid')\" <svg onload=alert(1)>",
        "devParentPort": "1\"><script>alert('xss-port')</script>",
        "devVendor": "Vendor'><svg onload=alert(1)>",
        "devIcon": base64.b64encode(b"<svg onload=alert(1)><script>alert(1)</script></svg>").decode("ascii"),
    },
    {
        "devName": "Node\"><svg/onload=alert('xss')>",
        "devSSID": "office wifi'><script>alert(1)</script>",
        "devParentPort": "24' onclick='alert(1)'",
        "devVendor": "<img src=1 onerror=alert('vendor')>",
        "devIcon": base64.b64encode(b"<img src=x onerror=alert(1)><svg onload=alert(1)>").decode("ascii"),
    },
    {
        "devName": "javascript:alert(1)//<iframe src=javascript:alert(1)>",
        "devSSID": "guest net wifi\"><iframe src=\"javascript:alert(1)\"></iframe>",
        "devParentPort": "48\"><svg onload=alert(1)>",
        "devVendor": "EvilVendor\"><script>alert(1)</script>",
        "devIcon": base64.b64encode(b"<svg><foreignObject><iframe src=\"javascript:alert(1)\"></iframe></foreignObject></svg>").decode("ascii"),
    },
)


def clamp_synthetic_count(
    count: int,
    min_count: int = MIN_SYNTHETIC_COUNT,
    max_count: int = MAX_SYNTHETIC_COUNT,
) -> int:
    """Clamp an integer synthetic node count into the supported [min_count, max_count] range."""
    if isinstance(count, bool) or not isinstance(count, int):
        raise ValueError(f"synthetic_count must be between {min_count} and {max_count}")
    return max(min_count, min(max_count, count))


def validate_synthetic_count(count: int) -> int:
    """Validate that count is a strict integer within [1, 30000]."""
    if (
        isinstance(count, bool)
        or not isinstance(count, int)
        or count < MIN_SYNTHETIC_COUNT
        or count > MAX_SYNTHETIC_COUNT
    ):
        raise ValueError(
            f"synthetic_count must be between {MIN_SYNTHETIC_COUNT} and {MAX_SYNTHETIC_COUNT}"
        )
    return count


def validate_seed(seed: int) -> int:
    """Validate that seed is a strict integer."""
    if isinstance(seed, bool) or not isinstance(seed, int):
        raise ValueError("seed must be an integer")
    return seed


def generate_synthetic_devices(
    count: int,
    seed: int = 42,
    include_hostile: bool = False,
) -> list[dict]:
    """Generate a deterministic multi-tier hierarchy of 1 to 30,000 synthetic devices."""
    validate_synthetic_count(count)
    validate_seed(seed)

    rng = random.Random(seed)
    seed_mix = rng.randint(1, 0xFFFF)

    root_node: dict = {
        "rowid": 1,
        "id": "internet",
        "name": "Internet",
        "vendor": "ISP Gateway",
        "devMac": "internet",
        "devName": "Internet",
        "devParentMAC": "",
        "devParentPort": "",
        "devParentRelType": "default",
        "devSSID": "",
        "devVlan": "1",
        "devType": "Internet",
        "devVendor": "ISP Gateway",
        "devLastIP": "0.0.0.0",
        "devIcon": ROOT_GLOBE_ICON,
        "devPresentLastScan": 1,
        "devAlertDown": 0,
        "devFlapping": 0,
        "devIsSleeping": 0,
        "devIsArchived": 0,
        "devIsNew": 0,
        "devIsNetworkNodeDynamic": 1,
        "devStatus": "On-line",
        "status": "online",
        "devFirstConnection": "2026-01-01 00:00:00",
        "devLastConnection": "2026-01-01 12:00:00",
    }

    if count == 1:
        if include_hostile:
            payload = HOSTILE_PAYLOADS[0]
            root_node["devName"] = payload["devName"]
            root_node["name"] = payload["devName"]
            root_node["devSSID"] = payload["devSSID"]
            root_node["devParentPort"] = payload["devParentPort"]
            root_node["devVendor"] = payload["devVendor"]
            root_node["vendor"] = payload["devVendor"]
            root_node["devIcon"] = payload["devIcon"]
        return [root_node]

    remaining = count - 1
    if remaining == 1:
        num_routers, num_switches, num_aps = 1, 0, 0
    elif remaining == 2:
        num_routers, num_switches, num_aps = 1, 1, 0
    elif remaining == 3:
        num_routers, num_switches, num_aps = 1, 1, 1
    elif remaining <= 12:
        num_routers = 1
        num_switches = max(1, min(2, remaining // 4))
        num_aps = max(1, min(4, remaining // 3))
        if num_routers + num_switches + num_aps >= remaining:
            num_aps = max(1, remaining - num_routers - num_switches - 1)
    else:
        num_routers = min(max(2, remaining // 200), 32)
        num_switches = min(max(4, remaining // 35), 384)
        num_aps = min(max(4, remaining // 25), 512)
        if num_routers + num_switches + num_aps >= remaining:
            num_switches = max(1, remaining // 4)
            num_aps = max(1, remaining // 4)
            num_routers = max(1, min(num_routers, remaining - num_switches - num_aps - 1))

    router_end = 1 + num_routers
    switch_end = router_end + num_switches
    ap_end = switch_end + num_aps

    # Local bindings for <500ms execution at 30,000 nodes
    devices: list[dict] = [root_node] * count
    devices[0] = root_node

    oui_prefixes = _OUI_PREFIXES
    hex_byte = _HEX_BYTE
    port_strings = _PORT_STRINGS
    ssids = SYNTHETIC_SSIDS
    vlans = SYNTHETIC_VLANS
    rel_types = SYNTHETIC_REL_TYPES
    status_profiles = _STATUS_PROFILES
    icons = UI_ICONS
    icon_count = len(icons)
    vendors = _VENDORS
    vendor_count = len(vendors)
    core_types = _CORE_TYPES
    ap_types = _AP_TYPES
    wired_leaf_types = _WIRED_LEAF_TYPES
    wired_leaf_count = len(wired_leaf_types)
    wifi_leaf_types = _WIFI_LEAF_TYPES
    wifi_leaf_count = len(wifi_leaf_types)
    hostile_payloads = HOSTILE_PAYLOADS
    hostile_count = len(hostile_payloads)

    for i in range(1, count):
        mix = i + seed_mix
        oui = oui_prefixes[mix & 7]
        b3 = hex_byte[(i >> 16) & 0xFF]
        b4 = hex_byte[(i >> 8) & 0xFF]
        b5 = hex_byte[i & 0xFF]
        mac = f"{oui}:{b3}:{b4}:{b5}"

        ip_oct2 = (i >> 14) & 0xFF
        ip_oct3 = (i >> 7) & 0x7F
        ip_oct4 = (i & 0x7F) + 1
        ip_addr = f"10.{ip_oct2}.{ip_oct3}.{ip_oct4}"

        # Guarantee all 7 statuses appear in the first 7 non-root nodes, then realistic mix
        if i <= 7:
            status_idx = (i - 1) % 7
        else:
            bucket = (i * 37 + seed_mix) & 0x3F
            if bucket < 42:
                status_idx = 0  # online
            elif bucket < 46:
                status_idx = 1  # flapping
            elif bucket < 50:
                status_idx = 2  # sleeping
            elif bucket < 53:
                status_idx = 3  # archived
            elif bucket < 56:
                status_idx = 4  # down
            elif bucket < 60:
                status_idx = 5  # offline
            else:
                status_idx = 6  # new

        (
            status_key,
            dev_status,
            present_last_scan,
            alert_down,
            flapping,
            is_sleeping,
            is_archived,
            is_new,
        ) = status_profiles[status_idx]

        # Guarantee all 4 relationship types appear in the first 4 non-root nodes
        if i <= 4:
            rel_type = rel_types[(i - 1) & 3]
        else:
            rel_bucket = (i + seed_mix) & 7
            rel_type = "child" if rel_bucket < 4 else rel_types[rel_bucket & 3]

        vendor = vendors[mix % vendor_count]
        icon = icons[mix % icon_count]

        if i < router_end:
            # Tier 1: Core Routers / Firewalls -> parent is Internet (index 0 < i)
            parent_mac = "internet"
            parent_port = port_strings[(mix - 1) % 48]
            dev_type = core_types[(i - 1) % 3]
            dev_name = f"Core-{dev_type}-{i}"
            ssid = ""
            vlan = vlans[(i - 1) & 3]
            is_network_node = 1
        elif i < switch_end:
            # Tier 2: Switches -> parent is a Tier 1 Router (1 <= parent_idx < router_end <= i)
            sw_idx = i - router_end
            parent_idx = 1 + (sw_idx % num_routers)
            parent_mac = devices[parent_idx]["devMac"]
            parent_port = port_strings[sw_idx % 48]
            dev_type = "Switch"
            dev_name = f"Switch-{sw_idx + 1}"
            ssid = ""
            vlan = vlans[sw_idx & 3]
            is_network_node = 1
        elif i < ap_end:
            # Tier 3: WiFi APs -> parent is a Tier 2 Switch (router_end <= parent_idx < switch_end <= i)
            ap_idx = i - switch_end
            parent_idx = router_end + (ap_idx % num_switches)
            parent_mac = devices[parent_idx]["devMac"]
            parent_port = port_strings[ap_idx % 48]
            dev_type = ap_types[ap_idx % 3]
            dev_name = f"AP-{ap_idx + 1}"
            ssid = ssids[ap_idx & 3]
            vlan = vlans[ap_idx & 3]
            is_network_node = 1
        else:
            # Tier 4: Leaf Endpoints -> attached to Switches (wired) or WiFi APs (wireless)
            leaf_idx = i - ap_end
            use_wifi = num_aps > 0 and ((leaf_idx & 1) == 1)
            if use_wifi:
                parent_idx = switch_end + ((leaf_idx >> 1) % num_aps)
                parent_dev = devices[parent_idx]
                parent_mac = parent_dev["devMac"]
                parent_port = ""
                ssid = parent_dev["devSSID"] or ssids[leaf_idx & 3]
                vlan = parent_dev["devVlan"] or vlans[leaf_idx & 3]
                dev_type = wifi_leaf_types[leaf_idx % wifi_leaf_count]
                dev_name = f"{dev_type}-{leaf_idx + 1}"
                is_network_node = 0
            else:
                if num_switches > 0:
                    parent_idx = router_end + ((leaf_idx >> 1) % num_switches)
                else:
                    parent_idx = 1 + (leaf_idx % num_routers)
                parent_dev = devices[parent_idx]
                parent_mac = parent_dev["devMac"]
                parent_port = port_strings[(leaf_idx >> 1) % 48]
                ssid = ""
                vlan = parent_dev["devVlan"] or vlans[leaf_idx & 3]
                dev_type = wired_leaf_types[leaf_idx % wired_leaf_count]
                dev_name = f"{dev_type}-{leaf_idx + 1}"
                is_network_node = 1 if dev_type == "Hypervisor" else 0

        if include_hostile and (i <= 3 or (i % 97) == 0):
            payload = hostile_payloads[(i - 1) % hostile_count]
            dev_name = payload["devName"]
            ssid = payload["devSSID"]
            parent_port = payload["devParentPort"]
            vendor = payload["devVendor"]
            icon = payload["devIcon"]

        devices[i] = {
            "rowid": i + 1,
            "id": mac,
            "name": dev_name,
            "vendor": vendor,
            "devMac": mac,
            "devName": dev_name,
            "devParentMAC": parent_mac,
            "devParentPort": parent_port,
            "devParentRelType": rel_type,
            "devSSID": ssid,
            "devVlan": vlan,
            "devType": dev_type,
            "devVendor": vendor,
            "devLastIP": ip_addr,
            "devIcon": icon,
            "devPresentLastScan": present_last_scan,
            "devAlertDown": alert_down,
            "devFlapping": flapping,
            "devIsSleeping": is_sleeping,
            "devIsArchived": is_archived,
            "devIsNew": is_new,
            "devIsNetworkNodeDynamic": is_network_node,
            "devStatus": dev_status,
            "status": status_key,
            "devFirstConnection": "2026-01-01 00:00:00",
            "devLastConnection": "2026-01-01 12:00:00",
        }

    return devices


def generate_synthetic_topology(
    count: int,
    seed: int = 42,
    include_hostile: bool = False,
) -> dict:
    """Generate synthetic topology payload with nodes, links, and devices arrays."""
    devices = generate_synthetic_devices(
        count=count,
        seed=seed,
        include_hostile=include_hostile,
    )
    links = [
        {
            "source": d["devParentMAC"],
            "target": d["devMac"],
            "port": d["devParentPort"],
            "relType": d["devParentRelType"],
            "ssid": d["devSSID"],
            "vlan": d["devVlan"],
        }
        for d in devices
        if d["devParentMAC"]
    ]
    return {
        "success": True,
        "nodes": devices,
        "links": links,
        "devices": devices,
    }

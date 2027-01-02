# NetAlertX MCP Server Documentation

NetAlertX exposes an in-process **Model Context Protocol (MCP)** server over **Streamable HTTP** (`POST /mcp`, `GET /mcp`, `DELETE /mcp`) on the API server (`GRAPHQL_PORT`, default `20212`).

## Architecture Overview

```mermaid
flowchart LR
    Client["AI Client (MCP)"] -->|Streamable HTTP + Bearer API_TOKEN| Endpoint["mcp_endpoint.py (/mcp)"]
    Endpoint -->|In-process dispatch| Adapter["mcp_adapter.py (7 Intent Tools)"]
    Adapter -->|Compact YAML + LOD| Helpers["mcp_helpers.py"]
    Client -->|Direct REST + Bearer API_TOKEN| OpenAPI["GET /openapi.json & REST Routes"]
```

- **Protocol:** JSON-RPC 2.0 over MCP Streamable HTTP (`2025-03-26`, `2025-06-18`, and `2024-11-05` compatibility).
- **Authentication:** `Authorization: Bearer <API_TOKEN>` (constant-time comparison).
- **Origin Protection:** `Origin` header validated against localhost/loopback and `CORS_ORIGINS`.
- **Sessions:** Stateful `Mcp-Session-Id` (with optional `GET /mcp` SSE stream) and stateless `POST /mcp` are both supported.
- **Direct REST Coexistence:** `GET /openapi.json` and all REST routes remain available using the same `API_TOKEN`.

## Dynamic Discovery (`initialize`, `tools/list`, `netalertx://llms.txt`)

`mcp_endpoint.py` derives the request base URL from the validated `Host` header (falling back to `localhost:<GRAPHQL_PORT>`) and honors `X-Forwarded-Proto` / `X-Forwarded-Prefix` only from trusted loopback proxies (`127.0.0.1`, `::1`):

1. `initialize` returns `result.instructions` with `netalertx://llms.txt` and `<api_base>/openapi.json`.
2. `tools/list` passes `base_url` to `MCP_ADAPTER.list_tools(base_url=...)` so tool descriptions advertise the live OpenAPI URL.
3. `resources/read` on `netalertx://llms.txt` renders `front/llms.txt` with `<HOST>:<GRAPHQL_PORT>` substituted dynamically.

## 7 Intent Tools (Compact YAML)

All tools return Compact YAML payloads and support `MCP_DISABLED_TOOLS` filtering.

| Tool | Purpose | Key Parameters |
| :--- | :--- | :--- |
| `network_overview` | Device/event totals, down/new highlights, host health, scan/queue state, plugins, and filter vocabularies (OpenAPI URL in `tools/list`) | None |
| `devices` | Search, filter, or inspect devices | `target`, `status`, `query`, `group`, `location`, `parent`, `lod` (`summary`/`standard`/`full`), `limit`, `offset` |
| `manage_device` | Create, update, lock/unlock fields, or Wake-on-LAN | `target`, `alias`, `owner`, `device_type`, `vendor`, `group`, `location`, `vlan`, `parent`, `parent_port`, `favorite`, `alert_down`, `alert_events`, `can_sleep`, `archived`, `is_new`, `comments`, `ip` (initial IP on `create_new=true` only), `lock_fields`, `unlock_fields`, `wake`, `create_new` |
| `network_probe` | Run diagnostics, interface/internet info, or scan control | `action` (`nmap`/`traceroute`/`nslookup`/`internet_info`/`interfaces`/`trigger_plugin`/`scan_status`/`pause_scans`/`resume_scans`), `target`, `mode` (`fast`/`normal`/`detail`/`skipdiscovery`), `plugin`, `pause_minutes` |
| `investigate_events` | Query recent events, alerts, sessions, or notifications | `scope` (`events`/`down_alerts`/`sessions`/`notifications`/`mark_read`), `target`, `hours` (default 24, max 720), `limit`, `mark_read_guid` |
| `manage_settings` | Search, read typed metadata (`data_type`, `options`, `readonly`), or update non-secret `app.conf` settings (read-after-write overlays newer `app.conf` values with `pending_reload: true`) | `action` (`search`/`get`/`set`), `query`, `keys`, `updates` |
| `purge_records` | 2-stage confirmed deletion or reset of devices and events | `stage` (`request`/`confirm`), `operation` (`delete_device`/`delete_unknown_devices`/`delete_empty_macs`/`delete_device_events`/`delete_old_events`/`reset_device_props`), `target`, `older_than_days`, `request_id`, `confirm_phrase` |

### 2-Stage `purge_records` Safety

`purge_records` requires a 2-step confirmation scoped to the caller's session key (`sess:<Mcp-Session-Id>` for stateful clients, or `auth:<sha256_prefix>` for stateless Bearer clients). Stateful `Mcp-Session-Id` sessions provide full per-client token isolation even when multiple clients share the same `API_TOKEN`, while stateless callers sharing one `API_TOKEN` share its `auth:<sha256_prefix>` scope.

## MCP Resources & Prompts

- **Resources (`resources/list`, `resources/read`):**
  - `netalertx://llms.txt`: Categorized Markdown documentation index (`front/llms.txt`).
  - `netalertx://logs/<file>` and `netalertx://logs/plugins/<file>`: Last 500 lines of log files inside `NETALERTX_LOG` (existing MCP resource behavior).
- **Prompts (`prompts/list`, `prompts/get`):**
  - `analyze_network_health`: Guides the client through `network_overview`, `investigate_events`, and `devices`.
  - `investigate_device`: Guides inspection of a specific `device_identifier` using `devices`, `investigate_events`, and `network_probe`.
  - `troubleshoot_connectivity`: Guides `network_probe` (`traceroute`), `devices`, and `investigate_events` for a `target_ip`.

## Client Configuration Example

Some MCP clients use `"type": "http"` instead of `"type": "streamable-http"`, or `"serverUrl"` instead of `"url"`. Over loopback (`127.0.0.1`/`localhost`), use the host LAN IP or proxy hostname for remote clients. Tool responses use Compact YAML where empty scalars/dicts (`""`, `null`, `{}`) are pruned while result-list containers (`items: []`) are preserved.

```json
{
  "mcpServers": {
    "netalertx": {
      "type": "streamable-http",
      "url": "http://localhost:20212/mcp",
      "headers": {
        "Authorization": "Bearer YOUR_API_TOKEN"
      }
    }
  }
}
```

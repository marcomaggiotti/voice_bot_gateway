"""The Raspberry Pi sentinel's status and network results, read from Azure Cosmos DB.

The Pi (repo sentinel_sensor_gear) writes, in the same container as the air readings:
  pi_status    its agents' health and the air data collection frequency (every 5 min)
  net_summary  per network with cloud sync on: devices, open ports, findings, counts
  net_event    per network with cloud sync on: what changed (new device, port opened,
               a device scanning the network, ARP spoofing...)
"""

from __future__ import annotations

import time

import httpx

from app.tools.air import query

EVENT_DAYS = 7


async def _docs(http: httpx.AsyncClient, settings, sql: str, parameters: list[dict]) -> list[dict]:
    return await query(http, settings.cosmos_endpoint, settings.cosmos_key, settings.cosmos_database,
                       settings.cosmos_container, settings.air_device_id, sql, parameters)


async def overview(http: httpx.AsyncClient, settings, now: float | None = None) -> dict:
    since = int((now or time.time()) - EVENT_DAYS * 86400)
    status = await _docs(http, settings, "SELECT * FROM c WHERE c.type = 'pi_status'", [])
    summaries = await _docs(http, settings, "SELECT * FROM c WHERE c.type = 'net_summary'", [])
    events = await _docs(
        http, settings,
        "SELECT c.network_id, c.ts, c.severity, c.kind, c.message, c.ip, c.mac FROM c"
        " WHERE c.type = 'net_event' AND c.ts >= @since",
        [{"name": "@since", "value": since}],
    )
    clean = lambda d: {k: v for k, v in d.items() if not k.startswith("_")}  # drop Cosmos system fields
    return {
        "device_id": settings.air_device_id,
        "status": clean(status[0]) if status else None,
        "networks": sorted((clean(d) for d in summaries), key=lambda d: d.get("ts", 0), reverse=True),
        "events": sorted(events, key=lambda e: e["ts"], reverse=True)[:200],
    }

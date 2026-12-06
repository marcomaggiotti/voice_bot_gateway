"""Swiss public transport: departures and connections from transport.opendata.ch
(free, no key), service disruptions from opentransportdata.swiss (free key).
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any

import httpx

TRANSPORT_API = "https://transport.opendata.ch/v1"

CATEGORY_NAMES = {"T": "tram", "B": "bus", "BUS": "bus", "S": "S-Bahn", "SN": "night S-Bahn",
                  "IR": "InterRegio", "IC": "InterCity", "RE": "RegioExpress", "BAT": "boat",
                  "FUN": "funicular", "PB": "cable car"}
MODES = {"tram", "bus", "train", "ship", "cableway"}


def _minutes_until(iso: str | None, now: datetime) -> int | None:
    if not iso:
        return None
    try:
        when = datetime.fromisoformat(iso.replace("Z", "+00:00"))
    except ValueError:
        return None
    if when.tzinfo is None:
        when = when.replace(tzinfo=timezone.utc)
    return max(0, round((when - now).total_seconds() / 60))


def _time(iso: str | None) -> str | None:
    return iso[11:16] if iso and len(iso) >= 16 else None


async def find_stations(client: httpx.AsyncClient, query: str, limit: int = 8) -> list[dict[str, Any]]:
    resp = await client.get(f"{TRANSPORT_API}/locations", params={"query": query, "type": "station"})
    resp.raise_for_status()
    stations = [s for s in resp.json().get("stations", []) if s.get("name")]
    return [{"id": s.get("id"), "name": s["name"]} for s in stations[:limit]]


async def departures(
    client: httpx.AsyncClient,
    station: str,
    line: str = "",
    mode: str = "",
    limit: int = 6,
    now: datetime | None = None,
) -> dict[str, Any]:
    now = now or datetime.now(timezone.utc)
    params: dict[str, Any] = {"station": station, "limit": 40 if line else max(1, min(limit, 15))}
    if mode in MODES:
        params["transportations[]"] = mode
    resp = await client.get(f"{TRANSPORT_API}/stationboard", params=params)
    resp.raise_for_status()
    data = resp.json()
    board = []
    for item in data.get("stationboard", []):
        number = str(item.get("number") or "").strip()
        if line and number.lower() != line.lower().strip():
            continue
        stop = item.get("stop") or {}
        prognosis = (stop.get("prognosis") or {}).get("departure")
        planned = stop.get("departure")
        board.append(
            {
                "line": number or item.get("name"),
                "kind": CATEGORY_NAMES.get(str(item.get("category", "")).upper(), item.get("category")),
                "to": item.get("to"),
                "planned": _time(planned),
                "in_minutes": _minutes_until(prognosis or planned, now),
                "delay_min": stop.get("delay") or 0,
                "platform": stop.get("platform"),
            }
        )
        if len(board) >= limit:
            break
    station_name = (data.get("station") or {}).get("name") or station
    if not board:
        return {"station": station_name, "departures": [], "note": "No matching departures found."}
    return {"station": station_name, "departures": board}


async def connection(
    client: httpx.AsyncClient, origin: str, destination: str, time: str = "", limit: int = 3
) -> dict[str, Any]:
    params: dict[str, Any] = {"from": origin, "to": destination, "limit": max(1, min(limit, 5))}
    if time:
        params["time"] = time
    resp = await client.get(f"{TRANSPORT_API}/connections", params=params)
    resp.raise_for_status()
    trips = []
    for conn in resp.json().get("connections", []):
        legs = []
        for section in conn.get("sections", []):
            journey = section.get("journey")
            dep = section.get("departure") or {}
            arr = section.get("arrival") or {}
            if journey:
                legs.append(
                    {
                        "line": f"{CATEGORY_NAMES.get(str(journey.get('category', '')).upper(), journey.get('category'))} "
                        f"{journey.get('number') or ''}".strip(),
                        "direction": journey.get("to"),
                        "from": (dep.get("station") or {}).get("name"),
                        "departs": _time(dep.get("departure")),
                        "to": (arr.get("station") or {}).get("name"),
                        "arrives": _time(arr.get("arrival")),
                    }
                )
            elif section.get("walk"):
                legs.append({"walk_to": (arr.get("station") or {}).get("name")})
        duration = str(conn.get("duration") or "")
        trips.append(
            {
                "departs": _time((conn.get("from") or {}).get("departure")),
                "arrives": _time((conn.get("to") or {}).get("arrival")),
                "duration": duration.split("d")[-1][:5] if duration else None,
                "transfers": conn.get("transfers"),
                "legs": legs,
            }
        )
    return {"from": origin, "to": destination, "connections": trips}


def _text(block: Any, prefer: str = "en") -> str:
    """Pick one translation out of a GTFS-RT TranslatedString (either JSON casing)."""
    if not isinstance(block, dict):
        return ""
    translations = block.get("translation") or []
    by_lang = {(t.get("language") or "").lower(): t.get("text", "") for t in translations if isinstance(t, dict)}
    for lang in (prefer, "en", "de", ""):
        if by_lang.get(lang):
            return by_lang[lang]
    return next(iter(by_lang.values()), "")


async def disruptions(
    client: httpx.AsyncClient,
    url: str,
    api_key: str,
    area: str = "Zürich",
    terms: list[str] | None = None,
    limit: int = 8,
) -> dict[str, Any]:
    """Current service alerts (GTFS-RT) mentioning the area or any of `terms`."""
    if not api_key:
        return {"error": "Disruption feed not configured (OPENTRANSPORTDATA_API_KEY is empty). Use web search."}
    resp = await client.get(
        url, params={"format": "JSON"}, headers={"Authorization": f"Bearer {api_key}"}, timeout=30.0
    )
    if resp.status_code in (401, 403):
        return {"error": "The disruption feed rejected the API key."}
    resp.raise_for_status()
    needles = [n.lower() for n in [area, area.replace("ü", "u"), *(terms or [])] if n]
    alerts = []
    for entity in resp.json().get("entity", []):
        alert = entity.get("alert") or {}
        header = _text(alert.get("headerText") or alert.get("header_text"))
        description = _text(alert.get("descriptionText") or alert.get("description_text"))
        blob = f"{header} {description}".lower()
        if needles and not any(n in blob for n in needles):
            continue
        alerts.append(
            {
                "summary": header,
                "details": description[:600],
                "cause": alert.get("cause"),
                "effect": alert.get("effect"),
            }
        )
        if len(alerts) >= limit:
            break
    return {"area": area, "alerts": alerts, "count": len(alerts)}

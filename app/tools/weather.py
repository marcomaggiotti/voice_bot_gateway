"""Weather from Open-Meteo (free, no key), falling back to MET Norway.

Open-Meteo's free tier limits requests per IP address per day. Render's free
plan sends traffic from IP addresses shared with many other apps, so that
limit can be used up by strangers: on HTTP 429 (or a 5xx) the forecast comes
from MET Norway's api.met.no instead, which is also free and keyless but
requires an identifying User-Agent.
"""

from __future__ import annotations

from collections import defaultdict
from datetime import datetime, timedelta, timezone
from typing import Any
from zoneinfo import ZoneInfo

import httpx

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"
MET_URL = "https://api.met.no/weatherapi/locationforecast/2.0/compact"
MET_USER_AGENT = "voice-bot-gateway/1.1 (self-hosted voice assistant)"

# WMO weather interpretation codes -> words the model can turn into speech.
WMO_CODES = {
    0: "clear sky", 1: "mainly clear", 2: "partly cloudy", 3: "overcast",
    45: "fog", 48: "freezing fog",
    51: "light drizzle", 53: "drizzle", 55: "heavy drizzle",
    56: "freezing drizzle", 57: "heavy freezing drizzle",
    61: "light rain", 63: "rain", 65: "heavy rain",
    66: "freezing rain", 67: "heavy freezing rain",
    71: "light snow", 73: "snow", 75: "heavy snow", 77: "snow grains",
    80: "light showers", 81: "showers", 82: "violent showers",
    85: "snow showers", 86: "heavy snow showers",
    95: "thunderstorm", 96: "thunderstorm with hail", 99: "severe thunderstorm with hail",
}


async def find_place(client: httpx.AsyncClient, location: str, language: str = "en") -> dict[str, Any] | None:
    geo = await client.get(
        GEOCODE_URL, params={"name": location, "count": 1, "language": language or "en"}
    )
    geo.raise_for_status()
    return next(iter(geo.json().get("results") or []), None)


async def get_weather(
    client: httpx.AsyncClient, location: str, days: int = 1, language: str = "en"
) -> dict[str, Any]:
    days = max(1, min(int(days or 1), 7))
    place = await find_place(client, location, language)
    if place is None:
        return {"error": f"Location not found: {location!r}"}
    name = ", ".join(p for p in (place.get("name"), place.get("admin1"), place.get("country")) if p)

    resp = await client.get(
        FORECAST_URL,
        params={
            "latitude": place["latitude"],
            "longitude": place["longitude"],
            "timezone": "auto",
            "forecast_days": days,
            "current": "temperature_2m,apparent_temperature,relative_humidity_2m,"
            "precipitation,weather_code,wind_speed_10m",
            "daily": "weather_code,temperature_2m_max,temperature_2m_min,"
            "precipitation_probability_max,precipitation_sum,wind_speed_10m_max",
        },
    )
    if resp.status_code == 429 or resp.status_code >= 500:
        result = await met_norway(client, place["latitude"], place["longitude"],
                                  place.get("timezone") or "UTC", days)
        return {"location": name, **result}
    resp.raise_for_status()
    data = resp.json()

    current = dict(data.get("current", {}))
    current["conditions"] = WMO_CODES.get(current.pop("weather_code", None), "unknown")
    daily = data.get("daily", {})
    forecast = [
        {
            "date": date,
            "conditions": WMO_CODES.get(daily["weather_code"][i], "unknown"),
            "temp_max_c": daily["temperature_2m_max"][i],
            "temp_min_c": daily["temperature_2m_min"][i],
            "precipitation_probability_pct": daily["precipitation_probability_max"][i],
            "precipitation_mm": daily["precipitation_sum"][i],
            "wind_max_kmh": daily["wind_speed_10m_max"][i],
        }
        for i, date in enumerate(daily.get("time", []))
    ]
    return {
        "location": name,
        "timezone": data.get("timezone"),
        "current": current,
        "forecast": forecast,
    }


def _symbol(code: str | None) -> str:
    """MET symbol codes look like "lightrainshowers_day": make them readable."""
    if not code:
        return "unknown"
    base = code.split("_")[0]
    for word in ("heavy", "light", "partly", "showers", "sleet", "snow", "rain", "and", "thunder", "cloudy", "fair", "clear", "sky", "fog"):
        base = base.replace(word, f" {word} ")
    return " ".join(base.split())


async def met_norway(
    client: httpx.AsyncClient, lat: float, lon: float, tz: str, days: int
) -> dict[str, Any]:
    resp = await client.get(
        MET_URL,
        params={"lat": round(lat, 4), "lon": round(lon, 4)},
        headers={"User-Agent": MET_USER_AGENT},
    )
    resp.raise_for_status()
    series = resp.json().get("properties", {}).get("timeseries", [])
    if not series:
        return {"error": "No forecast available."}
    zone = ZoneInfo(tz)

    first = series[0]["data"]
    instant = first.get("instant", {}).get("details", {})
    next_hour = first.get("next_1_hours") or first.get("next_6_hours") or {}
    current = {
        "temperature_2m": instant.get("air_temperature"),
        "relative_humidity_2m": instant.get("relative_humidity"),
        "wind_speed_10m": round(instant["wind_speed"] * 3.6, 1) if "wind_speed" in instant else None,
        "precipitation": (next_hour.get("details") or {}).get("precipitation_amount"),
        "conditions": _symbol((next_hour.get("summary") or {}).get("symbol_code")),
    }

    per_day: dict[str, dict[str, Any]] = defaultdict(lambda: {"temps": [], "rain": 0.0, "wind": 0.0, "symbol": None})
    last_day = (datetime.now(zone) + timedelta(days=days - 1)).date().isoformat()
    for point in series:
        when = datetime.fromisoformat(point["time"].replace("Z", "+00:00")).astimezone(zone)
        day = when.date().isoformat()
        if day > last_day:
            break
        data = point["data"]
        details = data.get("instant", {}).get("details", {})
        bucket = per_day[day]
        if "air_temperature" in details:
            bucket["temps"].append(details["air_temperature"])
        bucket["wind"] = max(bucket["wind"], details.get("wind_speed", 0) * 3.6)
        hour = data.get("next_1_hours")
        if hour:
            bucket["rain"] += (hour.get("details") or {}).get("precipitation_amount", 0) or 0
        if bucket["symbol"] is None or when.hour == 12:
            block = data.get("next_6_hours") or hour or {}
            bucket["symbol"] = (block.get("summary") or {}).get("symbol_code") or bucket["symbol"]

    forecast = [
        {
            "date": day,
            "conditions": _symbol(b["symbol"]),
            "temp_max_c": max(b["temps"]) if b["temps"] else None,
            "temp_min_c": min(b["temps"]) if b["temps"] else None,
            "precipitation_mm": round(b["rain"], 1),
            "wind_max_kmh": round(b["wind"], 1),
        }
        for day, b in per_day.items()
    ]
    return {"timezone": tz, "current": current, "forecast": forecast, "source": "MET Norway"}

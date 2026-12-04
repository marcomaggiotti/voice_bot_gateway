"""Weather from Open-Meteo: free, no API key, worldwide."""

from __future__ import annotations

from typing import Any

import httpx

GEOCODE_URL = "https://geocoding-api.open-meteo.com/v1/search"
FORECAST_URL = "https://api.open-meteo.com/v1/forecast"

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


async def get_weather(
    client: httpx.AsyncClient, location: str, days: int = 1, language: str = "en"
) -> dict[str, Any]:
    days = max(1, min(int(days or 1), 7))
    geo = await client.get(
        GEOCODE_URL, params={"name": location, "count": 1, "language": language or "en"}
    )
    geo.raise_for_status()
    results = geo.json().get("results") or []
    if not results:
        return {"error": f"Location not found: {location!r}"}
    place = results[0]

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
        "location": ", ".join(
            p for p in (place.get("name"), place.get("admin1"), place.get("country")) if p
        ),
        "timezone": data.get("timezone"),
        "current": current,
        "forecast": forecast,
    }

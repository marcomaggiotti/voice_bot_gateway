"""The weather and the fine dust outside the home, for every hour, and how the air inside compares with it.

From Open-Meteo (free, no key): up to 92 days back and 6 ahead. These are the results of weather models for
the home town, not measurements at the house. MET Norway, which weather.py falls back to, has no past hours, so
when Open-Meteo refuses (it limits the requests of each IP address, and Render's are shared) there is no answer.
"""

from __future__ import annotations

import asyncio
import logging
import time
from datetime import datetime, timezone
from statistics import StatisticsError, correlation, fmean
from typing import Any, Callable

import httpx

from app.tools.weather import FORECAST_URL, find_place

log = logging.getLogger("gateway.outdoors")

WEATHER_URL, AIR_URL = FORECAST_URL, "https://air-quality-api.open-meteo.com/v1/air-quality"
WEATHER = {"temperature": "temperature_2m", "humidity": "relative_humidity_2m", "rain": "precipitation", "wind": "wind_speed_10m",
           "pressure": "surface_pressure"}
DUST = {"pm25": "pm2_5", "pm10": "pm10"}
UNITS = {"temperature": "°C", "humidity": "%", "rain": "mm", "wind": "km/h", "pressure": "hPa", "pm25": "µg/m³", "pm10": "µg/m³"}
HOUR, DAY = 3600, 86400
PAST_DAYS, FUTURE_DAYS = 91, 6
CACHE_SECONDS, MAX_CACHED = 1800, 8
MIN_HOURS = 12  # with fewer, a correlation says nothing

Hours = dict[int, dict[str, Any]]  # by the unix time at which the hour begins


class NoWeather(Exception):
    """The message says why."""


class Outdoors:
    def __init__(self, town: Callable[[], str], http: Callable[[], httpx.AsyncClient], clock: Callable[[], float] = time.time):
        self.town, self.http, self.clock = town, http, clock
        self._places: dict[str, dict] = {}
        self._cache: dict[tuple, tuple[float, Hours]] = {}

    async def hours(self, start: float, end: float) -> Hours:
        now = self.clock()
        start, end = max(start, now - PAST_DAYS * DAY), min(end, now + FUTURE_DAYS * DAY)
        if end <= start:
            raise NoWeather(f"there is weather for the last {PAST_DAYS} days and the next {FUTURE_DAYS} only")
        found = await self._days(self.home_town(), _date(start), _date(end))
        return {ts: row for ts, row in found.items() if start - HOUR < ts <= end}

    def home_town(self) -> str:
        town = self.town().strip()
        if not town:
            raise NoWeather("the home town is not set; it is on the Settings page")
        return town

    async def _days(self, town: str, first: str, last: str) -> Hours:
        key, now = (town, first, last), self.clock()
        read_at, hours = self._cache.get(key, (0.0, {}))
        if now - read_at < CACHE_SECONDS:
            return hours
        try:
            place = await self._place(town)
            weather, dust = await asyncio.gather(self._read(WEATHER_URL, WEATHER, place, first, last),
                                                 self._read(AIR_URL, DUST, place, first, last), return_exceptions=True)
            if isinstance(weather, BaseException):
                raise weather
        except httpx.HTTPStatusError as exc:
            if exc.response.status_code == 429:
                raise NoWeather("the weather service refuses more requests for now; it counts those of all who share the gateway's address") from exc
            raise NoWeather(f"the weather service answered with an error ({exc.response.status_code})") from exc
        except (httpx.HTTPError, ValueError, KeyError) as exc:
            raise NoWeather(f"the weather service could not be read ({type(exc).__name__})") from exc
        if isinstance(dust, BaseException):  # the weather alone is still worth something
            log.warning("the fine dust outside could not be read: %s", type(dust).__name__)
            return weather
        hours = {ts: {**row, **dust.get(ts, {})} for ts, row in weather.items()}
        self._cache.pop(key, None)
        self._cache[key] = now, hours
        while len(self._cache) > MAX_CACHED:
            del self._cache[next(iter(self._cache))]
        return hours

    async def _place(self, town: str) -> dict:
        if town not in self._places:
            place = await find_place(self.http(), town)
            if place is None:
                raise NoWeather("the weather service does not know the home town; it is on the Settings page")
            self._places = {town: place}
        return self._places[town]

    async def _read(self, url: str, names: dict[str, str], place: dict, first: str, last: str) -> Hours:
        resp = await self.http().get(url, params={
            "latitude": place["latitude"], "longitude": place["longitude"], "hourly": ",".join(names.values()),
            "start_date": first, "end_date": last, "timeformat": "unixtime", "timezone": "GMT"})
        resp.raise_for_status()
        hourly = resp.json()["hourly"]
        columns = {ours: hourly.get(theirs) or [] for ours, theirs in names.items()}
        return {int(ts): {name: values[i] if i < len(values) else None for name, values in columns.items()}
                for i, ts in enumerate(hourly["time"])}


def _date(ts: float) -> str:
    return datetime.fromtimestamp(ts, timezone.utc).date().isoformat()


# ---------------------------------------------------------------- indoors and outdoors


def by_hour(readings: list[dict]) -> Hours:
    """The averages of the sensor's readings, for the same hours as those of the weather."""
    groups: dict[int, list[dict]] = {}
    for r in readings:
        groups.setdefault(int(r["ts"]) // HOUR * HOUR, []).append(r)
    return {ts: means(rows, DUST) for ts, rows in sorted(groups.items())}


def means(rows: list[dict], keys) -> dict[str, float | None]:
    """The average of each; of the rain, the sum."""
    result = {}
    for key in keys:
        values = [r[key] for r in rows if r.get(key) is not None]
        result[key] = round(sum(values) if key == "rain" else fmean(values), 1) if values else None
    return result


def compared(indoors: Hours, outdoors: Hours, when: Callable[[float], str]) -> dict:
    """Computed here, because a language model is no good at it."""
    both = [(ts, indoors[ts], outdoors[ts]) for ts in sorted(indoors.keys() & outdoors.keys()) if indoors[ts]["pm25"] is not None]
    if not both:
        return {"error": "the readings inside and the weather outside have no hour in common"}
    inside, outside = means([i for _, i, _ in both], DUST), means([o for *_, o in both], UNITS)
    enough = len(both) >= MIN_HOURS
    highest = sorted(both, key=lambda row: -row[1]["pm25"])[:5]
    return {
        "from": when(both[0][0]), "to": when(both[-1][0] + HOUR), "hours_compared": len(both),
        "indoor_average": inside, "outdoor_average": outside,
        "indoor_divided_by_outdoor": {k: _ratio([(i[k], o.get(k)) for _, i, o in both]) for k in DUST},
        "correlation_of_indoor_pm25_with_outdoor": {k: _correlation([(i["pm25"], o.get(k)) for _, i, o in both]) if enough else None for k in UNITS},
        "about_the_correlations": "from -1 to 1; near 0: no connection; null: no change or too few values" if enough
                                  else f"none: they need at least {MIN_HOURS} hours, so compare a longer period",
        "highest_indoor_hours": [{"hour": when(ts), "indoor": i, "outdoor": o} for ts, i, o in highest],
    }


def _ratio(pairs: list[tuple]) -> float | None:
    """Of the hours that have both. Not from the averages: those are rounded."""
    known = [(a, b) for a, b in pairs if a is not None and b is not None]
    outside = sum(b for _, b in known)
    return round(sum(a for a, _ in known) / outside, 2) if outside else None


def _correlation(pairs: list[tuple]) -> float | None:
    known = [(a, b) for a, b in pairs if b is not None]
    if len(known) < MIN_HOURS:
        return None
    try:
        return round(correlation(*zip(*known)), 2)
    except StatisticsError:  # one of them never changed
        return None

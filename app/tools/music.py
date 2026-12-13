"""What the voice assistant's radio is playing, its music style, and the colours for its LED strip.

The voice assistant (drago_bot) reports what it plays with PUT /v1/music/now-playing. The
gateway works out the music style and answers with a sequence of at least three colours: the
strip shows each colour for `hold` seconds, then fades into the next one in `fade` seconds,
and starts again after the last. GET /v1/music/now-playing returns the same, so the dashboard
(or any other device) can read it.

The style comes from, in this order:
  1. the station's category, when it names a style ("jazz", "news", "80s", ...)
  2. the station's name ("Radio Swiss Jazz", "groove salad")
  3. the song title, for Christmas songs ("Wham! - Last Christmas")
  4. the AI model, from the artist, song and station (one small request per new song, cached)
  5. otherwise "default"

When words of several styles match, the longest phrase wins ("rhythm and blues" is soul, not
blues), then the style listed first in STYLES ("indie pop" is indie).
"""

from __future__ import annotations

import asyncio
import json
import logging
import re
import time
import unicodedata
from collections import OrderedDict, deque
from dataclasses import dataclass
from typing import Any

log = logging.getLogger("gateway.music")

RGB = tuple[int, int, int]


@dataclass(frozen=True)
class Style:
    id: str
    label: str
    about: str  # what belongs to the style, for the AI model
    colors: tuple[tuple[str, RGB], ...]  # (name, (red, green, blue)), shown in this order
    hold: float  # seconds each colour stays
    fade: float  # seconds to fade into the next colour
    keywords: tuple[str, ...] = ()  # lower case, without accents or punctuation


# Colours are for an RGB LED strip: every colour keeps at least one channel bright, because the
# strip's own brightness setting does the dimming. Calm styles hold and fade slowly, energetic
# ones change fast. Earlier styles win ties between keywords of the same length.
STYLES: tuple[Style, ...] = (
    Style("christmas", "Christmas", "Christmas and holiday-season songs",
          (("red", (255, 0, 0)), ("green", (0, 200, 20)), ("gold", (255, 150, 0)), ("warm white", (255, 180, 100))),
          3.0, 1.5,
          ("christmas", "xmas", "natale", "navidad", "weihnachten", "weihnacht", "jingle bells", "jingle bell",
           "santa claus", "sleigh ride", "silent night", "let it snow", "feliz navidad")),
    Style("talk", "News & talk",
          "speech rather than music: news, talk shows, sport commentary, podcasts, adverts, station announcements",
          (("warm white", (255, 180, 100)), ("pale blue", (110, 150, 255)), ("peach", (255, 130, 80))),
          10.0, 5.0,
          ("news", "talk", "talk radio", "notizie", "nachrichten", "informazione", "podcast", "sport", "sports",
           "speech")),
    Style("eighties", "80s & synth-pop", "1980s pop, synth-pop, new wave, italo disco, synthwave",
          (("hot pink", (255, 0, 140)), ("purple", (130, 0, 255)), ("cyan", (0, 220, 255)),
           ("sunset orange", (255, 90, 0))),
          3.0, 1.5,
          ("80s", "eighties", "80er", "anni 80", "underground 80s", "new wave", "synthpop", "synth pop", "synthwave",
           "retrowave", "outrun", "italo disco", "new romantic")),
    Style("metal", "Metal & punk", "heavy metal and its subgenres, punk, hardcore",
          (("blood red", (255, 0, 0)), ("ultraviolet", (90, 0, 255)), ("white", (255, 255, 255))),
          1.2, 0.4,
          ("metal", "heavy metal", "nu metal", "metalcore", "death metal", "black metal", "doom metal", "thrash",
           "punk", "punk rock", "hardcore", "grindcore")),
    Style("reggae", "Reggae", "reggae, ska, dub, dancehall",
          (("red", (255, 0, 0)), ("gold", (255, 180, 0)), ("green", (0, 220, 30))),
          4.0, 2.0,
          ("reggae", "roots reggae", "ska", "dub", "dancehall", "dance hall", "rocksteady")),
    Style("latin", "Latin", "salsa, reggaeton, bachata, cumbia, samba, bossa nova, flamenco, tango, Latin pop",
          (("red", (255, 10, 0)), ("orange", (255, 110, 0)), ("magenta", (255, 0, 120)), ("yellow", (255, 210, 0))),
          2.5, 1.0,
          ("latin", "latino", "latina", "musica latina", "salsa", "reggaeton", "bachata", "cumbia", "samba",
           "bossa", "bossa nova", "flamenco", "tango", "merengue", "mambo")),
    Style("jazz", "Jazz", "jazz of any kind: swing, bebop, big band, smooth jazz, jazz vocals, acid jazz",
          (("midnight blue", (10, 30, 255)), ("amber", (255, 110, 0)), ("wine", (190, 0, 50))),
          5.0, 3.0,
          ("jazz", "smooth jazz", "acid jazz", "nu jazz", "swing", "bebop", "big band", "sonic universe")),
    Style("blues", "Blues", "blues and blues rock",
          (("deep blue", (0, 20, 255)), ("indigo", (80, 0, 255)), ("steel teal", (0, 140, 180))),
          6.0, 4.0,
          ("blues", "delta blues", "chicago blues", "blues rock")),
    Style("ambient", "Ambient & chill", "ambient, chill-out, downtempo, lounge, lo-fi, trip-hop, new age, drone",
          (("teal", (0, 180, 160)), ("soft blue", (40, 90, 255)), ("lavender", (140, 80, 255))),
          8.0, 6.0,
          ("ambient", "chill", "chillout", "chill out", "downtempo", "lounge", "lofi", "lo fi", "lofi hip hop",
           "chillhop", "chill hop", "trip hop", "new age", "drone", "drone zone", "meditation", "relax",
           "relaxing", "sleep", "spa", "groove salad")),
    Style("hiphop", "Hip-hop & rap", "hip-hop, rap, trap, drill, grime",
          (("gold", (255, 160, 0)), ("purple", (110, 0, 255)), ("red", (255, 0, 30))),
          2.5, 1.0,
          ("hip hop", "hiphop", "rap", "trap", "drill", "grime", "urban")),
    Style("soul", "Soul, funk & R&B", "soul, funk, R&B, disco, Motown, gospel",
          (("purple", (150, 0, 255)), ("magenta", (255, 0, 130)), ("gold", (255, 150, 0))),
          3.0, 1.5,
          ("soul", "neo soul", "funk", "funky", "disco", "motown", "r and b", "rnb", "rhythm and blues", "gospel")),
    Style("electronic", "Electronic & dance",
          "electronic dance music: house, techno, trance, drum and bass, dubstep, EDM, electro",
          (("electric blue", (0, 70, 255)), ("magenta", (255, 0, 255)), ("cyan", (0, 255, 255)),
           ("violet", (120, 0, 255))),
          1.5, 0.6,
          ("electronic", "electronica", "electro", "edm", "dance", "house", "deep house", "techno", "trance",
           "drum and bass", "dnb", "dubstep", "club", "rave", "eurodance", "hardstyle", "breakbeat", "idm")),
    Style("classical", "Classical & opera", "classical music, opera, orchestral music, baroque, film scores",
          (("warm white", (255, 170, 80)), ("gold", (255, 130, 10)), ("crimson", (200, 0, 40))),
          7.0, 4.0,
          ("classical", "classica", "musica classica", "klassik", "classique", "opera", "lirica", "orchestra",
           "orchestral", "symphony", "symphonic", "baroque", "barocco", "chamber music", "soundtrack",
           "soundtracks", "film score", "cinematic")),
    Style("folk", "Folk, country & acoustic", "folk, country, bluegrass, Americana, acoustic singer-songwriters",
          (("amber", (255, 120, 10)), ("leaf green", (70, 200, 0)), ("honey", (255, 170, 60))),
          5.0, 3.0,
          ("folk", "country", "bluegrass", "americana", "acoustic", "singer songwriter", "cantautori",
           "cantautore", "celtic")),
    Style("indie", "Indie & alternative", "indie rock, indie pop, alternative, shoegaze, dream pop, britpop",
          (("coral", (255, 70, 50)), ("teal", (0, 170, 150)), ("mustard", (255, 160, 0)), ("lavender", (150, 90, 255))),
          4.0, 2.0,
          ("indie", "indie pop", "indie rock", "indie pop rocks", "alternative", "alt rock", "shoegaze",
           "dream pop", "britpop")),
    Style("rock", "Rock", "rock, classic rock, hard rock, soft rock, rock and roll, grunge, prog",
          (("red", (255, 0, 0)), ("orange", (255, 80, 0)), ("spotlight", (255, 190, 120))),
          2.5, 1.0,
          ("rock", "classic rock", "hard rock", "soft rock", "rock and roll", "rock n roll", "grunge", "prog",
           "progressive rock")),
    Style("pop", "Pop", "pop music, chart hits, dance-pop, K-pop",
          (("pink", (255, 30, 140)), ("aqua", (0, 220, 200)), ("yellow", (255, 200, 0)), ("violet", (150, 0, 255))),
          3.0, 1.5,
          ("pop", "pop music", "hits", "top 40", "charts", "k pop", "kpop", "j pop", "europop")),
    Style("default", "Other music", "anything else, or when unsure",
          (("blue", (0, 90, 255)), ("purple", (150, 0, 255)), ("teal", (0, 200, 170))),
          4.0, 2.0),
)
BY_ID: dict[str, Style] = {s.id: s for s in STYLES}
DEFAULT = BY_ID["default"]
# How each style was found, in the order they are tried.
MATCHED = ("category", "station", "title", "ai", "default")


def normalize(text: str | None) -> str:
    """Lower case, no accents, '&' as 'and', words separated by single spaces."""
    text = unicodedata.normalize("NFKD", text or "")
    text = "".join(c for c in text if not unicodedata.combining(c)).lower()
    text = text.replace("&", " and ").replace("'", "").replace("’", "")
    return " ".join(re.findall(r"[a-z0-9]+", text))


_PATTERNS = [(s, kw, re.compile(rf"(?<![a-z0-9]){re.escape(kw)}(?![a-z0-9])"))
             for s in STYLES for kw in s.keywords]


def match_keywords(text: str | None, only: tuple[str, ...] | None = None) -> Style | None:
    """The style whose keyword appears in the text: the longest phrase, then the earliest style."""
    text = normalize(text)
    if not text:
        return None
    best: tuple[int, int] | None = None
    found: Style | None = None
    for index, (style, keyword, pattern) in enumerate(_PATTERNS):
        if only is not None and style.id not in only:
            continue
        if pattern.search(text):
            rank = (len(keyword.split()), -STYLES.index(style))
            if best is None or rank > best:
                best, found = rank, style
    return found


def style_view(style: Style) -> dict[str, Any]:
    return {
        "id": style.id,
        "label": style.label,
        "colors": [{"name": name, "rgb": list(rgb)} for name, rgb in style.colors],
        "hold": style.hold,
        "fade": style.fade,
    }


class Classifier:
    """Picks the style of what is playing: keywords first, then the AI model (cached per song)."""

    CACHE_SIZE = 500
    RETRY_SECONDS = 120.0  # after the AI model failed for a song, wait this long before asking again

    def __init__(self) -> None:
        self.cache: OrderedDict[tuple[str, str, str], str] = OrderedDict()
        self.failed: dict[tuple[str, str, str], float] = {}
        self.inflight: dict[tuple[str, str, str], asyncio.Task] = {}

    async def classify(self, openai: Any, settings: Any, station: str | None, category: str | None,
                       title: str | None) -> tuple[Style, str]:
        """(style, how it was found): one of MATCHED."""
        for matched, text, only in (("category", category, None), ("station", station, None),
                                    ("title", title, ("christmas",))):
            style = match_keywords(text, only)
            if style:
                return style, matched
        key = (normalize(station), normalize(category), normalize(title))
        if not any(key) or not settings.music_ai or not settings.openai_api_key:
            return DEFAULT, "default"
        if key in self.cache:
            self.cache.move_to_end(key)
            return BY_ID[self.cache[key]], "ai"
        if time.monotonic() - self.failed.get(key, -1e9) < self.RETRY_SECONDS:
            return DEFAULT, "default"
        task = self.inflight.get(key)
        if task is None:
            task = asyncio.create_task(self._ask(openai, settings, station, category, title))
            self.inflight[key] = task
            task.add_done_callback(lambda _t, k=key: self.inflight.pop(k, None))
        style_id = await asyncio.shield(task)
        if style_id is None:
            self.failed[key] = time.monotonic()
            if len(self.failed) > self.CACHE_SIZE:
                self.failed.clear()
            return DEFAULT, "default"
        self.failed.pop(key, None)
        self.cache[key] = style_id
        if len(self.cache) > self.CACHE_SIZE:
            self.cache.popitem(last=False)
        return BY_ID[style_id], "ai"

    async def _ask(self, openai: Any, settings: Any, station: str | None, category: str | None,
                   title: str | None) -> str | None:
        catalogue = "\n".join(f"- {s.id}: {s.about}" for s in STYLES)
        instructions = (
            "You pick the music style of what a radio is playing, to choose colours for LED lights. "
            "Use what you know about the artist and the song; the station can help. "
            "Answer with one style id from this list:\n"
            f"{catalogue}\n"
            "If it is speech (news, talk, adverts, station announcements), answer talk. "
            "If you can't tell, answer default."
        )
        lines = [f"Station: {station or '(unknown)'}"]
        if category:
            lines.append(f"Station category: {category}")
        lines.append(f"Now playing: {title or '(no song title)'}")
        reasoning = {"reasoning": {"effort": settings.reasoning_effort}} if settings.reasoning_effort else {}
        try:
            resp = await asyncio.wait_for(openai.responses.create(
                model=settings.router_model,
                instructions=instructions,
                input="\n".join(lines),
                text={"format": {
                    "type": "json_schema",
                    "name": "music_style",
                    "strict": True,
                    "schema": {
                        "type": "object",
                        "properties": {"style": {"type": "string", "enum": list(BY_ID)}},
                        "required": ["style"],
                        "additionalProperties": False,
                    },
                }},
                **reasoning,
            ), timeout=settings.music_ai_timeout)
            style_id = json.loads(resp.output_text)["style"]
        except Exception as exc:  # the lights must never take the gateway down
            log.warning("music style: the AI model failed (%s); using the default colours",
                        type(exc).__name__)
            return None
        if style_id not in BY_ID:
            return None
        log.info("music style: %s on %s -> %s", title or "(no title)", station or "(no station)", style_id)
        return style_id


class NowPlaying:
    """The last report of each player (in memory: players report again every minute)."""

    STALE_SECONDS = 180.0  # no report for this long: the player is off, or lost its connection
    HISTORY = 10

    def __init__(self) -> None:
        self.players: dict[str, dict[str, Any]] = {}
        self.history: dict[str, deque] = {}

    def report(self, player: str, playing: bool, paused: bool, station: str | None, category: str | None,
               title: str | None, style: Style | None, matched: str | None, now: float | None = None) -> None:
        now = time.time() if now is None else now
        old = self.players.get(player) or {}
        active = playing and not paused
        song = (station, title)
        new_song = not old.get("active") or (old.get("station"), old.get("title")) != song
        self.players[player] = {
            "player": player,
            "playing": playing,
            "paused": paused,
            "active": active,
            "station": station,
            "category": category,
            "title": title,
            "since": now if (active and new_song) or not old.get("since") else old["since"],
            "updated": now,
            "style": style.id if style and active else None,
            "matched": matched if style and active else None,
        }
        if active and new_song and (station or title):
            self.history.setdefault(player, deque(maxlen=self.HISTORY)).appendleft(
                {"at": now, "station": station, "title": title, "style": style.id if style else None})

    def latest(self) -> str | None:
        if not self.players:
            return None
        return max(self.players.values(), key=lambda d: d["updated"])["player"]

    def view(self, player: str | None = None, now: float | None = None) -> dict[str, Any]:
        """What the strip should show now. "style" is null when nothing plays (or the player went quiet)."""
        now = time.time() if now is None else now
        player = player or self.latest()
        doc = self.players.get(player or "")
        if not doc:
            return {"player": player, "playing": False, "paused": False, "stale": False, "station": None,
                    "category": None, "title": None, "since": None, "updated": None, "style": None,
                    "matched": None, "history": []}
        stale = now - doc["updated"] > self.STALE_SECONDS
        active = doc["active"] and not stale
        return {
            "player": doc["player"],
            "playing": doc["playing"] and not stale,
            "paused": doc["paused"],
            "stale": stale,
            "station": doc["station"],
            "category": doc["category"],
            "title": doc["title"],
            "since": doc["since"],
            "updated": doc["updated"],
            "style": style_view(BY_ID[doc["style"]]) if active and doc["style"] in BY_ID else None,
            "matched": doc["matched"] if active else None,
            "history": list(self.history.get(doc["player"], ())),
        }

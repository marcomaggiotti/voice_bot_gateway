"""Music styles and LED colours for what the voice assistant's radio plays (all offline)."""

from __future__ import annotations

import json
from types import SimpleNamespace

import pytest

from app.tools import music
from tests.test_gateway import client  # noqa: F401  (fixture)

KEY = {"X-API-Key": "secret"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


class FakeAI:
    """Stands in for openai.responses: answers every style question with `style`."""

    def __init__(self, style: str | None = "soul", fail: bool = False):
        self.style, self.fail = style, fail
        self.calls: list[dict] = []

    async def create(self, **kwargs):
        self.calls.append(kwargs)
        if self.fail:
            raise TimeoutError("slow")
        return SimpleNamespace(output_text=json.dumps({"style": self.style}))


def ai_settings(**values) -> SimpleNamespace:
    base = dict(music_ai=True, openai_api_key="sk-test", router_model="small-model", reasoning_effort="low",
                music_ai_timeout=5.0)
    return SimpleNamespace(**{**base, **values})


# ---------------------------------------------------------------- styles


def test_every_style_has_a_sequence_of_at_least_three_colours():
    ids = [s.id for s in music.STYLES]
    assert len(ids) == len(set(ids)) and "default" in ids
    seen: dict[str, str] = {}
    for style in music.STYLES:
        assert len(style.colors) >= 3, style.id
        names = [name for name, _ in style.colors]
        assert len(names) == len(set(names)), style.id
        for name, rgb in style.colors:
            assert len(rgb) == 3 and all(isinstance(v, int) and 0 <= v <= 255 for v in rgb), (style.id, name)
            assert max(rgb) >= 150, f"{style.id} {name} is too dark for the strip"
        for a, b in zip(style.colors, style.colors[1:] + style.colors[:1]):
            assert a[1] != b[1], f"{style.id}: two colours in a row are the same"
        assert 0 < style.hold <= 15 and 0 < style.fade <= 10, style.id
        for keyword in style.keywords:
            assert music.normalize(keyword) == keyword, (style.id, keyword)
            assert keyword not in seen, f"{keyword!r} is in both {seen.get(keyword)} and {style.id}"
            seen[keyword] = style.id


def test_calm_styles_fade_slower_than_energetic_ones():
    by = music.BY_ID
    for calm in ("ambient", "classical", "talk"):
        for fast in ("electronic", "metal", "rock"):
            assert by[calm].hold + by[calm].fade > by[fast].hold + by[fast].fade


@pytest.mark.parametrize("text,style", [
    ("jazz", "jazz"), ("Radio Swiss Jazz", "jazz"), ("indie pop", "indie"), ("eighties", "eighties"),
    ("groove salad", "ambient"), ("ambient", "ambient"), ("Classic Rock", "rock"), ("rhythm and blues", "soul"),
    ("R&B Hits", "soul"), ("LoFi Hip Hop Radio", "ambient"), ("Hip-Hop", "hiphop"), ("Italo Disco", "eighties"),
    ("Synth-pop", "eighties"), ("Anni '80", "eighties"), ("House of Blues", "blues"), ("Deep House", "electronic"),
    ("Punk Rock", "metal"), ("Country Rock", "folk"), ("Musica Clássica", "classical"), ("BBC News", "talk"),
    ("Reggaeton", "latin"), ("Dancehall", "reggae"), ("K-Pop", "pop"), ("Radio Swiss Classic", None),
    ("", None), (None, None),
])
def test_keywords(text, style):
    found = music.match_keywords(text)
    assert (found.id if found else None) == style


@pytest.mark.parametrize("title,christmas", [
    ("Wham! - Last Christmas", True), ("Michael Bublé - Jingle Bells", True), ("José Feliciano - Feliz Navidad", True),
    ("Billie Holiday - Strange Fruit", False), ("Noel Gallagher - Dead in the Water", False),
    ("Michael Jackson - Rock with You", False),  # "rock" in a title doesn't make it rock
])
def test_only_christmas_comes_from_song_titles(title, christmas):
    found = music.match_keywords(title, ("christmas",))
    assert (found is not None) == christmas


# ---------------------------------------------------------------- classifier


@pytest.mark.anyio
async def test_category_then_station_then_title_then_ai():
    c, ai = music.Classifier(), FakeAI("soul")
    openai, s = SimpleNamespace(responses=ai), ai_settings()
    assert await c.classify(openai, s, "Jazz FM", "news", "Some show") == (music.BY_ID["talk"], "category")
    assert await c.classify(openai, s, "Radio Swiss Jazz", None, "Wham! - Last Christmas") == \
        (music.BY_ID["jazz"], "station")
    assert await c.classify(openai, s, "My Radio", "music", "Wham! - Last Christmas") == \
        (music.BY_ID["christmas"], "title")
    assert ai.calls == []
    assert await c.classify(openai, s, "My Radio", None, "Michael Jackson - Rock with You") == \
        (music.BY_ID["soul"], "ai")
    assert len(ai.calls) == 1
    call = ai.calls[0]
    assert call["model"] == "small-model"
    assert "Michael Jackson - Rock with You" in call["input"] and "My Radio" in call["input"]
    assert call["text"]["format"]["schema"]["properties"]["style"]["enum"] == list(music.BY_ID)
    # The same song again: remembered, no second request.
    assert await c.classify(openai, s, "my radio", None, "Michael Jackson - Rock With You") == \
        (music.BY_ID["soul"], "ai")
    assert len(ai.calls) == 1


@pytest.mark.anyio
async def test_ai_failures_fall_back_to_the_default_colours():
    c, ai = music.Classifier(), FakeAI(fail=True)
    openai, s = SimpleNamespace(responses=ai), ai_settings()
    assert await c.classify(openai, s, "My Radio", None, "Artist - Song") == (music.DEFAULT, "default")
    assert await c.classify(openai, s, "My Radio", None, "Artist - Song") == (music.DEFAULT, "default")
    assert len(ai.calls) == 1  # not asked again straight away
    c.failed = {k: v - music.Classifier.RETRY_SECONDS for k, v in c.failed.items()}
    ai.fail = False
    assert await c.classify(openai, s, "My Radio", None, "Artist - Song") == (music.BY_ID["soul"], "ai")

    # An answer outside the list, AI turned off, or nothing to go on: default colours.
    odd = SimpleNamespace(responses=FakeAI("polka"))
    assert await music.Classifier().classify(odd, s, "My Radio", None, "A - B") == (music.DEFAULT, "default")
    off = FakeAI()
    assert await music.Classifier().classify(SimpleNamespace(responses=off), ai_settings(music_ai=False),
                                             "My Radio", None, "A - B") == (music.DEFAULT, "default")
    assert await music.Classifier().classify(SimpleNamespace(responses=off), ai_settings(openai_api_key=""),
                                             "My Radio", None, "A - B") == (music.DEFAULT, "default")
    assert await music.Classifier().classify(SimpleNamespace(responses=off), s, None, None, None) == \
        (music.DEFAULT, "default")
    assert off.calls == []


# ---------------------------------------------------------------- endpoints


def report(client, **body):
    return client.put("/v1/music/now-playing", json={"player": "drago", **body}, headers=KEY)


def test_report_answers_with_the_colours(client):
    assert client.put("/v1/music/now-playing", json={"playing": True}).status_code == 401
    assert client.get("/v1/music/now-playing").status_code == 401
    assert client.get("/v1/music/now-playing", headers=KEY).json()["style"] is None  # nothing reported yet

    r = report(client, playing=True, station="jazz", title="Miles Davis - So What")
    assert r.status_code == 200
    body = r.json()
    assert body["playing"] is True and body["matched"] == "station"
    style = body["style"]
    assert style["id"] == "jazz" and style["label"] == "Jazz"
    assert len(style["colors"]) >= 3 and style["colors"][0] == {"name": "midnight blue", "rgb": [10, 30, 255]}
    assert style["hold"] == 5.0 and style["fade"] == 3.0
    assert client.get("/v1/music/now-playing", headers=KEY).json() == body
    assert client.get("/v1/music/now-playing?player=drago", headers=KEY).json() == body

    styles = client.get("/v1/music/styles", headers=KEY).json()["styles"]
    assert [s["id"] for s in styles] == [s.id for s in music.STYLES]
    assert "jazz" in styles[[s["id"] for s in styles].index("jazz")]["keywords"]


def test_songs_without_a_station_style_ask_the_ai(client):
    ai = FakeAI("electronic")
    client.app.state.openai.responses = ai
    body = report(client, playing=True, station="My Radio", category=None, title="Daft Punk - One More Time").json()
    assert body["style"]["id"] == "electronic" and body["matched"] == "ai"
    report(client, playing=True, station="My Radio", title="Daft Punk - One More Time")  # heartbeat
    assert len(ai.calls) == 1


def test_paused_stopped_and_silent_players_have_no_colours(client):
    report(client, playing=True, station="jazz", title="A - B")
    paused = report(client, playing=True, paused=True, station="jazz", title="A - B").json()
    assert paused["playing"] is True and paused["paused"] is True and paused["style"] is None
    stopped = report(client, playing=False).json()
    assert stopped["playing"] is False and stopped["style"] is None

    report(client, playing=True, station="jazz", title="A - B")
    client.app.state.music.players["drago"]["updated"] -= music.NowPlaying.STALE_SECONDS + 1
    quiet = client.get("/v1/music/now-playing", headers=KEY).json()
    assert quiet["stale"] is True and quiet["playing"] is False and quiet["style"] is None


def test_history_has_one_entry_per_song(client):
    report(client, playing=True, station="jazz", title="A - First")
    report(client, playing=True, station="jazz", title="A - First")
    report(client, playing=True, station="eighties", title="B - Second")
    history = client.get("/v1/music/now-playing", headers=KEY).json()["history"]
    assert [(h["title"], h["style"]) for h in history] == [("B - Second", "eighties"), ("A - First", "jazz")]
    body = client.get("/v1/music/now-playing", headers=KEY).json()
    assert body["since"] == history[0]["at"]


def test_reports_are_checked(client):
    assert report(client, playing=True, player="two words").status_code == 422
    assert report(client, playing=True, title="x" * 301).status_code == 422
    assert client.put("/v1/music/now-playing", json={"station": "jazz"}, headers=KEY).status_code == 422
    assert client.get("/v1/music/now-playing?player=a/b", headers=KEY).status_code == 422

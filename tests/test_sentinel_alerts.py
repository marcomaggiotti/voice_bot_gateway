"""Sentinel alerts: media storage backends, photo uploads, signed photo URLs, links to clips, live view,
dashboard settings for the Pi and the µg/m³ filter (all offline)."""

from __future__ import annotations

import json
import re
import time
from datetime import datetime, timezone
from types import SimpleNamespace
from urllib.parse import parse_qs, unquote, urlsplit

import httpx
import pytest

from app import media
from app.tools import air
from tests.test_gateway import client  # noqa: F401  (fixture)

COSMOS_KEY = "dsZQi3KtZmCv1ljt3VNWNm7sQUF1y5rJfC6kv5JiwvW0EndXdDku/dkKBp8/ufDToSxLkbt0sm4n0mDvkzjMyA=="
AZURE_KEY = "dGhpcyBpcyBhIHRlc3Qga2V5IGZvciB0aGUgc2lnbmF0dXJlIGNoZWNr"
JPEG = b"\xff\xd8\xff\xe0" + b"fake jpeg" * 10
ADMIN = {"X-API-Key": "secret"}
DEVICE = {"X-Device-Key": "pi-key"}


@pytest.fixture
def anyio_backend():
    return "asyncio"


# ---------------------------------------------------------------- signatures


def test_azure_shared_key_matches_sdk():
    # Expected values computed with azure-storage-blob 12.31's SharedKeyCredentialPolicy.
    date = "Sun, 13 Dec 2026 10:15:30 GMT"
    put = media.azure_string_to_sign(
        "PUT", "sentinelmedia", "/sentinel-alerts/sentinel-pi/alerts/motion-20261213-101530.jpg", {},
        {"x-ms-date": date, "x-ms-version": "2023-11-03", "x-ms-blob-type": "BlockBlob",
         "Content-Type": "image/jpeg", "Content-Length": "123456"})
    assert media.azure_authorization("sentinelmedia", AZURE_KEY, put) == \
        "SharedKey sentinelmedia:Y2013X9pS/xwEM2kn5cp3UT1HcLnDIK743hMIz7iTFY="
    create = media.azure_string_to_sign("PUT", "sentinelmedia", "/sentinel-alerts", {"restype": "container"},
                                        {"x-ms-date": date, "x-ms-version": "2023-11-03", "Content-Length": "0"})
    assert media.azure_authorization("sentinelmedia", AZURE_KEY, create) == \
        "SharedKey sentinelmedia:BAKw9DnjusD1jyIkiSbMV6m9WKs1r8/p7vz5Wtqs8+8="


@pytest.mark.parametrize("url,region,signature", [
    ("https://my-alerts.s3.eu-central-1.amazonaws.com/sentinel-pi/alerts/motion-20261213-101530.jpg",
     "eu-central-1", "e8e66e7bcd30cdd973926015d9bdb4f131a2215ac352ad4a3e37fde34ee572b7"),
    ("https://0123456789abcdef.r2.cloudflarestorage.com/alerts/sentinel-pi/alerts/motion-20261213-101530.jpg",
     "auto", "c22719dbcf2323e0913a5eed6ff230d78c29b4701543e5ed0702d794c5b075f6"),
])
def test_sigv4_matches_botocore(url, region, signature):
    # Expected values computed with botocore 1.44's S3SigV4Auth.
    h = media.sigv4_headers("PUT", url, region, "AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
                            b"\xff\xd8\xff\xe0fake jpeg", {"Content-Type": "image/jpeg"},
                            datetime(2026, 12, 13, 10, 15, 30, tzinfo=timezone.utc))
    assert h["Authorization"].endswith(
        f"SignedHeaders=content-type;host;x-amz-content-sha256;x-amz-date, Signature={signature}")
    assert h["x-amz-date"] == "20261213T101530Z"


CLIP = "sentinel-pi/alerts/motion-20261227-050000.mp4"
FIVE = datetime(2026, 12, 27, 5, 0, tzinfo=timezone.utc)


def query_of(url: str) -> dict[str, str]:
    return {k: v for k, [v] in parse_qs(urlsplit(url).query).items()}


def test_azure_links_match_sdk():
    # Expected signatures computed with azure-storage-blob 12.31's generate_blob_sas.
    store = media.AzureBlobStore("sentinelmedia", AZURE_KEY, "sentinel-alerts", None)
    [upload] = store.upload_links(CLIP, "video/mp4", FIVE, 7200)
    assert upload.headers == {"x-ms-blob-type": "BlockBlob", "Content-Type": "video/mp4"}
    assert query_of(upload.url) == {"sp": "cw", "se": "2026-12-27T07:00:00Z", "spr": "https", "sv": "2023-11-03",
                                    "sr": "b", "sig": "eOldnw4RzMrQzfC5ia9MmmjK4plvypMbIW4ItDv7Yfg="}
    play = store.link(CLIP, FIVE, 7200)
    assert play.startswith(f"https://sentinelmedia.blob.core.windows.net/sentinel-alerts/{CLIP}?")
    assert query_of(play)["sig"] == "/e9YYL8im/T075zIG1pdJBESF/cw0XJBrK2lSOG/as0=" and query_of(play)["sp"] == "r"
    save = query_of(store.link(CLIP, FIVE, 7200, download_as="clip.mp4"))
    assert save["rscd"] == 'attachment; filename="clip.mp4"'
    assert save["sig"] == "yoRcMUPdRa1pTDZKTM2AJlvecqfS3aaOhzZWnKR4mKg="


def test_s3_and_r2_links_match_botocore():
    # Expected signatures computed with boto3 1.45's generate_presigned_url.
    store = media.S3Store("r2", "alerts", "auto", "AKIAIOSFODNN7EXAMPLE", "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
                          None, "https://acc123.r2.cloudflarestorage.com")
    [upload] = store.upload_links(CLIP, "video/mp4", FIVE, 7200)
    assert upload.url.startswith(f"https://acc123.r2.cloudflarestorage.com/alerts/{CLIP}?")
    assert query_of(upload.url) == {
        "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Date": "20261227T050000Z", "X-Amz-Expires": "7200",
        "X-Amz-Credential": "AKIAIOSFODNN7EXAMPLE/20261227/auto/s3/aws4_request", "X-Amz-SignedHeaders": "host",
        "X-Amz-Signature": "a5bbbb28dbc3f5b86e935a89325def1418b669c5a9c912ea5b4007383d26b05c"}
    assert query_of(store.link(CLIP, FIVE, 7200))["X-Amz-Signature"] == \
        "5b6c328863e8b6167da97373116d518204f8bbe973e3c2e65ef3c7cd698ee272"
    save = query_of(store.link(CLIP, FIVE, 7200, download_as="clip.mp4"))
    assert save["response-content-disposition"] == 'attachment; filename="clip.mp4"'
    assert save["X-Amz-Signature"] == "1f3fb78a0aca7a71febcfa241ba39cb8b5685947135c960a514446073db04d9e"


def test_a_file_name_cannot_add_to_the_header():
    store = media.AzureBlobStore("sentinelmedia", AZURE_KEY, "sentinel-alerts", None)
    named = query_of(store.link(CLIP, FIVE, 60, download_as='café"; x=\r\nSet-Cookie: a.mp4'))["rscd"]
    assert re.fullmatch(r'attachment; filename="[\w.-]+"', named, re.ASCII), named


# ---------------------------------------------------------------- media stores


def store_settings(**values) -> SimpleNamespace:
    base = dict(media_storage="azure", azure_storage_connection_string="", azure_storage_account="",
                azure_storage_key="", azure_storage_container="sentinel-alerts", s3_bucket="", s3_region="eu-central-1",
                s3_access_key_id="", s3_secret_access_key="", s3_endpoint="", r2_account_id="", r2_bucket="",
                r2_access_key_id="", r2_secret_access_key="", media_local_dir="/tmp/unused")
    return SimpleNamespace(**{**base, **values})


@pytest.mark.anyio
async def test_azure_store_creates_its_container_once_and_reads_back():
    blobs: dict[str, bytes] = {}
    containers: set[str] = set()
    seen = []

    def handler(request: httpx.Request):
        seen.append((request.method, request.url.path, request.url.query.decode()))
        assert request.headers["authorization"].startswith("SharedKey sentinelmedia:")
        assert request.headers["x-ms-version"] == media.AZURE_VERSION
        container, _, blob = request.url.path.lstrip("/").partition("/")
        if request.url.params.get("restype") == "container":
            containers.add(container)
            return httpx.Response(201)
        if container not in containers:
            return httpx.Response(404, headers={"x-ms-error-code": "ContainerNotFound"})
        if request.method == "PUT":
            assert request.headers["x-ms-blob-type"] == "BlockBlob"
            blobs[blob] = request.content
            return httpx.Response(201)
        return httpx.Response(200, content=blobs[blob]) if blob in blobs else \
            httpx.Response(404, headers={"x-ms-error-code": "BlobNotFound"})

    s = store_settings(azure_storage_connection_string=(
        f"DefaultEndpointsProtocol=https;AccountName=sentinelmedia;AccountKey={AZURE_KEY};"
        "EndpointSuffix=core.windows.net"))
    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        store = media.build(s, http)
        assert isinstance(store, media.AzureBlobStore)
        assert store.endpoint == "https://sentinelmedia.blob.core.windows.net"
        await store.put("sentinel-pi/alerts/motion-20261213-101530.jpg", JPEG, "image/jpeg")
        await store.put("sentinel-pi/alerts/motion-20261213-101531.jpg", JPEG, "image/jpeg")
        assert await store.get("sentinel-pi/alerts/motion-20261213-101530.jpg") == JPEG
        assert await store.get("sentinel-pi/alerts/missing.jpg") is None
    assert [m for m, _, q in seen if q == "restype=container"] == ["PUT"], "the container is created once"


@pytest.mark.anyio
async def test_s3_and_r2_urls_and_errors():
    seen = []

    def handler(request: httpx.Request):
        seen.append(str(request.url))
        assert request.headers["authorization"].startswith("AWS4-HMAC-SHA256 Credential=")
        if request.url.path.endswith("missing.jpg"):
            return httpx.Response(404, text="<Error><Code>NoSuchKey</Code></Error>")
        if request.url.path.endswith("denied.jpg"):
            return httpx.Response(403, text="<Error><Code>AccessDenied</Code></Error>")
        return httpx.Response(200, content=JPEG if request.method == "GET" else b"")

    async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as http:
        aws = media.build(store_settings(media_storage="s3", s3_bucket="my-alerts", s3_access_key_id="AK",
                                         s3_secret_access_key="SK"), http)
        await aws.put("pi/alerts/a.jpg", JPEG, "image/jpeg")
        dotted = media.S3Store.aws(store_settings(s3_bucket="my.alerts", s3_access_key_id="AK",
                                                  s3_secret_access_key="SK"), http)
        await dotted.put("pi/alerts/a.jpg", JPEG, "image/jpeg")
        r2 = media.build(store_settings(media_storage="r2", r2_account_id="acc123", r2_bucket="alerts",
                                        r2_access_key_id="AK", r2_secret_access_key="SK"), http)
        assert await r2.get("pi/alerts/a.jpg") == JPEG
        assert await r2.get("pi/alerts/missing.jpg") is None
        with pytest.raises(media.MediaError, match="Cloudflare R2 answered 403 AccessDenied"):
            await r2.get("pi/alerts/denied.jpg")
    assert seen[:3] == ["https://my-alerts.s3.eu-central-1.amazonaws.com/pi/alerts/a.jpg",
                        "https://s3.eu-central-1.amazonaws.com/my.alerts/pi/alerts/a.jpg",
                        "https://acc123.r2.cloudflarestorage.com/alerts/pi/alerts/a.jpg"]


@pytest.mark.anyio
async def test_mirror_writes_everywhere_and_reads_the_first_copy(tmp_path):
    first, second = media.LocalStore(tmp_path / "a"), media.LocalStore(tmp_path / "b")
    mirror = media.MirrorStore([first, second])
    await mirror.put("pi/alerts/x.jpg", JPEG, "image/jpeg")
    assert (tmp_path / "a/pi/alerts/x.jpg").read_bytes() == JPEG == (tmp_path / "b/pi/alerts/x.jpg").read_bytes()
    (tmp_path / "a/pi/alerts/x.jpg").unlink()
    assert await mirror.get("pi/alerts/x.jpg") == JPEG, "falls back to the second copy"

    class Broken:
        name = "broken"

        async def put(self, *a):
            raise media.MediaError("answered 500")

    with pytest.raises(media.MediaError, match="broken: answered 500"):
        await media.MirrorStore([first, Broken()]).put("pi/alerts/y.jpg", JPEG, "image/jpeg")
    await mirror.delete("pi/alerts/x.jpg")
    await mirror.delete("pi/alerts/x.jpg")  # there is none any more
    assert await mirror.get("pi/alerts/x.jpg") is None


def test_a_clip_goes_to_every_cloud_and_comes_from_the_first(tmp_path):
    local = media.LocalStore(tmp_path)
    azure = media.AzureBlobStore("sentinelmedia", AZURE_KEY, "sentinel-alerts", None)
    aws = media.S3Store("s3", "my-alerts", "eu-central-1", "AK", "SK", None)
    everywhere = media.MirrorStore([local, azure, aws])
    assert [urlsplit(up.url).netloc for up in everywhere.upload_links(CLIP, "video/mp4", FIVE, 60)] == \
        ["sentinelmedia.blob.core.windows.net", "my-alerts.s3.eu-central-1.amazonaws.com"]
    assert everywhere.link(CLIP, FIVE, 60) == azure.link(CLIP, FIVE, 60)
    only_here = media.MirrorStore([local])
    assert only_here.upload_links(CLIP, "video/mp4", FIVE, 60) == [] and only_here.link(CLIP, FIVE, 60) is None


def test_build_explains_what_is_missing(tmp_path):
    with pytest.raises(media.MediaError, match="AZURE_STORAGE_CONNECTION_STRING"):
        media.build(store_settings(), None)
    with pytest.raises(media.MediaError, match="S3_BUCKET"):
        media.build(store_settings(media_storage="s3"), None)
    with pytest.raises(media.MediaError, match="unknown MEDIA_STORAGE backend 'gcs'"):
        media.build(store_settings(media_storage="gcs"), None)
    both = media.build(store_settings(media_storage="local, r2", media_local_dir=str(tmp_path), r2_account_id="a",
                                      r2_bucket="b", r2_access_key_id="c", r2_secret_access_key="d"), None)
    assert both.name == "local+r2"
    for bad in ("../etc/passwd", "/abs.jpg", "a//b.jpg", "a/./b.jpg", "a\\b.jpg", ""):
        with pytest.raises(ValueError):
            media.check_key(bad)


# ---------------------------------------------------------------- endpoints


class FakeCosmos:
    """Enough of the Cosmos DB REST API for these endpoints: queries by type, point reads, upserts,
    all in one Pi's partition."""

    def __init__(self, device="sentinel-pi"):
        self.device = device
        self.docs: dict[str, dict] = {}
        self.writes: list[dict] = []
        self.read_only = False

    def handler(self, request: httpx.Request) -> httpx.Response:
        assert unquote(request.headers["authorization"]).startswith("type=master&ver=1.0&sig=")
        assert request.headers["x-ms-documentdb-partitionkey"] == json.dumps([self.device])
        path = request.url.path
        if request.method == "GET":
            doc = self.docs.get(path.rsplit("/", 1)[1])
            return httpx.Response(200, json=doc) if doc else httpx.Response(404, json={"code": "NotFound"})
        body = json.loads(request.content)
        if request.headers.get("x-ms-documentdb-is-upsert") == "True":
            if self.read_only:
                return httpx.Response(403, json={"code": "Forbidden"})
            assert body["deviceId"] == self.device
            self.writes.append(body)
            self.docs[body["id"]] = body
            return httpx.Response(200, json=body)
        # The types asked for, and whether only those with a picture.
        wanted = dict(re.findall(r"c\.type = '(\w+)'( AND c\.image = true)?", body["query"]))
        given = {p["name"]: p["value"] for p in body["parameters"]}
        since, until = given.get("@since", 0), given.get("@until", float("inf"))
        ongoing = "OR c.active = true" in body["query"]
        found = [{**d, "_rid": "x"} for d in self.docs.values() if d.get("type") in wanted
                 and (not wanted[d["type"]] or d.get("image") is True)
                 and (since <= d.get("ts", 0) < until or (ongoing and d.get("active") is True))]
        if "@id" in given:
            found = [d for d in self.docs.values() if given["@id"] in (d["id"], d.get("alert_id"))]
        if "ARRAY_CONTAINS(@ids, c.alert_id)" in body["query"]:
            found = [d for d in found if (d.get("alert_id") in given["@ids"]) != ("NOT ARRAY_CONTAINS" in body["query"])]
        if "COUNT(1)" in body["query"]:
            return httpx.Response(200, json={"Documents": [len(found)]})
        if "ORDER BY c.ts DESC" in body["query"]:
            found.sort(key=lambda d: d["ts"], reverse=True)
        if "OFFSET @offset LIMIT @limit" in body["query"]:
            found = found[given["@offset"]:given["@offset"] + given["@limit"]]
        return httpx.Response(200, json={"Documents": found})


@pytest.fixture
def sentinel_app(client, monkeypatch, tmp_path):  # noqa: F811
    s = client.app.state.settings
    for name, value in (("cosmos_endpoint", "https://acct.documents.azure.com:443/"), ("cosmos_key", COSMOS_KEY),
                        ("sentinel_device_key", "pi-key"), ("media_storage", "local"),
                        ("media_local_dir", str(tmp_path / "media"))):
        monkeypatch.setattr(s, name, value)
    cosmos = FakeCosmos()
    real = client.app.state.http
    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(cosmos.handler))
    client.app.state.media = None
    yield client, cosmos, tmp_path / "media"
    client.app.state.http = real


def test_photo_upload_needs_the_device_key_and_a_jpeg(sentinel_app, monkeypatch):
    client, _, folder = sentinel_app
    url = "/v1/sentinel/alerts/motion-20261213-101530/image"
    assert client.put(url, content=JPEG).status_code == 401
    assert client.put(url, content=JPEG, headers={"X-Device-Key": "secret"}).status_code == 401, "not the API key"
    assert client.put(url, content=b"<html>", headers=DEVICE).status_code == 415
    assert client.put("/v1/sentinel/alerts/..%2Fx/image", content=JPEG, headers=DEVICE).status_code in (400, 404)
    assert client.put("/v1/sentinel/alerts/report-1/image", content=JPEG, headers=DEVICE).status_code == 400
    monkeypatch.setattr(client.app.state.settings, "max_image_bytes", 50)
    assert client.put(url, content=JPEG, headers=DEVICE).status_code == 413
    monkeypatch.setattr(client.app.state.settings, "max_image_bytes", 8 << 20)

    r = client.put(url, content=JPEG, headers=DEVICE)
    assert r.status_code == 200 and r.json()["stored"] == "sentinel-pi/alerts/motion-20261213-101530.jpg"
    assert client.put(url + "?variant=thumb", content=JPEG[:20], headers=DEVICE).status_code == 200
    assert (folder / "sentinel-pi/alerts/motion-20261213-101530.thumb.jpg").read_bytes() == JPEG[:20]

    monkeypatch.setattr(client.app.state.settings, "sentinel_device_key", "")
    assert client.put(url, content=JPEG, headers=DEVICE).status_code == 503


def test_storage_not_set_up_is_explained(sentinel_app, monkeypatch):
    client, _, _ = sentinel_app
    monkeypatch.setattr(client.app.state.settings, "media_storage", "azure")
    r = client.put("/v1/sentinel/alerts/motion-20261213-101530/image", content=JPEG, headers=DEVICE)
    assert r.status_code == 503 and "AZURE_STORAGE_CONNECTION_STRING" in r.json()["detail"]


def test_alert_gallery_uses_signed_photo_urls(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())
    for i, alert_id in enumerate(("motion-20261213-101530", "motion-20261213-111530")):
        cosmos.docs[f"sentinel-pi-{alert_id}"] = {"id": f"sentinel-pi-{alert_id}", "type": "motion_alert",
                                                  "alert_id": alert_id, "ts": now - 600 + i, "score": 4.2}
    cosmos.docs["old"] = {"id": "old", "type": "motion_alert", "alert_id": "motion-20200101-000000", "ts": 5}
    client.put("/v1/sentinel/alerts/motion-20261213-101530/image?variant=thumb", content=JPEG, headers=DEVICE)

    assert client.get("/v1/admin/sentinel/alerts").status_code == 401
    alerts = client.get("/v1/admin/sentinel/alerts?hours=24", headers=ADMIN).json()["alerts"]
    assert [a["alert_id"] for a in alerts] == ["motion-20261213-111530", "motion-20261213-101530"], "newest first"
    assert "_rid" not in alerts[0]
    thumb = alerts[1]["thumb_url"]
    assert thumb.startswith("/v1/admin/sentinel/alerts/motion-20261213-101530/image?variant=thumb&device=sentinel-pi&exp=")

    r = client.get(thumb)  # an <img> sends no API key: the signature is the permission
    assert r.status_code == 200 and r.content == JPEG and r.headers["content-type"] == "image/jpeg"
    q = parse_qs(urlsplit(thumb).query)
    base = "/v1/admin/sentinel/alerts/motion-20261213-101530/image"
    assert client.get(f"{base}?variant=full&exp={q['exp'][0]}&sig={q['sig'][0]}").status_code == 401, \
        "a thumbnail's signature does not open the full photo"
    assert client.get(f"{base}?variant=thumb&exp={q['exp'][0]}&sig={'0' * 40}").status_code == 401
    assert client.get(f"{base}?variant=thumb&exp={now - 10}&sig={q['sig'][0]}").status_code == 401
    assert client.get(f"{base}?variant=thumb", headers=ADMIN).status_code == 200
    assert client.get(alerts[0]["image_url"]).status_code == 404, "photo not uploaded yet"


def test_alert_gallery_pages_and_dates(sentinel_app):
    client, cosmos, _ = sentinel_app
    day = 1_766_000_000
    for i in range(30):
        cosmos.docs[f"m{i}"] = {"id": f"m{i}", "type": "motion_alert", "ts": day + i * 60}

    def page(query):
        r = client.get(f"/v1/admin/sentinel/alerts?{query}", headers=ADMIN)
        assert r.status_code == 200, r.text
        return [a["id"] for a in r.json()["alerts"]], r.json()["total"]

    assert page(f"start={day}&end={day + 86400}&limit=12") == ([f"m{i}" for i in range(29, 17, -1)], 30)
    assert page(f"start={day}&end={day + 86400}&limit=12&offset=24") == ([f"m{i}" for i in range(5, -1, -1)], 30)
    assert page(f"start={day + 60}&end={day + 180}") == (["m2", "m1"], 2), "the end is not included"
    assert page(f"start={day - 100}&end={day}") == ([], 0)
    for bad in (f"start={day}", f"end={day}", f"start={day}&end={day}", "offset=-1"):
        assert client.get(f"/v1/admin/sentinel/alerts?{bad}", headers=ADMIN).status_code == 422, bad


def test_all_pictures_are_one_gallery_with_tags(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())

    def store(doc_type, alert_id, ago, **fields):
        cosmos.docs[alert_id] = {"id": alert_id, "type": doc_type, "alert_id": alert_id, "ts": now - ago, **fields}

    store("motion_alert", "motion-20261226-133500", 100)
    store("pm_alarm", f"pm-pm10-{now - 200}", 200, image=True, metric="pm10", active=True)
    store("motion_alert", "motion-20261226-132200", 300)
    store("sensor_alert", f"sensor-disconnected-{now - 400}", 400, image=True)
    store("pm_alarm", f"pm-pm25-{now - 500}", 500, image=False, metric="pm25", active=True)  # the camera was off
    store("pm_alarm", "pm-pm25-5", now - 5, image=True, metric="pm25", active=True)  # ongoing, but begun long ago

    def gallery(query=""):
        r = client.get(f"/v1/admin/sentinel/pictures?hours=1{query}", headers=ADMIN)
        assert r.status_code == 200, r.text
        assert r.json()["counts"] == {"movement": 2, "combined": 0, "air": 1, "sensor": 1}, "whatever is shown"
        return r.json()["pictures"]

    everything = gallery()
    assert [p["tag"] for p in everything] == ["movement", "air", "movement", "sensor"], "newest first"
    assert [p["code"] for p in everything] == ["MOVE0", "PM100", "MOVE0", "SENS0"], "the types, for the names"
    assert all(p["thumb_url"] and p["image_url"] for p in everything) and "_rid" not in everything[0]
    assert [p["alert_id"] for p in gallery("&tag=air")] == [f"pm-pm10-{now - 200}"]
    assert [p["ts"] for p in gallery("&tag=movement&limit=1&offset=1")] == [now - 300]
    assert client.get("/v1/admin/sentinel/pictures", params={"tag": "cat"}, headers=ADMIN).status_code == 422
    assert client.get("/v1/admin/sentinel/pictures").status_code == 401


def test_where_a_picture_is_in_the_gallery(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())
    both = now - 300  # PM2.5 and PM10 reached their limits with the same reading
    for doc_type, alert_id, ts, image in (
            ("motion_alert", "motion-20261226-133500", now - 100, None), ("pm_alarm", f"pm-pm10-{both}", both, True), ("pm_alarm", f"pm-pm25-{both}", both, True),
            ("motion_alert", "motion-20261226-132200", now - 400, None), ("pm_alarm", f"pm-pm25-{now - 500}", now - 500, False),
            ("motion_alert", "motion-20261201-120000", now - 25 * 86400, None)):
        cosmos.docs[alert_id] = {"id": f"sentinel-pi-{alert_id}", "type": doc_type, "alert_id": alert_id, "ts": ts, "image": image}

    def place(alert_id, query="hours=1"):
        r = client.get(f"/v1/admin/sentinel/pictures/{alert_id}/place?{query}", headers=ADMIN)
        assert r.status_code == 200, r.text
        return r.json()["newer"]

    listed = client.get("/v1/admin/sentinel/pictures?hours=1", headers=ADMIN).json()["pictures"]
    assert len(listed) == 4 and [place(p["alert_id"]) for p in listed] == [0, 1, 2, 3], "as in the list"
    assert place("motion-20261226-132200", "hours=1&tag=movement") == 1
    assert place("motion-20261226-132200", "hours=1&tag=air") is None, "it has another tag"
    assert place(f"pm-pm25-{now - 500}") is None, "an alarm without a photo"
    assert place("motion-20261201-120000") is None and place("motion-20261201-120000", "hours=720") == 4
    base = "/v1/admin/sentinel/pictures"
    assert client.get(f"{base}/motion-20200101-000000/place", headers=ADMIN).status_code == 404
    assert client.get(f"{base}/report-1/place", headers=ADMIN).status_code == 422
    assert client.get(f"{base}/motion-20261226-133500/place").status_code == 401


@pytest.fixture
def cloud(sentinel_app, monkeypatch):
    """The same with Azure as the media storage; `requests`: what it was asked."""
    client, cosmos, _ = sentinel_app
    s, answer, requests = client.app.state.settings, cosmos.handler, []
    monkeypatch.setattr(s, "media_storage", "azure")
    monkeypatch.setattr(s, "azure_storage_connection_string", f"AccountName=sentinelmedia;AccountKey={AZURE_KEY}")

    def handler(request):
        if request.url.host != "sentinelmedia.blob.core.windows.net":
            return answer(request)
        requests.append((request.method, request.url.path))
        return httpx.Response(202)

    client.app.state.http = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    return client, cosmos, requests


def test_the_pi_uploads_a_clip_straight_to_the_storage(cloud, monkeypatch):
    client, _, requests = cloud
    url = "/v1/sentinel/alerts/motion-20261227-050000/clip"
    assert client.post(url).status_code == client.delete(url).status_code == 401
    assert client.post(url, headers={"X-Device-Key": "secret"}).status_code == 401, "not the API key"
    for other in ("pm-pm25-1766811600", "report-1"):
        assert client.post(f"/v1/sentinel/alerts/{other}/clip", headers=DEVICE).status_code == 400, other

    r = client.post(url, params={"device": "attic"}, headers=DEVICE)
    assert r.status_code == 200, r.text
    [upload] = r.json()["uploads"]
    parts, query = urlsplit(upload["url"]), query_of(upload["url"])
    assert parts.netloc == "sentinelmedia.blob.core.windows.net"
    assert parts.path == "/sentinel-alerts/attic/alerts/motion-20261227-050000.mp4"
    assert query["sp"] == "cw" and upload["headers"]["Content-Type"] == "video/mp4"
    left = datetime.fromisoformat(query["se"]).timestamp() - time.time()
    assert 29 * 60 < left <= 30 * 60, "only for a while"
    assert requests == [], "the clip does not pass through here"

    assert client.delete(url, params={"device": "attic"}, headers=DEVICE).status_code == 200
    assert requests == [("DELETE", "/sentinel-alerts/attic/alerts/motion-20261227-050000.mp4")]
    monkeypatch.setattr(client.app.state.settings, "azure_storage_connection_string", "")
    client.app.state.media = None
    r = client.post(url, headers=DEVICE)
    assert r.status_code == 503 and "AZURE_STORAGE_CONNECTION_STRING" in r.json()["detail"]


def test_a_folder_takes_no_clips(sentinel_app):
    client, _, _ = sentinel_app
    r = client.post("/v1/sentinel/alerts/motion-20261227-050000/clip", headers=DEVICE)
    assert r.status_code == 501 and "MEDIA_STORAGE" in r.json()["detail"]


def test_a_movement_in_the_gallery_links_to_its_clip(cloud, monkeypatch):
    client, cosmos, requests = cloud
    now = int(time.time())
    for ago, fields in ((100, {"clip": True, "clip_uploaded": True}), (200, {"clip": True}), (300, {})):
        alert_id = f"motion-20261227-0{ago}00"
        cosmos.docs[alert_id] = {"id": alert_id, "type": "motion_alert", "alert_id": alert_id, "ts": now - ago, **fields}

    def gallery():
        r = client.get("/v1/admin/sentinel/pictures?hours=1", headers=ADMIN)
        assert r.status_code == 200, r.text
        return r.json()["pictures"]

    first, still_there, without = gallery()
    play, save = first["clip_url"], first["clip_download_url"]
    assert urlsplit(play).path == "/sentinel-alerts/sentinel-pi/alerts/motion-20261227-010000.mp4"
    assert query_of(play)["sp"] == query_of(save)["sp"] == "r", "a link to read, not to write"
    assert query_of(save)["rscd"] == 'attachment; filename="sentinel-pi_motion-20261227-010000.mp4"'
    left = datetime.fromisoformat(query_of(play)["se"]).timestamp() - time.time()
    assert 3600 - 5 <= left <= 7200, "valid for one to two hours"
    assert "clip_url" not in still_there and "clip_url" not in without
    assert requests == []

    monkeypatch.setattr(client.app.state.settings, "azure_storage_connection_string", "")
    client.app.state.media = None
    assert "clip_url" not in gallery()[0], "the list is there all the same"


def test_alarm_list_includes_ongoing_alarms(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())
    cosmos.docs["a1"] = {"id": "a1", "type": "pm_alarm", "ts": now - 3600, "metric": "pm25", "active": False,
                         "peak": 61.0}
    cosmos.docs["a2"] = {"id": "a2", "type": "pm_alarm", "ts": now - 90 * 86400, "metric": "pm10", "active": True}
    cosmos.docs["a3"] = {"id": "a3", "type": "pm_alarm", "ts": now - 90 * 86400, "metric": "pm10", "active": False}
    alarms = client.get("/v1/admin/sentinel/alarms?days=30", headers=ADMIN).json()["alarms"]
    assert [a["id"] for a in alarms] == ["a1", "a2"]
    assert "thumb_url" not in alarms[0], "no photo, no link"


def test_pm_alarm_photo_is_stored_and_linked(sentinel_app):
    client, cosmos, media_dir = sentinel_app
    now = int(time.time())
    alarm_id = f"pm-pm25-{now - 600}"
    cosmos.docs[f"sentinel-pi-{alarm_id}"] = {"id": f"sentinel-pi-{alarm_id}", "type": "pm_alarm", "alert_id": alarm_id,
                                             "ts": now - 600, "metric": "pm25", "active": True, "image": True}
    for variant in ("full", "thumb"):
        r = client.put(f"/v1/sentinel/alerts/{alarm_id}/image?variant={variant}", content=JPEG, headers=DEVICE)
        assert r.status_code == 200
    assert client.put("/v1/sentinel/alerts/pm-pm1-5/image", content=JPEG, headers=DEVICE).status_code == 400
    [alarm] = client.get("/v1/admin/sentinel/alarms?days=1", headers=ADMIN).json()["alarms"]
    assert alarm["thumb_url"].startswith(f"/v1/admin/sentinel/alerts/{alarm_id}/image?variant=thumb&device=")
    assert client.get(alarm["image_url"]).content == JPEG


def test_sensor_alert_photo_is_stored_and_linked(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())
    alert_id = f"sensor-disconnected-{now - 60}"
    cosmos.docs["s1"] = {"id": "s1", "type": "sensor_alert", "alert_id": alert_id, "ts": now - 60, "image": True,
                         "problem": "disconnected", "active": True}
    cosmos.docs["s2"] = {"id": "s2", "type": "sensor_alert", "alert_id": f"sensor-silent-{now - 90}", "ts": now - 90,
                         "problem": "silent", "active": False}
    r = client.put(f"/v1/sentinel/alerts/{alert_id}/image", content=JPEG, headers={**DEVICE, "X-Event-Time": str(now)})
    assert r.status_code == 200 and client.app.state.alarm_lights.view()["alarm"] is None, "no lights for this"
    assert client.get("/v1/admin/sentinel/sensor-alerts", headers=DEVICE).status_code == 401
    first, second = client.get("/v1/admin/sentinel/sensor-alerts", headers=ADMIN).json()["alerts"]
    assert client.get(first["image_url"]).content == JPEG and "image_url" not in second


def test_settings_reach_the_pi_once_and_quick_edits_are_merged(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())
    cosmos.docs["sentinel-pi-status"] = {
        "id": "sentinel-pi-status", "type": "pi_status", "ts": now - 30, "camera_mode": "auto",
        "alerts": {"armed": True, "motion_sensitivity": "medium", "pm25_alarm": None, "remote_rev": 0},
        "collection": {"publish_seconds": 60, "working_period_min": 0}, "channels": {"telegram": False},
        "agents": [{"agent": "camera", "state": "running", "motion": "watching"}]}

    view = client.get("/v1/admin/sentinel/settings", headers=ADMIN).json()
    assert view["online"] and view["settings"]["armed"] is True and view["pending"] is None
    assert view["settings"]["publish_seconds"] == 60 and view["camera"]["motion"] == "watching"

    view = client.put("/v1/admin/sentinel/settings", json={"armed": False}, headers=ADMIN).json()
    assert view["pending"] == {"armed": False}
    first = cosmos.docs["sentinel-pi-cmd-settings"]
    assert first["deviceId"] == "sentinel-pi" and first["values"] == {"armed": False}

    # Before the Pi applied it: both changes travel together.
    client.put("/v1/admin/sentinel/settings", json={"pm25_alarm": 35.04}, headers=ADMIN)
    second = cosmos.docs["sentinel-pi-cmd-settings"]
    assert second["values"] == {"armed": False, "pm25_alarm": 35.0} and second["rev"] > first["rev"]

    # The Pi applied it (and reports the revision): the next change is sent alone.
    cosmos.docs["sentinel-pi-status"]["alerts"].update(armed=False, pm25_alarm=35.0, remote_rev=second["rev"])
    view = client.put("/v1/admin/sentinel/settings", json={"pm25_alarm": None, "camera_mode": "night"},
                      headers=ADMIN).json()
    assert cosmos.docs["sentinel-pi-cmd-settings"]["values"] == {"pm25_alarm": None, "camera_mode": "night"}
    assert view["settings"]["pm25_alarm"] == 35.0 and view["pending"]["pm25_alarm"] is None

    for bad in ({"armed": None}, {"motion_sensitivity": "max"}, {"motion_min_percent": 60}, {"pm25_alarm": 0}, {"lights_seconds": 4},
                {"publish_seconds": 5}, {"unknown": 1}, {}):
        assert client.put("/v1/admin/sentinel/settings", json=bad, headers=ADMIN).status_code == 422, bad

    client.put("/v1/admin/sentinel/settings", json={"motion_min_percent": 4.04}, headers=ADMIN)
    assert cosmos.docs["sentinel-pi-cmd-settings"]["values"]["motion_min_percent"] == 4.0
    client.put("/v1/admin/sentinel/settings", json={"motion_min_percent": None}, headers=ADMIN)
    assert cosmos.docs["sentinel-pi-cmd-settings"]["values"]["motion_min_percent"] is None

    cosmos.read_only = True
    r = client.put("/v1/admin/sentinel/settings", json={"armed": True}, headers=ADMIN)
    assert r.status_code == 502 and "read-write key" in r.json()["detail"]


def test_a_pi_with_a_wrong_clock_is_online_all_the_same(sentinel_app):
    client, cosmos, _ = sentinel_app
    now = int(time.time())
    status = {"id": "sentinel-pi-status", "type": "pi_status", "ts": now - 90000, "_ts": now - 20, "alerts": {}}
    cosmos.docs["sentinel-pi-status"] = status
    view = client.get("/v1/admin/sentinel/settings", headers=ADMIN).json()
    assert view["online"] and view["status_ts"] == now - 20
    status["_ts"] = now - 600
    assert not client.get("/v1/admin/sentinel/settings", headers=ADMIN).json()["online"]


def test_the_options_of_a_device_are_no_camera_setting(sentinel_app):
    client, cosmos, _ = sentinel_app
    cosmos.docs["sentinel-pi-cmd-settings"] = {"rev": 5, "values": {"features": ["camera"]}, "ts": 1}
    view = client.get("/v1/admin/sentinel/settings", headers=ADMIN).json()
    assert view["pending"] is None and view["pending_since"] is None
    client.put("/v1/admin/sentinel/settings", json={"armed": False}, headers=ADMIN)
    assert cosmos.docs["sentinel-pi-cmd-settings"]["values"] == {"features": ["camera"], "armed": False}, "both arrive"
    assert client.get("/v1/admin/sentinel/settings", headers=ADMIN).json()["pending"] == {"armed": False}


def test_lights_settings_stay_on_the_gateway(sentinel_app):
    client, cosmos, _ = sentinel_app
    cosmos.docs["sentinel-pi-cmd-settings"] = {"rev": 5, "values": {"lights_minutes": 9, "armed": True}}  # an old one
    view = client.get("/v1/admin/sentinel/settings", headers=ADMIN).json()
    assert view["settings"]["lights_on_motion"] is True and view["settings"]["lights_seconds"] == 180
    assert view["pending"] == {"armed": True}

    view = client.put("/v1/admin/sentinel/settings", json={"lights_seconds": 60}, headers=ADMIN).json()
    assert view["settings"]["lights_seconds"] == 60
    assert cosmos.docs["sentinel-pi-lights"]["ttl"] == -1
    assert cosmos.docs["sentinel-pi-cmd-settings"]["rev"] == 5, "nothing is sent to the Pi"
    client.put("/v1/admin/sentinel/settings", json={"lights_only_at_night": True, "armed": False}, headers=ADMIN)
    assert cosmos.docs["sentinel-pi-cmd-settings"]["values"] == {"armed": False}

    def report(alert_id, mode):
        client.put(f"/v1/sentinel/alerts/{alert_id}/image", content=JPEG, headers={
            **DEVICE, "X-Event-Time": str(time.time()), "X-Camera-Mode": mode})
        return client.app.state.alarm_lights.view()["alarm"]

    assert report("motion-20261213-231503", "day") is None
    assert 55 < report("motion-20261213-231600", "night")["seconds_left"] <= 60


def test_live_view(sentinel_app):
    client, cosmos, _ = sentinel_app
    assert client.get("/v1/admin/sentinel/live/frame", headers=ADMIN).status_code == 204

    r = client.post("/v1/admin/sentinel/live", json={"seconds": 90}, headers=ADMIN).json()
    assert r["live_until"] == pytest.approx(time.time() + 90, abs=5)
    assert cosmos.docs["sentinel-pi-cmd-live"]["live_until"] == r["live_until"]
    assert client.post("/v1/admin/sentinel/live", json={"seconds": 9999}, headers=ADMIN).status_code == 422

    assert client.put("/v1/sentinel/live", content=JPEG).status_code == 401
    client.put("/v1/sentinel/live", content=JPEG, headers={**DEVICE, "X-Frame-Time": "1765620930.5"})
    frame = client.get("/v1/admin/sentinel/live/frame?after=0", headers=ADMIN)
    assert frame.status_code == 200 and frame.content == JPEG
    assert frame.headers["x-frame-seq"] == "1" and frame.headers["x-frame-time"] == "1765620930.500"
    assert client.get("/v1/admin/sentinel/live/frame?after=1", headers=ADMIN).status_code == 204
    assert client.get("/v1/admin/sentinel/live/frame?after=7", headers=ADMIN).status_code == 200, \
        "the gateway restarted and counts from 1 again"

    assert "x-motion" not in frame.headers, "an older sentinel does not say it"
    for moved, needed, shown in (("14.7", "5.0", ("14.7", "5.0")), ("0.0", "1.2", ("0.0", "1.2")), ("nan", "5", (None, None)), ("3", "", (None, None))):
        client.put("/v1/sentinel/live", content=JPEG, headers={**DEVICE, "X-Motion": moved, "X-Motion-Needed": needed})
        got = client.get("/v1/admin/sentinel/live/frame", headers=ADMIN).headers
        assert (got.get("x-motion"), got.get("x-motion-needed")) == shown

    assert client.post("/v1/admin/sentinel/live", json={"seconds": 0}, headers=ADMIN).json()["live_until"] == 0
    assert cosmos.docs["sentinel-pi-cmd-live"]["live_until"] == 0


# ---------------------------------------------------------------- µg/m³ filter


def test_value_filter_counts_time_not_just_readings():
    rows = [{"ts": t * 60, "pm25": v, "pm10": v * 2} for t, v in enumerate([5, 40, 45, 8, 50])]
    rows.append({"ts": 5 * 60 + 7200, "pm25": 60, "pm10": 90})  # after a 2-hour gap (Pi offline)
    f = air.value_filter(rows, "pm25", 35, None)
    assert f["count"] == 4 and [r["pm25"] for r in f["rows"]] == [60, 50, 45, 40], "newest first"
    # 40, 45: 1 min each; 50: capped at 2 x the usual gap; 60: the usual gap
    assert f["minutes"] == 5
    assert air.value_filter(rows, "pm10", 10, 20)["count"] == 2
    assert air.value_filter(rows, "pm25", 35, None, limit=2)["truncated"] is True


def test_air_endpoint_time_range_and_value_filter(sentinel_app, monkeypatch):
    client, _, _ = sentinel_app
    calls = []

    async def fake_between(http, settings, since, until=None):
        calls.append((since, until))
        return [{"ts": since + i * 60, "pm25": float(i), "pm10": 2.0 * i} for i in range(1, 60)]

    monkeypatch.setattr(air, "air_between", fake_between)
    end = int(time.time()) - 86400
    body = client.get(f"/v1/air?start={end - 7200}&end={end}&min=50", headers=ADMIN).json()
    assert calls == [(end - 7200, end)] and body["hours"] == 2
    assert body["filter"]["count"] == 10 and body["filter"]["rows"][0]["pm25"] == 59.0
    body = client.get(f"/v1/air?start={end - 7200}&end={end}&metric=pm10&min=10&max=20", headers=ADMIN).json()
    assert len(calls) == 1, "a new µg/m³ filter on the same range reuses the readings"
    assert body["filter"]["count"] == 6 and body["filter"]["metric"] == "pm10"
    assert "filter" not in client.get("/v1/air?hours=3", headers=ADMIN).json()

    assert client.get(f"/v1/air?start={end}&end={end - 10}", headers=ADMIN).status_code == 400
    assert client.get(f"/v1/air?start={end - 40 * 86400}&end={end}", headers=ADMIN).status_code == 400
    assert client.get("/v1/air?hours=3&min=20&max=10", headers=ADMIN).status_code == 400

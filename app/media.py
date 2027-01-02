"""Where the gateway keeps the Raspberry Pi's alert photos and clips.

MEDIA_STORAGE picks the backend. Several, comma-separated, keep a copy in each; the first one
serves the dashboard:

  azure   Azure Blob Storage  AZURE_STORAGE_CONNECTION_STRING (or AZURE_STORAGE_ACCOUNT and
                              AZURE_STORAGE_KEY), AZURE_STORAGE_CONTAINER (created on first use)
  s3      AWS S3              S3_BUCKET, S3_REGION, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY
                              (S3_ENDPOINT for another S3-compatible service)
  r2      Cloudflare R2       R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY
  local   a folder            MEDIA_LOCAL_DIR (development only: Render's disk is wiped on deploy)

The clouds are called through their REST APIs and the requests are signed here (Shared Key for
Azure, Signature Version 4 for S3 and R2), so the gateway needs no cloud SDK.

Photos pass through the gateway. Clips are up to a hundred times as large, and whatever a service on
Render sends out counts towards its plan (5 GB a month on the free one), so they never do: the Pi and
the browser get a signed link to that one file in the storage, for a limited time (`upload_links`,
`link`). The folder has no links, so it takes no clips.
"""

from __future__ import annotations

import asyncio
import base64
import hashlib
import hmac
import logging
import re
from datetime import datetime, timedelta, timezone
from email.utils import formatdate
from pathlib import Path
from typing import NamedTuple, Protocol
from urllib.parse import parse_qsl, quote, urlsplit

import httpx

log = logging.getLogger("gateway.media")

AZURE_VERSION = "2023-11-03"
BACKENDS = ("azure", "s3", "r2", "local")


class MediaError(Exception):
    """A backend is not set up, refused the request or could not be reached."""


class Upload(NamedTuple):
    """Where to PUT a file, with these headers."""

    url: str
    headers: dict[str, str]


class MediaStore(Protocol):
    name: str

    async def put(self, key: str, data: bytes, content_type: str) -> None: ...

    async def get(self, key: str) -> bytes | None: ...

    async def delete(self, key: str) -> None:
        """Also fine when there is no such file."""

    def upload_links(self, key: str, content_type: str, start: datetime, seconds: int) -> list[Upload]:
        """Lets someone without a key store this file, once per link (one for each copy)."""

    def link(self, key: str, start: datetime, seconds: int, download_as: str | None = None) -> str | None:
        """Lets a browser read this file: play it, or with `download_as` save it under that name.
        The same arguments give the same link."""


PHOTO_FILES = {"full": ".jpg", "thumb": ".thumb.jpg",
               "result": ".result.json",  # what the user's detection program found in it: app/tools/alert_details.py
               "tags": ".tags.json"}  # what the user says about it: app/tools/photo_tags.py


def photo_key(folder: str, alert_id: str, variant: str) -> str:
    """Where the photo of an alert is, or what is stored next to it. The folder is the camera's."""
    return f"{folder}/alerts/{alert_id}{PHOTO_FILES[variant]}"


def check_key(key: str) -> str:
    """Keys are built by the gateway; still, never let one leave its folder."""
    if not key or key.startswith("/") or "\\" in key or any(p in ("", ".", "..") for p in key.split("/")):
        raise ValueError(f"bad media key {key!r}")
    return key


def _saved_as(name: str | None) -> str | None:
    """The Content-Disposition that makes a browser save a file instead of showing it."""
    return None if name is None else 'attachment; filename="{}"'.format(re.sub(r"[^\w.-]", "_", name, flags=re.ASCII))


def _query(params: dict[str, str]) -> str:
    """Percent-encoded and sorted, as Signature Version 4 wants it."""
    return "&".join(f"{quote(k, safe='-_.~')}={quote(v, safe='-_.~')}" for k, v in sorted(params.items()))


def _error_code(resp: httpx.Response) -> str:
    code = resp.headers.get("x-ms-error-code")
    if not code:
        m = re.search(r"<Code>([^<]{1,100})</Code>", resp.text or "")
        code = m.group(1) if m else ""
    return f"{resp.status_code} {code}".strip()


# ------------------------------------------------------------------ Azure Blob Storage


def azure_string_to_sign(method: str, account: str, path: str, query: dict[str, str],
                         headers: dict[str, str]) -> str:
    """Shared Key string-to-sign for the Blob service (learn.microsoft.com/rest/api/storageservices/
    authorize-with-shared-key). `path` is the URL path as sent, `query` the decoded parameters."""
    h = {k.lower(): str(v) for k, v in headers.items()}
    length = h.get("content-length", "")
    standard = [method.upper(), h.get("content-encoding", ""), h.get("content-language", ""),
                "" if length == "0" else length, h.get("content-md5", ""), h.get("content-type", ""),
                h.get("date", ""), h.get("if-modified-since", ""), h.get("if-match", ""),
                h.get("if-none-match", ""), h.get("if-unmodified-since", ""), h.get("range", "")]
    canonical_headers = "".join(f"{k}:{' '.join(v.split())}\n" for k, v in sorted(h.items())
                                if k.startswith("x-ms-"))
    resource = f"/{account}{path}" + "".join(f"\n{k.lower()}:{query[k]}" for k in sorted(query, key=str.lower))
    return "\n".join(standard) + "\n" + canonical_headers + resource


def _azure_signature(key: str, string_to_sign: str) -> str:
    return base64.b64encode(hmac.new(base64.b64decode(key), string_to_sign.encode(), hashlib.sha256).digest()).decode()


def azure_authorization(account: str, key: str, string_to_sign: str) -> str:
    return f"SharedKey {account}:{_azure_signature(key, string_to_sign)}"


def azure_sas(account: str, key: str, blob: str, permissions: str, expires: datetime, https_only: bool = True,
              content_disposition: str = "") -> dict[str, str]:
    """The query of a link to one blob ("container/name"), signed with the account key: a service SAS
    (learn.microsoft.com/rest/api/storageservices/create-service-sas). Permissions: r(ead), c(reate), w(rite)."""
    until, protocol = expires.astimezone(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"), "https" if https_only else ""
    string_to_sign = "\n".join([
        permissions, "", until, f"/blob/{account}/{blob}",  # "": valid from now, whatever the clocks say
        "", "", protocol, AZURE_VERSION, "b",  # no stored policy, any IP address; b: one blob
        "", "",  # no snapshot, no encryption scope
        "", content_disposition, "", "", ""])  # replaced headers: cache control, disposition, encoding, language, type
    query = {"sp": permissions, "se": until, "spr": protocol, "sv": AZURE_VERSION, "sr": "b",
             "rscd": content_disposition, "sig": _azure_signature(key, string_to_sign)}
    return {k: v for k, v in query.items() if v}


def parse_connection_string(text: str) -> dict[str, str]:
    return dict(part.split("=", 1) for part in text.strip().split(";") if "=" in part)


class AzureBlobStore:
    name = "azure"

    def __init__(self, account: str, key: str, container: str, http: httpx.AsyncClient,
                 endpoint: str | None = None, clock=lambda: formatdate(usegmt=True)):
        self.account, self.key, self.container, self.http = account, key, container, http
        self.endpoint = (endpoint or f"https://{account}.blob.core.windows.net").rstrip("/")
        self.clock = clock
        self._container_checked = False

    @classmethod
    def from_settings(cls, s, http: httpx.AsyncClient) -> "AzureBlobStore":
        account, key, endpoint = s.azure_storage_account, s.azure_storage_key, None
        if s.azure_storage_connection_string:
            parts = parse_connection_string(s.azure_storage_connection_string)
            account = parts.get("AccountName", account)
            key = parts.get("AccountKey", key)
            if parts.get("BlobEndpoint"):
                endpoint = parts["BlobEndpoint"]
            elif parts.get("EndpointSuffix"):
                protocol = parts.get("DefaultEndpointsProtocol", "https")
                endpoint = f"{protocol}://{account}.blob.{parts['EndpointSuffix']}"
        if not (account and key):
            raise MediaError("Azure Blob Storage is not set up: set AZURE_STORAGE_CONNECTION_STRING "
                             "(or AZURE_STORAGE_ACCOUNT and AZURE_STORAGE_KEY)")
        try:
            base64.b64decode(key, validate=True)
        except ValueError as exc:
            raise MediaError("AZURE_STORAGE_KEY is not a valid access key") from exc
        return cls(account, key, s.azure_storage_container, http, endpoint)

    async def _send(self, method: str, path: str, query: dict[str, str] | None = None,
                    headers: dict[str, str] | None = None, content: bytes | None = None) -> httpx.Response:
        query = query or {}
        h = {"x-ms-date": self.clock(), "x-ms-version": AZURE_VERSION, **(headers or {})}
        if content is not None:
            h["Content-Length"] = str(len(content))
        url_path = urlsplit(self.endpoint).path + path
        h["Authorization"] = azure_authorization(
            self.account, self.key, azure_string_to_sign(method, self.account, url_path, query, h))
        try:
            return await self.http.request(method, f"{self.endpoint}{path}", params=query or None,
                                           headers=h, content=content, timeout=30.0)
        except httpx.HTTPError as exc:
            raise MediaError(f"Azure Blob Storage unreachable: {type(exc).__name__}") from exc

    def _blob_path(self, key: str) -> str:
        return f"/{self.container}/{quote(check_key(key))}"

    async def _create_container(self) -> None:
        resp = await self._send("PUT", f"/{self.container}", {"restype": "container"}, content=b"")
        if resp.status_code not in (201, 409):  # 409: it already exists
            raise MediaError(f"Azure container {self.container!r} not created: {_error_code(resp)}")
        log.info("Azure container %s ready", self.container)

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        headers = {"x-ms-blob-type": "BlockBlob", "Content-Type": content_type}
        resp = await self._send("PUT", self._blob_path(key), headers=headers, content=data)
        if resp.status_code == 404 and "ContainerNotFound" in _error_code(resp):
            await self._create_container()
            resp = await self._send("PUT", self._blob_path(key), headers=headers, content=data)
        if resp.status_code != 201:
            raise MediaError(f"Azure Blob Storage answered {_error_code(resp)}")

    async def get(self, key: str) -> bytes | None:
        resp = await self._send("GET", self._blob_path(key))
        if resp.status_code == 404:
            return None
        if resp.status_code != 200:
            raise MediaError(f"Azure Blob Storage answered {_error_code(resp)}")
        return resp.content

    async def delete(self, key: str) -> None:
        resp = await self._send("DELETE", self._blob_path(key))
        if resp.status_code not in (202, 404):
            raise MediaError(f"Azure Blob Storage answered {_error_code(resp)}")

    def _link(self, key: str, permissions: str, expires: datetime, content_disposition: str = "") -> str:
        query = azure_sas(self.account, self.key, f"{self.container}/{check_key(key)}", permissions, expires,
                          self.endpoint.startswith("https:"), content_disposition)
        return f"{self.endpoint}{self._blob_path(key)}?{_query(query)}"

    def upload_links(self, key: str, content_type: str, start: datetime, seconds: int) -> list[Upload]:
        return [Upload(self._link(key, "cw", start + timedelta(seconds=seconds)),
                       {"x-ms-blob-type": "BlockBlob", "Content-Type": content_type})]

    def link(self, key: str, start: datetime, seconds: int, download_as: str | None = None) -> str:
        return self._link(key, "r", start + timedelta(seconds=seconds), _saved_as(download_as) or "")


# ------------------------------------------------------------- AWS S3 and Cloudflare R2


def _sigv4_canonical(method: str, parts, query: str, headers: dict[str, str], payload_hash: str) -> str:
    """`headers`: those that are signed, with lower-case names."""
    names = sorted(headers)
    return "\n".join([method.upper(), parts.path or "/", query, "".join(f"{n}:{headers[n]}\n" for n in names),
                      ";".join(names), payload_hash])


def _sigv4_sign(canonical: str, secret_key: str, amz_date: str, scope: str) -> str:
    to_sign = "\n".join(["AWS4-HMAC-SHA256", amz_date, scope, hashlib.sha256(canonical.encode()).hexdigest()])
    key = ("AWS4" + secret_key).encode()
    for part in scope.split("/"):
        key = hmac.new(key, part.encode(), hashlib.sha256).digest()
    return hmac.new(key, to_sign.encode(), hashlib.sha256).hexdigest()


def _amz_date(moment: datetime) -> str:
    return moment.astimezone(timezone.utc).strftime("%Y%m%dT%H%M%SZ")


def sigv4_headers(method: str, url: str, region: str, access_key: str, secret_key: str, payload: bytes,
                  headers: dict[str, str], now: datetime, service: str = "s3") -> dict[str, str]:
    """AWS Signature Version 4 in the Authorization header (docs.aws.amazon.com/IAM/latest/
    UserGuide/reference_sigv-create-signed-request.html). The URL path must be percent-encoded
    already; S3 signs it as sent, without encoding it twice."""
    parts, amz_date = urlsplit(url), _amz_date(now)
    payload_hash = hashlib.sha256(payload).hexdigest()
    signed = {k.lower(): " ".join(str(v).split()) for k, v in headers.items()}
    signed.update({"host": parts.netloc, "x-amz-date": amz_date, "x-amz-content-sha256": payload_hash})
    scope = f"{amz_date[:8]}/{region}/{service}/aws4_request"
    canonical = _sigv4_canonical(method, parts, _query(dict(parse_qsl(parts.query, keep_blank_values=True))), signed,
                                 payload_hash)
    signature = _sigv4_sign(canonical, secret_key, amz_date, scope)
    return {**headers, "x-amz-date": amz_date, "x-amz-content-sha256": payload_hash,
            "Authorization": f"AWS4-HMAC-SHA256 Credential={access_key}/{scope}, "
                             f"SignedHeaders={';'.join(sorted(signed))}, Signature={signature}"}


def sigv4_link(method: str, url: str, region: str, access_key: str, secret_key: str, start: datetime, seconds: int,
               query: dict[str, str] | None = None, service: str = "s3") -> str:
    """The URL with Signature Version 4 in its query, valid for `seconds` from `start` (docs.aws.amazon.com/
    AmazonS3/latest/API/sigv4-query-string-auth.html). `url`: percent-encoded already, without a query."""
    parts, amz_date = urlsplit(url), _amz_date(start)
    scope = f"{amz_date[:8]}/{region}/{service}/aws4_request"
    signed = _query({**(query or {}), "X-Amz-Algorithm": "AWS4-HMAC-SHA256",
                     "X-Amz-Credential": f"{access_key}/{scope}", "X-Amz-Date": amz_date,
                     "X-Amz-Expires": str(seconds), "X-Amz-SignedHeaders": "host"})
    canonical = _sigv4_canonical(method, parts, signed, {"host": parts.netloc}, "UNSIGNED-PAYLOAD")
    return f"{url}?{signed}&X-Amz-Signature={_sigv4_sign(canonical, secret_key, amz_date, scope)}"


class S3Store:
    def __init__(self, name: str, bucket: str, region: str, access_key: str, secret_key: str,
                 http: httpx.AsyncClient, endpoint: str = "", clock=lambda: datetime.now(timezone.utc)):
        self.name, self.bucket, self.region = name, bucket, region
        self.access_key, self.secret_key, self.http, self.clock = access_key, secret_key, http, clock
        if endpoint:  # R2, MinIO, Backblaze...: path-style URLs
            self.base = f"{endpoint.rstrip('/')}/{bucket}"
        elif "." in bucket:  # dots break the TLS certificate of virtual-hosted URLs
            self.base = f"https://s3.{region}.amazonaws.com/{bucket}"
        else:
            self.base = f"https://{bucket}.s3.{region}.amazonaws.com"

    @classmethod
    def aws(cls, s, http: httpx.AsyncClient) -> "S3Store":
        if not (s.s3_bucket and s.s3_access_key_id and s.s3_secret_access_key):
            raise MediaError("AWS S3 is not set up: set S3_BUCKET, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY")
        return cls("s3", s.s3_bucket, s.s3_region, s.s3_access_key_id, s.s3_secret_access_key, http,
                   s.s3_endpoint)

    @classmethod
    def r2(cls, s, http: httpx.AsyncClient) -> "S3Store":
        if not (s.r2_account_id and s.r2_bucket and s.r2_access_key_id and s.r2_secret_access_key):
            raise MediaError("Cloudflare R2 is not set up: set R2_ACCOUNT_ID, R2_BUCKET, R2_ACCESS_KEY_ID "
                             "and R2_SECRET_ACCESS_KEY")
        return cls("r2", s.r2_bucket, "auto", s.r2_access_key_id, s.r2_secret_access_key, http,
                   f"https://{s.r2_account_id}.r2.cloudflarestorage.com")

    def _url(self, key: str) -> str:
        return f"{self.base}/{quote(check_key(key), safe='/~')}"

    async def _send(self, method: str, key: str, content: bytes = b"",
                    headers: dict[str, str] | None = None) -> httpx.Response:
        url = self._url(key)
        signed = sigv4_headers(method, url, self.region, self.access_key, self.secret_key, content,
                               headers or {}, self.clock())
        try:
            return await self.http.request(method, url, headers=signed, content=content or None, timeout=30.0)
        except httpx.HTTPError as exc:
            raise MediaError(f"{self.label} unreachable: {type(exc).__name__}") from exc

    @property
    def label(self) -> str:
        return "Cloudflare R2" if self.name == "r2" else "S3"

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        resp = await self._send("PUT", key, data, {"Content-Type": content_type})
        if resp.status_code != 200:
            raise MediaError(f"{self.label} answered {_error_code(resp)}")

    async def get(self, key: str) -> bytes | None:
        resp = await self._send("GET", key)
        if resp.status_code == 404:
            return None
        if resp.status_code != 200:
            raise MediaError(f"{self.label} answered {_error_code(resp)}")
        return resp.content

    async def delete(self, key: str) -> None:
        resp = await self._send("DELETE", key)
        if resp.status_code not in (200, 204, 404):
            raise MediaError(f"{self.label} answered {_error_code(resp)}")

    def upload_links(self, key: str, content_type: str, start: datetime, seconds: int) -> list[Upload]:
        url = sigv4_link("PUT", self._url(key), self.region, self.access_key, self.secret_key, start, seconds)
        return [Upload(url, {"Content-Type": content_type})]

    def link(self, key: str, start: datetime, seconds: int, download_as: str | None = None) -> str:
        saved = _saved_as(download_as)
        return sigv4_link("GET", self._url(key), self.region, self.access_key, self.secret_key, start, seconds,
                          {"response-content-disposition": saved} if saved else None)


# ------------------------------------------------------------------------ local, mirror


class LocalStore:
    name = "local"

    def __init__(self, root: str | Path):
        self.root = Path(root)

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        path = self.root / check_key(key)
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp = path.with_name(path.name + ".tmp")
        tmp.write_bytes(data)
        tmp.replace(path)

    async def get(self, key: str) -> bytes | None:
        try:
            return (self.root / check_key(key)).read_bytes()
        except FileNotFoundError:
            return None

    async def delete(self, key: str) -> None:
        (self.root / check_key(key)).unlink(missing_ok=True)

    def upload_links(self, key: str, content_type: str, start: datetime, seconds: int) -> list[Upload]:
        return []

    def link(self, key: str, start: datetime, seconds: int, download_as: str | None = None) -> None:
        return None


class MirrorStore:
    """Writes to every backend (the upload fails, and the Pi retries it, if one fails) and reads
    from the first one that has the file. Links read from the first one that has links."""

    def __init__(self, stores: list):
        self.stores = stores
        self.name = "+".join(s.name for s in stores)

    async def _all(self, *calls) -> None:
        results = await asyncio.gather(*calls, return_exceptions=True)
        errors = [f"{s.name}: {r}" for s, r in zip(self.stores, results) if isinstance(r, Exception)]
        if errors:
            raise MediaError("; ".join(errors))

    async def put(self, key: str, data: bytes, content_type: str) -> None:
        await self._all(*(s.put(key, data, content_type) for s in self.stores))

    async def delete(self, key: str) -> None:
        await self._all(*(s.delete(key) for s in self.stores))

    def upload_links(self, key: str, content_type: str, start: datetime, seconds: int) -> list[Upload]:
        return [u for s in self.stores for u in s.upload_links(key, content_type, start, seconds)]

    def link(self, key: str, start: datetime, seconds: int, download_as: str | None = None) -> str | None:
        return next((url for s in self.stores if (url := s.link(key, start, seconds, download_as))), None)

    async def get(self, key: str) -> bytes | None:
        error: MediaError | None = None
        for store in self.stores:
            try:
                data = await store.get(key)
            except MediaError as exc:
                error = error or exc
                continue
            if data is not None:
                return data
        if error:
            raise error
        return None


def build(settings, http: httpx.AsyncClient):
    """The store MEDIA_STORAGE describes. Raises MediaError if it is not set up."""
    names = [n.strip().lower() for n in settings.media_storage.split(",") if n.strip()]
    if not names:
        raise MediaError("MEDIA_STORAGE is empty: set it to azure, s3, r2 or local")
    stores = []
    for name in dict.fromkeys(names):
        if name == "azure":
            stores.append(AzureBlobStore.from_settings(settings, http))
        elif name == "s3":
            stores.append(S3Store.aws(settings, http))
        elif name == "r2":
            stores.append(S3Store.r2(settings, http))
        elif name == "local":
            stores.append(LocalStore(settings.media_local_dir))
        else:
            raise MediaError(f"unknown MEDIA_STORAGE backend {name!r}: use {', '.join(BACKENDS)}")
    return stores[0] if len(stores) == 1 else MirrorStore(stores)

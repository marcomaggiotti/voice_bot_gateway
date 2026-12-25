"""All configuration comes from environment variables (set in render.yaml / the Render dashboard)."""

from __future__ import annotations

from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # ---- access ---------------------------------------------------------
    # Shared secret the Raspberry Pi sends in the X-API-Key header.
    # Empty disables auth (local development only).
    gateway_api_key: str = ""
    # Key for the dashboard (admin endpoints). Empty = reuse GATEWAY_API_KEY.
    admin_api_key: str = ""
    # Origins allowed to call the API from a browser (the dashboard), comma-separated.
    cors_allow_origins: str = "*"

    # ---- OpenAI ---------------------------------------------------------
    openai_api_key: str = ""
    # Cheap, fast model that only picks which agent answers.
    router_model: str = "gpt-5.4-nano"
    # Model the specialist agents run on.
    agent_model: str = "gpt-5.4-mini"
    reasoning_effort: str = "low"
    stt_model: str = "gpt-transcribe"
    # "openai" speaks the answer with the Speech API; "none" returns text only
    # and lets the Pi speak it locally (piper, espeak, ...).
    tts_provider: str = "openai"
    tts_model: str = "gpt-4o-mini-tts"
    tts_voice: str = "alloy"
    tts_format: str = "wav"  # wav plays directly with `aplay` on the Pi
    tts_instructions: str = "Speak in a warm, natural and clear tone, at a relaxed pace."
    openai_timeout: float = 60.0

    # ---- qdrant-manager (knowledge base) --------------------------------
    qdrant_manager_url: str = "https://qdrant-manager-ovky.onrender.com"
    # Its QM_API_KEY, if it has one.
    qdrant_manager_api_key: str = ""
    qdrant_cooking_collection: str = "recipes"
    qdrant_general_collection: str = "documents"
    qdrant_search_limit: int = 5
    # A sleeping free Render instance takes ~30-60 s to wake up.
    qdrant_timeout: float = 45.0

    # ---- assistant behaviour --------------------------------------------
    bot_name: str = "Bot"
    bot_timezone: str = "UTC"
    # Used when the user asks "what's the weather?" without naming a place.
    bot_home_location: str = ""
    # Default stop for "when is the next tram?", e.g. "Zürich, Paradeplatz".
    bot_home_stop: str = ""
    # Where dashboard changes to the two values above are saved.
    runtime_settings_path: str = "/tmp/voice-gateway/settings.json"
    # ISO-639-1 hint for speech recognition, e.g. "it". Empty = auto-detect.
    stt_language: str = ""
    # ---- public transport --------------------------------------------
    transit_area: str = "Zürich"
    # Free key from https://opentransportdata.swiss (GTFS-RT service alerts).
    opentransportdata_api_key: str = ""
    transit_alerts_url: str = "https://api.opentransportdata.swiss/la/gtfs-sa"

    # ---- air quality (Raspberry Pi SDS011, stored in Azure Cosmos DB) ---
    # Account URI and key (Azure portal → Cosmos DB → Keys). The read-write key lets the
    # dashboard send requests to the Pi (settings, live view); with a read-only key everything
    # else works.
    cosmos_endpoint: str = ""
    cosmos_key: str = ""
    cosmos_database: str = "sentinel"
    cosmos_container: str = "readings"
    # SENTINEL_DEVICE_ID of the Pi (the container's partition key). Only the default: the dashboard
    # asks for the device chosen on its page (?device=).
    air_device_id: str = "sentinel-pi"
    # true: /air and /v1/air need no API key (the readings are not secret, but the page is
    # then open to anyone with the URL).
    air_public: bool = False

    # ---- Raspberry Pi sentinel: alert photos and live view ---------------
    # Key the Pi sends in X-Device-Key to upload alert photos and live frames
    # (GATEWAY_DEVICE_KEY on the Pi). Empty refuses the uploads.
    sentinel_device_key: str = ""
    # Where alert photos are kept: azure, s3, r2 or local. Several, comma-separated, keep a copy
    # in each; the first one serves the dashboard.
    media_storage: str = "azure"
    azure_storage_connection_string: str = ""
    azure_storage_account: str = ""
    azure_storage_key: str = ""
    azure_storage_container: str = "sentinel-alerts"
    s3_bucket: str = ""
    s3_region: str = "eu-central-1"
    s3_access_key_id: str = ""
    s3_secret_access_key: str = ""
    # Another S3-compatible service (MinIO, Backblaze...); empty = AWS.
    s3_endpoint: str = ""
    r2_account_id: str = ""
    r2_bucket: str = ""
    r2_access_key_id: str = ""
    r2_secret_access_key: str = ""
    # Development only: a Render instance's disk is wiped on every deploy.
    media_local_dir: str = "/tmp/voice-gateway/media"
    max_image_bytes: int = 8 * 1024 * 1024

    # Telegram message when the Pi stops reporting, and when it is back (app/tools/pi_watch.py).
    # The same bot and chat as on the Pi. Without them, outages are only listed in the dashboard.
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""  # one id, or several separated by commas
    pi_offline_minutes: float = Field(default=10, ge=3)

    # ---- music colours (the voice assistant's LED strip) ----------------
    # Ask the AI model (ROUTER_MODEL) for the style of songs whose station doesn't name one:
    # one small request per new song, remembered afterwards. false: those use the default colours.
    music_ai: bool = True
    music_ai_timeout: float = 20.0

    activity_capacity: int = 500
    memory_turns: int = 6
    memory_ttl_seconds: int = 900
    max_tool_rounds: int = 5
    max_audio_bytes: int = 10 * 1024 * 1024

    def for_device(self, name: str) -> Settings:
        """The same settings, for the data of another Pi than AIR_DEVICE_ID."""
        return self if name == self.air_device_id else self.model_copy(update={"air_device_id": name})


@lru_cache(maxsize=1)
def get_settings() -> Settings:
    return Settings()

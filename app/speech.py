"""Speech-to-text and text-to-speech through OpenAI."""

from __future__ import annotations

from openai import AsyncOpenAI

from app.config import Settings

MEDIA_TYPES = {
    "wav": "audio/wav",
    "mp3": "audio/mpeg",
    "opus": "audio/ogg",
    "aac": "audio/aac",
    "flac": "audio/flac",
    "pcm": "audio/L16;rate=24000;channels=1",
}


async def transcribe(
    client: AsyncOpenAI, settings: Settings, filename: str, audio: bytes, language: str = ""
) -> str:
    kwargs = {}
    if language or settings.stt_language:
        kwargs["language"] = language or settings.stt_language
    result = await client.audio.transcriptions.create(
        model=settings.stt_model, file=(filename or "audio.wav", audio), **kwargs
    )
    return (result.text or "").strip()


async def synthesize(client: AsyncOpenAI, settings: Settings, text: str) -> bytes:
    kwargs = {}
    if settings.tts_instructions and "gpt-" in settings.tts_model:
        kwargs["instructions"] = settings.tts_instructions
    resp = await client.audio.speech.create(
        model=settings.tts_model,
        voice=settings.tts_voice,
        input=text,
        response_format=settings.tts_format,
        **kwargs,
    )
    return resp.content


def media_type(fmt: str) -> str:
    return MEDIA_TYPES.get(fmt, "application/octet-stream")

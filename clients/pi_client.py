#!/usr/bin/env python3
"""Minimal Raspberry Pi client: press Enter, speak, hear the answer.

Needs only `requests` (pip install requests) and ALSA's arecord/aplay
(preinstalled on Raspberry Pi OS). Replace the Enter key with your wake-word
or button logic.

    export GATEWAY_URL=https://voice-bot-gateway.onrender.com
    export GATEWAY_API_KEY=...   # from the Render dashboard
    python3 pi_client.py
"""

import os
import socket
import subprocess
import tempfile
from urllib.parse import unquote

import requests

URL = os.environ.get("GATEWAY_URL", "http://localhost:8000").rstrip("/")
KEY = os.environ["GATEWAY_API_KEY"]
SESSION = os.environ.get("BOT_SESSION_ID", socket.gethostname())
SECONDS = int(os.environ.get("RECORD_SECONDS", "5"))
LANGUAGE = os.environ.get("BOT_LANGUAGE", "")  # e.g. "it"; empty = auto


def main() -> None:
    while True:
        input(f"Press Enter and speak for {SECONDS}s (Ctrl+C to quit)... ")
        with tempfile.TemporaryDirectory() as tmp:
            question = os.path.join(tmp, "q.wav")
            answer = os.path.join(tmp, "a.wav")
            subprocess.run(
                ["arecord", "-q", "-f", "S16_LE", "-r", "16000", "-c", "1", "-d", str(SECONDS), question],
                check=True,
            )
            with open(question, "rb") as fh:
                resp = requests.post(
                    f"{URL}/v1/voice",
                    headers={"X-API-Key": KEY},
                    files={"audio": ("q.wav", fh, "audio/wav")},
                    data={"session_id": SESSION, "language": LANGUAGE},
                    timeout=120,  # first call after idle can wait for a cold start
                )
            resp.raise_for_status()
            if resp.headers.get("content-type", "").startswith("application/json"):
                print("(no audio)", resp.json())
                continue
            print("you:", unquote(resp.headers.get("X-Transcript", "")))
            print(f"bot [{resp.headers.get('X-Agent')}]:", unquote(resp.headers.get("X-Answer", "")))
            with open(answer, "wb") as fh:
                fh.write(resp.content)
            subprocess.run(["aplay", "-q", answer], check=False)


if __name__ == "__main__":
    main()

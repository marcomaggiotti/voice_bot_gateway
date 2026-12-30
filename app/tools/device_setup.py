"""How a Raspberry Pi gets its program: every command, for the options chosen.

The dashboard shows these steps when the user asks for them, and a Pi without a screen prints them:

    curl https://<the gateway>/setup/attic/camera,air

That needs no key, because a new Pi has none. So the text is made from the address alone: it does not say
which devices there are, nor what they have.

A step is {"id", "title", "blocks"}; a block is one of {"text"}, {"command"}, {"list": [texts]} or
{"choices": [{"label", "blocks"}]}. In a text, `code`, **bold** and [a link](https://...) are marked so.

The commands must match the installers: deploy/install.sh in sentinel_sensor_gear and in drago_bot.
"""

from __future__ import annotations

import ipaddress
import re
import shlex
import textwrap

from app.tools.registry import FEATURES, in_order

OWNER = "marcomaggiotti"
REPOS = {"sentinel": "sentinel_sensor_gear", "assistant": "drago_bot"}
NAMES = {"sentinel": "sentinel", "assistant": "voice assistant"}
# As GitHub publishes it, for the question that ssh asks the first time.
GITHUB_KEY = "SHA256:+DiY3wvvV6TuJJhbpZisF/zLDA0zPMSvHdkr4UvCOqU"
HARDWARE = {
    "sentinel": "Install Raspberry Pi OS (Bookworm or later), unless the Pi came with a system of its own, and connect it to your network.",
    "assistant": "Install Raspberry Pi OS, unless the Pi came with a system of its own, and connect it to your network.",
}
CONNECT = {
    "camera": "With the Pi switched off, put the camera's flat cable into the camera port.",
    "air": "Plug the SDS011 into a USB port.",
    "microphones": "Connect a ReSpeaker 4-mic array (it needs the seeed-voicecard driver) or a USB microphone, and a speaker.",
}
# The service whose log says why a device does not report.
REPORTS = {"sentinel": "sentinel-alerts", "assistant": "drago-dashboard"}
# The same as in the README of sentinel_sensor_gear: what it measures, its wires, and the lines that make Linux read it.
THERMOMETERS = {
    "DS18B20": ("Temperature", "3.3 V to pin 1, ground to pin 9, data to pin 7 (GPIO 4), and a 4.7 kΩ resistor between data and 3.3 V",
                "dtoverlay=w1-gpio"),
    "DHT11 / DHT22": ("Temperature and humidity", "3.3 V to pin 1, ground to pin 9, data to pin 7 (GPIO 4)",
                      "dtoverlay=dht11,gpiopin=4"),
    "BME280": ("Temperature, humidity and air pressure", "3.3 V to pin 1, ground to pin 9, SDA to pin 3, SCL to pin 5",
               "dtparam=i2c_arm=on\\ndtoverlay=i2c-sensor,bme280"),
}
SHORT_NAME = re.compile(r"[A-Za-z0-9_-][A-Za-z0-9_.-]{0,63}")  # what both installers take
WIDTH = 78


def text(words: str) -> dict:
    return {"text": words}


def command(line: str) -> dict:
    return {"command": line}


def step(id: str, title: str, *blocks: dict) -> dict:
    return {"id": id, "title": title, "blocks": list(blocks)}


def of_software(features: list[str], software: str) -> list[str]:
    return in_order(f for f in features if f in FEATURES and FEATURES[f].software == software)


def programs(device: dict, gateway: str, cosmos: str | None) -> list[dict]:
    """For the dashboard: the steps for each program of a device, as Devices.listing() describes it."""
    software = device["software"]
    missing = [p["part"] for p in device["problems"] if p["kind"] == "setup"] if device["ts"] else software
    found = []
    for s in software:
        second = len(software) > 1 and (s == "assistant" or len(missing) == 1)
        features = of_software(device["features"], s)
        prepare, *others = steps(device["name"], features, s, gateway, cosmos, second)
        found.append({"software": s, "missing": s in missing, "address": address(gateway, device["name"], features, second),
                      "steps": [prepare, *_login(device, gateway), *others], "log": log_command(s)})
    return found


def login_command(device: dict) -> str | None:
    """From a computer at home. The router can give a Pi another IP address: then the one that it reported counts."""
    login = device.get("login")
    if not login:
        return None
    place, now = login["address"], (device.get("health") or {}).get("ip")
    if now and is_ip(place) and is_ip(now):
        place = now
    port = f"-p {login['port']} " if login["port"] != 22 else ""
    return f"ssh {port}{shlex.quote(login['user'] + '@' + place)}"


def is_ip(place: str) -> bool:
    try:
        return bool(ipaddress.ip_address(place))
    except ValueError:
        return False


def valid_address(place: str) -> bool:
    """An IP address or a name in the home network, such as attic.local; it becomes part of a command."""
    if is_ip(place):
        ip = ipaddress.ip_address(place)
        return "%" not in place and not (ip.is_loopback or ip.is_unspecified or ip.is_multicast)
    labels = place.split(".")
    return (len(place) <= 253 and not labels[-1].isdigit() and place.lower() != "localhost"
            and all(re.fullmatch(r"[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?", label) for label in labels))


def _login(device: dict, gateway: str) -> list[dict]:
    line = login_command(device)
    return [step("login", "Log in, and check that it reaches the gateway",
                 text("Once the Pi is on and in your network, run this on a computer at home, in a terminal (on Windows: PowerShell). "
                      "It asks for the password of the Pi."),
                 command(line),
                 text("If there is no answer, the Pi is off, has another address now, or SSH is not switched on (`sudo raspi-config`, "
                      "Interface Options)."),
                 text("All other commands are for the Pi. This one must answer with `ok`; a gateway that sleeps can take a minute:"),
                 command(f"curl -sS {shlex.quote(gateway + '/health')}"))] if line else []


def address(gateway: str, name: str, features: list[str], second: bool) -> str | None:
    """Where a Pi can read the same steps."""
    if not features or not SHORT_NAME.fullmatch(name):
        return None
    return f"{gateway}/setup/{name}/{','.join(features)}" + ("/second" if second else "")


def log_command(software: str) -> str:
    return f"journalctl -u {REPORTS[software]} -n 20 --no-pager"


def steps(name: str, features: list[str], software: str, gateway: str, cosmos: str | None, second: bool | None) -> list[dict]:
    """`second`: whether the other program is on this Pi already; None when that is not known."""
    install = _install_sentinel if software == "sentinel" else _install_assistant
    return [_prepare(features, software, second), *_download(name, REPOS[software]),
            *install(name, features, gateway, cosmos, second)]


def _prepare(features: list[str], software: str, second: bool | None) -> dict:
    connect = "".join(f" {CONNECT[f]}" for f in features if f in CONNECT)
    other = NAMES["assistant" if software == "sentinel" else "sentinel"]
    first = f"Use the same Pi as for the {other}." if second else HARDWARE[software]
    return step("prepare", "Prepare the hardware" if second else "Prepare the Raspberry Pi",
                text(f"{first}{connect} Then log in to the Pi and run the commands below, one after the other."))


def _download(name: str, repo: str) -> list[dict]:
    return [
        step("key", "Let it read the program",
             text("The repository is private, so the Pi needs a key of its own. The second command prints it."),
             command("sudo apt update && sudo apt install -y git"),
             command(f'ssh-keygen -t ed25519 -N "" -C {shlex.quote(name)} -f ~/.ssh/{repo} && cat ~/.ssh/{repo}.pub'),
             text(f"Add the line that starts with `ssh-ed25519` as a [deploy key on GitHub](https://github.com/{OWNER}/{repo}/settings/keys/new), "
                  "and leave “Allow write access” off.")),
        step("download", "Download it",
             command(f'git clone -c core.sshCommand="ssh -i $HOME/.ssh/{repo} -o IdentitiesOnly=yes" git@github.com:{OWNER}/{repo}.git ~/{repo}'),
             text(f"If it asks whether to continue connecting to github.com, answer **yes** if the fingerprint is `{GITHUB_KEY}`.")),
    ]


def _options(name: str, features: list[str], gateway: str) -> str:
    chosen = f" --with {','.join(features)}" if features else ""
    return f"--name {shlex.quote(name)}{chosen} --gateway {shlex.quote(gateway)}"


def _install_sentinel(name: str, features: list[str], gateway: str, cosmos: str | None, second: bool | None) -> list[dict]:
    more = f" --cosmos {shlex.quote(cosmos)}" if cosmos else ""
    asked = ["the primary key of Cosmos DB: Azure portal, your Cosmos DB account, Keys",
             "the gateway's key for the sentinels: `SENTINEL_DEVICE_KEY` in Render, on the gateway's Environment page"]
    if not cosmos:
        asked.insert(0, "the address of Cosmos DB: the URI on the same page as its key")
    found = [step("install", "Install it",
                  command(f"cd ~/{REPOS['sentinel']} && sudo ./deploy/install.sh {_options(name, features, gateway)}{more}"),
                  text("It asks for this, and does not show a key while you type:"), {"list": asked})]
    if "temperature" in features:
        found.append(step("temperature", "Connect the temperature sensor", text("Which one do you have?"),
                          {"choices": [_thermometer(label, *how) for label, how in THERMOMETERS.items()]}))
    if "network" in features:
        found.append(step("network", "Allow it to scan your network",
                          text("It scans nothing until you say whose network it is. The second command shows the results in the dashboard."),
                          command("sentinel-net authorize"), command("sentinel-net cloud on")))
    return found


def _thermometer(label: str, measures: str, wires: str, lines: str) -> dict:
    return {"label": label, "blocks": [
        text(f"{measures}. Switch the Pi off, then connect {wires}."),
        command(f"printf '\\n[all]\\n{lines}\\n' | sudo tee -a /boot/firmware/config.txt"), command("sudo reboot")]}


def _install_assistant(name: str, features: list[str], gateway: str, cosmos: str | None, second: bool | None) -> list[dict]:
    port = {True: " Its own page is on port 8090, because the sentinel uses 8080.", False: "",
            None: " If the sentinel runs on this Pi too, write `PORT=8090` after `sudo`: the sentinel uses port 8080."}[second]
    found = [
        step("install", "Install it",
             command(f"sudo {'PORT=8090 ' if second else ''}~/{REPOS['assistant']}/deploy/install.sh {_options(name, features, gateway)}"),
             text("It asks for the gateway's key and does not show it while you type: `GATEWAY_API_KEY` in Render, on the gateway's "
                  f"Environment page.{port}")),
        step("voice", "Set up the voice assistant", text("This downloads about 100 MB, once."),
             command(f"sudo ~/{REPOS['assistant']}/deploy/install-voice.sh")),
    ]
    if "ledstrip" in features:
        found.append(step("ledstrip", "Choose its LED strip",
                          text("Open the address that the installer printed, and choose the strip on its **Lights** page.")))
    return found


# ---------------------------------------------------------------- the same for a terminal


class NoSuchOption(ValueError):
    pass


def for_terminal(gateway: str, name: str, options: str, second: bool) -> str:
    """The steps as text, for the options in the address: "camera,air"."""
    wanted = [o for o in options.lower().split(",") if o]
    unknown = [o for o in wanted if o not in FEATURES]
    if unknown or not wanted:
        raise NoSuchOption(f"There is no option called {', '.join(unknown) or 'nothing'}.\n\n{usage(gateway, name)}")
    software = [s for s in REPOS if of_software(wanted, s)]
    parts = []
    for s in software:
        after_the_other = second or (True if s != software[0] else None)
        title = f"Set up the {NAMES[s]} on {name}"
        parts.append("\n".join([title, "=" * len(title), ""]) + "\n" + "\n".join(
            _step_text(n, st) for n, st in enumerate(steps(name, of_software(wanted, s), s, gateway, None, after_the_other), 1))
            + "\n" + _wrapped("It then shows up on the dashboard by itself, usually within 2 minutes. If it does not, this shows why:")
            + f"\n\n    {log_command(s)}\n")
    return "\n\n".join(parts)


def usage(gateway: str, name: str | None = None) -> str:
    device = name or "attic_pi"
    return "\n".join([
        f"How to set up {name or 'a Raspberry Pi'}: add {'' if name else 'its name and '}what it should have to the address. For example:", "",
        f"    curl {gateway}/setup/{device}/camera,air", "",
        "It can have:", "",
        *(f"    {f:<12} {'with the ' + NAMES[feature.software]}" for f, feature in FEATURES.items()), "",
        "If the Pi already has the other one of the two programs, add /second at the end:", "",
        f"    curl {gateway}/setup/{device}/microphones/second", ""])


def _step_text(number: int, st: dict) -> str:
    return f"{number}. {st['title']}\n\n" + _blocks_text(st["blocks"])


def _blocks_text(blocks: list[dict]) -> str:
    lines = []
    for block in blocks:
        if "command" in block:
            lines.append(f"    {block['command']}")  # in one line, however long, so that it can be copied
        elif "list" in block:
            lines += [_wrapped(item, "   - ", "     ") for item in block["list"]]
        elif "choices" in block:
            lines += [f"   {c['label']}:\n\n{_blocks_text(c['blocks']).rstrip()}" for c in block["choices"]]
        else:
            lines.append(_wrapped(block["text"], "   "))
    return "\n\n".join(lines) + "\n"


def _wrapped(words: str, first: str = "", rest: str | None = None) -> str:
    plain = re.sub(r"\[([^\]]+)\]\((https://[^)]+)\)", r"\1 (\2)", words)
    plain = re.sub(r"`([^`]+)`|\*\*([^*]+)\*\*", lambda m: m[1] or m[2], plain)
    return textwrap.fill(plain, WIDTH, initial_indent=first, subsequent_indent=first if rest is None else rest,
                         break_long_words=False, break_on_hyphens=False)

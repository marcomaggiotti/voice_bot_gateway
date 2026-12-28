"""What a Raspberry Pi knows about itself, for its own page and for the gateway's dashboard.

    pi = Pi(disk="/var/lib/greenhouse")   the disk to look at is the one with this folder
    pi.read()                             its values at this moment: {"temperature": 51.2, "os": ..., ...}

    watch = Watch(pi, "https://gateway.example")
    look = watch.look()                   once a minute: the values, how busy the processor was since the last look,
                                          and whether that address can be reached
    record = Record("attic")
    record.add(look)                      the documents for Cosmos DB that are finished now: one for every five minutes

    versions("/home/me/clone", {"air": ["air.py", "sds011.py"]})    which version of its scripts is installed

A value that cannot be read is None: nothing here may stop a report. Of the home network it only says whether
it is there. Needs nothing but Python 3.7.
"""

from __future__ import annotations

import errno
import glob
import os
import platform
import re
import shutil
import socket
import struct
import subprocess
import time
from urllib.parse import urlsplit

LOOK_SECONDS = 60
PERIOD = 300  # seconds in one document
RETRY_SECONDS = 5  # one packet can get lost
# How many looks wait for the clock to be set. Once there is internet, that takes a few of them.
WAIT_ONLINE, WAIT_OFFLINE = 30, 720
# Bits of the firmware's "throttled" value: at this moment, and 16 places further on since the last start.
WEAK, SLOWED = 0b0001, 0b1110  # too little voltage; the processor runs slower: too little voltage or too hot
SINCE_START = 16
NO_HOME = (errno.ENETUNREACH, errno.EHOSTUNREACH, errno.ENETDOWN, errno.EHOSTDOWN)


def _try(get):
    try:
        return get()
    except Exception:  # whatever is odd about one file, the others are still worth telling
        return None


def _run(command):
    return subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, universal_newlines=True, timeout=10, check=True).stdout


class Pi:
    def __init__(self, disk="/", root="/", run=_run):
        """`root` and `run` are others in tests."""
        self.disk, self.root, self.run = disk, root, run

    def read(self, now=None):
        now = time.time() if now is None else now
        flags, memory = _try(self._throttled), _try(self._memory) or {}
        usage = _try(lambda: shutil.disk_usage(self.disk))
        found = {
            # how it is doing
            "boot": lambda: round(now - self.uptime()),
            "temperature": lambda: round(int(self._text("sys/class/thermal/thermal_zone0/temp")) / 1000.0, 1),
            "undervoltage": lambda: self._low_voltage() if flags is None else bool(flags & (WEAK | WEAK << SINCE_START)),
            "undervoltage_now": lambda: self._low_voltage() if flags is None else bool(flags & WEAK),
            "slowed": lambda: bool(flags & (SLOWED | SLOWED << SINCE_START)),
            "slowed_now": lambda: bool(flags & SLOWED),
            "cpu_mhz": lambda: self._mhz("scaling_cur_freq"),
            "load": lambda: [float(v) for v in self._text("proc/loadavg").split()[:3]],
            "memory_percent": lambda: round(100 * (1 - memory["MemAvailable"] / memory["MemTotal"])),
            "swap_percent": lambda: round(100 * (1 - memory["SwapFree"] / memory["SwapTotal"])),
            "disk_free_percent": lambda: round(100 * usage.free / usage.total),
            "disk_read_only": lambda: bool(os.statvfs(self.disk).f_flag & os.ST_RDONLY),
            "written_gb": lambda: round(self._sectors_written() * 512 / 1e9, 1),
            "wifi_dbm": self._wifi,
            "clock_synced": self._clock_synced,
            # what it is
            "model": lambda: self._text("proc/device-tree/model").strip("\0\n "),
            "os": self._os,
            "kernel": lambda: self._text("proc/sys/kernel/osrelease").strip(),
            "bits": lambda: struct.calcsize("P") * 8,
            "python": platform.python_version,
            "cores": os.cpu_count,
            "cpu_max_mhz": lambda: self._mhz("cpuinfo_max_freq"),
            "memory_mb": lambda: round(memory["MemTotal"] / 1024.0),
            "disk_gb": lambda: round(usage.total / 1e9, 1),
            "hostname": socket.gethostname,
            "ip": _local_ip,
            "boot_id": lambda: self._text("proc/sys/kernel/random/boot_id").strip()[:8],  # another one after each start
        }
        return {name: _try(get) for name, get in found.items()}

    def uptime(self):
        return float(self._text("proc/uptime").split()[0])

    def cpu_times(self):
        """(idle, all), in ticks since the start."""
        ticks = [int(v) for v in self._text("proc/stat").splitlines()[0].split()[1:9]]
        return ticks[3] + ticks[4], sum(ticks)

    def router(self):
        """The address of the router at home; None when the Pi is in no network."""
        for line in (_try(lambda: self._text("proc/net/route")) or "").splitlines()[1:]:
            target, gateway = line.split()[1:3]
            if target == "00000000" and gateway != "00000000":
                return socket.inet_ntoa(struct.pack("<L", int(gateway, 16)))
        return None

    def _path(self, name):
        return os.path.join(self.root, name)

    def _text(self, name):
        with open(self._path(name), encoding="utf-8", errors="replace") as f:
            return f.read()

    def _throttled(self):
        for path in glob.glob(self._path("sys/devices/platform/soc*/soc*:firmware/get_throttled")):
            return int(self._text(path), 16)
        return int(self.run(["vcgencmd", "get_throttled"]).split("=")[1], 16)  # newer kernels do not have the file

    def _low_voltage(self):
        """At this moment, as the kernel sees it: when the firmware cannot be asked."""
        for name in glob.glob(self._path("sys/class/hwmon/hwmon*/name")):
            if self._text(name).strip() == "rpi_volt":
                return self._text(os.path.join(os.path.dirname(name), "in0_lcrit_alarm")).strip() == "1"
        return None

    def _mhz(self, name):
        return round(int(self._text("sys/devices/system/cpu/cpu0/cpufreq/" + name)) / 1000.0)

    def _memory(self):
        return {name: int(rest.split()[0]) for name, rest in (line.split(":", 1) for line in self._text("proc/meminfo").splitlines() if ":" in line)}

    def _sectors_written(self):
        disk = os.stat(self.disk).st_dev
        wanted = [str(os.major(disk)), str(os.minor(disk))]
        return int(next(f for f in map(str.split, self._text("proc/diskstats").splitlines()) if f[:2] == wanted)[9])

    def _wifi(self):
        # Two header lines, then "wlan0: 0000   58.  -52.  -256 ...": status, quality, level.
        return round(float(self._text("proc/net/wireless").splitlines()[2].split()[3]))

    def _clock_synced(self):
        """A Pi has no clock that runs without power. None: something else than systemd sets it."""
        folder = self._path("run/systemd/timesync")
        return os.path.exists(os.path.join(folder, "synchronized")) if os.path.isdir(folder) else None

    def _os(self):
        release = dict(re.findall(r'^(\w+)="?([^"\n]*)"?$', self._text("etc/os-release"), re.M))
        if not os.path.exists(self._path("etc/rpi-issue")):
            return release["PRETTY_NAME"]
        debian = _try(lambda: self._text("etc/debian_version").strip()) or release["VERSION_ID"]
        return "Raspberry Pi OS (Debian %s)" % " ".join(filter(None, (debian, release.get("VERSION_CODENAME"))))


def _local_ip():
    with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
        s.connect(("192.0.2.1", 9))  # sends nothing: it only picks the address used for the internet
        return s.getsockname()[0]


class Watch:
    """Looks at the Pi again and again. `url`: what has to be reachable; without one the connection is not looked at."""

    def __init__(self, pi, url="", connect=socket.create_connection, wait=time.sleep, clock=time.monotonic):
        self.pi, self.connect, self.wait, self.clock = pi, connect, wait, clock
        self._cpu = self._at = self._online = None
        self.towards(url)

    def towards(self, url):
        address = urlsplit(url or "")
        self.address = (address.hostname, address.port or (80 if address.scheme == "http" else 443)) if address.hostname else None

    def look(self):
        """The values, and `cpu_percent`; `missing`: None, "internet" or "home" when the home network is; `lost`: it
        was there at the last look; `seconds` since then."""
        values, cpu, at = self.pi.read(), _try(self.pi.cpu_times), self.clock()
        values["cpu_percent"] = _busy(self._cpu, cpu)
        values["seconds"] = LOOK_SECONDS if self._at is None else min(round(at - self._at), 5 * LOOK_SECONDS)
        self._cpu, self._at = cpu, at
        if self.address:
            missing = self._missing()
            values.update(missing=missing, lost=missing is not None and self._online is True)
            self._online = missing is None
        return values

    def _missing(self):
        if self._reaches():
            return None
        self.wait(RETRY_SECONDS)
        if self._reaches():
            return None
        return "internet" if self._router_answers() else "home"

    def _reaches(self):
        try:
            self.connect(self.address, timeout=10).close()
            return True
        except OSError:
            return False

    def _router_answers(self):
        router = self.pi.router()
        if router is None:
            return False
        try:
            self.connect((router, 53), timeout=5).close()
        except OSError as exc:
            return exc.errno not in NO_HOME  # "connection refused" is an answer too; so is silence, from a careful router
        return True


def _busy(before, now):
    if not before or not now or now[1] <= before[1]:
        return None
    return round(100 * (1 - (now[0] - before[0]) / float(now[1] - before[1])))


# ---------------------------------------------------------------- over time


class Record:
    """Makes a document out of the looks of every five minutes. After a power cut a Pi does not know the time until
    it has internet: until then its looks wait, and then they get the right time."""

    def __init__(self, device, clock=time.time, monotonic=time.monotonic):
        self.device, self.clock, self.monotonic = device, clock, monotonic
        self._looks = []  # each with its time by the clock that never jumps

    def add(self, look):
        """The documents that are finished now, the oldest first."""
        self._looks.append((self.monotonic(), look))
        if look.get("clock_synced") is False and len(self._looks) < (WAIT_OFFLINE if look.get("missing") else WAIT_ONLINE):
            return []
        return self._documents(period_of(self.clock()))

    def rest(self):
        """The document of the five minutes that are not over: before the program stops."""
        return self._documents(None)

    def _documents(self, unfinished):
        now, periods = self.clock() - self.monotonic(), {}
        for at, look in self._looks:
            periods.setdefault(period_of(now + at), []).append((at, look))
        self._looks = periods.pop(unfinished, [])
        return [summary(self.device, start, [look for _, look in looks]) for start, looks in sorted(periods.items())]


def period_of(now):
    """The start of the five minutes that `now` is in."""
    return int(now // PERIOD * PERIOD)


def summary(device, start, looks):
    """The document of five minutes. Minutes without the connection count also when it was never there: then
    `lost`, how often it went, is 0."""
    def known(name):
        return [look[name] for look in looks if look.get(name) is not None]

    def average(name, digits=0):
        values = known(name)
        return round(sum(values) / float(len(values)), digits or None) if values else None

    def minutes(name, *wanted):
        return round(sum(look["seconds"] for look in looks if look.get(name) in wanted) / 60.0, 1)

    checked, last = [look for look in looks if "missing" in look], looks[-1]
    return {
        "id": "%s-pi_health-%d-%s" % (device, start, last.get("boot_id") or "0"), "deviceId": device, "type": "pi_health",
        "ts": start, "time": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(start)), "period": PERIOD, "samples": len(looks),
        "temperature": average("temperature", 1), "temperature_max": max(known("temperature"), default=None),
        "cpu": average("cpu_percent"), "cpu_max": max(known("cpu_percent"), default=None),
        "memory": average("memory_percent"), "disk_free": last.get("disk_free_percent"), "wifi_dbm": average("wifi_dbm"),
        "weak_power": minutes("undervoltage_now", True), "slowed": minutes("slowed_now", True),
        "offline": minutes("missing", "internet", "home") if checked else None,
        "offline_home": minutes("missing", "home") if checked else None,
        "lost": sum(1 for look in checked if look["lost"]) if checked else None,
        "boot_id": last.get("boot_id"),
    }


# ---------------------------------------------------------------- which version is installed


def version(folder, files=(), run=_run):
    """{"commit": "8322da6", "at": 1766000000} of the last change to these files, or without them to anything.
    None when the folder is not a git clone. Run it as the owner of the clone: git refuses that of another user."""
    def last_change():
        commit, at = run(["git", "-C", folder, "log", "-1", "--format=%h %ct", "--"] + list(files)).split()
        return {"commit": commit, "at": int(at)}

    return _try(last_change)


def versions(folder, scripts, run=_run):
    """{"all": ..., "air": ...}: that of the program, and of each group of scripts by its name."""
    return {name: version(folder, files, run) for name, files in dict({"all": ()}, **scripts).items()}

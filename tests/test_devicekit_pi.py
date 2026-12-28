"""What a Raspberry Pi says about itself (app/devicekit/pi.py), with files as a Pi 4 has them."""

import errno
import os
import socket
import subprocess

import pytest

from app.devicekit import pi

FILES = {
    "proc/uptime": "26580.51 104000.11\n",
    "proc/loadavg": "0.42 0.38 0.31 1/210 4711\n",
    "proc/stat": "cpu  100 0 100 700 100 0 0 0 0 0\ncpu0 25 0 25 175 25 0 0 0 0 0\n",
    "proc/meminfo": "MemTotal:        3884292 kB\nMemFree:          200000 kB\nBuffers:           90000 kB\nCached:          1200000 kB\n"
                    "SwapCached:            0 kB\nActive(anon):     200000 kB\nMemAvailable:    2913219 kB\nSwapTotal:        524284 kB\nSwapFree:         393213 kB\n",
    "proc/net/wireless": "Inter-| sta-|   Quality        |\n face | tus | link level noise |\n wlan0: 0000   58.  -52.  -256        0\n",
    "proc/net/route": "Iface\tDestination\tGateway\tFlags\nwlan0\t0001A8C0\t00000000\t0001\nwlan0\t00000000\t0101A8C0\t0003\n",
    "proc/device-tree/model": "Raspberry Pi 4 Model B Rev 1.1\0",
    "proc/sys/kernel/osrelease": "6.12.47+rpt-rpi-v8\n",
    "proc/sys/kernel/random/boot_id": "1a2b3c4d-5e6f-7081-92a3-b4c5d6e7f809\n",
    "sys/class/thermal/thermal_zone0/temp": "57938\n",
    "sys/devices/system/cpu/cpu0/cpufreq/scaling_cur_freq": "600000\n",
    "sys/devices/system/cpu/cpu0/cpufreq/cpuinfo_max_freq": "1500000\n",
    "etc/os-release": 'PRETTY_NAME="Debian GNU/Linux 13 (trixie)"\nNAME="Debian GNU/Linux"\nVERSION_ID="13"\nVERSION="13 (trixie)"\nVERSION_CODENAME=trixie\nID=debian\n',
    "etc/debian_version": "13.2\n",
    "etc/rpi-issue": "Raspberry Pi reference 2025-10-01\n",
    "run/systemd/timesync/synchronized": "",
}
NOW = 1_766_000_000


@pytest.fixture
def root(tmp_path):
    for name, text in FILES.items():
        write(tmp_path, name, text)
    disk = os.stat(tmp_path).st_dev
    write(tmp_path, "proc/diskstats", f"   7   0 loop0 1 0 2 3 4 0 9 5 0 6 7\n {os.major(disk)}   {os.minor(disk)} mmcblk0p2 10 0 20 30 40 0 6250000 50 0 60 70\n")
    return tmp_path


def write(root, name, text):
    (root / name).parent.mkdir(parents=True, exist_ok=True)
    (root / name).write_text(text)


def firmware(flags):
    def run(command):
        assert command == ["vcgencmd", "get_throttled"]
        return f"throttled={flags}\n"
    return run


def missing(command):
    raise FileNotFoundError(command[0])


# ---------------------------------------------------------------- at this moment


def test_the_values_of_a_pi(root):
    values = pi.Pi(root, root, firmware("0x0")).read(NOW)
    assert {k: v for k, v in values.items() if k not in ("disk_free_percent", "disk_gb", "hostname", "ip", "python", "cores", "bits")} == {
        "boot": NOW - 26581, "temperature": 57.9, "undervoltage": False, "undervoltage_now": False, "slowed": False, "slowed_now": False,
        "cpu_mhz": 600, "cpu_max_mhz": 1500, "load": [0.42, 0.38, 0.31], "memory_percent": 25, "memory_mb": 3793, "swap_percent": 25,
        "disk_read_only": False, "written_gb": 3.2, "wifi_dbm": -52, "clock_synced": True, "model": "Raspberry Pi 4 Model B Rev 1.1",
        "os": "Raspberry Pi OS (Debian 13.2 trixie)", "kernel": "6.12.47+rpt-rpi-v8", "boot_id": "1a2b3c4d"}
    assert 0 <= values["disk_free_percent"] <= 100 and values["disk_gb"] > 0 and values["bits"] in (32, 64)
    assert values["cores"] >= 1 and values["python"].startswith("3.") and values["hostname"]


def test_what_cannot_be_read_is_none(tmp_path):
    values = pi.Pi(tmp_path, tmp_path, missing).read(NOW)
    known = {k for k, v in values.items() if v is not None}
    assert known <= {"disk_free_percent", "disk_gb", "disk_read_only", "hostname", "ip", "python", "cores", "bits"}
    gone = pi.Pi(tmp_path / "gone", tmp_path, missing).read()
    assert gone["disk_free_percent"] is None and gone["disk_read_only"] is None
    assert set(gone) == set(values), "the names are always there"


@pytest.mark.parametrize("flags, weak, weak_now, slowed, slowed_now", [
    ("0x0", False, False, False, False), ("0x50000", True, False, True, False),
    ("0x50005", True, True, True, True), ("0x80008", False, False, True, True)])
def test_the_power_supply_and_a_slowed_down_processor(root, flags, weak, weak_now, slowed, slowed_now):
    names = ("undervoltage", "undervoltage_now", "slowed", "slowed_now")
    values = pi.Pi(root, root, firmware(flags)).read()
    assert tuple(values[n] for n in names) == (weak, weak_now, slowed, slowed_now)
    for soc in ("soc", "soc@107c000000"):  # an older kernel has a file for it: a Pi 4, and a Pi 5
        write(root, f"sys/devices/platform/{soc}/{soc}:firmware/get_throttled", flags[2:] + "\n")
        values = pi.Pi(root, root, missing).read()
        assert tuple(values[n] for n in names) == (weak, weak_now, slowed, slowed_now)
        (root / f"sys/devices/platform/{soc}/{soc}:firmware/get_throttled").unlink()


def test_without_the_firmware_the_kernel_still_knows_the_voltage(root):
    values = pi.Pi(root, root, missing).read()
    assert values["undervoltage"] is None and values["slowed"] is None
    for number, name in enumerate(("cpu_thermal", "rpi_volt", "nvme")):
        write(root, f"sys/class/hwmon/hwmon{number}/name", name + "\n")
        write(root, f"sys/class/hwmon/hwmon{number}/in0_lcrit_alarm", f"{int(name == 'rpi_volt')}\n")
    values = pi.Pi(root, root, missing).read()
    assert values["undervoltage"] is values["undervoltage_now"] is True and values["slowed"] is None

    def refused(command):
        raise subprocess.CalledProcessError(255, command)
    assert pi.Pi(root, root, refused).read()["undervoltage"] is True


def test_other_systems_and_clocks(root):
    (root / "etc/rpi-issue").unlink()
    (root / "run/systemd/timesync/synchronized").unlink()
    values = pi.Pi(root, root, missing).read()
    assert values["os"] == "Debian GNU/Linux 13 (trixie)" and values["clock_synced"] is False
    (root / "run/systemd/timesync").rmdir()
    assert pi.Pi(root, root, missing).read()["clock_synced"] is None


# ---------------------------------------------------------------- again and again


class Network:
    """`up`: which addresses take a connection; others fail with `problem`."""

    def __init__(self, *up, problem=OSError(errno.ENETUNREACH, "no route")):
        self.up, self.problem, self.asked = set(up), problem, []

    def __call__(self, address, timeout):
        assert timeout <= 10
        self.asked.append(address)
        if address[0] in self.up:
            return socket.socket()
        raise self.problem


def watch(root, network, url="https://gateway.example"):
    return pi.Watch(pi.Pi(root, root, missing), url, connect=network, wait=lambda s: None, clock=lambda: watch.now)


def test_the_connection_as_it_goes_and_comes(root):
    network, watch.now = Network("gateway.example"), 100.0
    w = watch(root, network)
    seen = []
    for up, problem in ((["gateway.example"], None), ([], ConnectionRefusedError()), ([], socket.timeout()), ([], OSError(errno.EHOSTUNREACH, "")),
                        (["192.168.1.1"], socket.gaierror(-3, "")), (["gateway.example"], None), ([], OSError(errno.ENETUNREACH, ""))):
        network.up, network.problem = set(up), problem
        look = w.look()
        seen.append((look["missing"], look["lost"]))
        watch.now += 60
    assert seen == [(None, False), ("internet", True), ("internet", False), ("home", False), ("internet", False), (None, False), ("home", True)]
    assert network.asked[:2] == [("gateway.example", 443)] * 2 and ("192.168.1.1", 53) in network.asked
    assert {a[0] for a in network.asked} == {"gateway.example", "192.168.1.1"}, "nothing else at home is asked"
    write(root, "proc/net/route", "Iface\tDestination\tGateway\n")
    network.asked.clear()
    assert w.look()["missing"] == "home" and len(network.asked) == 2, "without a network there is no router to ask"


def test_a_lost_packet_is_no_lost_connection(root):
    class Flaky(Network):
        def __call__(self, address, timeout):
            self.up = {"gateway.example"} if self.asked else set()
            return super().__call__(address, timeout)
    look = watch(root, Flaky(problem=socket.timeout())).look()
    assert look["missing"] is None


def test_how_busy_the_processor_was(root):
    watch.now = 100.0
    w = watch(root, Network("gateway.example"))
    first = w.look()
    assert first["cpu_percent"] is None and first["seconds"] == 60
    write(root, "proc/stat", "cpu  130 0 130 740 100 0 0 0 0 0\n")  # 60 of 100 ticks at work
    watch.now += 62
    second = w.look()
    assert (second["cpu_percent"], second["seconds"]) == (60, 62)
    watch.now += 5000  # the program was held up
    assert w.look()["cpu_percent"] is None and w.look()["seconds"] == 0
    assert w.pi.read()["temperature"] == 57.9
    unwatched = pi.Watch(w.pi).look()
    assert "missing" not in unwatched and "lost" not in unwatched


@pytest.mark.parametrize("url, address", [
    ("https://gateway.example", ("gateway.example", 443)), ("https://acct.documents.azure.com:443/", ("acct.documents.azure.com", 443)),
    ("http://10.0.0.5:8000/", ("10.0.0.5", 8000)), ("http://gateway.example/x", ("gateway.example", 80)), ("", None), (None, None)])
def test_what_has_to_be_reachable(url, address):
    assert pi.Watch(None, url).address == address


def test_the_document_of_five_minutes():
    looks = [{"temperature": t, "cpu_percent": c, "memory_percent": 40, "disk_free_percent": 79, "wifi_dbm": -50 - i, "seconds": 60, "boot_id": "1a2b3c4d",
              "undervoltage_now": i == 0, "slowed_now": None, "missing": m, "lost": m == "home"}
             for i, (t, c, m) in enumerate([(50.0, None, None), (52.0, 10, "home"), (57.1, 91, "internet"), (None, 20, None)])]
    assert pi.summary("attic", 1766000100, looks) == {
        "id": "attic-pi_health-1766000100-1a2b3c4d", "deviceId": "attic", "type": "pi_health", "ts": 1766000100, "time": "2025-12-17T19:35:00Z",
        "period": 300, "samples": 4, "temperature": 53.0, "temperature_max": 57.1, "cpu": 40, "cpu_max": 91, "memory": 40, "disk_free": 79, "wifi_dbm": -52,
        "weak_power": 1.0, "slowed": 0.0, "offline": 2.0, "offline_home": 1.0, "lost": 1, "boot_id": "1a2b3c4d"}
    bare = pi.summary("attic", 1766000100, [{"seconds": 60}])
    assert bare["temperature"] is bare["cpu"] is bare["offline"] is bare["lost"] is None and bare["id"] == "attic-pi_health-1766000100-0"
    assert pi.period_of(1766000399.9) == 1766000100


class Clocks:
    """The time of day, which can be set, and the clock that never jumps."""

    def __init__(self, now):
        self.now, self.running = now, 50.0

    def pass_(self, seconds):
        self.now += seconds
        self.running += seconds


def record(clocks):
    return pi.Record("attic", clock=lambda: clocks.now, monotonic=lambda: clocks.running)


def test_a_document_for_every_five_minutes():
    clocks = Clocks(1766000100 + 250)
    r, made = record(clocks), []
    for _ in range(12):  # the first five minutes began before
        made.append([(d["ts"], d["samples"]) for d in r.add({"seconds": 60, "clock_synced": True})])
        clocks.pass_(60)
    assert made[1] == [(1766000100, 1)] and made[6] == [(1766000400, 5)] and sum(map(len, made)) == 3
    assert [(d["ts"], d["samples"]) for d in r.rest()] == [(1766001000, 1)] and r.rest() == []


def test_looks_get_the_right_time_once_the_clock_is_set():
    """The Pi starts faster than the router after a power cut, with the time at which it was switched off."""
    clocks = Clocks(1766000100)
    r = record(clocks)
    for _ in range(7):
        assert r.add({"seconds": 60, "clock_synced": False, "missing": "home", "lost": False}) == []
        clocks.pass_(60)
    clocks.now += 3600
    [done] = r.add({"seconds": 60, "clock_synced": True, "missing": None, "lost": False})
    assert (done["ts"], done["samples"], done["offline"]) == (1766000100 + 3600, 5, 5.0)


@pytest.mark.parametrize("missing, waits", [("internet", 720), (None, 30)])
def test_a_clock_that_is_never_set_loses_nothing(missing, waits):
    clocks = Clocks(1766000100)
    r, looks = record(clocks), 0
    while not (made := r.add({"seconds": 60, "clock_synced": False, "missing": missing, "lost": False})):
        clocks.pass_(60)
        looks += 1
    assert looks == waits - 1 and sum(d["samples"] for d in made + r.rest()) == waits


# ---------------------------------------------------------------- which version


def test_the_version_of_each_script(tmp_path):
    def git(*args, at="2026-12-20T10:00:00Z"):
        env = {**os.environ, "GIT_AUTHOR_DATE": at, "GIT_COMMITTER_DATE": at}
        return subprocess.run(["git", "-C", str(tmp_path), "-c", "user.name=x", "-c", "user.email=x@example.com", "-c", "commit.gpgsign=false", *args],
                              check=True, capture_output=True, text=True, env=env).stdout

    assert pi.versions(str(tmp_path), {"air": ["air.py"]}) == {"all": None, "air": None}, "no clone"
    git("init", "-q")
    write(tmp_path, "air.py", "1")
    write(tmp_path, "net/scan.py", "1")
    git("add", "."), git("commit", "-q", "-m", "one")
    write(tmp_path, "net/scan.py", "2")
    git("commit", "-q", "-am", "two", at="2026-12-24T10:00:00Z")
    found = pi.versions(str(tmp_path), {"air": ["air.py"], "net": ["net"], "gone": ["other.py"]})
    assert [v and v["at"] for v in found.values()] == [1798106400, 1797760800, 1798106400, None]
    assert found["all"] == found["net"] and git("rev-parse", "HEAD").startswith(found["all"]["commit"])

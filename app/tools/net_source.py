"""Which device a network alert is about: one of the user's own (registry.py), and what the network monitor knows of it.

The alert has an IP address, mostly also a hardware address (MAC). The user's devices report the IP address that they have now. The
summary of the monitor connects both. So the hardware address counts more: a router gives an IP address to another device later.

It never makes an alert milder: a device of the user can be hacked, and then it is the one that scans. And who only claims the
address of a device (`CLAIMS`, or other hardware than the monitor knows there) is not that device: `address_of` says whose it is.
"""

from __future__ import annotations

from app.tools.device_setup import is_ip, login_command

CLAIMS = {"ip_conflict", "arp_conflict", "gateway_mac_changed"}
SILENT = 24 * 3600  # the address of a device that was silent for longer may belong to another one by now


def source(event: dict, networks: list[dict], devices: list[dict]) -> dict | None:
    """`networks`: the summaries of the monitor that raised the alert; `devices`: of Devices.listing()."""
    ip, mac = event.get("ip"), event.get("mac")
    if not (ip or mac):
        return None
    network = next((n for n in networks if n["network"]["id"] == event.get("network_id")), None)
    rows = (network or {}).get("devices") or []
    seen = next((r for r in rows if r["mac"] == mac), None) if mac else _at(rows, ip)
    found = {"ip": ip, "mac": mac or (seen or {}).get("mac"), "device": None, "by": None, "address_of": None,
             "network": seen and {k: seen.get(k) for k in ("label", "hostname", "vendor", "first_seen", "last_seen", "ip", "worst")}
             | {"ports": [p["port"] for p in seen.get("ports") or []]}}
    # The same addresses exist in other networks, such as a friend's: the devices are in the one that the monitor is in now.
    if network is None or network is not max(networks, key=lambda n: n.get("ts") or 0):
        return found
    here = [d for d in devices if not d["retired"] and d["ts"] and event["ts"] - d["ts"] < SILENT]
    owner = _with_address(here, ip)
    if event.get("kind") in CLAIMS:
        return {**found, "address_of": owner and owner["name"]}
    if mac and seen and _at(rows, seen["ip"]) is seen and (own := _with_address(here, seen["ip"])):
        return {**found, "device": _about(own), "by": "hardware"}
    if owner and mac and (known := _at(rows, ip)) and known["mac"] != mac:
        return {**found, "address_of": owner["name"]}
    return {**found, "device": owner and _about(owner), "by": owner and "address"}


def name_rows(networks: list[dict], devices: list[dict]) -> None:
    """Puts the name of the user's device on its row in the network that the monitor is in now."""
    if networks:
        now = max(networks, key=lambda n: n.get("ts") or 0)
        rows = now.get("devices") or []
        for row in rows:
            own = _with_address([d for d in devices if not d["retired"] and d["ts"] and (now.get("ts") or 0) - d["ts"] < SILENT], row.get("ip"))
            row["device"] = own["name"] if own and _at(rows, row["ip"]) is row else None


def _at(rows: list[dict], ip: str | None) -> dict | None:
    """Who has the address: of several that had it, the one seen last."""
    return max((r for r in rows if ip and r.get("ip") == ip), key=lambda r: r.get("last_seen") or 0, default=None)


def _with_address(devices: list[dict], ip: str | None) -> dict | None:
    return next((d for d in devices if ip and _address(d) == ip), None)


def _address(device: dict) -> str | None:
    reported = (device.get("health") or {}).get("ip")
    entered = (device.get("login") or {}).get("address")
    return reported or (entered if entered and is_ip(entered) else None)


def _about(d: dict) -> dict:
    health = d.get("health") or {}
    return {"name": d["name"], "model": health.get("model"), "hostname": health.get("hostname"), "online": d["online"], "ts": d["ts"],
            "features": d["features"], "login": login_command(d),
            "scans": "network" in d["features"]}  # its own network monitor tries the ports of the others too

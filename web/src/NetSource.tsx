// Whose device a network alert is about. One of the user's own stays an alert: it can be hacked, and then it is the one that scans.
import type { ReactNode } from "react";
import { href } from "./App";
import type { NetSource } from "./api";
import { Facts } from "./Facts";
import { Command } from "./DeviceSetup";
import { ago } from "./hooks";
import { shortStamp } from "./pictures";
import { FEATURES } from "./sensors";

const unnamed = "not one of your devices on the Devices page";
const nameInNetwork = (n: NetSource["network"]) => n?.label || n?.hostname || n?.vendor || null;
const joined = (parts: (string | null | undefined | false)[]) => parts.filter(Boolean).join(" · ");
const Link = ({ name }: { name: string }) => <a href={href("Devices", name)}>{name}</a>;

/** In a list of alerts. */
export function SourceLine({ source: s }: { source: NetSource }) {
  return (
    <div className="small net-source">
      {s.address_of ? <><strong>Other hardware uses the address of <Link name={s.address_of} /></strong> · {joined([s.mac, nameInNetwork(s.network)])}</>
        : s.device ? <><strong>Your device <Link name={s.device.name} /></strong> · {joined([s.device.model, s.device.hostname, s.ip])}</>
        : <span className="muted">{joined([nameInNetwork(s.network) ?? "Unknown device", s.ip, unnamed])}</span>}
    </div>
  );
}

/** In an opened alert. */
export function SourceDetails({ source: s }: { source: NetSource }) {
  const d = s.device, n = s.network;
  const rows: [string, ReactNode][] = [
    ["Name", d ? <Link name={d.name} /> : nameInNetwork(n) ?? "not known"],
    ["Recognised by", d && (s.by === "hardware" ? "its hardware address" : "its IP address only")],
    ["IP address", s.ip && (n?.ip && n.ip !== s.ip ? `${s.ip}, now ${n.ip}` : s.ip)],
    ["Hardware address", s.mac && <code>{s.mac}</code>],
    ["Model", d?.model],
    ["Name in the network", d?.hostname ?? n?.hostname],
    ["Maker", n?.vendor],
    ["Its options", d && d.features.map((f) => FEATURES[f]?.name ?? f).join(", ")],
    ["Last report", d && `${ago(new Date(d.ts * 1000).toISOString())}${d.online ? "" : ", offline"}`],
    ["First seen", n?.first_seen ? shortStamp(n.first_seen) : null],
    ["Open ports", n?.ports.length ? n.ports.join(", ") : null],
  ];
  return (
    <section>
      <h3>Which device it is about</h3>
      <Facts rows={rows} />
      {s.address_of && <p className="notice">This is the address of <Link name={s.address_of} />, but with other hardware. Somebody may pretend to be your device.</p>}
      {!d && !s.address_of && <p className="muted small">It is {unnamed}.</p>}
      {d && (
        <>
          <p className="notice">This is your own device, and it stays an alert: somebody who controls it could search your network from there.
            {d.scans && " Its network monitor also tries the ports of other devices, which can be the harmless reason."}</p>
          {d.login && <><p className="small">To check it, log in from home:</p><Command>{d.login}</Command></>}
          <p className="small">{d.login ? "Then, on the device: who" : "To check it, on the device: who"} logged in during the last 2 days, and which programs have connections now.</p>
          <Command>{'journalctl -t sshd -t sshd-session --since "2 days ago" --no-pager | grep Accepted'}</Command>
          <Command>sudo ss -tupn</Command>
          <p className="small">If a login or program is not yours: disconnect it from the network, install it again on a new SD card, and replace its keys and password.</p>
        </>
      )}
    </section>
  );
}

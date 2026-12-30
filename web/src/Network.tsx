import { useEffect, useState } from "react";
import { ViewProps, href } from "./App";
import { NetDevice, NetSummary, Sentinel, Severity } from "./api";
import { ago, usePoll } from "./hooks";
import { SourceLine } from "./NetSource";

const SEV_LABEL: Record<Severity, string> = { critical: "Critical", high: "High", medium: "Medium", low: "Low", info: "Info" };

export function SevBadge({ sev, ok = "OK" }: { sev: Severity | null; ok?: string }) {
  return <span className={`badge sev ${sev ?? "good"}`}>{sev ? SEV_LABEL[sev] : ok}</span>;
}

const when = (ts: number | null | undefined) => (ts ? ago(new Date(ts * 1000).toISOString()) : "never");
const deviceName = (d: NetDevice) => d.device || d.label || d.hostname || d.vendor || d.mac;

export default function Network({ session, onAuthError }: ViewProps) {
  const { data, error, loading, reload } = usePoll<Sentinel>(session, "/v1/admin/sentinel", 30000, onAuthError);
  const [netId, setNetId] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const networks = data?.networks ?? [];
  const net: NetSummary | undefined = networks.find((n) => n.network.id === netId) ?? networks[0];

  useEffect(() => { setSelected(null); }, [net?.network.id]);

  if (data && networks.length === 0) {
    return (
      <section className="card">
        <h2>Network sentinel</h2>
        {error && <p className="error">{error}</p>}
        <p>No network results yet. The Pi keeps them to itself unless you turn on cloud sync for a network. On the Pi:</p>
        <pre>sentinel-net authorize{"\n"}sentinel-net cloud on</pre>
        <p className="muted small">Only networks you authorized are scanned, and only networks with cloud sync on appear here.
          A friend's network stays on the Pi unless you turn sync on for it too.</p>
      </section>
    );
  }

  const events = (data?.events ?? []).filter((e) => e.network_id === net?.network.id);
  const device = net?.devices.find((d) => d.mac === selected) ?? null;
  const findings = net ? net.devices.flatMap((d) => d.findings.map((f) => ({ ...f, device: d }))) : [];

  return (
    <div className="stack">
      {error && <p className="error">{error}</p>}
      {networks.length > 1 && (
        <div className="row ranges" role="group" aria-label="Network">
          {networks.map((n) => (
            <button key={n.network.id} className={n.network.id === net?.network.id ? "tab active" : "tab"}
                    onClick={() => setNetId(n.network.id)}>{n.network.name || n.network.cidr}</button>
          ))}
        </div>
      )}
      {net && (
        <>
          <section className="tiles">
            <div className="tile">
              <div className="tile-label">{net.network.name || net.network.cidr}</div>
              <div className="tile-value">{net.devices.length} <span className="unit">devices</span></div>
              <div className="muted small">{net.network.cidr} · router {net.network.gateway_ip} · authorized by {net.network.authorized_owner}</div>
            </div>
            {(["critical", "high", "medium"] as Severity[]).map((s) => (
              <div className="tile" key={s}>
                <div className="tile-label"><SevBadge sev={s} /></div>
                <div className="tile-value">{net.counts[s] ?? 0}</div>
                <div className="muted small">findings and events, last 7 days</div>
              </div>
            ))}
            <div className="tile">
              <div className="tile-label">Last checks</div>
              <div className="small">Discovery {when(net.network.last_discovery)}</div>
              <div className="small">Port scan {when(net.network.last_portscan)}</div>
              <div className="muted small">uploaded {when(net.ts)} <button className="ghost small" onClick={reload} disabled={loading}>{loading ? "…" : "Refresh"}</button></div>
            </div>
          </section>

          <section className="split">
            <div className="card table-card">
              <h2>Devices <span className="muted small">select one for details</span></h2>
              <table className="requests">
                <thead><tr><th>IP</th><th>Device</th><th>Open TCP ports</th><th>Risk</th><th>Last seen</th></tr></thead>
                <tbody>
                  {net.devices.map((d) => (
                    <tr key={d.mac} className={d.mac === selected ? "selected" : ""} onClick={() => setSelected(d.mac)}
                        tabIndex={0} onKeyDown={(e) => e.key === "Enter" && setSelected(d.mac)}>
                      <td className="num">{d.ip ?? "—"}</td>
                      <td>{deviceName(d)}{d.vendor && deviceName(d) !== d.vendor && <div className="muted small">{d.vendor}</div>}</td>
                      <td className="small">{d.ports == null ? <span className="muted">not scanned yet</span>
                        : d.ports.length ? d.ports.map((p) => p.port + (p.service ? ` ${p.service}` : "")).join(", ") : <span className="muted">none</span>}</td>
                      <td><SevBadge sev={d.worst} /></td>
                      <td className="small">{when(d.last_seen)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <aside className="card detail">
              {device ? <DeviceDetail d={device} /> : (
                <div className="stack small-gap">
                  <h2>Findings</h2>
                  {findings.length === 0 && <p className="muted">No risky services found.</p>}
                  <ul className="findings">
                    {findings.map((f, i) => (
                      <li key={i}>
                        <div><SevBadge sev={f.severity} /> <strong>{f.title}</strong></div>
                        <div className="muted small">{deviceName(f.device)} · {f.device.ip}</div>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </aside>
          </section>

          <section className="card">
            <h2>Events <span className="muted small">last 7 days: new devices, ports that opened, devices scanning the network, ARP spoofing</span></h2>
            {events.length === 0 && <p className="muted">Nothing happened.</p>}
            {events.length > 0 && (
              <table>
                <thead><tr><th>When</th><th>Level</th><th>What</th></tr></thead>
                <tbody>
                  {events.map((e, i) => (
                    <tr key={i}>
                      <td className="small" title={new Date(e.ts * 1000).toLocaleString()}>{when(e.ts)}</td>
                      <td><SevBadge sev={e.severity} /></td>
                      <td>{e.message}{e.source && <SourceLine source={e.source} />}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
          <p className="muted small">
            Non-intrusive checks from the Raspberry Pi: device discovery, TCP port scans and an eBPF passive monitor.
            The Pi is not between the devices and the internet, so it cannot see where they send data.
          </p>
        </>
      )}
    </div>
  );
}

function DeviceDetail({ d }: { d: NetDevice }) {
  return (
    <div className="stack small-gap">
      <h2>{deviceName(d)}</h2>
      <dl className="meta">
        {d.device && <><dt>Your device</dt><dd><a href={href("Devices", d.device)}>{d.device}</a></dd></>}
        <dt>IP</dt><dd>{d.ip ?? "—"}</dd>
        <dt>MAC</dt><dd><code>{d.mac}</code></dd>
        <dt>Vendor</dt><dd>{d.vendor ?? "unknown"}</dd>
        {d.hostname && <><dt>Hostname</dt><dd>{d.hostname}</dd></>}
        <dt>First seen</dt><dd>{d.first_seen ? new Date(d.first_seen * 1000).toLocaleString() : "—"}</dd>
        <dt>Port scan</dt><dd>{d.last_portscan ? new Date(d.last_portscan * 1000).toLocaleString() : "not yet"}</dd>
      </dl>
      <h3>Open ports</h3>
      {d.ports == null ? <p className="muted">Not scanned yet.</p> : d.ports.length === 0 ? <p className="muted">None.</p> : (
        <ul className="timings">
          {d.ports.map((p) => <li key={`${p.port}/${p.proto}`}><span><code>{p.port}/{p.proto}</code> {p.service}</span><span className="muted">{p.product}</span></li>)}
        </ul>
      )}
      <h3>Findings</h3>
      {d.findings.length === 0 && <p className="muted">Nothing risky found.</p>}
      <ul className="findings">
        {d.findings.map((f, i) => (
          <li key={i}>
            <div><SevBadge sev={f.severity} /> <strong>{f.title}</strong></div>
            <p>{f.text}</p>
            {f.links?.map((u) => <a key={u} href={u} target="_blank" rel="noreferrer" className="small">{u}</a>)}
          </li>
        ))}
      </ul>
    </div>
  );
}

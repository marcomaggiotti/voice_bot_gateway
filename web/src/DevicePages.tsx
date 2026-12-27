// The pages that a device describes itself and shares (app/devicekit). The kit draws them here as on the
// device's own page, so what is new on a device shows up without a change to this dashboard.
import type { ReactNode } from "react";
import type { Access } from "./App";
import { href, sensorPages } from "./App";
import type { Device } from "./api";
import { ago, usePoll } from "./hooks";
import Cards from "./kit/Cards";
import Icon from "./kit/Icon";
import type { Entry, Page } from "./kit/types";

type OwnPage = Pick<Entry, "id" | "title" | "icon" | "about"> & Pick<Page, "cards">;
/** What one of the device's programs sent, every five minutes. `port`: where its page can be opened at home. */
type View = { ts: number; port?: number; pages: OwnPage[] };
type Sent = OwnPage & { ts: number };

export function useOwnPages({ session, onAuthError }: Access, device: Device) {
  const { data, error } = usePoll<{ views: View[] }>(session, `/v1/admin/devices/${encodeURIComponent(device.name)}/view`, 60_000, onAuthError);
  const views = data?.views ?? [], ip = device.health?.ip;
  return { pages: joined(views), error, loading: !data && !error, addresses: views.flatMap((v) => (ip && v.port ? [`http://${ip}:${v.port}`] : [])) };
}

/** Of a device with both programs, pages with the same name are one: "Agents" then shows those of both. */
function joined(views: View[]): Sent[] {
  const pages = new Map<string, Sent>();
  for (const { ts, pages: own } of views) {
    for (const p of own.filter((p) => p.cards.length)) {
      const known = pages.get(p.id);
      pages.set(p.id, known ? { ...known, ts: Math.min(known.ts, ts), cards: [...known.cards, ...p.cards] } : { ...p, ts });
    }
  }
  return [...pages.values()];
}

/** Everything there is about a device: its status, the pages of this dashboard about its sensors, its own pages. */
export function DeviceTabs({ device: d, own, current }: { device: Device; own: OwnPage[]; current: string | null }) {
  const sensors = d.ts ? sensorPages(d.sensors) : [];
  if (!sensors.length && !own.length) return null;
  const link = (to: string, icon: string, title: ReactNode, active = false) => (
    <a key={to} href={to} className={active ? "choice active" : "choice"} aria-current={active ? "page" : undefined}><Icon name={icon} className="icon" />{title}</a>
  );
  return (
    <nav className="picker" aria-label={`Pages about ${d.name}`}>
      {link(href("Devices", d.name), "pi", "Status", !current)}
      {sensors.map(({ tab, icon }) => link(href(tab, d.name), icon, tab))}
      {own.map((p) => link(href("Devices", d.name, p.id), p.icon, p.title, p.id === current))}
    </nav>
  );
}

export function OwnPageView({ device: d, id, own }: { device: Device; id: string; own: ReturnType<typeof useOwnPages> }) {
  const page = own.pages.find((p) => p.id === id);
  if (own.loading) return <p className="muted">Loading…</p>;
  if (!page) return <p className={own.error ? "error" : "muted"}>{own.error ?? `${d.name} has not sent a page called “${id}”.`}</p>;
  return (
    <>
      <p className="muted small">
        {page.about && `${page.about} `}This is what {d.name} sent {ago(new Date(page.ts * 1000).toISOString())}{d.online ? "; it sends a new copy every 5 minutes" : ", before it went silent"}.
        {own.addresses.length > 0 && <> At home its own page is live: <OwnAddresses addresses={own.addresses} /></>}
      </p>
      <Cards page={page} />
    </>
  );
}

/** They only open in the home network, so they are links and not part of this page. */
export const OwnAddresses = ({ addresses }: { addresses: string[] }) => (
  <>{addresses.map((a, i) => <span key={a}>{i > 0 && " · "}<a href={a} target="_blank" rel="noreferrer">{a}</a></span>)}</>
);

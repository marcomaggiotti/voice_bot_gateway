// The pages that a device describes itself and shares (app/devicekit). The kit draws them here as on the
// device's own page, so what is new on a device shows up without a change to this dashboard.
//
// While a page is open and the device is connected, it is live: the device sends a fresh copy every few
// seconds, and makes the changes that are asked for here (app/tools/device_link.py).
import { ReactNode, useMemo } from "react";
import type { Access } from "./App";
import { href, sensorPages } from "./App";
import { AuthError, Device, call } from "./api";
import { ago, usePoll, useVisible } from "./hooks";
import Cards, { Live } from "./kit/Cards";
import Icon from "./kit/Icon";
import type { Card, Entry, Page } from "./kit/types";

const LIVE_MS = 15_000, IDLE_MS = 60_000;

type OwnPage = Pick<Entry, "id" | "title" | "icon" | "about"> & Pick<Page, "cards">;
/** What one of the device's programs sent. `port`: where its page can be opened at home. */
type View = { ts: number; port?: number; pages: OwnPage[] };
/** `connected`: the device makes a change at once. */
type Views = { views: View[]; connected?: boolean };
type Sent = OwnPage & { ts: number };

/** `open`: the page that is shown, if it is one of these. */
export function useOwnPages({ session, onAuthError }: Access, device: Device, open: string | null) {
  const address = `/v1/admin/devices/${encodeURIComponent(device.name)}`, visible = useVisible();
  const { data, error, reload } = usePoll<Views>(session, `${address}/view${open ? "?fresh=true" : ""}`, !visible ? 0 : open ? LIVE_MS : IDLE_MS, onAuthError);
  const connected = data?.connected === true;
  const live = useMemo((): Live | undefined => (connected && open ? {
    async send(method, path, body) {
      try {
        await call(session, `${address}/changes`, { method: "POST", body: JSON.stringify({ method, path, body }) });
      } catch (e) {
        if (e instanceof AuthError) onAuthError();
        throw e;
      }
    },
    reload: async () => joined((await reload())?.views ?? []).find((p) => p.id === open) ?? null,
  } : undefined), [connected, open, session, address, reload, onAuthError]);
  const views = data?.views ?? [], ip = device.health?.ip;
  return { pages: joined(views), live, error, loading: !data && !error, addresses: views.flatMap((v) => (ip && v.port ? [`http://${ip}:${v.port}`] : [])) };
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
  const sent = ago(new Date(page.ts * 1000).toISOString());
  return (
    <>
      <p className="muted small">
        {page.about && `${page.about} `}
        {own.live && hasControls(page.cards) ? `Changes reach ${d.name} at once. Last look: ${sent}.`
          : `This is what ${d.name} sent ${sent}${own.live ? "" : d.online ? "; it sends a new copy every 5 minutes" : ", before it went silent"}.`}
        {!own.live && hasControls(page.cards) && ` ${d.name} is not connected right now, so nothing can be changed here.`}
        {own.addresses.length > 0 && <> At home it has a page of its own: <OwnAddresses addresses={own.addresses} /></>}
      </p>
      {id === "agents" && <SentinelSettings device={d} />}
      <Cards page={page} live={own.live} />
    </>
  );
}

/** This dashboard has pages of its own for them: the sentinel gets a change through Cosmos DB, also when it is offline now. */
function SentinelSettings({ device: d }: { device: Device }) {
  const pages = sensorPages(d.sensors).filter(({ tab }) => tab === "Air" || tab === "Camera");
  if (!pages.length) return null;
  return (
    <p className="small">
      To change the settings of its sensors, open {pages.map(({ tab }, i) => <span key={tab}>{i > 0 && " or "}<a href={href(tab, d.name)}>{tab}</a></span>)}.
    </p>
  );
}

const hasControls = (cards: Card[]): boolean => cards.some((c) => c.fields?.length || c.actions?.length
  || (c.kind === "rows" && hasControls(c.items.flatMap((item) => item.card ?? []))));

/** They only open in the home network, so they are links and not part of this page. */
export const OwnAddresses = ({ addresses }: { addresses: string[] }) => (
  <>{addresses.map((a, i) => <span key={a}>{i > 0 && " · "}<a href={a} target="_blank" rel="noreferrer">{a}</a></span>)}</>
);

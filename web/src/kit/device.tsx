// The local page of a device: its menu and its pages, as the device describes them (GET /api/ui and
// /api/ui/<page>). Built into app/devicekit/static/kit.js, see build-kit.mjs.
//
// A device may have in its own index.html:
//   #kit-top      what stands at the right of the title
//   #kit-banner   what stands above every page
//   any element   that a page names as `custom`: its own scripts fill it. It gets the events "kit:enter"
//                 and "kit:leave" when its page is opened and left.
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import Cards from "./Cards";
import Shell, { Group } from "./Shell";
import { Choice } from "./controls";
import type { Entry, Menu, Page, Value } from "./types";
import "./kit.css";

const MENU = "/api/ui";
const MENU_EVERY = 30, PAGE_EVERY = 30; // seconds

// ---------------------------------------------------------------- talking to the device

/** Why a request failed: the device's own words, whichever way it writes them. */
async function ask(path: string, options?: RequestInit) {
  let res: Response;
  try {
    res = await fetch(path, options);
  } catch {
    throw new Error("The device does not answer. Is it on, and in this network?");
  }
  if (res.ok) return res;
  const said = await res.json().catch(() => null);
  const why = said?.detail ?? said?.error;
  throw new Error(typeof why === "string" ? why : Array.isArray(why) && why[0]?.msg ? why[0].msg : `Error ${res.status}`);
}

/** What `path` answers, read again every so many seconds while the page is in sight. While another path is
 * loading, `stale` is true and the old answer stays. */
function usePolled<T>(path: string | null, seconds: number) {
  const [state, setState] = useState<{ path: string | null; data: T | null; error: string | null }>({ path: null, data: null, error: null });
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!path) return null;
    const id = ++latest.current;
    try {
      const data = (await (await ask(path, { cache: "no-store" })).json()) as T;
      if (id === latest.current) setState({ path, data, error: null });
      return data;
    } catch (e) {
      if (id === latest.current) setState((s) => ({ ...s, error: (e as Error).message }));
      return null;
    }
  }, [path]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => {
    const look = () => { if (!document.hidden) void reload(); };
    const timer = setInterval(look, seconds * 1000);
    document.addEventListener("visibilitychange", look);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
  }, [reload, seconds]);
  return { ...state, reload, stale: state.data !== null && state.path !== path };
}

// ---------------------------------------------------------------- where we are: #air?hours=24

type Place = { page: string; query: string };
function placeOf(hash: string): Place {
  const [page, query = ""] = hash.slice(1).split("?");
  return { page, query };
}

function usePlace() {
  const [place, setPlace] = useState(() => placeOf(location.hash));
  useEffect(() => {
    const follow = () => setPlace(placeOf(location.hash));
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  /** Another period of the same page: no new step back. */
  const change = (page: string, param: string, value: Value) => {
    const query = new URLSearchParams(place.query);
    query.set(param, String(value));
    history.replaceState(null, "", `#${page}?${query}`);
    setPlace({ page, query: query.toString() });
  };
  return { place, change };
}

// ---------------------------------------------------------------- the page

function Device() {
  const { place, change } = usePlace();
  const menu = usePolled<Menu>(MENU, MENU_EVERY);
  const pages = menu.data?.pages ?? [];
  const entry = pages.find((p) => p.id === place.page) ?? pages[0];
  useEffect(() => { if (entry && menu.data) document.title = `${entry.title} · ${menu.data.title}`; }, [entry?.title, menu.data?.title]);
  useEffect(() => { window.scrollTo(0, 0); }, [entry?.id]);

  if (!menu.data || !entry) {
    return <div className="k-app k-start"><p className={menu.error ? "k-error" : "k-muted"}>{menu.error ?? "Loading…"}</p></div>;
  }
  const { title, about, icon, headers } = menu.data;
  return (
    <Shell name={title} about={about} icon={icon ?? "pi"} groups={groupsOf(pages)} current={entry.id} title={entry.title} sub={entry.about} top={<Parked id="kit-top" />}>
      <Parked id="kit-banner" />
      {entry.custom ? <Custom key={entry.id} id={entry.custom} />
        : <Described key={entry.id} id={entry.id} query={place.page === entry.id ? place.query : ""} headers={headers} sent={menu.reload}
                     change={(param, value) => change(entry.id, param, value)} />}
    </Shell>
  );
}

/** Pages with the same `group` that follow each other stand together. */
function groupsOf(pages: Entry[]): Group[] {
  const groups: Group[] = [];
  for (const { group, ...page } of pages) {
    if (!groups.length || groups[groups.length - 1].title !== (group ?? null)) groups.push({ title: group ?? null, links: [] });
    groups[groups.length - 1].links.push({ ...page, href: `#${page.id}` });
  }
  return groups;
}

/** `sent`: after a button or a setting, which may have changed the menu too. */
function Described({ id, query, headers, sent: asked, change }: { id: string; query: string; headers?: Record<string, string>; sent: () => unknown; change: (param: string, value: Value) => void }) {
  const [every, setEvery] = useState(PAGE_EVERY);
  const page = usePolled<Page>(`${MENU}/${id}${query && `?${query}`}`, every);
  useEffect(() => { if (page.data) setEvery(page.data.every ?? PAGE_EVERY); }, [page.data]);
  const live = useMemo(() => ({
    reload: page.reload,
    send: async (method: string, path: string, body: unknown) => {
      const sent = body === undefined ? undefined : JSON.stringify(body);
      await ask(path, { method, body: sent, headers: { ...headers, ...(sent && { "Content-Type": "application/json" }) } });
      void asked();
    },
  }), [page.reload, asked, headers]);
  return (
    <>
      {page.data?.controls && (
        <div className="k-filters">
          {page.data.controls.map((c) => (
            <Choice key={c.param} label={c.label} options={c.options} value={shown(query, c.param, c.options) ?? c.value} onChange={(v) => change(c.param, v)} />
          ))}
        </div>
      )}
      {page.error && <p className="k-notice" role="status">{page.error}{page.data && " These are the last values."}</p>}
      {page.data ? <div className={page.stale ? "k-stale" : undefined}><Cards page={page.data} live={live} /></div> : !page.error && <p className="k-muted">Loading…</p>}
    </>
  );
}
/** What was chosen counts at once, not only when the answer is here. */
const shown = (query: string, param: string, options: { value: Value }[]) => options.find((o) => String(o.value) === new URLSearchParams(query).get(param))?.value;

// ---------------------------------------------------------------- what the device draws itself

/** Takes the element out of where it is parked in the document, and puts it back afterwards. */
function useElement(id: string, taken?: (element: HTMLElement) => () => void) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const element = document.getElementById(id);
    if (!element) return;
    const home = element.parentElement!;
    host.current!.append(element);
    const back = taken?.(element);
    return () => { back?.(); home.append(element); };
  }, [id]);
  return host;
}

const Parked = ({ id }: { id: string }) => <div className="k-parked" ref={useElement(id)} />;

function Custom({ id }: { id: string }) {
  return (
    <div ref={useElement(id, (element) => {
      element.hidden = false;
      element.dispatchEvent(new CustomEvent("kit:enter"));
      return () => { element.dispatchEvent(new CustomEvent("kit:leave")); element.hidden = true; };
    })} />
  );
}

createRoot(document.getElementById("kit")!).render(<Device />);

import { ReactNode, useEffect, useRef, useState } from "react";
import Icon from "./Icon";
import { Mark } from "./Part";
import type { Part } from "./types";

/** One page in the menu. `quick`: it is also in the bar at the bottom of a phone, there as `short`. */
export type Link = { id: string; title: string; short?: string; icon: string; href: string; badge?: Part; quick?: boolean };
export type Group = { title?: string | null; links: Link[] };
const IN_BAR = 4;

/** The frame of every dashboard: the menu at the side; on a phone a bar at the bottom, whose "More" opens the
 * menu. `top`: at the right of the title. `foot`: at the end of the menu. */
export default function Shell({ name, about, icon, groups, current, title, sub, top, foot, children }: {
  name: string; about?: ReactNode; icon?: string; groups: Group[]; current: string; title: string; sub?: string; top?: ReactNode; foot?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const menu = useRef<HTMLElement>(null), more = useRef<HTMLButtonElement>(null);
  const links = groups.flatMap((g) => g.links);
  const quick = links.some((l) => l.quick) ? links.filter((l) => l.quick) : links;
  const bar = links.length <= IN_BAR + 1 ? links : quick.slice(0, IN_BAR);

  const close = () => { setOpen(false); more.current?.focus(); };
  useEffect(() => setOpen(false), [current]);
  useEffect(() => {
    if (!open) return;
    menu.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") close(); };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open]);

  return (
    <div className="k-app">
      <header className={open ? "k-side open" : "k-side"} ref={menu}>
        <div className="k-brand">
          {icon && <span className="k-brand-icon"><Icon name={icon} /></span>}
          <span className="k-brand-text"><strong>{name}</strong>{about && <small>{about}</small>}</span>
          <button type="button" className="k-plain k-menu-close" aria-label="Close the menu" onClick={close}><Icon name="close" /></button>
        </div>
        <nav aria-label="Pages">
          {groups.map((g) => (
            <div className="k-nav-group" key={g.links[0].id}>
              {g.title && <span className="k-nav-title">{g.title}</span>}
              {g.links.map((l) => (
                <a key={l.id} href={l.href} className="k-nav" aria-current={l.id === current ? "page" : undefined}
                   onClick={() => { if (l.id === current) setOpen(false); }}>
                  <Icon name={l.icon} />{l.title}<Mark part={l.badge} />
                </a>
              ))}
            </div>
          ))}
        </nav>
        {foot && <div className="k-foot">{foot}</div>}
      </header>
      {open && <div className="k-scrim" onClick={close} />}
      <div className="k-body" inert={open}>
        <div className="k-top">
          <h1>{title}</h1>
          {top}
        </div>
        {sub && <p className="k-sub">{sub}</p>}
        <main>{children}</main>
      </div>
      <nav className="k-bar" aria-label="Main pages" inert={open}>
        {bar.map((l) => (
          <a key={l.id} href={l.href} aria-current={l.id === current ? "page" : undefined}>
            <span className="k-bar-icon"><Icon name={l.icon} /><Mark part={l.badge} /></span>{l.short ?? l.title}
          </a>
        ))}
        {bar.length < links.length && (
          <button type="button" ref={more} aria-expanded={open} aria-current={bar.some((l) => l.id === current) ? undefined : "page"} onClick={() => setOpen(true)}>
            <span className="k-bar-icon"><Icon name="more" /></span>More
          </button>
        )}
      </nav>
    </div>
  );
}

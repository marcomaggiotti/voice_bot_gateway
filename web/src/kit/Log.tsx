// What a program wrote, in an area of its own: search it, select lines, copy them or save them as a file.
import { MouseEvent, useEffect, useMemo, useRef, useState } from "react";

export default function Log({ lines, file }: { lines: string[]; file: string }) {
  const [search, setSearch] = useState("");
  const [chosen, setChosen] = useState<ReadonlySet<number>>(new Set());
  const [copied, setCopied] = useState(false);
  const last = useRef<number | null>(null); // where a selection with Shift starts
  const area = useRef<HTMLDivElement>(null);
  const text = lines.join("\n");

  useEffect(() => { setChosen(new Set()); last.current = null; }, [file]);
  useEffect(() => { if (area.current) area.current.scrollTop = area.current.scrollHeight; }, [text]); // the newest line
  useEffect(() => setCopied(false), [text, chosen, search]);

  const found = useMemo(() => {
    const wanted = search.trim().toLowerCase();
    return lines.flatMap((line, i) => (line.toLowerCase().includes(wanted) ? [i] : []));
  }, [text, search]);
  // What is selected stays selected while another word is searched, so lines of several searches can be collected.
  const taken = chosen.size ? [...chosen].sort((a, b) => a - b).filter((i) => i < lines.length) : found;
  const words = chosen.size ? `${taken.length} selected` : search.trim() ? `${taken.length} found` : "all";

  const choose = (i: number, range: boolean) => {
    const next = new Set(chosen), on = !chosen.has(i);
    const [from, to] = range && last.current !== null ? [Math.min(i, last.current), Math.max(i, last.current)] : [i, i];
    for (const k of found) if (k >= from && k <= to) { if (on) next.add(k); else next.delete(k); }
    last.current = i;
    setChosen(next);
  };
  const content = () => taken.map((i) => lines[i]).join("\n") + "\n";
  const save = () => {
    const url = URL.createObjectURL(new Blob([content()], { type: "text/plain;charset=utf-8" }));
    const link = Object.assign(document.createElement("a"), { href: url, download: `${file}.txt` });
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  return (
    <div className="k-log">
      <div className="k-row">
        <input className="k-input" type="search" placeholder="Search" aria-label="Search the lines" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button type="button" className="k-button" disabled={!found.length} onClick={() => setChosen(chosen.size ? new Set() : new Set(found))}>{chosen.size ? "Select none" : "Select all"}</button>
        <button type="button" className="k-button" disabled={!taken.length} onClick={() => void copy(content()).then(setCopied)}>{copied ? "Copied" : `Copy (${words})`}</button>
        <button type="button" className="k-button" disabled={!taken.length} onClick={save}>{`Save as .txt (${words})`}</button>
      </div>
      <div className="k-log-lines" ref={area} tabIndex={0} role="group" aria-label="Lines">
        {found.map((i) => (
          <label key={i} className={chosen.has(i) ? "chosen" : undefined} onMouseDown={(e: MouseEvent) => { if (e.shiftKey) e.preventDefault(); }}>
            <input type="checkbox" checked={chosen.has(i)} onClick={(e: MouseEvent) => choose(i, e.shiftKey)} onChange={() => {}} />
            <span><Marked text={lines[i]} search={search.trim()} /></span>
          </label>
        ))}
        {!found.length && <p className="k-muted">No line has “{search.trim()}”.</p>}
      </div>
    </div>
  );
}

function Marked({ text, search }: { text: string; search: string }) {
  const at = search ? text.toLowerCase().indexOf(search.toLowerCase()) : -1;
  return at < 0 ? <>{text}</> : <>{text.slice(0, at)}<mark>{text.slice(at, at + search.length)}</mark>{text.slice(at + search.length)}</>;
}

/** Also without https, as in the home network, where a browser has no clipboard for pages. */
async function copy(text: string): Promise<boolean> {
  if (navigator.clipboard) return navigator.clipboard.writeText(text).then(() => true, () => false);
  const box = Object.assign(document.createElement("textarea"), { value: text });
  box.style.position = "fixed";
  box.style.opacity = "0";
  document.body.append(box);
  box.select();
  const done = document.execCommand("copy");
  box.remove();
  return done;
}

// What the detection program on the user's PC wrote about a photo: one line that opens to the text.
import { useState } from "react";
import type { Access } from "./App";
import { usePoll } from "./hooks";

type Found = { text: string | null; error: string | null };
/** Of each photo by its alert id; null: not described yet. Undefined as a whole: not read yet. */
export type Descriptions = { of: Record<string, Found | null> | undefined; error: string | null };

export function useDescriptions({ session, onAuthError }: Access, ids: string[]): Descriptions {
  const query = ids.map((id) => `ids=${encodeURIComponent(id)}`).join("&");
  const { data, error, stale } = usePoll<{ descriptions: Record<string, Found | null> }>(
    session, ids.length ? `/v1/admin/sentinel/descriptions?${query}` : null, 5 * 60_000, onAuthError);
  return { of: stale ? undefined : data?.descriptions, error };
}

/** `open`: the text is there from the start, where there is room for it. */
export default function Description({ id, all: { of, error: failed }, open: from = false }: { id: string; all: Descriptions; open?: boolean }) {
  const [open, setOpen] = useState(from);
  const found = of?.[id];
  if (found?.text) {
    return (
      <div className="description">
        <button type="button" aria-expanded={open} onClick={() => setOpen(!open)}>description: available</button>
        {open && <p>{found.text}</p>}
      </div>
    );
  }
  const error = found?.error ?? (of ? null : failed);
  return <div className="description muted" title={error ?? undefined}>description: {error ? "could not be read" : of ? "none" : "…"}</div>;
}

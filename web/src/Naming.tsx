// Says who or what something in a photo is: with a name that is already used, or a new one.
import { FormEvent, ReactNode, useState } from "react";
import type { Access } from "./App";
import { AuthError, NamedKind, ThingKind } from "./api";
import { Choice } from "./controls";
import { idOfPerson, usePeople } from "./people";
import { KINDS, LONGEST_NAME, Named, nameOfThing } from "./tagging";

const OFFERED = 8; // names to choose from
const CHOICES = (Object.keys(KINDS) as ThingKind[]).map((value) => ({ value, label: KINDS[value] }));
type Known = { name: string; kind: ThingKind };
/** The names of things, without the behaviours among them. */
export const knownNames = (names: { what: NamedKind; name: string }[]): Known[] =>
  names.flatMap(({ what, name }) => what === "behaviour" ? [] : [{ name, kind: what }]);

/** `kind`: null when nothing says what it is: the user has to, as the name of a person goes another way. `guess`: what it is called when
 * they type nothing. `names`: those already used, the most frequent first. `onName` stores it. */
export default function NameForm({ session, onAuthError, kind: from, guess, names, label, button, focus, disabled, onName, children }: Access & {
  kind: ThingKind | null; guess: string; names: Known[]; label: string; button: string; focus?: boolean; disabled?: boolean;
  onName: (named: Named) => unknown; children?: ReactNode;
}) {
  const people = usePeople();
  const [text, setText] = useState(""), [picked, setPicked] = useState<ThingKind | null>(null);
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const typed = text.trim().toLowerCase(), called = (k: Known) => nameOfThing(people, k);
  const known = [...names, ...Object.keys(people).filter((id) => !names.some((k) => k.kind === "person" && k.name === id)).map((id): Known => ({ kind: "person", name: id }))];
  const same = known.filter((k) => called(k).toLowerCase() === typed).sort((a, b) => Number(b.kind === "person") - Number(a.kind === "person"))[0];
  const kind = same?.kind === "person" ? "person" : picked ?? same?.kind ?? from;
  const offered = known.filter((k) => typed ? called(k).toLowerCase().includes(typed) : !kind || k.kind === kind).sort((a, b) => Number(b.kind === kind) - Number(a.kind === kind)).slice(0, OFFERED);

  async function name(as: () => Promise<Named> | Named) {
    setBusy(true);
    setError(null);
    try {
      await onName(await as());
      setText("");
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  function submit(e: FormEvent) {
    e.preventDefault();
    const wanted = text.trim() || guess;
    if (wanted && kind) name(async () => ({ kind, name: kind === "person" ? await idOfPerson(session, wanted) : same && same.kind === kind ? same.name : wanted.replace(/\s+/g, " ") }));
  }
  return (
    <form className="name-form" onSubmit={submit}>
      <label>{label}
        <input value={text} placeholder={guess} maxLength={LONGEST_NAME} autoFocus={focus} autoComplete="off" disabled={disabled} onChange={(e) => setText(e.target.value)} />
      </label>
      {offered.length > 0 && (
        <div className="options" role="group" aria-label="Names that you use">
          {offered.map((k) => <button type="button" className="option small-option" key={`${k.kind} ${k.name}`} disabled={busy || disabled} onClick={() => name(() => k)}>{called(k)}</button>)}
        </div>
      )}
      <div role="group" aria-label="What kind it is"><Choice options={CHOICES} value={kind ?? undefined} disabled={disabled} onChange={setPicked} /></div>
      {kind === "person" && <p className="muted small">Names of people stay in this browser. Online, this is only “person” and a number.</p>}
      <div className="row">
        <button disabled={busy || disabled || !kind || !(text.trim() || guess)}>{busy ? "Saving…" : button}</button>
        {children}
      </div>
      {error && <p className="error small" role="alert">{error}</p>}
    </form>
  );
}

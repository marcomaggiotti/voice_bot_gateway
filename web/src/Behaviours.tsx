// The user's list of what can happen in front of the cameras, and whether it is normal there. The same for all cameras.
import { FormEvent, useState } from "react";
import type { Access } from "./App";
import { AllTags, AuthError, Behaviour, call } from "./api";
import { Choice } from "./controls";
import { LONGEST_NAME, MOST_BEHAVIOURS, storeBehaviours } from "./tagging";

type List = Pick<AllTags, "behaviours" | "version">;
const NORMAL = [{ value: true, label: "Secure" }, { value: false, label: "Not secure" }];

/** Stores another list. After an error the one of now is shown again. */
export function useList({ session, onAuthError }: Access, all: AllTags, onList: (list: List) => void) {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  async function store(behaviours: Behaviour[]): Promise<List | null> {
    setBusy(true);
    setError(null);
    try {
      const list = await storeBehaviours(session, all, behaviours);
      onList(list);
      return list;
    } catch (e) {
      if (e instanceof AuthError) onAuthError();
      else {
        setError((e as Error).message);
        call<AllTags>(session, "/v1/admin/tagging").then(onList, () => {});
      }
      return null;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, store };
}

export function BehaviourForm({ all, onList, onAdded, onClose, ...access }: Access & {
  all: AllTags; onList: (list: List) => void; onAdded: (b: Behaviour, list: List) => void; onClose: () => void;
}) {
  const { busy, error, store } = useList(access, all, onList);
  const [name, setName] = useState(""), [secure, setSecure] = useState(true);
  const tidy = name.trim().replace(/\s+/g, " "), there = all.behaviours.some((b) => b.name.toLowerCase() === tidy.toLowerCase());
  async function submit(e: FormEvent) {
    e.preventDefault();
    const made = { name: tidy, secure }, list = tidy && !there && await store([...all.behaviours, made]);
    if (list) onAdded(made, list);
  }
  if (all.behaviours.length >= MOST_BEHAVIOURS) return <p className="muted small">The list is full: it has room for {MOST_BEHAVIOURS}. <button className="link" type="button" onClick={onClose}>Close</button></p>;
  return (
    <form className="name-form" onSubmit={submit}>
      <label>What happens, in a few words
        <input value={name} maxLength={LONGEST_NAME} autoFocus autoComplete="off" placeholder="cat eating" onChange={(e) => setName(e.target.value)} />
      </label>
      <div role="group" aria-label="Whether it is normal here"><Choice options={NORMAL} value={secure} onChange={setSecure} /></div>
      <p className="muted small">The list is stored online: write no names of people here.</p>
      <div className="row">
        <button disabled={busy || !tidy || there}>{busy ? "Saving…" : "Add"}</button>
        <button type="button" className="ghost" onClick={onClose}>Cancel</button>
      </div>
      {there && <p className="error small">That is already in the list.</p>}
      {error && <p className="error small" role="alert">{error}</p>}
    </form>
  );
}

import type { ReactNode } from "react";

/** Names and values, without those that are not known. */
export function Facts({ rows }: { rows: [string, ReactNode][] }) {
  const known = rows.filter(([, value]) => value != null && value !== "" && value !== false);
  return known.length ? <dl>{known.map(([name, value]) => <div key={name} style={{ display: "contents" }}><dt>{name}</dt><dd>{value}</dd></div>)}</dl> : null;
}

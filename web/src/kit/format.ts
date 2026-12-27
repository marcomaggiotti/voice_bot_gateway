// Numbers and moments as text.

/** "5 min ago" today, the date and time for anything older. */
export function when(ts: number): string {
  const s = Math.max(0, Date.now() / 1000 - ts);
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)} min ago`;
  if (s < 86400) return `${Math.floor(s / 3600)} h ago`;
  return moment(ts);
}

/** The date and the time of day; the year only when it is another one. */
export function moment(ts: number): string {
  const at = new Date(ts * 1000);
  const year = at.getFullYear() === new Date().getFullYear() ? undefined : "numeric" as const;
  return at.toLocaleString([], { day: "numeric", month: "short", year, hour: "2-digit", minute: "2-digit" });
}

/** With a real minus sign, and zero without one. */
export function fixed(n: number, digits: number): string {
  return (Number(n.toFixed(digits)) || 0).toFixed(digits).replace("-", "−");
}

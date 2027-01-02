import KitIcon, { IconName as KitIconName } from "./kit/Icon";

/** Those that only this dashboard needs; the kit's are also on every device. */
const OWN = { play: "M8 5l11 7-11 7z", tag: "M4 4h8.2l7.3 7.3a1.6 1.6 0 0 1 0 2.3l-5.9 5.9a1.6 1.6 0 0 1-2.3 0L4 12.2zM8.4 8.4h.01" };

export type IconName = KitIconName | keyof typeof OWN;
/** What the kit draws for it: one of its own by name, or the lines of one of these. */
export const drawingOf = (name: IconName) => (OWN as Record<string, string>)[name] ?? name;
export default function Icon({ name }: { name: IconName }) {
  return <KitIcon name={drawingOf(name)} className="icon" />;
}

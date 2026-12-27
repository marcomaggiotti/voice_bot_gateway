import KitIcon, { IconName as KitIconName } from "./kit/Icon";

/** Those that only this dashboard needs; the kit's are also on every device. */
const OWN = { play: "M8 5l11 7-11 7z" };

export type IconName = KitIconName | keyof typeof OWN;
export default function Icon({ name }: { name: IconName }) {
  return <KitIcon name={(OWN as Record<string, string>)[name] ?? name} className="icon" />;
}

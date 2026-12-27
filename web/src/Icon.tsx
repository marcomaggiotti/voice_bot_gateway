import KitIcon, { IconName } from "./kit/Icon";

export type { IconName };
export default function Icon({ name }: { name: IconName }) {
  return <KitIcon name={name} className="icon" />;
}

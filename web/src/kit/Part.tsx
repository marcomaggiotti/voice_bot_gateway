import { useState } from "react";
import { fixed, moment, when } from "./format";
import type { Part } from "./types";

/** An address from a device: another page, or something on the web. Nothing that runs ("javascript:…"). */
export const safe = (href: string | undefined) => (href && /^(https?:\/\/|\/(?!\/)|#)/i.test(href) ? href : undefined);
const elsewhere = (href: string) => (href.startsWith("#") ? {} : { target: "_blank", rel: "noopener noreferrer" });

/** The words of a part, without its colour or link. */
export function wordsOf(part: Part | undefined, digits?: number): string {
  if (part == null || part === "") return "–";
  if (typeof part === "number") return digits == null ? String(part).replace("-", "−") : fixed(part, digits);
  if (typeof part === "string") return part;
  return [part.text, part.time && moment(part.time), part.ago && when(part.ago)].filter(Boolean).join(" ") || "–";
}

/** What a device says, with the colour, the link or the picture that it gave it. */
export function Show({ part, digits }: { part: Part | undefined; digits?: number }) {
  if (part == null || typeof part !== "object") return <>{wordsOf(part, digits)}</>;
  const href = safe(part.href), words = wordsOf(part);
  const inner = part.image ? <Picture src={part.image} alt={words} className="k-thumb" />
    : part.tone ? <span className={`k-badge ${part.tone}`} title={part.title}>{words}</span> : words;
  if (href) return <a href={href} title={part.title} {...elsewhere(href)}>{inner}</a>;
  return part.title && !part.tone ? <span title={part.title}>{inner}</span> : <>{inner}</>;
}

/** A dot for what needs a look, or a number, next to a page's name. */
export function Mark({ part }: { part: Part | undefined }) {
  if (part == null) return null;
  const tone = typeof part === "object" ? part.tone ?? "off" : "off", words = typeof part === "object" ? part.text : String(part);
  const title = typeof part === "object" ? part.title : undefined;
  return <span className={words ? `k-count ${tone}` : `k-dot ${tone}`} title={title}>{words}{title && <span className="k-hidden"> {title}</span>}</span>;
}

export function Picture({ src, alt, className }: { src: string; alt: string; className?: string }) {
  const [broken, setBroken] = useState<string | null>(null);
  if (!safe(src) || broken === src) return <span className={`k-no-picture ${className ?? ""}`}>No picture</span>;
  return <img src={src} alt={alt} className={className} loading="lazy" onError={() => setBroken(src)} />;
}

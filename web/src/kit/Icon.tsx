/** Line icons on a 24 px grid, in the text's colour. Decorative: the label is always next to them. */
export const PATHS = {
  overview: "M4 4h7v9H4zM13 4h7v5h-7zM13 11h7v9h-7zM4 15h7v5H4z",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 10a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7z",
  air: "M3 9h11a2.5 2.5 0 1 0-2.4-3.2M3 13h15a2.5 2.5 0 1 1-2.4 3.2M3 17h7a2 2 0 1 1-1.9 2.6",
  temperature: "M10 13.5V5.5a2.5 2.5 0 0 1 5 0v8a4.5 4.5 0 1 1-5 0zM12.5 9v7.5",
  network: "M9 3h6v5H9zM3 16h6v5H3zM15 16h6v5h-6zM12 8v4M6 16v-4h12v4",
  flask: "M9 3h6M10 3v6.5l-5 8.8A1.8 1.8 0 0 0 6.6 21h10.8a1.8 1.8 0 0 0 1.6-2.7L14 9.5V3M7.6 15h8.8",
  activity: "M3 12h4l3-8 4 16 3-8h4",
  ask: "M4 5h16v11H11l-4 4v-4H4zM8 9h8M8 12h5",
  transit: "M6 4h12v13H6zM6 11h12M9 20l1-3M15 20l-1-3M9 14h.01M15 14h.01",
  knowledge: "M5 4h11a3 3 0 0 1 3 3v13H8a3 3 0 0 1-3-3zM5 17a3 3 0 0 1 3-3h11M9 8h6",
  embeddings: "M12 4l8 4-8 4-8-4zM4 12l8 4 8-4M4 16l8 4 8-4",
  settings: "M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5",
  pi: "M6 6h12v12H6zM10 10h4v4h-4zM9 3v3M15 3v3M9 18v3M15 18v3M3 9h3M3 15h3M18 9h3M18 15h3",
  lights: "M9 18h6M10 21h4M8.5 15a6 6 0 1 1 7 0v3h-7z",
  microphone: "M12 3a3 3 0 0 1 3 3v5a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6",
  music: "M9 18V6l11-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0zM20 16a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0z",
  add: "M12 5v14M5 12h14",
  lock: "M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3",
  home: "M4 11.5 12 4l8 7.5V19a1 1 0 0 1-1 1h-4v-5.5H9V20H5a1 1 0 0 1-1-1z",
  modes: "M4 8h8M18 8h2M4 16h2M12 16h8M12.4 8a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0M6.4 16a2.6 2.6 0 1 0 5.2 0a2.6 2.6 0 1 0-5.2 0",
  radio: "M5.5 9h13a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2v-7a2 2 0 0 1 2-2zM7 9l10-5M15 13h2.5M15 16h2.5M6.3 14.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0",
  speaker: "M4 9.5v5h3.5l4.5 4v-13l-4.5 4zM15.5 9a4.2 4.2 0 0 1 0 6M18 6.5a8 8 0 0 1 0 11",
  alert: "M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 21h4",
  sound: "M4 10.5v3M8 7v10M12 4v16M16 7.5v9M20 10.5v3",
  security: "M12 3.5 19 6v5.5c0 4.3-2.8 7.5-7 9-4.2-1.5-7-4.7-7-9V6zM9 12l2.2 2.2L15 10",
  logs: "M6 4h12a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2zM8 9h8M8 12.5h8M8 16h5",
  profile: "M8 8a4 4 0 1 0 8 0a4 4 0 1 0-8 0M4.5 20c.4-3.8 3.3-5.5 7.5-5.5s7.1 1.7 7.5 5.5",
  more: "M4 7h16M4 12h16M4 17h16",
  close: "M6 6l12 12M18 6L6 18",
} as const;
export type IconName = keyof typeof PATHS;

/** `name`: one of the above, or a path of its own ("M4 7h16…"), so that a device can bring its icon. */
export default function Icon({ name, className = "k-icon" }: { name: string; className?: string }) {
  const known = PATHS as Record<string, string>;
  return (
    <svg className={className} viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor"
         strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d={known[name] ?? (/^M[\d .-]/.test(name) ? name : PATHS.pi)} />
    </svg>
  );
}

// Thin client for the gateway's admin API. The key lives in sessionStorage,
// so it is asked for again whenever the browser tab is closed.

export type ToolCall = { name: string; arguments: Record<string, unknown>; result: string; error: string | null; ms: number };
export type RequestLog = {
  id: number; at: string; endpoint: string; session_id: string; question: string;
  agent: string | null; answer: string; error: string | null; status: number;
  tools: ToolCall[]; web_searches: string[]; timings_ms: Record<string, number>;
  tokens: { input: number; output: number };
};
export type Stats = {
  since: string; requests: number; errors: number; by_agent: Record<string, number>;
  by_endpoint: Record<string, number>; tools: Record<string, number>;
  latency_ms: { median: number; p90: number }; tokens: { input: number; output: number };
};
export type Settings = {
  home_stop: string; home_location: string; transit_area: string; disruption_feed: boolean;
  models: { router: string; agent: string; stt: string; tts: string | null };
  qdrant_manager_url: string; collections: { cooking: string; general: string }; timezone: string;
};
export type Overview = { stats: Stats; settings: Settings; agents: { name: string; description: string }[] };
export type Departure = { line: string; kind: string; to: string; planned: string | null; in_minutes: number | null; delay_min: number; platform: string | null };
export type Alert = { summary: string; details: string; cause: string | null; effect: string | null };
export type TransitBoard = {
  board: { station: string; departures: Departure[]; note?: string; error?: string };
  disruptions: { alerts: Alert[]; count?: number; error?: string };
};
export type Knowledge = {
  url: string; reachable: boolean; error?: string; collections?: string[];
  summaries?: { name: string; points_count: number | null }[];
};

const STORE = "voicebot.session";

export type Session = { url: string; key: string };

export function loadSession(): Session | null {
  const raw = sessionStorage.getItem(STORE);
  return raw ? (JSON.parse(raw) as Session) : null;
}
export function saveSession(s: Session | null) {
  if (s) sessionStorage.setItem(STORE, JSON.stringify(s));
  else sessionStorage.removeItem(STORE);
}

export class AuthError extends Error {}

export async function call<T>(s: Session, path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(s.url.replace(/\/$/, "") + path, {
    ...init,
    headers: { "X-API-Key": s.key, "Content-Type": "application/json", ...(init.headers || {}) },
  });
  if (res.status === 401) throw new AuthError("The API key was not accepted.");
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try { detail = (await res.json()).detail ?? detail; } catch { /* not JSON */ }
    throw new Error(String(detail));
  }
  return res.json() as Promise<T>;
}

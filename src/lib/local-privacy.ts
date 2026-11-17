import { listScopedDrafts, type DraftStorage } from "./draft-io.ts";

/** Only copies whose ownership can be established are removed. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") return `{${Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`).join(",")}}`;
  return JSON.stringify(value);
}
function matchesKnownSource(value: Record<string, unknown>, sources: unknown[]) {
  const fields = ["progress", "journalEntries", "practiceSessions", "assessments"];
  if (!fields.some((key) => Array.isArray(value[key]) && value[key].length)) return false;
  return sources.some((source) => source && typeof source === "object" && fields.every((key) => canonical(value[key] ?? []) === canonical((source as Record<string, unknown>)[key] ?? [])));
}
export function purgeLegacyCopies(storage: DraftStorage, identity: string, knownSources: unknown[] = []) {
  for (const key of Object.keys(listScopedDrafts(storage, identity))) storage.removeItem(key);
  const scoped = identity === "guest" ? "enfoca-tu-ser:v2:guest" : `enfoca-tu-ser:v2:user:${identity}`;
  if (identity === "guest") {
    const raw = storage.getItem(scoped);
    if (raw) {
      const state = JSON.parse(raw) as {version?: number; claims?: unknown[]; claimedBy?: string};
      if (state.version === 1 && Array.isArray(state.claims)) storage.setItem(scoped, JSON.stringify({...state, active: null}));
      else if (!state.claimedBy) storage.removeItem(scoped);
    }
  } else storage.removeItem(scoped);
  if (identity !== "guest") storage.removeItem(`enfoca-tu-ser:v2:migration:${identity}`);
  for (const key of ["enfoca-tu-ser:v1", "enfoca-tu-ser:v2"]) {
    const raw = storage.getItem(key);
    if (!raw) continue;
    try {
      const value = JSON.parse(raw) as Record<string, unknown> & {syncedUserIds?: string[]};
      if ((identity === "guest" && !value.syncedUserIds?.length) || (value.syncedUserIds?.length === 1 && value.syncedUserIds[0] === identity) || matchesKnownSource(value, knownSources)) storage.removeItem(key);
    } catch { /* An unknown original must remain available for manual recovery. */ }
  }
  if (identity !== "guest") {
    const key = "enfoca-tu-ser:v2:guest";
    const raw = storage.getItem(key);
    if (raw) {
      const state = JSON.parse(raw) as {version?: number; active?: unknown; claims?: Array<{claimedBy: string}>; claimedBy?: string};
      if (state.version === 1 && Array.isArray(state.claims)) storage.setItem(key, JSON.stringify({...state, claims: state.claims.filter((claim) => claim.claimedBy !== identity)}));
      else if (state.claimedBy === identity) storage.removeItem(key);
    }
  }
}

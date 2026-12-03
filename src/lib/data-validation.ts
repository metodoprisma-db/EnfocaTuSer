import type { AppData, PendingProfilePatch, UserProfile } from "../types/app.ts";

export interface DataIssue { path: string; reason: string }
export type DataValidation =
  | { ok: true; data: AppData; warnings: DataIssue[]; original: unknown }
  | { ok: false; issues: DataIssue[]; original: unknown };

export interface ValidationOptions {
  source?: "legacy" | "stored" | "import";
  /** Historical oversized text is retained by default, never silently truncated. */
  enforceWriteLimits?: boolean;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const own = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
export const isUuid = (value: unknown): value is string => typeof value === "string" && uuidPattern.test(value);

export function isLocalDate(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const time = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value;
}

export function isTimestamp(value: unknown): value is string {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value)) return false;
  return isLocalDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));
}

/** Validates the complete input. A bad row rejects the input instead of discarding data. */
export function validateAppData(input: unknown, defaults: AppData, options: ValidationOptions = {}): DataValidation {
  const issues: DataIssue[] = [];
  const warnings: DataIssue[] = [];
  const fail = (path: string, reason: string) => { issues.push({ path, reason }); };
  if (!object(input)) return { ok: false, issues: [{ path: "data", reason: "Debe ser un objeto." }], original: input };
  if (input.version !== undefined && input.version !== 1 && input.version !== 2) fail("version", "Versión no compatible; conserva la copia original.");
  if (!["progress", "practiceSessions", "journalEntries", "assessments"].some((key) => own(input, key))) fail("data", "No contiene registros de Enfoca Tu Ser reconocibles.");
  const legacy = options.source === "legacy" || input.version === 1;
  const size = (value: string, maximum: number, path: string) => {
    if (Array.from(value).length <= maximum) return;
    const issue = { path, reason: `Supera el límite de ${maximum} caracteres. Se conserva el original.` };
    if (options.enforceWriteLimits) issues.push(issue);
    else warnings.push(issue);
  };
  const text = (value: unknown, path: string, maximum: number, fallback?: string) => {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value !== "string") { fail(path, "Debe ser texto."); return ""; }
    size(value, maximum, path);
    return value;
  };
  const integer = (value: unknown, minimum: number, maximum: number, path: string, fallback?: number) => {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum || value > maximum) { fail(path, `Debe ser un entero entre ${minimum} y ${maximum}.`); return minimum; }
    return value;
  };
  const bool = (value: unknown, path: string, fallback: boolean) => {
    if (value === undefined) return fallback;
    if (typeof value !== "boolean") { fail(path, "Debe ser verdadero o falso."); return fallback; }
    return value;
  };
  const uuid = (value: unknown, path: string) => { if (!isUuid(value)) { fail(path, "Identificador UUID inválido."); return ""; } return value; };
  const timestamp = (value: unknown, path: string) => { if (!isTimestamp(value)) { fail(path, "Fecha y hora ISO inválidas."); return ""; } return value; };
  const nullableTimestamp = (value: unknown, path: string) => value === null || value === undefined ? null : timestamp(value, path);
  const nullableText = (value: unknown, path: string, maximum: number) => value === null || value === undefined ? null : text(value, path, maximum);
  const enumeration = <T extends string>(value: unknown, allowed: readonly T[], path: string, fallback?: T): T => {
    if (value === undefined && fallback !== undefined) return fallback;
    if (typeof value === "string" && allowed.includes(value as T)) return value as T;
    fail(path, "Valor no permitido.");
    return allowed[0];
  };
  const rows = (key: string) => {
    const value = input[key];
    if (value === undefined && (legacy || key === "assessments")) return [];
    if (!Array.isArray(value)) { fail(key, "Debe ser una lista."); return []; }
    return value.map((row, index) => {
      if (!object(row)) { fail(`${key}[${index}]`, "El registro no es un objeto."); return {}; }
      return row;
    });
  };
  const kindIndex = (row: Record<string, unknown>, path: string) => {
    const kind = enumeration(row.kind, ["discovery", "extra"] as const, `${path}.kind`);
    return { kind, itemIndex: integer(row.itemIndex, 0, kind === "discovery" ? 14 : 11, `${path}.itemIndex`) };
  };

  const progress = rows("progress").map((row, index) => {
    const path = `progress[${index}]`;
    return { id: uuid(row.id, `${path}.id`), ...kindIndex(row, path), completedAt: timestamp(row.completedAt, `${path}.completedAt`) };
  });
  const practiceSessions = rows("practiceSessions").map((row, index) => {
    const path = `practiceSessions[${index}]`;
    let thoughtsReleased: string[] = [];
    if (row.thoughtsReleased === undefined && legacy) thoughtsReleased = [];
    else if (!Array.isArray(row.thoughtsReleased)) fail(`${path}.thoughtsReleased`, "Debe ser una lista.");
    else {
      thoughtsReleased = row.thoughtsReleased.map((value, item) => text(value, `${path}.thoughtsReleased[${item}]`, 200));
      if (thoughtsReleased.length > 50) (options.enforceWriteLimits ? issues : warnings).push({ path: `${path}.thoughtsReleased`, reason: "Supera 50 elementos. Se conserva el original." });
    }
    return {
      id: uuid(row.id, `${path}.id`), feeling: text(row.feeling, `${path}.feeling`, 200),
      situation: text(row.situation, `${path}.situation`, 20000, ""), bodyPlace: text(row.bodyPlace, `${path}.bodyPlace`, 200, ""),
      thoughtsReleased, intensityBefore: integer(row.intensityBefore, 0, 10, `${path}.intensityBefore`), intensityAfter: integer(row.intensityAfter, 0, 10, `${path}.intensityAfter`),
      releaseNote: text(row.releaseNote, `${path}.releaseNote`, 20000, ""), createdAt: timestamp(row.createdAt, `${path}.createdAt`),
    };
  });
  const journalEntries = rows("journalEntries").map((row, index) => {
    const path = `journalEntries[${index}]`;
    const entryType = enumeration(row.entryType, ["free", "discovery", "extra", "practice"] as const, `${path}.entryType`, legacy ? "free" : undefined);
    const itemIndex = row.itemIndex === null || row.itemIndex === undefined ? null : integer(row.itemIndex, 0, entryType === "extra" ? 11 : 14, `${path}.itemIndex`);
    if ((entryType === "discovery" || entryType === "extra") && itemIndex === null) fail(`${path}.itemIndex`, "Falta el índice del ejercicio.");
    return {
      id: uuid(row.id, `${path}.id`), entryType, itemIndex, title: text(row.title, `${path}.title`, 200), content: text(row.content, `${path}.content`, 20000),
      practiceSessionId: row.practiceSessionId === null || row.practiceSessionId === undefined ? null : uuid(row.practiceSessionId, `${path}.practiceSessionId`), createdAt: timestamp(row.createdAt, `${path}.createdAt`),
    };
  });
  const assessments = rows("assessments").map((row, index) => {
    const path = `assessments[${index}]`;
    return {
      id: uuid(row.id, `${path}.id`), stage: enumeration(row.stage, ["initial", "final"] as const, `${path}.stage`),
      calmScore: integer(row.calmScore, 1, 10, `${path}.calmScore`), selfKindnessScore: integer(row.selfKindnessScore, 1, 10, `${path}.selfKindnessScore`),
      clarityScore: integer(row.clarityScore, 1, 10, `${path}.clarityScore`), peaceScore: integer(row.peaceScore, 1, 10, `${path}.peaceScore`),
      reflectionNote: text(row.reflectionNote, `${path}.reflectionNote`, 20000, ""), createdAt: timestamp(row.createdAt, `${path}.createdAt`),
    };
  });
  const unique = <T>(values: T[], key: (value: T) => string, path: string) => {
    const seen = new Set<string>();
    for (const value of values) { const id = key(value); if (seen.has(id)) fail(path, `Hay registros duplicados (${id}). No se combinaron ni descartaron.`); seen.add(id); }
  };
  unique(progress, (value) => value.id, "progress.id");
  unique(progress, (value) => `${value.kind}:${value.itemIndex}`, "progress");
  unique(practiceSessions, (value) => value.id, "practiceSessions.id");
  unique(journalEntries, (value) => value.id, "journalEntries.id");
  unique(assessments, (value) => value.id, "assessments.id");
  unique(assessments, (value) => value.stage, "assessments.stage");

  if (input.profile !== undefined && !object(input.profile)) fail("profile", "Debe ser un objeto.");
  const p = object(input.profile) ? input.profile : {};
  const profile: UserProfile = {
    email: nullableText(p.email === undefined ? defaults.profile.email : p.email, "profile.email", 320), billingEmail: nullableText(p.billingEmail === undefined ? defaults.profile.billingEmail : p.billingEmail, "profile.billingEmail", 320),
    displayName: nullableText(p.displayName === undefined ? defaults.profile.displayName : p.displayName, "profile.displayName", 200), role: enumeration(p.role, ["user", "admin"] as const, "profile.role", defaults.profile.role),
    timezone: nullableText(p.timezone === undefined ? defaults.profile.timezone : p.timezone, "profile.timezone", 200), timezoneManual: bool(p.timezoneManual, "profile.timezoneManual", defaults.profile.timezoneManual),
    presenceDaysCount: integer(p.presenceDaysCount, 0, 2147483647, "profile.presenceDaysCount", defaults.profile.presenceDaysCount), currentRhythmCount: integer(p.currentRhythmCount, 0, 2147483647, "profile.currentRhythmCount", defaults.profile.currentRhythmCount),
    lastActiveDate: p.lastActiveDate === undefined ? defaults.profile.lastActiveDate : p.lastActiveDate === null ? null : isLocalDate(p.lastActiveDate) ? p.lastActiveDate : (fail("profile.lastActiveDate", "Fecha local inválida."), null),
    planType: enumeration(p.planType, ["free_beta", "trial", "promo_pass", "member", "lifetime"] as const, "profile.planType", defaults.profile.planType), subscriptionStatus: enumeration(p.subscriptionStatus, ["trial", "active", "grace_period", "inactive"] as const, "profile.subscriptionStatus", defaults.profile.subscriptionStatus),
    accessUntil: p.accessUntil === undefined ? defaults.profile.accessUntil : nullableTimestamp(p.accessUntil, "profile.accessUntil"), reminderEnabled: bool(p.reminderEnabled, "profile.reminderEnabled", defaults.profile.reminderEnabled),
  };
  if (profile.timezone !== null) {
    try { new Intl.DateTimeFormat("en", { timeZone: profile.timezone }).format(0); } catch { fail("profile.timezone", "Zona horaria no reconocida."); }
  }
  const syncInput = input.sync;
  if (syncInput !== undefined && !object(syncInput)) fail("sync", "Debe ser un objeto.");
  const sync = object(syncInput) ? syncInput : {};
  const deletes = sync.pendingJournalDeletes;
  if (deletes !== undefined && !Array.isArray(deletes)) fail("sync.pendingJournalDeletes", "Debe ser una lista.");
  const pendingJournalDeletes = Array.isArray(deletes) ? deletes.map((value, index) => uuid(value, `sync.pendingJournalDeletes[${index}]`)) : [];
  const progressDeletes = sync.pendingProgressDeletes;
  if (progressDeletes !== undefined && !Array.isArray(progressDeletes)) fail("sync.pendingProgressDeletes", "Debe ser una lista.");
  const pendingProgressDeletes = Array.isArray(progressDeletes) ? progressDeletes.map((value, index) => {
    const path = `sync.pendingProgressDeletes[${index}]`;
    if (!object(value)) { fail(path, "El borrado no es un objeto."); return { kind: "discovery" as const, itemIndex: 0 }; }
    return kindIndex(value, path);
  }) : [];
  const patchInput = sync.profilePatch;
  if (patchInput !== undefined && !object(patchInput)) fail("sync.profilePatch", "Debe ser un objeto.");
  const patch: PendingProfilePatch = {};
  if (object(patchInput)) {
    for (const [key, value] of Object.entries(patchInput)) {
      const path = `sync.profilePatch.${key}`;
      if (key === "lastCompassEmotion") patch.lastCompassEmotion = text(value, path, 200);
      else if (key === "timezone") { patch.timezone = text(value, path, 200); try { new Intl.DateTimeFormat("en", { timeZone: patch.timezone }).format(0); } catch { fail(path, "Zona horaria no reconocida."); } }
      else if (key === "timezoneManual") patch.timezoneManual = bool(value, path, false);
      else if (key === "presenceDaysCount") patch.presenceDaysCount = integer(value, 0, 2147483647, path);
      else if (key === "currentRhythmCount") patch.currentRhythmCount = integer(value, 0, 2147483647, path);
      else if (key === "lastActiveDate") { if (value === null || isLocalDate(value)) patch.lastActiveDate = value; else fail(path, "Fecha local inválida."); }
      else if (key === "giftUnlockedAt") patch.giftUnlockedAt = nullableTimestamp(value, path);
      else if (key === "reminderEnabled") patch.reminderEnabled = bool(value, path, false);
      else fail(path, "Campo no permitido en una actualización de perfil.");
    }
  }
  if (input.syncedUserIds !== undefined && !Array.isArray(input.syncedUserIds)) fail("syncedUserIds", "Debe ser una lista.");
  const syncedUserIds = Array.isArray(input.syncedUserIds) ? input.syncedUserIds.map((value, index) => uuid(value, `syncedUserIds[${index}]`)) : [];
  const data: AppData = {
    version: 2, progress, practiceSessions, journalEntries, assessments, profile,
    lastCompassEmotion: text(input.lastCompassEmotion, "lastCompassEmotion", 200, defaults.lastCompassEmotion), giftUnlockedAt: nullableTimestamp(input.giftUnlockedAt, "giftUnlockedAt"), syncedUserIds,
    sync: { pendingJournalDeletes, pendingProgressDeletes, clearAll: bool(sync.clearAll, "sync.clearAll", false), profilePatch: patch },
  };
  return issues.length ? { ok: false, issues, original: input } : { ok: true, data, warnings, original: input };
}

/** The wrapper stays available to the caller, including drafts and pending operations. */
export function parseAppDataExport(raw: string, defaults: AppData): DataValidation & { envelope?: Record<string, unknown> } {
  if (new TextEncoder().encode(raw).length > 50 * 1024 * 1024) return { ok: false, issues: [{ path: "file", reason: "La copia supera 50 MiB. Conserva el archivo y pide ayuda para restaurarlo por partes." }], original: raw };
  let value: unknown;
  try { value = JSON.parse(raw); } catch { return { ok: false, issues: [{ path: "file", reason: "No es un archivo JSON válido. Conserva el original." }], original: raw }; }
  if (object(value) && own(value, "app") && value.app !== "Enfoca Tu Ser") return { ok: false, issues: [{ path: "app", reason: "La copia pertenece a otra aplicación." }], original: value };
  const content = object(value) && own(value, "data") ? value.data : value;
  return { ...validateAppData(content, defaults, { source: "import", enforceWriteLimits: true }), envelope: object(value) ? value : undefined };
}

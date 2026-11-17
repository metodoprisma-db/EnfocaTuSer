import {
  LEGACY_LOCAL_STORAGE_KEY,
  LOCAL_STORAGE_KEY,
} from "@/lib/constants";
import {
  accountStorageKey,
  claimGuestRecord,
  completeGuestRecord,
  guestStorageKey,
  legacyClaimsForUser,
  migrationStorageKey,
  writeGuestRecord,
  writeMigratedGuestRecord,
  writeMigratedRecord,
  writeScopedRecord,
} from "@/lib/storage-scope";
import type { AppData, UserProfile } from "@/types/app";
import { validateAppData } from "@/lib/data-validation";

function localDate() {
  const parts = new Intl.DateTimeFormat("en", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const values = Object.fromEntries(parts.map((part) => [part.type, part.value]));
  return `${values.year}-${values.month}-${values.day}`;
}

export function createDefaultProfile(): UserProfile {
  return {
    email: null,
    billingEmail: null,
    displayName: null,
    role: "user",
    timezone: null,
    timezoneManual: false,
    presenceDaysCount: 1,
    currentRhythmCount: 1,
    lastActiveDate: localDate(),
    planType: "free_beta",
    subscriptionStatus: "active",
    accessUntil: null,
    reminderEnabled: false,
  };
}

export function createEmptyData(): AppData {
  return {
    version: 2,
    progress: [],
    practiceSessions: [],
    journalEntries: [],
    assessments: [],
    profile: createDefaultProfile(),
    lastCompassEmotion: "Temor",
    giftUnlockedAt: null,
    syncedUserIds: [],
    sync: {
      pendingJournalDeletes: [],
      pendingProgressDeletes: [],
      clearAll: false,
      profilePatch: {},
    },
  };
}

export function createId() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }

  throw new Error("Este navegador necesita un contexto seguro para generar identificadores únicos.");
}

function normalizeData(parsed: unknown): AppData {
  const result = validateAppData(parsed, createEmptyData(), { source: "legacy" });
  if (!result.ok) {
    throw new Error(`No pudimos leer los datos guardados (${result.issues[0]?.path ?? "data"}). Conservamos el original en este navegador para recuperarlo.`);
  }
  return result.data;
}

function readJsonRecord(key: string): unknown {
  let raw: string | null;
  try { raw = window.localStorage.getItem(key); }
  catch { throw new Error("No pudimos leer el almacenamiento de este navegador. Tus datos existentes no se modificaron."); }
  if (raw === null) return undefined;
  try { return JSON.parse(raw) as unknown; }
  catch { throw new Error("Hay datos guardados que no pudimos leer. Conservamos el original en este navegador para recuperarlo."); }
}

function readLegacyData() {
  if (typeof window === "undefined") return null;
  const primary = readJsonRecord(LOCAL_STORAGE_KEY);
  const stored = primary === undefined ? readJsonRecord(LEGACY_LOCAL_STORAGE_KEY) : primary;
  return stored === undefined ? null : normalizeData(stored);
}

export function readGuestData(): AppData {
  if (typeof window === "undefined") return createEmptyData();
  const stored = readJsonRecord(guestStorageKey());
  if (stored !== undefined) {
    if (!stored || typeof stored !== "object" || Array.isArray(stored)) throw new Error("El espacio invitado necesita revisión. Conservamos el original.");
    if ("active" in stored && "claims" in stored && Array.isArray(stored.claims)) {
      return stored.active === null ? createEmptyData() : normalizeData(stored.active);
    }
    if ("data" in stored && "claimedBy" in stored) return stored.claimedBy ? createEmptyData() : normalizeData(stored.data);
    throw new Error("El espacio invitado tiene un formato no reconocido. Conservamos el original.");
  }

  const legacy = readLegacyData();
  if (legacy && legacy.syncedUserIds.length === 0) {
    writeMigratedGuestRecord(
      window.localStorage,
      legacy,
      [],
    );
    return legacy;
  }
  return createEmptyData();
}

export function readUserData(userId: string): AppData {
  if (typeof window === "undefined") return createEmptyData();
  const stored = readJsonRecord(accountStorageKey(userId));
  if (stored !== undefined) {
    const data = normalizeData(stored);
    if (data.syncedUserIds.some((identity) => identity !== userId)) throw new Error("La copia anterior contiene identidades distintas. Conservamos el original y no lo asignamos a esta cuenta.");
    return data;
  }

  const legacy = readLegacyData();
  if (legacy && legacy.syncedUserIds.length > 1) throw new Error("La copia anterior contiene más de una identidad. Conservamos el original para revisión y no lo asignamos a ninguna cuenta.");
  if (
    legacy &&
    legacy.syncedUserIds.length === 1 &&
    legacy.syncedUserIds[0] === userId
  ) {
    writeMigratedRecord(
      window.localStorage,
      accountStorageKey(userId),
      legacy,
      [],
    );
    return legacy;
  }
  return createEmptyData();
}

/** Preserves all legacy source keys. Only the matching authenticated identity
 * may archive these copies for review or an explicitly confirmed import. */
export function readLegacyUserClaims(userId: string): AppData[] {
  if (typeof window === "undefined" || !userId || userId === "guest") return [];
  return legacyClaimsForUser(userId, readJsonRecord(guestStorageKey()), readJsonRecord(migrationStorageKey(userId)))
    .map(normalizeData);
}

export function claimGuestDataForUser(userId: string) {
  if (typeof window === "undefined") return null;
  const record = claimGuestRecord<Partial<AppData>>(
    window.localStorage,
    userId,
  );
  return record ? normalizeData(record.data) : null;
}

export function completeGuestMigration(userId: string) {
  if (typeof window === "undefined") return false;
  return completeGuestRecord(window.localStorage, userId);
}

export function writeScopedData(data: AppData, userId: string | null) {
  if (typeof window === "undefined") return false;
  if (userId) {
    return writeScopedRecord(
      window.localStorage,
      accountStorageKey(userId),
      data,
    );
  }
  return writeGuestRecord(window.localStorage, data);
}

export function readLocalData() {
  return readGuestData();
}

export function writeLocalData(data: AppData) {
  return writeScopedData(data, null);
}

export function exportLocalData(data: AppData, details: Record<string, unknown> = {}) {
  if (typeof window === "undefined") return;

  const blob = new Blob(
    [
      JSON.stringify(
        {
          app: "Enfoca Tu Ser",
          exportedAt: new Date().toISOString(),
          data,
          ...details,
        },
        null,
        2,
      ),
    ],
    { type: "application/json;charset=utf-8" },
  );
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = "mi-diario-enfoca-tu-ser.json";
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}

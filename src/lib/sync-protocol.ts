import type { AppData, JournalEntry, PracticeSession, ProgressEntry, UserAssessment } from "../types/app.ts";

export type OperationType = "putJournal" | "putPractice" | "putProgress" | "putAssessment" | "deleteJournal" | "deleteProgress" | "clearContent" | "resetProgress" | "profile";
export interface SyncOperation {
  id: string;
  type: OperationType;
  record: Record<string, unknown>;
  expectedRevision?: number;
}
export interface Conflict { operation: SyncOperation; reason: string }
export interface LocalRecord {
  identity: string;
  data: AppData;
  epoch: number | null;
  revision: number;
  pending: SyncOperation[];
  conflicts: Conflict[];
  legacy: boolean;
  recovery: AppData | null;
  legacyClaims?: AppData[];
  claimedBy?: string;
  draftsCopied?: boolean;
  guestImportSource?: AppData[];
}

export function freshRecord(identity: string, data: AppData): LocalRecord {
  return { identity, data, epoch: null, revision: 0, pending: [], conflicts: [], legacy: true, recovery: null };
}

const equal = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const progressKey = (p: {kind: string; itemIndex: number}) => `${p.kind}:${p.itemIndex}`;
const PROFILE_FIELDS = ["displayName", "timezone", "timezoneManual", "presenceDaysCount", "currentRhythmCount", "lastActiveDate", "reminderEnabled"] as const;

// Derive only the user's changes, never upload the downloaded cache.
export function operationsBetween(before: AppData, after: AppData, revision: number, id: () => string): SyncOperation[] {
  const operations: SyncOperation[] = [];
  const add = (type: OperationType, record: object) => operations.push({ id: id(), type, record: { ...record, ...(type === "putProgress" ? {restore: true} : {}) }, ...(["putAssessment", "profile", "putProgress"].includes(type) ? { expectedRevision: revision } : {}) });
  for (const [field, type, key] of [
    ["practiceSessions", "putPractice", (e: {id: string}) => e.id],
    ["journalEntries", "putJournal", (e: {id: string}) => e.id],
    ["progress", "putProgress", progressKey],
    ["assessments", "putAssessment", (e: {stage: string}) => e.stage],
  ] as const) {
    const old = new Map(before[field].map((e) => [(key as (e: never) => string)(e as never), e]));
    for (const entry of after[field]) {
      if (!equal(old.get((key as (e: never) => string)(entry as never)), entry)) add(type, entry);
    }
  }
  for (const entry of before.journalEntries) {
    if (!after.journalEntries.some((p) => p.id === entry.id)) add("deleteJournal", {id: entry.id});
  }
  for (const entry of before.progress) {
    if (!after.progress.some((p) => progressKey(p) === progressKey(entry))) add("deleteProgress", {kind: entry.kind, itemIndex: entry.itemIndex});
  }
  const profile: Record<string, unknown> = {};
  for (const key of PROFILE_FIELDS) {
    if (!equal(before.profile[key], after.profile[key])) profile[key] = after.profile[key];
  }
  if (before.lastCompassEmotion !== after.lastCompassEmotion) profile.lastCompassEmotion = after.lastCompassEmotion;
  if (before.giftUnlockedAt !== after.giftUnlockedAt) profile.giftUnlockedAt = after.giftUnlockedAt;
  if (Object.keys(profile).length) add("profile", profile);
  return operations;
}

export function replayOperations(source: AppData, operations: SyncOperation[]): AppData {
  let data = structuredClone(source);
  for (const op of operations) {
    const r = op.record;
    switch (op.type) {
      case "putJournal": data.journalEntries = [...data.journalEntries.filter((e) => e.id !== r.id), r as unknown as JournalEntry]; break;
      case "putPractice": data.practiceSessions = [...data.practiceSessions.filter((e) => e.id !== r.id), r as unknown as PracticeSession]; break;
      case "putProgress": data.progress = [...data.progress.filter((e) => progressKey(e) !== progressKey(r as unknown as ProgressEntry)), r as unknown as ProgressEntry]; break;
      case "putAssessment": data.assessments = [...data.assessments.filter((e) => e.stage !== r.stage), r as unknown as UserAssessment]; break;
      case "deleteJournal": {
        const practiceId = data.journalEntries.find((e) => e.id === r.id)?.practiceSessionId;
        data.journalEntries = data.journalEntries.filter((e) => e.id !== r.id && (!practiceId || e.practiceSessionId !== practiceId));
        if (practiceId) data.practiceSessions = data.practiceSessions.filter((e) => e.id !== practiceId);
        break;
      }
      case "deleteProgress": data.progress = data.progress.filter((e) => progressKey(e) !== progressKey(r as unknown as ProgressEntry)); break;
      case "resetProgress": data.progress = []; data.giftUnlockedAt = null; break;
      case "clearContent": data = {
        ...data, journalEntries: [], practiceSessions: [], progress: [], assessments: [],
        giftUnlockedAt: null, lastCompassEmotion: "Temor",
        profile: { ...data.profile, displayName: null, timezone: null, timezoneManual: false,
          presenceDaysCount: 1, currentRhythmCount: 1, lastActiveDate: null, reminderEnabled: false },
        sync: { pendingJournalDeletes: [], pendingProgressDeletes: [], clearAll: false, profilePatch: {} },
      }; break;
      case "profile": {
        const { lastCompassEmotion, giftUnlockedAt, ...profile } = r;
        data.profile = { ...data.profile, ...profile };
        if (typeof lastCompassEmotion === "string") data.lastCompassEmotion = lastCompassEmotion;
        if (typeof giftUnlockedAt === "string" || giftUnlockedAt === null) data.giftUnlockedAt = giftUnlockedAt;
      }
    }
  }
  return data;
}

export function reconcileRecord(record: LocalRecord, remote: AppData, status: {epoch: number; revision: number}, applied: string[], rejected: Array<{operationId: string; reason: string}> = []): LocalRecord {
  if (status.revision < record.revision) return record;
  const ack = new Set(applied);
  const errors = new Map(rejected.map((e) => [e.operationId, e.reason]));
  const epochChanged = record.epoch !== null && record.epoch !== status.epoch;
  const conflicts = [...record.conflicts];
  const pending = record.pending.filter((op) => {
    if (ack.has(op.id)) return false;
    const reason = errors.get(op.id) ?? (epochChanged ? "epoch_mismatch" : undefined);
    if (reason) { conflicts.push({operation: op, reason}); return false; }
    return true;
  });
  return { ...record, data: replayOperations(remote, pending), epoch: status.epoch, revision: status.revision, pending, conflicts, legacy: false };
}

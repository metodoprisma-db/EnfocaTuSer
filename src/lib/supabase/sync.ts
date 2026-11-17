import type { SupabaseClient } from "@supabase/supabase-js";

import { JOURNAL_PAGE_SIZE } from "../constants.ts";
import {
  createJournalPage,
  type JournalCursor,
} from "../journal-pagination.ts";
import type {
  AppAnnouncement,
  AppData,
  JournalEntry,
  PracticeSession,
  ProgressEntry,
  UserAssessment,
} from "../../types/app.ts";

function mapProgress(row: {
  id: string;
  item_type: "discovery" | "extra";
  item_index: number;
  completed_at: string;
}): ProgressEntry {
  return {
    id: row.id,
    kind: row.item_type,
    itemIndex: row.item_index,
    completedAt: row.completed_at,
  };
}

function mapPractice(row: {
  id: string;
  feeling: string;
  situation: string | null;
  body_place: string | null;
  thoughts_released: string[];
  intensity_before: number;
  intensity_after: number;
  release_note: string | null;
  created_at: string;
}): PracticeSession {
  return {
    id: row.id,
    feeling: row.feeling,
    situation: row.situation ?? "",
    bodyPlace: row.body_place ?? "",
    thoughtsReleased: row.thoughts_released ?? [],
    intensityBefore: row.intensity_before,
    intensityAfter: row.intensity_after,
    releaseNote: row.release_note ?? "",
    createdAt: row.created_at,
  };
}

function mapJournal(row: {
  id: string;
  entry_type: JournalEntry["entryType"];
  item_index: number | null;
  title: string;
  content: string;
  practice_session_id: string | null;
  created_at: string;
}): JournalEntry {
  return {
    id: row.id,
    entryType: row.entry_type,
    itemIndex: row.item_index,
    title: row.title,
    content: row.content,
    practiceSessionId: row.practice_session_id,
    createdAt: row.created_at,
  };
}

function mapAssessment(row: {
  id: string;
  stage: UserAssessment["stage"];
  calm_score: number;
  self_kindness_score: number;
  clarity_score: number;
  peace_score: number;
  reflection_note: string | null;
  created_at: string;
}): UserAssessment {
  return {
    id: row.id,
    stage: row.stage,
    calmScore: row.calm_score,
    selfKindnessScore: row.self_kindness_score,
    clarityScore: row.clarity_score,
    peaceScore: row.peace_score,
    reflectionNote: row.reflection_note ?? "",
    createdAt: row.created_at,
  };
}

function throwIfError(error: { message: string; code?: string } | null) {
  if (error) {
    throw Object.assign(new Error(error.message), {code: error.code});
  }
}

export async function readSyncStatus(client: SupabaseClient, userId: string) {
  const {data, error} = await client.rpc("beta_sync_status", {p_owner_id: userId});
  throwIfError(error);
  if (!data || !Number.isSafeInteger(data.epoch) || !Number.isSafeInteger(data.revision)) throw new Error("Falta preparar la sincronización beta en el servidor.");
  return data as {epoch: number; revision: number};
}

async function readAllRows(client: SupabaseClient, table: string, columns: string, userId: string) {
  const rows: Record<string, unknown>[] = [];
  let cursor: string | null = null;
  // UUID cursor: independent of API max_rows and of client clocks.
  for (;;) {
    let query = client.from(table).select(columns).eq("user_id", userId).order("id", {ascending: true}).limit(200);
    if (cursor) query = query.gt("id", cursor);
    const {data, error} = await query;
    throwIfError(error);
    if (!data?.length) return rows;
    const page = data as unknown as Array<Record<string, unknown>>;
    rows.push(...page);
    const next = String(page[page.length - 1].id);
    if (next === cursor) throw new Error("No pudimos completar la descarga de datos.");
    cursor = next;
  }
}

export async function downloadAccountData(client: SupabaseClient, userId: string, local: AppData) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const before = await readSyncStatus(client, userId);
    const [progress, practices, journal, assessments, profileResult] = await Promise.all([
      readAllRows(client, "user_progress", "id,item_type,item_index,completed_at", userId),
      readAllRows(client, "practice_sessions", "id,feeling,situation,body_place,thoughts_released,intensity_before,intensity_after,release_note,created_at", userId),
      readAllRows(client, "journal_entries", "id,entry_type,item_index,title,content,practice_session_id,created_at", userId),
      readAllRows(client, "user_assessments", "id,stage,calm_score,self_kindness_score,clarity_score,peace_score,reflection_note,created_at", userId),
      client.from("profiles").select("email,billing_email,display_name,role,last_compass_emotion,timezone,timezone_manual,presence_days_count,current_rhythm_count,last_active_date,gift_unlocked_at,plan_type,subscription_status,access_until,reminder_enabled").eq("id", userId).single(),
    ]);
    throwIfError(profileResult.error);
    const after = await readSyncStatus(client, userId);
    if (before.revision !== after.revision || before.epoch !== after.epoch) continue;
    const p = profileResult.data;
    if (!p) throw new Error("No encontramos el perfil de esta cuenta.");
    const data: AppData = {
      ...local,
      progress: progress.map((r) => mapProgress(r as Parameters<typeof mapProgress>[0])),
      practiceSessions: practices.map((r) => mapPractice(r as Parameters<typeof mapPractice>[0])),
      journalEntries: journal.map((r) => mapJournal(r as Parameters<typeof mapJournal>[0])),
      assessments: assessments.map((r) => mapAssessment(r as Parameters<typeof mapAssessment>[0])),
      profile: { email: p.email, billingEmail: p.billing_email, displayName: p.display_name, role: p.role === "admin" ? "admin" : "user", timezone: p.timezone, timezoneManual: p.timezone_manual, presenceDaysCount: p.presence_days_count, currentRhythmCount: p.current_rhythm_count, lastActiveDate: p.last_active_date, planType: p.plan_type, subscriptionStatus: p.subscription_status, accessUntil: p.access_until, reminderEnabled: p.reminder_enabled },
      lastCompassEmotion: p.last_compass_emotion,
      giftUnlockedAt: p.gift_unlocked_at,
      syncedUserIds: [userId],
      sync: { pendingJournalDeletes: [], pendingProgressDeletes: [], clearAll: false, profilePatch: {} },
    };
    return {data, status: after};
  }
  throw new Error("Tus datos cambiaron durante la descarga. Inténtalo de nuevo.");
}

// The outbox, not the downloaded snapshot, is the only write source.
export async function syncDataWithSupabase(client: SupabaseClient, userId: string, local: AppData, operations: import("../sync-protocol").SyncOperation[] = [], epoch: number | null = null, knownRevision: number | null = null) {
  const initial = await readSyncStatus(client, userId);
  if (!operations.length && knownRevision === initial.revision && epoch === initial.epoch) {
    return {data: local, status: initial, applied: [] as string[], conflicts: [] as Array<{operationId: string; reason: string}>, journalPage: createJournalPage(local.journalEntries, JOURNAL_PAGE_SIZE)};
  }
  let applied: string[] = [];
  let conflicts: Array<{operationId: string; reason: string}> = [];
  if (operations.length) {
    const {data, error} = await client.rpc("beta_apply_operations", {p_operations: operations, p_epoch: epoch ?? initial.epoch, p_owner_id: userId});
    throwIfError(error);
    applied = data.applied ?? [];
    conflicts = data.conflicts ?? [];
  }
  const result = await downloadAccountData(client, userId, local);
  return {...result, applied, conflicts, journalPage: createJournalPage(result.data.journalEntries, JOURNAL_PAGE_SIZE)};
}

export async function loadCurrentAnnouncement(client: SupabaseClient) {
  const { data, error } = await client
    .from("app_announcements")
    .select(
      "id,title,message,cta_label,cta_url,variant,starts_at,ends_at",
    )
    .order("starts_at", { ascending: false })
    .limit(1)
    .maybeSingle();

  throwIfError(error);
  if (!data) return null;

  return {
    id: data.id,
    title: data.title,
    message: data.message,
    ctaLabel: data.cta_label,
    ctaUrl: data.cta_url,
    variant: data.variant,
    startsAt: data.starts_at,
    endsAt: data.ends_at,
  } as AppAnnouncement;
}

export async function loadOlderJournalEntries(
  client: SupabaseClient,
  userId: string,
  cursor: JournalCursor,
) {
  const filter =
    "created_at.lt." +
    cursor.createdAt +
    ",and(created_at.eq." +
    cursor.createdAt +
    ",id.lt." +
    cursor.id +
    ")";
  const { data, error } = await client
    .from("journal_entries")
    .select(
      "id,entry_type,item_index,title,content,practice_session_id,created_at",
    )
    .eq("user_id", userId)
    .or(filter)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(JOURNAL_PAGE_SIZE + 1);

  throwIfError(error);
  return createJournalPage(
    (data ?? []).map(mapJournal),
    JOURNAL_PAGE_SIZE,
  );
}

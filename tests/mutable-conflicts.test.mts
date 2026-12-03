import assert from "node:assert/strict";
import test from "node:test";
import "fake-indexeddb/auto";

import { readSpace, saveChange } from "../src/lib/local-repository.ts";
import { operationsBetween, replayOperations } from "../src/lib/sync-protocol.ts";
import type { AppData, UserAssessment } from "../src/types/app.ts";

function empty(): AppData {
  return { version: 2, progress: [], practiceSessions: [], journalEntries: [], assessments: [], profile: { email: null, billingEmail: null, displayName: null, role: "user", timezone: null, timezoneManual: false, presenceDaysCount: 1, currentRhythmCount: 1, lastActiveDate: null, planType: "free_beta", subscriptionStatus: "active", accessUntil: null, reminderEnabled: false }, lastCompassEmotion: "Temor", giftUnlockedAt: null, syncedUserIds: [], sync: { pendingJournalDeletes: [], pendingProgressDeletes: [], clearAll: false, profilePatch: {} } };
}
const id = () => crypto.randomUUID();
const assessment = (score: number): UserAssessment => ({ id: id(), stage: "initial", calmScore: score, selfKindnessScore: score, clarityScore: score, peaceScore: score, reflectionNote: "Una reflexión sintética", createdAt: new Date().toISOString() });

test("dos pestañas que editan la misma fotografía conservan ambas versiones", async () => {
  const seed = empty(), identity = id(), first = assessment(3), second = assessment(8);
  await Promise.all([
    saveChange(identity, seed, { ...seed, assessments: [first] }, id),
    saveChange(identity, seed, { ...seed, assessments: [second] }, id),
  ]);
  const stored = await readSpace(identity, seed);
  assert.equal(stored.pending.length, 1);
  assert.equal(stored.conflicts.length, 1);
  assert.equal(stored.conflicts[0].reason, "revision_conflict");
  assert.deepEqual(new Set([stored.data.assessments[0].calmScore, stored.conflicts[0].operation.record.calmScore]), new Set([3, 8]));
});

test("campos distintos de perfil se combinan y una edición simultánea del mismo campo se conserva como conflicto", async () => {
  const seed = empty(), identity = id();
  await Promise.all([
    saveChange(identity, seed, { ...seed, profile: { ...seed.profile, timezone: "UTC" } }, id),
    saveChange(identity, seed, { ...seed, profile: { ...seed.profile, displayName: "Primera versión" } }, id),
  ]);
  const combined = await readSpace(identity, seed);
  assert.equal(combined.data.profile.timezone, "UTC");
  assert.equal(combined.data.profile.displayName, "Primera versión");
  assert.equal(combined.conflicts.length, 0);
  const conflicted = await saveChange(identity, seed, { ...seed, profile: { ...seed.profile, displayName: "Segunda versión" } }, id);
  assert.equal(conflicted.data.profile.displayName, "Primera versión");
  assert.equal(conflicted.conflicts.at(-1)?.operation.record.displayName, "Segunda versión");
});

test("una edición posterior basada en la versión actual sí reemplaza su fotografía", async () => {
  const seed = empty(), identity = id();
  const first = await saveChange(identity, seed, { ...seed, assessments: [assessment(3)] }, id);
  const next = await saveChange(identity, first.data, { ...first.data, assessments: [assessment(9)] }, id);
  assert.equal(next.data.assessments[0].calmScore, 9);
  assert.equal(next.conflicts.length, 0);
});

test("las operaciones de perfil derivan cambios permitidos y excluyen roles y derechos", () => {
  const seed = empty();
  const changed = { ...seed, lastCompassEmotion: "Paz", giftUnlockedAt: "2026-11-17T12:00:00Z", profile: { ...seed.profile, role: "admin" as const, planType: "lifetime" as const, email: "untrusted@example.test", presenceDaysCount: 2, timezone: "UTC", lastActiveDate: "2026-11-17" } };
  const operations = operationsBetween(seed, changed, 5, id);
  assert.equal(operations.length, 1);
  assert.deepEqual(operations[0].record, { timezone: "UTC", presenceDaysCount: 2, lastActiveDate: "2026-11-17", lastCompassEmotion: "Paz", giftUnlockedAt: "2026-11-17T12:00:00Z" });
  assert.equal(operations[0].expectedRevision, 5);
});

test("borrar contenido invitado retira campos personales y cola heredada, conserva acceso", () => {
  const seed = empty();
  const existing = { ...seed, profile: { ...seed.profile, displayName: "Privado", timezone: "UTC", reminderEnabled: true, presenceDaysCount: 9, currentRhythmCount: 4, lastActiveDate: "2026-11-17" }, sync: { ...seed.sync, profilePatch: { timezone: "UTC" } } };
  const cleared = replayOperations(existing, [{ id: id(), type: "clearContent", record: {} }]);
  assert.equal(cleared.profile.displayName, null);
  assert.equal(cleared.profile.timezone, null);
  assert.equal(cleared.profile.lastActiveDate, null);
  assert.equal(cleared.profile.reminderEnabled, false);
  assert.equal(cleared.profile.presenceDaysCount, 1);
  assert.equal(cleared.profile.planType, "free_beta");
  assert.deepEqual(cleared.sync.profilePatch, {});
});

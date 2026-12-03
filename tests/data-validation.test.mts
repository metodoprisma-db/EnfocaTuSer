import assert from "node:assert/strict";
import test from "node:test";

import { isLocalDate, isTimestamp, parseAppDataExport, validateAppData } from "../src/lib/data-validation.ts";
import type { AppData } from "../src/types/app.ts";

const rowId = "00000000-0000-4000-8000-000000000001";
const secondId = "00000000-0000-4000-8000-000000000002";
const timestamp = "2026-11-17T14:05:00.000Z";
function empty(): AppData {
  return {
    version: 2, progress: [], practiceSessions: [], journalEntries: [], assessments: [], lastCompassEmotion: "Temor", giftUnlockedAt: null, syncedUserIds: [],
    profile: { email: null, billingEmail: null, displayName: null, role: "user", timezone: null, timezoneManual: false, presenceDaysCount: 1, currentRhythmCount: 1, lastActiveDate: null, planType: "free_beta", subscriptionStatus: "active", accessUntil: null, reminderEnabled: false },
    sync: { pendingJournalDeletes: [], pendingProgressDeletes: [], clearAll: false, profilePatch: {} },
  };
}
function sample(): AppData {
  return {
    ...empty(),
    progress: [{ id: rowId, kind: "discovery", itemIndex: 0, completedAt: timestamp }],
    practiceSessions: [{ id: rowId, feeling: "Calma", situation: "Una situación", bodyPlace: "Pecho", thoughtsReleased: ["Pedir ayuda"], intensityBefore: 5, intensityAfter: 5, releaseNote: "Mi nota", createdAt: timestamp }],
    journalEntries: [{ id: rowId, entryType: "practice", itemIndex: null, title: "Una nota", content: "Texto privado", practiceSessionId: rowId, createdAt: timestamp }],
    assessments: [{ id: rowId, stage: "initial", calmScore: 1, selfKindnessScore: 10, clarityScore: 4, peaceScore: 5, reflectionNote: "Nota inicial", createdAt: timestamp }],
  };
}

test("los datos v2 válidos conservan IDs, textos, fechas y cola sin mutar el origen", () => {
  const input = sample();
  input.sync.pendingJournalDeletes = [secondId];
  input.sync.profilePatch = { timezone: "America/Argentina/Buenos_Aires", timezoneManual: true, lastActiveDate: "2026-11-17" };
  const original = JSON.stringify(input);
  const result = validateAppData(input, empty());
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.data, input);
  assert.equal(JSON.stringify(input), original);
});

test("la migración v1 completa campos posteriores sin cambiar datos originales", () => {
  const input = { version: 1, progress: sample().progress, practiceSessions: [], journalEntries: [{ id: rowId, title: "Nota heredada", content: "Texto original", createdAt: timestamp }] };
  const result = validateAppData(input, empty(), { source: "legacy" });
  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.data.version, 2);
  assert.deepEqual(result.data.progress, input.progress);
  assert.equal(result.data.journalEntries[0].entryType, "free");
  assert.equal(result.data.journalEntries[0].practiceSessionId, null);
  assert.deepEqual(result.data.assessments, []);
  assert.strictEqual(result.original, input);
});

test("una fila inválida rechaza el conjunto sin filtrar ni borrar las demás", () => {
  const input = sample();
  input.journalEntries.push({ ...input.journalEntries[0], id: "malformado" });
  const result = validateAppData(input, empty());
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.issues.some((issue) => issue.path === "journalEntries[1].id"));
  assert.strictEqual(result.original, input);
  assert.equal(input.journalEntries.length, 2);
});

test("los duplicados ambiguos se conservan como error para revisión", () => {
  const input = sample();
  input.progress.push({ ...input.progress[0], id: secondId });
  const result = validateAppData(input, empty());
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.issues.some((issue) => issue.path === "progress"));
  assert.equal(input.progress.length, 2);
});

test("valida índices, enteros, escalas y cambios de perfil permitidos", () => {
  const input = sample();
  input.progress[0].itemIndex = 15;
  input.practiceSessions[0].intensityBefore = 4.5;
  input.assessments[0].peaceScore = 0;
  Object.assign(input.sync.profilePatch, { role: "admin" });
  const result = validateAppData(input, empty());
  assert.equal(result.ok, false);
  if (!result.ok) {
    for (const path of ["progress[0].itemIndex", "practiceSessions[0].intensityBefore", "assessments[0].peaceScore", "sync.profilePatch.role"]) assert.ok(result.issues.some((issue) => issue.path === path));
  }
});

test("las fechas imposibles y el texto interpretable como fecha no son timestamps", () => {
  assert.equal(isTimestamp("1"), false);
  assert.equal(isTimestamp("2026-02-30T12:00:00Z"), false);
  assert.equal(isTimestamp("2026-11-17T25:00:00Z"), false);
  assert.equal(isTimestamp("2026-11-17T12:00:00.123456+00:00"), true);
  assert.equal(isLocalDate("2026-02-30"), false);
  assert.equal(isLocalDate("2024-02-29"), true);
});

test("el contenido histórico extenso se conserva y las nuevas importaciones informan el límite", () => {
  const input = sample();
  input.journalEntries[0].content = "á".repeat(20001);
  const historical = validateAppData(input, empty(), { source: "legacy" });
  assert.equal(historical.ok, true);
  if (historical.ok) {
    assert.equal(historical.data.journalEntries[0].content.length, 20001);
    assert.equal(historical.warnings.length, 1);
  }
  const imported = validateAppData(input, empty(), { source: "import", enforceWriteLimits: true });
  assert.equal(imported.ok, false);
  assert.equal(input.journalEntries[0].content.length, 20001);
});

test("la restauración valida toda la copia y conserva borradores y pendientes en el sobre", () => {
  const envelope = { app: "Enfoca Tu Ser", data: sample(), drafts: { "enfoca-tu-ser:journal-draft:guest": "texto" }, pending: [{ id: secondId }] };
  const result = parseAppDataExport(JSON.stringify(envelope), empty());
  assert.equal(result.ok, true);
  assert.deepEqual(result.envelope?.drafts, envelope.drafts);
  assert.deepEqual(result.envelope?.pending, envelope.pending);
  assert.equal(parseAppDataExport('{"app": "otra", "data": {}}', empty()).ok, false);
  assert.equal(parseAppDataExport("{incompleto", empty()).ok, false);
});

test("una versión futura o una estructura vacía no se sustituye por una cuenta vacía", () => {
  assert.equal(validateAppData({ ...sample(), version: 3 }, empty()).ok, false);
  assert.equal(validateAppData({}, empty()).ok, false);
  assert.equal(validateAppData({ ...sample(), journalEntries: "texto" }, empty()).ok, false);
  assert.equal(validateAppData({ ...sample(), profile: { ...empty().profile, timezone: "No/Existe" } }, empty()).ok, false);
});

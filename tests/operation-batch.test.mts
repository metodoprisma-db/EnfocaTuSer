import assert from "node:assert/strict";
import test from "node:test";
import { selectOperationBatch } from "../src/lib/operation-batch.ts";
import { assessmentArchiveParts } from "../src/lib/assessment-archive.ts";
import type { SyncOperation } from "../src/lib/sync-protocol.ts";

const op = (type: SyncOperation["type"] = "putJournal", content = "contenido"): SyncOperation => ({id: crypto.randomUUID(), type, record: {content}});
test("lotes respetan bytes UTF8 y cantidad sin perder el resto pendiente", () => {
  const pending = Array.from({length: 200}, () => op("putJournal", "🦋".repeat(20000)));
  const batch = selectOperationBatch(pending);
  assert.ok(new TextEncoder().encode(JSON.stringify(batch)).length < 900000);
  assert.ok(batch.length < 100 && batch.length > 0);
  assert.equal(pending.length, 200);
  assert.equal(selectOperationBatch(Array.from({length: 101}, () => op())).length, 100);
});
test("un reset es una barrera separada y un elemento imposible no se descarta", () => {
  const first = op(), reset = op("resetProgress"), last = op();
  assert.deepEqual(selectOperationBatch([first, reset, last]), [first]);
  assert.deepEqual(selectOperationBatch([reset, last]), [reset]);
  assert.throws(() => selectOperationBatch([op("putJournal", "x".repeat(1000))], 100), /supera/);
});
test("fotografía máxima se archiva por partes completas sin truncar Unicode", () => {
  const assessment = {id: crypto.randomUUID(), stage: "initial" as const, calmScore: 5, selfKindnessScore: 5, clarityScore: 5, peaceScore: 5, reflectionNote: "🦋".repeat(20000), createdAt: "2026-11-17T12:00:00Z"};
  const parts = assessmentArchiveParts(assessment, "Copia");
  assert.ok(parts.length > 1);
  assert.ok(parts.every((part) => Array.from(part.content).length <= 20000));
  assert.deepEqual(JSON.parse(parts.map((part) => part.content).join("")), assessment);
});

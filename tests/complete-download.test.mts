import assert from "node:assert/strict";
import test from "node:test";
import type { SupabaseClient } from "@supabase/supabase-js";
import { downloadAccountData, syncDataWithSupabase } from "../src/lib/supabase/sync.ts";
import type { AppData } from "../src/types/app.ts";

const owner = "10000000-0000-4000-8000-000000000001";
const uuid = (n: number) => `30000000-0000-4000-8000-${n.toString().padStart(12, "0")}`;
const date = "2026-11-17T12:00:00Z";
function mockClient(changeRevision = false) {
  let statusReads = 0, pages = 0;
  const calls: Array<{name: string; args?: Record<string, unknown>}> = [];
  const tables: Record<string, Array<Record<string, unknown>>> = {
    journal_entries: Array.from({length: 65}, (_, n) => ({id: uuid(n + 1), user_id: owner, entry_type: "free", item_index: null, title: `Nota ${n}`, content: `Texto ${n}`, practice_session_id: null, created_at: date})),
    practice_sessions: Array.from({length: 1301}, (_, n) => ({id: uuid(n + 100), user_id: owner, feeling: "Paz", situation: "", body_place: "", thoughts_released: [], intensity_before: 1, intensity_after: 1, release_note: "", created_at: date})),
    user_progress: [], user_assessments: [],
    profiles: [{id: owner, email: "a@example.test", billing_email: null, display_name: null, role: "user", timezone: "UTC", timezone_manual: false, presence_days_count: 1, current_rhythm_count: 1, last_active_date: "2026-11-17", plan_type: "free_beta", subscription_status: "active", access_until: null, reminder_enabled: false, last_compass_emotion: "Temor", gift_unlocked_at: null}],
  };
  class Query {
    table: string; after = ""; maximum = 200; filters: Array<[string, unknown]> = [];
    constructor(table: string) { this.table = table; }
    select() { return this; }
    eq(field: string, value: unknown) { this.filters.push([field, value]); return this; }
    order() { return this; }
    limit(n: number) { this.maximum = n; return this; }
    gt(_field: string, value: string) { this.after = value; return this; }
    result() {
      pages++;
      return { data: tables[this.table].filter((row) => this.filters.every(([field, value]) => row[field] === value) && String(row.id) > this.after).sort((a, b) => String(a.id).localeCompare(String(b.id))).slice(0, Math.min(7, this.maximum)), error: null };
    }
    single() { return Promise.resolve({data: this.result().data[0], error: null}); }
    then(resolve: (result: ReturnType<Query["result"]>) => unknown, reject?: (error: unknown) => unknown) { return Promise.resolve(this.result()).then(resolve, reject); }
  }
  const client = {
    from: (table: string) => new Query(table),
    rpc: async (name: string, args?: Record<string, unknown>) => {
      calls.push({name, args});
      if (name === "beta_apply_operations") return {data: {epoch: 0, revision: 1, applied: (args?.p_operations as Array<{id: string}>).map((op) => op.id), conflicts: []}, error: null};
      return {data: {epoch: 0, revision: changeRevision ? ++statusReads : 1}, error: null};
    },
  } as unknown as SupabaseClient;
  return {client, calls, pages: () => pages};
}
// The server response supplies every profile/data field. An empty seed cannot
// accidentally make this test succeed by contributing a previously loaded page.
const seed = {version: 2, journalEntries: [], practiceSessions: [], progress: [], assessments: [], profile: {email: null, billingEmail: null, displayName: null, role: "user", timezone: null, timezoneManual: false, presenceDaysCount: 1, currentRhythmCount: 1, lastActiveDate: null, planType: "free_beta", subscriptionStatus: "active", accessUntil: null, reminderEnabled: false}, sync: {pendingJournalDeletes: [], pendingProgressDeletes: [], clearAll: false, profilePatch: {}}, lastCompassEmotion: "Temor", giftUnlockedAt: null, syncedUserIds: []} as AppData;

test("la descarga real pagina 65 notas y 1301 pausas aun con max_rows de siete", async () => {
  const mock = mockClient();
  const result = await downloadAccountData(mock.client, owner, seed);
  assert.equal(result.data.journalEntries.length, 65);
  assert.equal(result.data.practiceSessions.length, 1301);
  assert.equal(new Set(result.data.practiceSessions.map((p) => p.id)).size, 1301);
  assert.ok(mock.pages() > 190);
  assert.ok(mock.calls.every((call) => call.args?.p_owner_id === owner));
});

test("no confirma una exportación completa si el snapshot sigue cambiando", async () => {
  const mock = mockClient(true);
  await assert.rejects(downloadAccountData(mock.client, owner, seed), /cambiaron durante la descarga/);
});

test("sin cambios no se resube el cache; las escrituras llevan propietario explícito", async () => {
  const mock = mockClient();
  await syncDataWithSupabase(mock.client, owner, seed);
  assert.equal(mock.calls.filter((call) => call.name === "beta_apply_operations").length, 0);
  const operation = {id: uuid(5000), type: "deleteJournal" as const, record: {id: uuid(4)}};
  await syncDataWithSupabase(mock.client, owner, seed, [operation], 0);
  assert.deepEqual(mock.calls.find((call) => call.name === "beta_apply_operations")?.args, {p_operations: [operation], p_epoch: 0, p_owner_id: owner});
});

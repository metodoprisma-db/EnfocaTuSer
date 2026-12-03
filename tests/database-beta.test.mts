import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// PostgreSQL real en WASM, sin red, credenciales ni datos de producción.
const { PGlite } = await import(process.env.BETA_PGLITE_MODULE ?? "@electric-sql/pglite");
const userA = "10000000-0000-4000-8000-000000000001";
const userB = "10000000-0000-4000-8000-000000000002";
const admin = "10000000-0000-4000-8000-000000000003";
const sessionA = "20000000-0000-4000-8000-000000000001";
const sessionB = "20000000-0000-4000-8000-000000000002";
const sessionAdmin = "20000000-0000-4000-8000-000000000003";
let sequence = 10;
const id = () => `30000000-0000-4000-8000-${String(sequence++).padStart(12, "0")}`;
const operation = (type: string, record: object, expectedRevision?: number) => ({
  id: id(), type, record, ...(expectedRevision === undefined ? {} : { expectedRevision }),
});
const note = (content = "Nota sintética") => ({
  id: id(), entryType: "free", itemIndex: null, title: "Ejemplo",
  content, practiceSessionId: null, createdAt: "2026-11-17T12:00:00.000Z",
});

test("protocolo SQL de beta y permisos con identidades sintéticas aisladas", async (t) => {
  const db = new PGlite();
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create schema auth;
    create table auth.users(id uuid primary key,email text,email_confirmed_at timestamptz,raw_user_meta_data jsonb default '{}');
    create table auth.sessions(id uuid primary key,user_id uuid references auth.users(id) on delete cascade,not_after timestamptz);
    create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
    create function auth.uid() returns uuid language sql stable as $$ select (auth.jwt()->>'sub')::uuid $$;
    grant usage on schema auth to authenticated,anon;
    grant execute on function auth.jwt(),auth.uid() to authenticated,anon;
  `);
  await db.exec(readFileSync(new URL("../supabase/schema.sql", import.meta.url), "utf8"));
  // Legacy rows remain even when too large for the new write contract.
  await db.exec(`insert into auth.users(id,email,email_confirmed_at) values('${userA}','a@example.test',now()),('${userB}','b@example.test',now()),('${admin}','admin@example.test',now());
    insert into auth.sessions(id,user_id) values('${sessionA}','${userA}'),('${sessionB}','${userB}'),('${sessionAdmin}','${admin}');
    update public.profiles set role='admin' where id='${admin}';
  `);
  const legacyNoteId = id();
  await db.query("insert into public.journal_entries(id,user_id,entry_type,title,content) values($1,$2,'free','Anterior',$3)", [legacyNoteId,userA,"a".repeat(20001)]);
  await db.exec(readFileSync(new URL("../supabase/migrations/20261117125441_beta_operations.sql", import.meta.url), "utf8"));
  await db.exec(readFileSync(new URL("../supabase/migrations/20261117125444_beta_admin.sql", import.meta.url), "utf8"));

  async function asUser<T>(user: string, session: string, callback: () => Promise<T>, aal = "aal1") {
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({sub:user,session_id:session,aal,email:"test@example.test"})]);
    await db.exec("set role authenticated");
    try { return await callback(); } finally { await db.exec("reset role"); }
  }
  const status = async () => (await db.query("select public.beta_sync_status($1) as result",[userA])).rows[0].result;
  const apply = async (operations: object[], epoch: number, owner = userA) => (await db.query(
    "select public.beta_apply_operations($1::jsonb,$2::bigint,$3::uuid) as result", [JSON.stringify(operations),epoch,owner],
  )).rows[0].result;

  try {
    await t.test("migración conserva datos e IDs previos y da beta solo a nuevas cuentas", async () => {
      assert.equal((await db.query("select length(content) as size from public.journal_entries where id=$1",[legacyNoteId])).rows[0].size,20001);
      const newUser = id();
      await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'new@example.test',now())",[newUser]);
      assert.equal((await db.query("select plan_type from public.profiles where id=$1",[newUser])).rows[0].plan_type,"free_beta");
      assert.equal((await db.query("select plan_type from public.profiles where id=$1",[userA])).rows[0].plan_type,"trial");
    });
    await t.test("A y B no leen datos privados ajenos ni escriben directamente", async () => {
      await asUser(userB,sessionB,async () => {
        assert.equal((await db.query("select * from public.journal_entries where user_id=$1",[userA])).rows.length,0);
        await assert.rejects(db.query("insert into public.journal_entries(user_id,entry_type,title,content) values($1,'free','x','x')",[userB]), /permission denied/i);
        await assert.rejects(db.query("update public.profiles set role='admin' where id=$1",[userB]), /permission denied/i);
        await assert.rejects(db.query("update public.profiles set display_name='x' where id=$1",[userB]), /permission denied/i);
        await assert.rejects(apply([operation("putJournal",note("Pertenece a A"))],0), /cuenta cambió/i);
      });
      await db.exec("set role anon");
      await assert.rejects(db.query("select public.beta_sync_status($1)",[userA]), /permission denied/i);
      await db.exec("reset role");
    });
    await t.test("operaciones reintentadas son idempotentes y tombstone remoto gana a dispositivo atrasado", async () => {
      await asUser(userA,sessionA,async () => {
        const record = note(); const put = operation("putJournal",record);
        assert.deepEqual((await apply([put],0)).applied,[put.id]);
        assert.deepEqual((await apply([put],0)).applied,[put.id]);
        assert.equal((await db.query("select count(*)::int as n from public.journal_entries where id=$1",[record.id])).rows[0].n,1);
        const deletion = operation("deleteJournal",{id:record.id});
        await apply([deletion],0);
        const delayedPut = operation("putJournal",record);
        assert.deepEqual((await apply([delayedPut],0)).applied,[delayedPut.id]);
        assert.equal((await db.query("select count(*)::int as n from public.journal_entries where id=$1",[record.id])).rows[0].n,0);
        const reused = {...put,record:note("Distinto")};
        assert.equal((await apply([reused],0)).conflicts[0].reason,"operation_id_reused");
      });
    });
    await t.test("FK de propiedad impide asociar práctica de otra usuaria y batch fallido revierte todo", async () => {
      const practiceId = id();
      await db.query("insert into public.practice_sessions(id,user_id,feeling,intensity_before,intensity_after) values($1,$2,'Paz',1,1)",[practiceId,userB]);
      await asUser(userA,sessionA,async () => {
        const first = note("Debe revertirse");
        await assert.rejects(apply([operation("putJournal",first),operation("putJournal",{...note(),entryType:"practice",practiceSessionId:practiceId})],0), /no pertenece/i);
        assert.equal((await db.query("select * from public.journal_entries where id=$1",[first.id])).rows.length,0);
      });
      const invalidLink = id();
      await assert.rejects(db.query("insert into public.journal_entries(id,user_id,entry_type,title,content,practice_session_id) values($1,$2,'practice','x','x',$3)",[invalidLink,userA,practiceId]), /beta_journal_practice_owner_fk/i);
    });
    await t.test("conflicto optimista conserva evaluación ganadora sin usar reloj cliente", async () => {
      await asUser(userA,sessionA,async () => {
        const base = await status();
        const assessment = {id:id(),stage:"initial",calmScore:5,selfKindnessScore:5,clarityScore:5,peaceScore:5,reflectionNote:"Primera",createdAt:"2026-11-17T12:00:00Z"};
        await apply([operation("putAssessment",assessment,base.revision)],0);
        const conflict = await apply([operation("putAssessment",{...assessment,calmScore:10,createdAt:"2099-01-01T00:00:00Z"},base.revision)],0);
        assert.equal(conflict.conflicts[0].reason,"revision_conflict");
        assert.equal((await db.query("select calm_score from public.user_assessments where user_id=$1",[userA])).rows[0].calm_score,5);
      });
    });
    await t.test("reset idempotente nunca borra notas nuevas y rechaza escrituras de época anterior", async () => {
      await asUser(userA,sessionA,async () => {
        const erase = operation("clearContent",{});
        const result = await apply([erase],0); assert.equal(result.epoch,1);
        const fresh = note("Después del borrado"); await apply([operation("putJournal",fresh)],1);
        await apply([erase],0);
        assert.equal((await db.query("select * from public.journal_entries where id=$1",[fresh.id])).rows.length,1);
        const old = await apply([operation("putJournal",note("Desconectado"))],0);
        assert.equal(old.conflicts[0].reason,"epoch_mismatch");
      });
    });
    await t.test("borrar nota de pausa borra sus dos representaciones y replay no la resucita", async () => {
      await asUser(userA,sessionA,async () => {
        const practice = {id:id(),feeling:"Paz",situation:"Ejemplo",bodyPlace:"Manos",thoughtsReleased:[],intensityBefore:2,intensityAfter:1,releaseNote:"Nota",createdAt:"2026-11-17T12:00:00Z"};
        const journal = {...note(),entryType:"practice",practiceSessionId:practice.id};
        await apply([operation("putPractice",practice),operation("putJournal",journal)],1);
        await apply([operation("deleteJournal",{id:journal.id})],1);
        await apply([operation("putPractice",practice),operation("putJournal",journal)],1);
        assert.equal((await db.query("select * from public.practice_sessions where id=$1",[practice.id])).rows.length,0);
        assert.equal((await db.query("select * from public.journal_entries where id=$1",[journal.id])).rows.length,0);
      });
    });
    await t.test("recompletar práctica requiere intención explícita y revisión actual", async () => {
      await asUser(userA,sessionA,async () => {
        const progress = {id:id(),kind:"extra",itemIndex:0,completedAt:"2026-11-17T12:00:00Z"};
        await apply([operation("putProgress",progress)],1);
        await apply([operation("deleteProgress",{kind:"extra",itemIndex:0})],1);
        await apply([operation("putProgress",progress)],1);
        assert.equal((await db.query("select * from public.user_progress where user_id=$1",[userA])).rows.length,0);
        const base = await status();
        await apply([operation("putProgress",{...progress,restore:true},base.revision)],1);
        assert.equal((await db.query("select * from public.user_progress where user_id=$1",[userA])).rows.length,1);
      });
    });
    await t.test("límites de tamaño y cuota atómica protegen también RPC directa", async () => {
      await asUser(userA,sessionA,async () => {
        await assert.rejects(apply([operation("putJournal",note("x".repeat(20001)))],1), /beta_journal_size/i);
        await assert.rejects(apply([operation("profile",{role:"admin"},(await status()).revision)],1), /no permitidos/i);
      });
      await db.exec("update beta_private.limits set notes_per_account=1");
      await asUser(userA,sessionA,async () => {await assert.rejects(apply([operation("putJournal",note())],1), /límite de notas/i);});
      await db.exec("update beta_private.limits set notes_per_account=5000");
      await db.query("update beta_private.sync_state set writes_today=1000,write_day=current_date where user_id=$1",[userA]);
      await asUser(userA,sessionA,async () => {await assert.rejects(apply([operation("putJournal",note())],1), /límite diario/i);});
      await db.query("update beta_private.sync_state set writes_today=0 where user_id=$1",[userA]);
    });
    await t.test("correo declarado no concede derechos ni bloquea registro legítimo", async () => {
      await db.query("update public.profiles set billing_email='legitimate@example.test' where id=$1",[userA]);
      const legitimate = id();
      await db.query("insert into auth.users(id,email,email_confirmed_at) values($1,'legitimate@example.test',now())",[legitimate]);
      await asUser(userA,sessionA,async () => { await assert.rejects(db.query("select public.claim_billing_email('another@example.test')"), /permission denied/i); });
    });
    await t.test("admin exige rol y MFA, audita sin diarios y repetir no suma días", async () => {
      const requestId = id();
      const change = (actor = admin) => db.query("select * from public.beta_admin_update_user_access($1,'promo_pass',7,null,$2,$3)",[userB,requestId,actor]);
      await asUser(userA,sessionA,async () => { await assert.rejects(change(userA), /segundo factor/i); },"aal2");
      await asUser(admin,sessionAdmin,async () => { await assert.rejects(change(), /segundo factor/i); });
      await asUser(admin,sessionAdmin,async () => {
        const once = (await change()).rows[0]; const twice = (await change()).rows[0];
        assert.deepEqual(twice,once);
        await assert.rejects(db.query("select * from public.beta_admin_update_user_access($1,null,null,'user',$2,$3)",[admin,id(),admin]), /al menos una/i);
        await assert.rejects(change(userA), /cuenta cambió/i);
        await assert.rejects(db.query("select * from beta_private.admin_actions"), /permission denied/i);
      },"aal2");
      const audit = (await db.query("select result,previous_access from beta_private.admin_actions where request_id=$1",[requestId])).rows[0];
      assert.equal(Object.keys(audit.result).includes("content"),false);
      assert.equal((await db.query("select count(*)::int as n from beta_private.admin_actions")).rows[0].n,1);
    });
    await t.test("listado administrativo pagina sin omitir ni repetir con fechas iguales", async () => {
      await asUser(admin,sessionAdmin,async () => {
        const first = (await db.query("select * from public.beta_admin_list_users('',2,null,null)")).rows;
        assert.equal(first.length,2);
        const last = first.at(-1);
        const next = (await db.query("select * from public.beta_admin_list_users('',2,$1,$2)",[last.created_at,last.id])).rows;
        assert.equal(next.length,2);
        assert.equal(new Set([...first,...next].map((row: {id: string}) => row.id)).size,4);
        assert.equal(first.some((row: {content?: string}) => row.content !== undefined),false);
        await assert.rejects(db.query("select * from public.beta_admin_list_users('',101,null,null)"), /no es válida/i);
        await assert.rejects(db.query("select * from public.admin_list_users('')"), /permission denied/i);
      });
      await asUser(userA,sessionA,async () => {await assert.rejects(db.query("select * from public.beta_admin_list_users('',2,null,null)"), /reservado/i);});
    });
    await t.test("la reversión de emergencia conserva lecturas y bloquea escrituras hasta revisión", async () => {
      await db.exec(readFileSync(new URL("../supabase/beta-emergency-readonly.sql", import.meta.url), "utf8"));
      await asUser(userB,sessionB,async () => {
        await assert.rejects(db.query("select public.beta_apply_operations('[]',0,$1)",[userB]), /permission denied/i);
        await assert.rejects(db.query("select public.delete_my_account('ELIMINAR MI CUENTA',$1)",[userB]), /permission denied/i);
        await db.query("select * from public.journal_entries");
      });
      await db.exec(readFileSync(new URL("../supabase/beta-resume-writes.sql", import.meta.url), "utf8"));
      await asUser(userB,sessionB,async () => {
        await db.query("select public.beta_apply_operations('[]',0,$1)",[userB]);
        await assert.rejects(db.query("update public.profiles set role='admin' where id=$1",[userB]), /permission denied/i);
      });
    });
    await t.test("sesión revocada impide lectura y RPC aun con JWT todavía vigente", async () => {
      await db.query("delete from auth.sessions where id=$1",[sessionA]);
      await asUser(userA,sessionA,async () => {
        assert.equal((await db.query("select * from public.journal_entries")).rows.length,0);
        await assert.rejects(status(), /sesión venció/i);
      });
      await db.query("delete from auth.sessions where id=$1",[sessionAdmin]);
      await asUser(admin,sessionAdmin,async () => {
        await assert.rejects(db.query("select * from public.admin_get_dashboard_stats()"), /sesión venció/i);
        await assert.rejects(db.query("select * from public.beta_admin_list_users('',2,null,null)"), /sesión venció/i);
      },"aal2");
    });
    await t.test("eliminar cuenta exige confirmación y elimina Auth/perfil/contenido y sesiones", async () => {
      await asUser(userB,sessionB,async () => {
        const practice = {id: id(), feeling: "Paz", situation: "", bodyPlace: "", thoughtsReleased: [], intensityBefore: 1, intensityAfter: 1, releaseNote: "Pausa sintética vinculada", createdAt: "2026-11-17T12:00:00Z"};
        const linked = {...note(), entryType: "practice", practiceSessionId: practice.id};
        await apply([operation("putPractice", practice), operation("putJournal", linked)], 0, userB);
        await assert.rejects(db.query("select public.delete_my_account('ELIMINAR MI CUENTA',$1)",[userA]), /cuenta cambió/i);
        await assert.rejects(db.query("select public.delete_my_account('incorrecto',$1)",[userB]), /ELIMINAR MI CUENTA/i);
        await db.query("select public.delete_my_account('ELIMINAR MI CUENTA',$1)",[userB]);
      });
      assert.equal((await db.query("select * from auth.users where id=$1",[userB])).rows.length,0);
      assert.equal((await db.query("select * from public.profiles where id=$1",[userB])).rows.length,0);
      assert.equal((await db.query("select * from public.practice_sessions where user_id=$1",[userB])).rows.length,0);
      assert.equal((await db.query("select * from public.journal_entries where user_id=$1",[userB])).rows.length,0);
      await asUser(userB,sessionB,async () => { await assert.rejects(status(), /sesión venció/i); });
    });
  } finally { await db.close(); }
});

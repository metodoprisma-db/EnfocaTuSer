"use client";

import {
  createContext,
  use,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import type { SupabaseClient, User } from "@supabase/supabase-js";

import {
  ENFORCE_SUBSCRIPTION,
  JOURNAL_PAGE_SIZE,
} from "@/lib/constants";
import {
  createEmptyData,
  createId,
  exportLocalData,
  readGuestData,
  readUserData,
  readLegacyUserClaims,
} from "@/lib/storage";
import {
  evaluateProgression,
  type ProgressionState,
} from "@/lib/progression";
import { isValidAssessment } from "@/lib/assessment";
import { finalizeGuestImport, importGuest, readSpace, removeSpace, saveChange, transactSpace, watchSpaces, withSyncLock } from "@/lib/local-repository";
import { operationsBetween, reconcileRecord, replayOperations, type LocalRecord, type SyncOperation } from "@/lib/sync-protocol";
import { purgeLegacyCopies } from "@/lib/local-privacy";
import { copyGuestDraftsLocked, retireGuestDraftsLocked, listScopedDrafts } from "@/lib/draft-io";
import { writeGuestRecord } from "@/lib/storage-scope";
import { selectOperationBatch } from "@/lib/operation-batch";
import { assessmentArchiveParts } from "@/lib/assessment-archive";
import { getBrowserSupabaseClient } from "@/lib/supabase/client";
import { verifyAccountSession } from "@/lib/supabase/account-session";
import {
  loadCurrentAnnouncement,
  syncDataWithSupabase,
  downloadAccountData,
} from "@/lib/supabase/sync";
import type {
  AppAnnouncement,
  AppData,
  AppStats,
  AssessmentStage,
  CatalogKind,
  JournalEntry,
  JournalEntryType,
  PracticeSession,
  UserAssessment,
} from "@/types/app";

type SyncStatus = "local" | "pending" | "connecting" | "synced" | "error";

interface NewJournalEntry {
  entryType: JournalEntryType;
  itemIndex?: number | null;
  title: string;
  content: string;
  practiceSessionId?: string | null;
}

interface AssessmentInput {
  stage: AssessmentStage;
  calmScore: number;
  selfKindnessScore: number;
  clarityScore: number;
  peaceScore: number;
  reflectionNote: string;
}

interface AppStateValue {
  state: {
    data: AppData;
    hydrated: boolean;
    syncStatus: SyncStatus;
    user: User | null;
    visibleJournalCount: number;
    announcement: AppAnnouncement | null;
    rhythmResumed: boolean;
    pendingCount: number;
    conflictCount: number;
    guestAvailable: boolean;
    recoveryAvailable: boolean;
    message: string;
  };
  actions: {
    toggleProgress: (kind: CatalogKind, itemIndex: number) => Promise<boolean>;
    addJournalEntry: (entry: NewJournalEntry) => Promise<boolean>;
    savePractice: (
      entry: Omit<PracticeSession, "id" | "createdAt">,
    ) => Promise<boolean>;
    saveAssessment: (assessment: AssessmentInput) => Promise<boolean>;
    deleteJournalEntry: (id: string) => Promise<boolean>;
    setCompassEmotion: (emotion: string) => void;
    updateTimezone: (timezone: string, manual: boolean) => Promise<void>;
    claimBillingEmail: (email: string) => Promise<string>;
    dismissRhythmMessage: () => void;
    setReminderEnabled: (enabled: boolean) => void;
    exportData: () => Promise<void>;
    exportDeviceCopy: () => Promise<void>;
    logout: (global?: boolean) => Promise<void>;
    importGuestData: () => Promise<void>;
    resetProgress: () => Promise<void>;
    deleteAccount: () => Promise<void>;
    retrySync: () => Promise<void>;
    retryConflicts: () => Promise<void>;
    importRecovery: () => Promise<void>;
    clearData: () => Promise<void>;
    loadOlder: () => Promise<void>;
  };
  meta: {
    stats: AppStats;
    completedDiscoveries: ReadonlySet<number>;
    completedExtras: ReadonlySet<number>;
    nextDiscoveryIndex: number;
    isDiscoveryUnlocked: (itemIndex: number) => boolean;
    giftUnlocked: boolean;
    pathComplete: boolean;
    initialAssessment: UserAssessment | null;
    finalAssessment: UserAssessment | null;
    journeyDays: number;
    accessExpired: boolean;
    currentTimestamp: number | null;
    visibleJournalEntries: JournalEntry[];
    hasMoreJournalEntries: boolean;
    progression: ProgressionState;
    unlockIntervalMs: number;
  };
}

const AppStateContext = createContext<AppStateValue | null>(null);

function sortJournal(entries: JournalEntry[]) {
  return entries.toSorted((a, b) => {
    const byDate = b.createdAt.localeCompare(a.createdAt);
    return byDate === 0 ? b.id.localeCompare(a.id) : byDate;
  });
}

function browserTimezone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function dateInTimezone(timezone: string) {
  try {
    const parts = new Intl.DateTimeFormat("en", {
      timeZone: timezone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(new Date());
    const values = Object.fromEntries(
      parts.map((part) => [part.type, part.value]),
    );
    return `${values.year}-${values.month}-${values.day}`;
  } catch {
    return new Date().toISOString().slice(0, 10);
  }
}

function dayDifference(previous: string, current: string) {
  const previousTime = Date.parse(previous + "T00:00:00Z");
  const currentTime = Date.parse(current + "T00:00:00Z");
  if (!Number.isFinite(previousTime) || !Number.isFinite(currentTime)) {
    return 0;
  }
  return Math.round((currentTime - previousTime) / 86_400_000);
}

function applyPresence(data: AppData, timezone: string) {
  const today = dateInTimezone(timezone);
  const previous = data.profile.lastActiveDate;
  if (!previous) {
    return {
      data: {
        ...data,
        profile: {
          ...data.profile,
          lastActiveDate: today,
          presenceDaysCount: Math.max(1, data.profile.presenceDaysCount),
          currentRhythmCount: Math.max(1, data.profile.currentRhythmCount),
        },
      },
      changed: true,
      resumed: false,
    };
  }

  const difference = dayDifference(previous, today);
  if (difference <= 0) {
    return { data, changed: false, resumed: false };
  }

  return {
    data: {
      ...data,
      profile: {
        ...data.profile,
        lastActiveDate: today,
        presenceDaysCount: data.profile.presenceDaysCount + 1,
        currentRhythmCount:
          difference === 1 ? data.profile.currentRhythmCount + 1 : 1,
      },
    },
    changed: true,
    resumed: difference > 1,
  };
}

function inclusiveJourneyDays(data: AppData) {
  const startDates = [
    data.assessments.find((item) => item.stage === "initial")?.createdAt,
    data.progress.find(
      (item) => item.kind === "discovery" && item.itemIndex === 0,
    )?.completedAt,
  ].filter((value): value is string => Boolean(value));
  const endDates = [
    data.assessments.find((item) => item.stage === "final")?.createdAt,
    data.progress.find(
      (item) => item.kind === "discovery" && item.itemIndex === 14,
    )?.completedAt,
  ].filter((value): value is string => Boolean(value));

  if (startDates.length === 0 || endDates.length === 0) return 1;
  const start = Math.min(...startDates.map((value) => Date.parse(value)));
  const end = Math.max(...endDates.map((value) => Date.parse(value)));
  return Math.max(1, Math.floor((end - start) / 86_400_000) + 1);
}

export function AppStateProvider({
  children,
  unlockIntervalMs,
}: {
  children: ReactNode;
  unlockIntervalMs: number;
}) {
  const [data, setData] = useState<AppData>(createEmptyData);
  const [hydrated, setHydrated] = useState(false);
  const [syncStatus, setSyncStatus] = useState<SyncStatus>("local");
  const [user, setUser] = useState<User | null>(null);
  const [announcement, setAnnouncement] =
    useState<AppAnnouncement | null>(null);
  const [rhythmResumed, setRhythmResumed] = useState(false);
  const [visibleJournalCount, setVisibleJournalCount] =
    useState(JOURNAL_PAGE_SIZE);
  const [currentTimestamp, setCurrentTimestamp] = useState<number | null>(null);
  const clientRef = useRef<SupabaseClient | null>(null);
  const userRef = useRef<User | null>(null);
  const dataRef = useRef(data);
  const identityRef = useRef("guest");
  const [pendingCount, setPendingCount] = useState(0);
  const [conflictCount, setConflictCount] = useState(0);
  const [guestAvailable, setGuestAvailable] = useState(false);
  const [recoveryAvailable, setRecoveryAvailable] = useState(false);
  const [message, setMessage] = useState("");
  const syncingRef = useRef<Promise<void> | null>(null);
  const sessionGeneration = useRef(0);
  const verifiedIdentityRef = useRef<string | null>(null);
  const applyRecord = useCallback((record: LocalRecord) => {
    if (identityRef.current !== record.identity) return;
    dataRef.current = record.data;
    setData(record.data);
    setPendingCount(record.pending.length);
    setConflictCount(record.conflicts.length);
    setRecoveryAvailable(Boolean(record.recovery || record.legacyClaims?.length));
  }, []);
  const initialAssessment = data.assessments.find(
    (item) => item.stage === "initial" && isValidAssessment(item, "initial"),
  ) ?? null;
  const progression = useMemo(
    () => evaluateProgression(
      data.progress,
      currentTimestamp ?? 0,
      unlockIntervalMs,
      Boolean(initialAssessment),
    ),
    [currentTimestamp, data.progress, initialAssessment, unlockIntervalMs],
  );

  useEffect(() => {
    let active = true;
    const refreshTimestamp = () => {
      if (active) setCurrentTimestamp(Date.now());
    };
    queueMicrotask(refreshTimestamp);
    const refreshWhenVisible = () => {
      if (document.visibilityState === "visible") refreshTimestamp();
    };
    window.addEventListener("focus", refreshTimestamp);
    document.addEventListener("visibilitychange", refreshWhenVisible);
    return () => {
      active = false;
      window.removeEventListener("focus", refreshTimestamp);
      document.removeEventListener("visibilitychange", refreshWhenVisible);
    };
  }, []);

  useEffect(() => {
    if (currentTimestamp === null || !progression.nextUnlockAt) return;
    const remaining = Date.parse(progression.nextUnlockAt) - Date.now();
    const timeoutId = window.setTimeout(
      () => setCurrentTimestamp(Date.now()),
      Math.max(0, remaining) + 25,
    );
    return () => window.clearTimeout(timeoutId);
  }, [currentTimestamp, progression.nextUnlockAt]);
  const synchronize = useCallback(async () => {
    if (syncingRef.current) return syncingRef.current;
    const currentUser = userRef.current;
    const client = clientRef.current;
    if (!currentUser || !client) return;
    const identity = currentUser.id;
    const task = withSyncLock(identity, async () => {
      await verifyAccountSession(client, identity);
      if (identityRef.current === identity) verifiedIdentityRef.current = identity;
      if (identityRef.current === identity) setSyncStatus("connecting");
      for (let round = 0; round < 30; round++) {
        if (identityRef.current !== identity) return;
        let record = await readSpace(identity, createEmptyData());
        if (record.legacy) {
          const remote = await downloadAccountData(client, identity, record.data);
          record = await transactSpace(identity, record.data, (latest) => {
            if (!latest.legacy) return latest;
            const legacyDeletes: SyncOperation[] = [
              ...latest.data.sync.pendingJournalDeletes.map((id) => ({id: createId(), type: "deleteJournal" as const, record: {id}})),
              ...latest.data.sync.pendingProgressDeletes.map((entry) => ({id: createId(), type: "deleteProgress" as const, record: {...entry}})),
            ];
            if (latest.data.sync.clearAll) legacyDeletes.push({id: createId(), type: "clearContent", record: {}});
            const hasLegacy = latest.data.journalEntries.length + latest.data.practiceSessions.length + latest.data.progress.length + latest.data.assessments.length > 0;
            return { ...latest, data: replayOperations(remote.data, latest.pending), epoch: remote.status.epoch, revision: remote.status.revision, legacy: false,
              recovery: hasLegacy ? latest.data : latest.recovery,
              pending: [...latest.pending, ...legacyDeletes],
            };
          });
        }
        if (identityRef.current !== identity) return;
        const batch = selectOperationBatch(record.pending);
        const result = await syncDataWithSupabase(client, identity, record.data, batch, record.epoch, record.revision);
        record = await transactSpace(identity, record.data, (latest) => reconcileRecord(latest, result.data, result.status, result.applied, result.conflicts));
        applyRecord(record);
        if (identityRef.current === identity) {
          setSyncStatus(record.pending.length ? "pending" : "synced");
          if (record.conflicts.length) setMessage("Hay cambios de otro dispositivo o de una versión anterior que necesitan revisión. Conservamos una copia para descargarla antes de decidir.");
        }
        if (!record.pending.length && !record.conflicts.length) {
          if (await finalizeGuestImport(identity, createEmptyData())) {
            await retireGuestDraftsLocked(window.localStorage, identity);
            if (!writeGuestRecord(window.localStorage, createEmptyData())) {
              throw new Error("La cuenta conserva el recorrido, pero no pudimos retirar una copia anterior del espacio invitado. Conserva esta cuenta abierta y vuelve a intentarlo antes de compartir el navegador.");
            }
            record = await readSpace(identity, createEmptyData());
            applyRecord(record);
            if (identityRef.current === identity) setGuestAvailable(false);
          }
          const timezone = record.data.profile.timezone ?? browserTimezone();
          const presence = applyPresence(record.data, timezone);
          if (!record.data.profile.timezone || presence.changed) {
            const next = {...presence.data, profile: {...presence.data.profile, timezone}};
            record = await saveChange(identity, record.data, next, createId);
            applyRecord(record);
            if (identityRef.current === identity) setRhythmResumed(presence.resumed);
            continue;
          }
        }
        if (!record.pending.length || result.conflicts.length) return;
      }
      throw new Error("Hay operaciones pendientes. Puedes continuar sincronizando.");
    });
    syncingRef.current = task;
    try { await task; }
    catch (error) {
      if (identityRef.current === identity && error && typeof error === "object" && "code" in error && ["28000", "PGRST301", "PGRST302"].includes(String(error.code))) {
        identityRef.current = "locked"; userRef.current = null;
        dataRef.current = createEmptyData(); setData(dataRef.current); setHydrated(false);
        window.location.replace("/login?reason=session");
      }
      if (identityRef.current === identity) {
        setSyncStatus("pending");
        setMessage(error instanceof Error ? error.message : "La sincronización quedó pendiente. Tus cambios conservados aquí se reintentarán.");
      }
      throw error;
    } finally { if (syncingRef.current === task) syncingRef.current = null; }
  }, [applyRecord]);

  const persist = useCallback(async (next: AppData, synchronizeAfter = true): Promise<boolean> => {
    const identity = identityRef.current;
    try {
      const oldConflictCount = (await readSpace(identity, dataRef.current)).conflicts.length;
      const record = await saveChange(identity, dataRef.current, next, createId);
      applyRecord(record);
      setSyncStatus(identity === "guest" ? "local" : "pending");
      if (record.conflicts.length > oldConflictCount) {
        setMessage("Otra pestaña cambió este dato. Conservamos ambas versiones para que puedas descargarlas y elegir desde Mis datos y sesión.");
        return false;
      }
      if (synchronizeAfter && identity !== "guest") void synchronize().catch(() => {});
      return true;
    } catch {
      setSyncStatus("error");
      setMessage("No pudimos conservar el cambio en este navegador. Mantén el texto abierto y descarga una copia antes de salir.");
      return false;
    }
  }, [applyRecord, synchronize]);

  useEffect(() => {
    let active = true;
    const client = getBrowserSupabaseClient();
    clientRef.current = client;
    const connect = async (nextUser: User | null) => {
      const generation = ++sessionGeneration.current;
      // Hide the previous identity before any asynchronous storage/network work.
      setHydrated(false);
      verifiedIdentityRef.current = null;
      const identity = nextUser?.id ?? "guest";
      identityRef.current = identity;
      userRef.current = nextUser;
      setUser(nextUser);
      dataRef.current = createEmptyData();
      setData(dataRef.current);
      setMessage("");
      syncingRef.current = null;
      try {
        if (nextUser) {
          if (!client) throw new Error("No pudimos conectar con tu cuenta.");
          await verifyAccountSession(client, identity);
          if (!active || generation !== sessionGeneration.current) return;
          verifiedIdentityRef.current = identity;
        }
        let seed = createEmptyData();
        try { seed = nextUser ? readUserData(nextUser.id) : readGuestData(); } catch (error) { setMessage(error instanceof Error ? error.message : "No pudimos leer la copia anterior del navegador. No la hemos eliminado."); }
        let legacyClaims: AppData[] = [];
        if (nextUser) { try { legacyClaims = readLegacyUserClaims(nextUser.id); } catch { setMessage("Una importación anterior necesita revisión. Su copia original permanece en el navegador."); } }
        const record = await transactSpace(identity, seed, (current) => ({...current, legacyClaims: current.legacyClaims ?? legacyClaims}));
        if (!active || generation !== sessionGeneration.current) return;
        applyRecord(record);
        setSyncStatus(identity === "guest" ? "local" : "pending");
        if (nextUser) {
          let guestSeed = createEmptyData();
          try { guestSeed = readGuestData(); } catch {}
          const guest = await transactSpace("guest", guestSeed, (current) => current);
          if (!active || generation !== sessionGeneration.current) return;
          setGuestAvailable((!guest.claimedBy || (guest.claimedBy === nextUser.id && !guest.draftsCopied)) && Boolean(guest.data.journalEntries.length + guest.data.practiceSessions.length + guest.data.progress.length + guest.data.assessments.length || Object.keys(listScopedDrafts(window.localStorage, "guest")).length));
          void synchronize().catch(() => {});
        } else {
          const tz = record.data.profile.timezone ?? browserTimezone();
          const presence = applyPresence(record.data, tz);
          const withTimezone = {...presence.data, profile: {...presence.data.profile, timezone: tz}};
          const stored = await saveChange("guest", record.data, withTimezone, createId);
          if (!active || generation !== sessionGeneration.current) return;
          applyRecord(stored);
          setRhythmResumed(presence.resumed);
        }
        setHydrated(true);
      } catch (error) {
        if (active && generation === sessionGeneration.current) {
          setSyncStatus("error");
          if (nextUser) {
            setMessage("No pudimos validar la sesión o abrir tu copia guardada. Vuelve a iniciar sesión en esta cuenta. Tus datos locales se conservan.");
            if (error && typeof error === "object" && "code" in error && ["28000", "PGRST301", "PGRST302"].includes(String(error.code))) {
              window.location.replace("/login?reason=session");
            }
          } else {
            setMessage("El almacenamiento está bloqueado o lleno. Puedes escribir, pero no confirmar un guardado. Conserva una copia antes de salir.");
            setHydrated(true);
          }
        }
      }
    };
    const initialize = async () => {
      const initialGeneration = sessionGeneration.current;
      if (!client) { await connect(null); return; }
      const {data: authData, error} = await client.auth.getUser();
      if (!active || initialGeneration !== sessionGeneration.current) return;
      if (error && !document.cookie.split("; ").some((value) => value === "enfoca-guest=1")) { window.location.replace("/login?reason=session"); return; }
      await connect(authData.user);
      void loadCurrentAnnouncement(client).then((value) => { if (active) setAnnouncement(value); }).catch(() => {});
    };
    void initialize().catch(() => {
      if (active) setMessage("No pudimos validar tu sesión. Revisa la conexión y vuelve a iniciar sesión. Tus datos locales se conservan.");
    });
    const subscription = client?.auth.onAuthStateChange((event, session) => {
      if (event === "INITIAL_SESSION" || event === "TOKEN_REFRESHED") return;
      if (!session && userRef.current) {
        ++sessionGeneration.current;
        identityRef.current = "locked";
        userRef.current = null;
        dataRef.current = createEmptyData();
        setHydrated(false);
        setData(dataRef.current);
        window.location.replace("/login?reason=session");
      } else if (session?.user.id !== userRef.current?.id) queueMicrotask(() => { if (active) void connect(session?.user ?? null); });
    }).data.subscription;
    const refresh = () => {
      if (userRef.current) void synchronize().catch(() => {});
      else void readSpace("guest", createEmptyData()).then(applyRecord).catch(() => {});
    };
    const stopWatch = watchSpaces((identity) => {
      if (identity === identityRef.current) void readSpace(identity, createEmptyData()).then(applyRecord).catch(() => {});
    });
    window.addEventListener("focus", refresh);
    window.addEventListener("online", refresh);
    const hidePrivatePage = () => { if (userRef.current) document.documentElement.style.visibility = "hidden"; };
    const restorePage = (event: PageTransitionEvent) => {
      if (event.persisted && userRef.current) { window.location.reload(); return; }
      document.documentElement.style.visibility = "";
    };
    const visibilityChanged = () => {
      if (!userRef.current) return;
      if (document.visibilityState === "hidden") { verifiedIdentityRef.current = null; setHydrated(false); }
      else {
        const identity = identityRef.current;
        void synchronize().catch(() => {}).finally(() => {
          if (active && identityRef.current === identity && verifiedIdentityRef.current === identity) setHydrated(true);
        });
      }
    };
    window.addEventListener("pagehide", hidePrivatePage);
    window.addEventListener("pageshow", restorePage);
    document.addEventListener("visibilitychange", visibilityChanged);
    return () => { active = false; subscription?.unsubscribe(); stopWatch(); window.removeEventListener("pagehide", hidePrivatePage); window.removeEventListener("pageshow", restorePage); document.removeEventListener("visibilitychange", visibilityChanged); document.documentElement.style.visibility = ""; window.removeEventListener("focus", refresh); window.removeEventListener("online", refresh); };
  }, [applyRecord, synchronize]);

  const toggleProgress = useCallback(
    (kind: CatalogKind, itemIndex: number) => {
      const current = dataRef.current;
      const existing = current.progress.find(
        (entry) => entry.kind === kind && entry.itemIndex === itemIndex,
      );

      if (kind === "discovery" && existing) return Promise.resolve(false);

      const now = Date.now();
      const hasInitialAssessment = current.assessments.some(
        (item) => item.stage === "initial" && isValidAssessment(item, "initial"),
      );
      const currentProgression = evaluateProgression(
        current.progress,
        now,
        unlockIntervalMs,
        hasInitialAssessment,
      );
      if (!currentProgression.canComplete(kind, itemIndex)) return Promise.resolve(false);

      let progress = current.progress;
      let pendingProgressDeletes = current.sync.pendingProgressDeletes;
      if (existing) {
        progress = progress.filter((entry) => entry.id !== existing.id);
        pendingProgressDeletes = [
          ...pendingProgressDeletes.filter(
            (entry) =>
              entry.kind !== kind || entry.itemIndex !== itemIndex,
          ),
          { kind, itemIndex },
        ];
      } else {
        pendingProgressDeletes = pendingProgressDeletes.filter(
          (entry) => entry.kind !== kind || entry.itemIndex !== itemIndex,
        );
        progress = [
          ...progress,
          {
            id: createId(),
            kind,
            itemIndex,
            completedAt: new Date().toISOString(),
          },
        ];
      }

      const completedInOrder = evaluateProgression(
        progress,
        now,
        unlockIntervalMs,
        hasInitialAssessment,
      ).discoveriesCompleted;
      return persist(
        {
          ...current,
          progress,
          giftUnlockedAt:
            completedInOrder >= 5
              ? current.giftUnlockedAt ?? new Date(now).toISOString()
              : current.giftUnlockedAt,
          sync: {
            ...current.sync,
            pendingProgressDeletes,
          },
        },
      );
    },
    [persist, unlockIntervalMs],
  );

  const setReminderEnabled = useCallback(
    (enabled: boolean) => {
      const current = dataRef.current;
      return persist({
        ...current,
        profile: { ...current.profile, reminderEnabled: enabled },
        sync: {
          ...current.sync,
          profilePatch: {
            ...current.sync.profilePatch,
            reminderEnabled: enabled,
          },
        },
      });
    },
    [persist],
  );

  const addJournalEntry = useCallback(
    (entry: NewJournalEntry) => {
      const current = dataRef.current;
      return persist({
        ...current,
        journalEntries: [
          ...current.journalEntries,
          {
            id: createId(),
            entryType: entry.entryType,
            itemIndex: entry.itemIndex ?? null,
            title: entry.title,
            content: entry.content,
            practiceSessionId: entry.practiceSessionId ?? null,
            createdAt: new Date().toISOString(),
          },
        ],
      });
    },
    [persist],
  );

  const savePractice = useCallback(
    (entry: Omit<PracticeSession, "id" | "createdAt">) => {
      const current = dataRef.current;
      const id = createId();
      const createdAt = new Date().toISOString();
      const practice: PracticeSession = { ...entry, id, createdAt };
      const lines = [
        "Emoción: " + entry.feeling,
        "Intensidad: " +
          entry.intensityBefore +
          "/10 al comenzar y " +
          entry.intensityAfter +
          "/10 al cerrar.",
        entry.situation ? "Lo que la despertó: " + entry.situation : "",
        entry.bodyPlace ? "Lugar en el cuerpo: " + entry.bodyPlace : "",
        entry.thoughtsReleased.length > 0
          ? "Lo que quiero practicar: " + entry.thoughtsReleased.join(", ")
          : "",
        entry.releaseNote ? "Lo que quiero recordar: " + entry.releaseNote : "",
      ].filter(Boolean);

      return persist({
        ...current,
        practiceSessions: [...current.practiceSessions, practice],
        journalEntries: [
          ...current.journalEntries,
          {
            id: createId(),
            entryType: "practice",
            itemIndex: null,
            title: "Me di un momento para volver a mí",
            content: lines.join("\n"),
            practiceSessionId: id,
            createdAt,
          },
        ],
      });
    },
    [persist],
  );

  const saveAssessment = useCallback(
    (assessment: AssessmentInput) => {
      const current = dataRef.current;
      const existing = current.assessments.find(
        (item) => item.stage === assessment.stage,
      );
      const nextAssessment: UserAssessment = {
        ...assessment,
        id: existing?.id ?? createId(),
        createdAt: new Date().toISOString(),
      };
      return persist({
        ...current,
        assessments: [
          ...current.assessments.filter(
            (item) => item.stage !== assessment.stage,
          ),
          nextAssessment,
        ],
      });
    },
    [persist],
  );

  const deleteJournalEntry = useCallback(
    (id: string) => {
      const current = dataRef.current;
      return persist(
        {
          ...current,
          journalEntries: current.journalEntries.filter(
            (entry) => entry.id !== id,
          ),
          sync: {
            ...current.sync,
            pendingJournalDeletes: Array.from(
              new Set([...current.sync.pendingJournalDeletes, id]),
            ),
          },
        },
      );
    },
    [persist],
  );

  const setCompassEmotion = useCallback(
    (emotion: string) => {
      const current = dataRef.current;
      return persist({
        ...current,
        lastCompassEmotion: emotion,
        sync: {
          ...current.sync,
          profilePatch: {
            ...current.sync.profilePatch,
            lastCompassEmotion: emotion,
          },
        },
      });
    },
    [persist],
  );

  const updateTimezone = useCallback(
    async (timezone: string, manual: boolean) => {
      Intl.DateTimeFormat(undefined, { timeZone: timezone }).format();
      const current = dataRef.current;
      const next = {
        ...current,
        profile: {
          ...current.profile,
          timezone,
          timezoneManual: manual,
        },
        sync: {
          ...current.sync,
          profilePatch: {
            ...current.sync.profilePatch,
            timezone,
            timezoneManual: manual,
          },
        },
      };
      if (!await persist(next)) throw new Error("No pudimos conservar la zona horaria.");
    },
    [persist],
  );

  const claimBillingEmail = useCallback(async (): Promise<string> => {
    throw new Error("La beta no vincula correos de compra ni activa cobros.");
  }, []);

  const destructiveAction = useCallback(async (type: "clearContent" | "resetProgress") => {
    const identity = identityRef.current;
    if (userRef.current) {
      await synchronize();
      if (identityRef.current !== identity) throw new Error("La cuenta cambió. Vuelve a confirmar la acción.");
      const current = await readSpace(identity, dataRef.current);
      if (current.pending.length || current.conflicts.length) throw new Error("Revisa y descarga los cambios pendientes antes de borrar contenido.");
    }
    const record = await saveChange(identity, dataRef.current, dataRef.current, createId, type);
    const requested = new Set(record.pending.filter((operation) => operation.type === type).map((operation) => operation.id));
    applyRecord(record);
    setSyncStatus(identity === "guest" ? "local" : "pending");
    if (identity !== "guest") {
      await synchronize();
      if (identityRef.current !== identity) throw new Error("La cuenta cambió. Conservamos la solicitud de borrado en su cuenta original; vuelve a entrar allí para comprobar el resultado.");
      const confirmed = await readSpace(identity, createEmptyData());
      if (confirmed.pending.some((operation) => requested.has(operation.id)) || confirmed.conflicts.some((conflict) => requested.has(conflict.operation.id))) {
        throw new Error("El borrado aún necesita confirmación del servidor. Las copias de recuperación se conservan.");
      }
    }
    setVisibleJournalCount(JOURNAL_PAGE_SIZE);
  }, [applyRecord, synchronize]);
  const clearData = useCallback(async () => {
    const identity = identityRef.current;
    const originals = await readSpace(identity, dataRef.current);
    const sources = [originals.data, originals.recovery, ...(originals.legacyClaims ?? []), ...(originals.guestImportSource ?? [])];
    await destructiveAction("clearContent");
    const known = (value: AppData) => sources.some((source) => JSON.stringify(source) === JSON.stringify(value));
    const oldConflicts = new Set(originals.conflicts.map((conflict) => conflict.operation.id));
    const cleaned = await transactSpace(identity, dataRef.current, (record) => ({...record,
      recovery: record.recovery && !known(record.recovery) ? record.recovery : null,
      legacyClaims: record.legacyClaims?.filter((source) => !known(source)),
      guestImportSource: record.guestImportSource?.filter((source) => !known(source)),
      conflicts: record.conflicts.filter((conflict) => !oldConflicts.has(conflict.operation.id)),
    }));
    applyRecord(cleaned);
    try {
      purgeLegacyCopies(window.localStorage, identity, sources);
      const guest = await readSpace("guest", createEmptyData());
      if (identity !== "guest" && guest.claimedBy === identity) {
        await removeSpace("guest");
        purgeLegacyCopies(window.localStorage, "guest");
      }
      window.dispatchEvent(new CustomEvent("enfoca-drafts-cleared", {detail: identity}));
    } catch { throw new Error("El contenido se borró, pero no pudimos retirar todas las copias locales. Cierra el navegador y elimina los datos del sitio en este dispositivo después de descargar los pendientes de otras cuentas."); }
  }, [applyRecord, destructiveAction]);
  const resetProgress = useCallback(async () => { await destructiveAction("resetProgress"); }, [destructiveAction]);
  const loadOlder = useCallback(async () => { setVisibleJournalCount((count) => count + JOURNAL_PAGE_SIZE); }, []);

  const importGuestData = useCallback(async () => {
    const currentUser = userRef.current;
    if (!currentUser) throw new Error("Inicia sesión para incorporar tu recorrido.");
    await synchronize();
    if (userRef.current?.id !== currentUser.id) throw new Error("La cuenta cambió. Vuelve a confirmar la importación.");
    const record = await importGuest(currentUser.id, createEmptyData(), createId);
    // Draft copies are idempotent. Failure keeps the original and offers retry.
    if (userRef.current?.id !== currentUser.id) return;
    await copyGuestDraftsLocked(window.localStorage, currentUser.id);
    if (userRef.current?.id !== currentUser.id) return;
    applyRecord(record);
    setGuestAvailable(false);
    await transactSpace("guest", createEmptyData(), (guest) => ({...guest, draftsCopied: true}));
    await synchronize();
  }, [applyRecord, synchronize]);

  const logout = useCallback(async (global = false) => {
    const client = clientRef.current;
    if (!client) return;
    // Pending operations remain in their UUID-scoped IndexedDB space.
    const {error} = await client.auth.signOut({scope: global ? "global" : "local"});
    if (error) throw new Error("No pudimos cerrar la sesión. Revisa la conexión y vuelve a intentarlo.");
    identityRef.current = "locked";
    userRef.current = null;
    dataRef.current = createEmptyData();
    setData(dataRef.current);
    setHydrated(false);
    document.cookie = "enfoca-guest=; Path=/; Max-Age=0; SameSite=Lax";
    window.location.replace("/login");
  }, []);

  const deleteAccount = useCallback(async () => {
    const client = clientRef.current;
    if (!client || !userRef.current) throw new Error("Inicia sesión para eliminar la cuenta.");
    const capturedIdentity = userRef.current.id;
    const verified = await client.auth.getUser();
    if (verified.error || verified.data.user?.id !== capturedIdentity) throw new Error("Vuelve a iniciar sesión en la misma cuenta antes de eliminarla.");
    if (userRef.current?.id !== capturedIdentity) throw new Error("La cuenta cambió. Vuelve a confirmar la eliminación.");
    const {error} = await client.rpc("delete_my_account", {p_confirmation: "ELIMINAR MI CUENTA", p_owner_id: capturedIdentity});
    if (error) throw new Error("No pudimos confirmar la eliminación de la cuenta. Conservamos las copias locales; vuelve a iniciar sesión para comprobar el resultado antes de reintentar.");
    const identity = capturedIdentity;
    const originals = await readSpace(identity, createEmptyData()).catch(() => null);
    const sources = originals ? [originals.data, originals.recovery, ...(originals.legacyClaims ?? []), ...(originals.guestImportSource ?? [])] : [];
    let localCleanupFailed = false;
    try {
      const guestOwned = (await readSpace("guest", createEmptyData())).claimedBy === identity;
      await removeSpace(identity);
      purgeLegacyCopies(window.localStorage, identity, sources);
      if (guestOwned) purgeLegacyCopies(window.localStorage, "guest");
      window.dispatchEvent(new CustomEvent("enfoca-drafts-cleared", {detail: identity}));
    } catch { localCleanupFailed = true; }
    if (userRef.current?.id !== capturedIdentity) return;
    // Account deletion already succeeded. Always mask memory, even if device cleanup failed.
    identityRef.current = "locked";
    userRef.current = null;
    dataRef.current = createEmptyData(); setData(dataRef.current); setHydrated(false);
    await client.auth.signOut({scope: "local"});
    document.cookie = "enfoca-guest=; Path=/; Max-Age=0; SameSite=Lax";
    window.location.replace(localCleanupFailed ? "/login?reason=local-cleanup" : "/login");
  }, []);

  const exportData = useCallback(async () => {
    const identity = identityRef.current;
    let record = await readSpace(identity, dataRef.current);
    if (userRef.current && clientRef.current) {
      const client = clientRef.current;
      const {data: authData, error} = await client.auth.getUser();
      if (error || authData.user?.id !== identity) throw new Error("Inicia sesión en la misma cuenta para descargar su copia completa.");
      const remote = await downloadAccountData(client, identity, record.data);
      // A read-only export must remain available when writes hit a quota or conflict.
      record = reconcileRecord(await readSpace(identity, record.data), remote.data, remote.status, []);
    }
    let drafts: Record<string, string>;
    try { drafts = listScopedDrafts(window.localStorage, identity); }
    catch { throw new Error("No pudimos leer todos los borradores. Descarga la copia disponible en este navegador y conserva abiertos los textos que están en pantalla."); }
    if (identity !== identityRef.current) throw new Error("La sesión cambió durante la exportación.");
    exportLocalData(record.data, {drafts, pending: record.pending, conflicts: record.conflicts, recovery: record.recovery, legacyClaims: record.legacyClaims, guestImportSource: record.guestImportSource, scope: "Contenido personal completo de la cuenta (o recorrido local invitado), borradores de este navegador y pendientes de esta identidad; no incluye credenciales ni datos de otras cuentas."});
  }, []);

  const exportDeviceCopy = useCallback(async () => {
    const identity = identityRef.current;
    let record: LocalRecord | null = null;
    try { record = await readSpace(identity, dataRef.current); } catch {}
    const rawCopies: Record<string, string> = {};
    let drafts: Record<string, string> = {};
    try {
      const storage = window.localStorage;
      drafts = listScopedDrafts(storage, identity);
      const keys = identity === "guest" ? ["enfoca-tu-ser:v2:guest"] : [`enfoca-tu-ser:v2:user:${identity}`, `enfoca-tu-ser:v2:migration:${identity}`];
      for (const key of keys) { const raw = storage.getItem(key); if (raw) rawCopies[key] = raw; }
    } catch { /* The available in-memory and IDB content still can be rescued. */ }
    if (identity !== identityRef.current) throw new Error("La cuenta cambió durante la copia.");
    exportLocalData(record?.data ?? dataRef.current, {scope: "Solo la copia disponible en este navegador; puede faltar información del servidor.", drafts, rawCopies, pending: record?.pending ?? [], conflicts: record?.conflicts ?? [], recovery: record?.recovery ?? null, legacyClaims: record?.legacyClaims, guestImportSource: record?.guestImportSource});
  }, []);

  const retryConflicts = useCallback(async () => {
    const identity = identityRef.current;
    await synchronize();
    if (identity !== identityRef.current) throw new Error("La cuenta cambió. Vuelve a revisar los cambios desde su cuenta original.");
    const record = await transactSpace(identity, createEmptyData(), (current) => {
      // Epoch conflicts can contain intentionally deleted material: never resurrect by retry.
      const canRetry = (c: LocalRecord["conflicts"][number]) => c.reason === "revision_conflict" && ["putAssessment", "profile", "putProgress"].includes(c.operation.type);
      const retryable = current.conflicts.filter(canRetry);
      const retryOperations = retryable.map((c) => ({...c.operation, id: createId(), expectedRevision: current.revision}));
      return {...current, data: replayOperations(current.data, retryOperations), pending: identity === "guest" ? [] : [...current.pending, ...retryOperations], conflicts: current.conflicts.filter((c) => !canRetry(c))};
    });
    applyRecord(record);
    await synchronize();
  }, [applyRecord, synchronize]);

  const importRecovery = useCallback(async () => {
    const identity = identityRef.current;
    await synchronize();
    if (identity !== identityRef.current) throw new Error("La cuenta cambió. Vuelve a revisar la copia desde su cuenta original.");
    const record = await transactSpace(identity, createEmptyData(), (current) => {
      const sources = [...(current.recovery ? [current.recovery] : []), ...(current.legacyClaims ?? [])];
      if (!sources.length) return current;
      const operations: SyncOperation[] = [];
      const occupiedStages = new Set(current.data.assessments.map((a) => a.stage));
      for (const source of sources) {
        const candidate = {...source, profile: current.data.profile, lastCompassEmotion: current.data.lastCompassEmotion, giftUnlockedAt: current.data.giftUnlockedAt, sync: createEmptyData().sync};
        const additions = operationsBetween(createEmptyData(), candidate, current.revision, createId).filter((op) => op.type !== "profile" && (op.type !== "putAssessment" || !occupiedStages.has(op.record.stage as AssessmentStage)));
        operations.push(...additions);
        for (const assessment of source.assessments) {
          if (!occupiedStages.has(assessment.stage)) { occupiedStages.add(assessment.stage); continue; }
          for (const part of assessmentArchiveParts(assessment, "Fotografía de la copia anterior")) operations.push({id: createId(), type: "putJournal", record: {id: createId(), entryType: "free", itemIndex: null, practiceSessionId: null, ...part, createdAt: new Date().toISOString()}});
        }
      }
      return {...current, pending: [...current.pending, ...operations], recovery: null, legacyClaims: [], guestImportSource: [...(current.guestImportSource ?? []), ...sources]};
    });
    applyRecord(record);
    await synchronize();
  }, [applyRecord, synchronize]);

  const completedDiscoveries = progression.completedDiscoveryIndexes;
  const completedExtras = progression.completedExtraIndexes;
  const nextDiscoveryIndex = progression.nextDiscoveryIndex ?? 15;
  const isDiscoveryUnlocked = useCallback(
    (itemIndex: number) => {
      const status = progression.discoveryStatus(itemIndex);
      return status === "available" || status === "completed";
    },
    [progression],
  );
  const sortedEntries = useMemo(
    () => sortJournal(data.journalEntries),
    [data.journalEntries],
  );
  const visibleJournalEntries = sortedEntries.slice(0, visibleJournalCount);
  const finalAssessment =
    data.assessments.find(
      (item) => item.stage === "final" && isValidAssessment(item, "final"),
    ) ?? null;
  const stats: AppStats = {
    discoveriesCompleted: nextDiscoveryIndex,
    pausesCompleted: data.practiceSessions.length,
    journalEntries: data.journalEntries.length,
    reflectionsWritten: data.journalEntries.filter(
      (entry) =>
        entry.entryType === "discovery" || entry.entryType === "extra",
    ).length,
  };
  const accessExpired = Boolean(
    ENFORCE_SUBSCRIPTION &&
      user &&
      data.profile.planType !== "lifetime" &&
      data.profile.accessUntil &&
      currentTimestamp !== null &&
      Date.parse(data.profile.accessUntil) <= currentTimestamp,
  );

  const value: AppStateValue = {
    state: {
      data,
      hydrated,
      syncStatus,
      user,
      visibleJournalCount,
      announcement,
      rhythmResumed,
      pendingCount,
      conflictCount,
      guestAvailable,
      recoveryAvailable,
      message,
    },
    actions: {
      toggleProgress,
      addJournalEntry,
      savePractice,
      saveAssessment,
      deleteJournalEntry,
      setCompassEmotion,
      updateTimezone,
      claimBillingEmail,
      dismissRhythmMessage: () => setRhythmResumed(false),
      setReminderEnabled,
      exportData,
      exportDeviceCopy,
      logout,
      importGuestData,
      resetProgress,
      deleteAccount,
      retrySync: synchronize,
      retryConflicts,
      importRecovery,
      clearData,
      loadOlder,
    },
    meta: {
      stats,
      completedDiscoveries,
      completedExtras,
      nextDiscoveryIndex,
      isDiscoveryUnlocked,
      giftUnlocked: progression.giftUnlocked,
      pathComplete: progression.pathComplete,
      initialAssessment,
      finalAssessment,
      journeyDays: inclusiveJourneyDays(data),
      accessExpired,
      currentTimestamp,
      visibleJournalEntries,
      hasMoreJournalEntries:
        visibleJournalEntries.length < data.journalEntries.length,
      progression,
      unlockIntervalMs,
    },
  };

  return <AppStateContext value={value}>{children}</AppStateContext>;
}

export function useAppState() {
  const value = use(AppStateContext);
  if (!value) {
    throw new Error("useAppState requiere AppStateProvider.");
  }
  return value;
}

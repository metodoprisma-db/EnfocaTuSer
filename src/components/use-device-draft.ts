"use client";

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import { browserDraftStorage, readDeviceDraft, writeDeviceDraft } from "@/lib/draft-io";

interface DraftSession {
  key: string;
  activeKey: string;
  previous: string | null;
  value: string;
  pending: Promise<void>;
  active: boolean;
  cancelled: boolean;
}

function serializeDraft<T>(session: DraftSession, operation: () => T): Promise<T> {
  const next = session.pending.then(() => {
    if (!navigator.locks) throw new Error("No se puede coordinar el borrador entre pestañas.");
    return navigator.locks.request(`enfoca-draft:${session.key}`, operation);
  });
  session.pending = next.then(() => {}, () => {});
  return next;
}

export function useDeviceDraft(key: string, initial = "") {
  const [value, setValue] = useState(initial);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [durable, setDurable] = useState(false);
  const [conflicted, setConflicted] = useState(false);
  const sessionRef = useRef<DraftSession | null>(null);
  const currentKey = useRef(key);

  useLayoutEffect(() => { currentKey.current = key; }, [key]);

  useEffect(() => {
    let active = true;
    const load = (cancelPrevious = false) => {
      if (!active) return;
      if (sessionRef.current) {
        sessionRef.current.active = false;
        if (cancelPrevious) sessionRef.current.cancelled = true;
      }
      const result = readDeviceDraft(browserDraftStorage(), key);
      sessionRef.current = {
        key, activeKey: key, previous: result.raw, value: result.raw ?? initial,
        pending: Promise.resolve(), active: true, cancelled: false,
      };
      setValue(result.raw ?? initial);
      setLoadedKey(key);
      setDurable(result.ok);
      setConflicted(false);
    };
    queueMicrotask(() => load());
    const cleared = (event: Event) => {
      const identity: unknown = (event as CustomEvent<unknown>).detail;
      if (typeof identity === "string" && key.split(":")[2] === identity) load(true);
    };
    window.addEventListener("enfoca-drafts-cleared", cleared);
    return () => {
      active = false;
      if (sessionRef.current?.key === key) sessionRef.current.active = false;
      window.removeEventListener("enfoca-drafts-cleared", cleared);
    };
  }, [initial, key]);

  const update = useCallback((next: string) => {
    const session = sessionRef.current;
    if (loadedKey !== key || !session || session.key !== key) return;
    session.value = next;
    setValue(next);
    setDurable(false);
    const raw = next === initial ? null : next;
    void serializeDraft(session, () => {
      if (session.cancelled) return null;
      const result = writeDeviceDraft(browserDraftStorage(), session.activeKey, raw, session.previous);
      if (result.ok) { session.activeKey = result.key; session.previous = raw; }
      return result;
    }).then((result) => {
      if (!result || !session.active || sessionRef.current !== session) return;
      if (result.conflict) setConflicted(true);
      if (session.value === next) setDurable(result.ok);
    }).catch(() => {
      if (session.active && sessionRef.current === session && session.value === next) setDurable(false);
    });
  }, [initial, key, loadedKey]);

  const clear = useCallback(async (expectedValue?: string) => {
    const session = sessionRef.current;
    if (loadedKey !== key || currentKey.current !== key || !session || session.key !== key) return false;
    try {
      const result = await serializeDraft(session, () => {
        if (session.cancelled || currentKey.current !== key || (expectedValue !== undefined && session.value !== expectedValue)) return null;
        return writeDeviceDraft(browserDraftStorage(), session.activeKey, null, session.previous);
      });
      if (!result || !session.active || sessionRef.current !== session) return false;
      if (result.ok) {
        session.value = initial;
        session.previous = null;
        setValue(initial);
      }
      setDurable(result.ok);
      if (result.conflict) setConflicted(true);
      return result.ok && !result.conflict;
    } catch {
      if (session.active && sessionRef.current === session) setDurable(false);
      return false;
    }
  }, [initial, key, loadedKey]);

  const isCurrent = useCallback(() => currentKey.current === key, [key]);

  useEffect(() => {
    if (loadedKey !== key || value === initial) return;
    const protectDraft = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", protectDraft);
    return () => window.removeEventListener("beforeunload", protectDraft);
  }, [initial, key, loadedKey, value]);

  return { value: loadedKey === key ? value : initial, update, clear, isCurrent, ready: loadedKey === key, durable, conflicted };
}

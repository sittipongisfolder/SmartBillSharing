"use client";

// The create-bill form behind one interface: {state, derived, problems, actions}.
// People, saving and the leave guard live here so the components only draw.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { notify } from "@/lib/client/notify";
import { useUnsavedGuard } from "@/lib/client/useUnsavedGuard";
import { computeBill } from "./shares";
import { resolveTotal } from "./total";
import { buildPublishBody } from "./payload";
import { formProblems, formReducer, initialFormState, isDirty, statusPill } from "./formState";
import type { SplitType } from "./types";

export type Contact = { _id: string; name: string; email: string };

const makeId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(16).slice(2)}`;

export function useCreateBill(initialType: SplitType) {
  const [state, dispatch] = useReducer(formReducer, undefined, () => initialFormState(initialType, makeId(), makeId()));
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [meId, setMeId] = useState("");
  const [contactsFailed, setContactsFailed] = useState(false);
  const [loadTick, setLoadTick] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [serverError, setServerError] = useState("");
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const leave = useUnsavedGuard(isDirty(state));

  useEffect(() => {
    // The caller, their friends and people already on their bills.
    let cancelled = false;
    setContactsFailed(false);
    fetch("/api/users?scope=contacts")
      .then((res) => res.json().catch(() => null))
      .then((data: { users?: Contact[]; meId?: string } | null) => {
        if (cancelled) return;
        const users = Array.isArray(data?.users) ? data.users : [];
        const me = users.find((u) => u._id === data?.meId);
        if (!data || !me) {
          // Without the caller's own row the bill can never be saved: say so, offer a retry.
          setContactsFailed(true);
          return;
        }
        setContacts(users);
        setMeId(data.meId ?? "");
        dispatch({ type: "setOwner", userId: me._id, name: me.name });
      })
      .catch(() => {
        if (!cancelled) setContactsFailed(true);
      });
    return () => {
      cancelled = true;
    };
  }, [loadTick]);
  const retryContacts = useCallback(() => setLoadTick((n) => n + 1), []);

  const input = state;
  const total = useMemo(() => resolveTotal(state.items, state.typedTotal), [state.items, state.typedTotal]);
  const computed = useMemo(() => computeBill(input), [input]);
  const pill = useMemo(() => statusPill(state), [state]);

  const allProblems = useMemo(() => formProblems(state), [state]);
  // Problems show once the person has tried to save, and follow edits after that.
  const problems = attempted ? allProblems : [];

  const save = useCallback(async () => {
    if (savingRef.current) return;
    if (allProblems.length > 0) {
      setAttempted(true);
      setServerError("");
      const el = document.getElementById(`field-${allProblems[0].field}`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      (el?.querySelector("input,textarea,button") as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setServerError("");
    try {
      const res = await fetch("/api/bills", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(buildPublishBody(input)),
      });
      const raw = await res.text();
      let data: { error?: string; message?: string; bill?: { _id?: string }; billId?: string; _id?: string } = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { error: raw };
      }
      if (!res.ok) {
        setServerError(`บันทึกบิลไม่สำเร็จ: ${data.error || data.message || "Bad Request"}`);
        return;
      }
      notify("สร้างบิลสำเร็จ!");
      const id = String(data.bill?._id ?? data.billId ?? data._id ?? "").trim();
      leave(id ? `/history?billId=${encodeURIComponent(id)}` : "/history");
    } catch (err) {
      setServerError(err instanceof Error ? err.message : "เกิดข้อผิดพลาด");
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [allProblems, input, leave]);

  const addFriend = useCallback((c: Contact) => {
    dispatch({ type: "addPerson", person: { localId: makeId(), kind: "user", userId: c._id, name: c.name } });
  }, []);

  return {
    state,
    derived: { total, computed, pill, contacts, meId },
    problems,
    serverError,
    saving,
    contactsFailed,
    retryContacts,
    actions: { dispatch, save, retryContacts, addFriend, newId: makeId },
  };
}

"use client";

// The create-bill form behind one interface: {state, derived, problems, actions}.
// People, saving and the leave guard live here so the components only draw.
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { ApiError, api, errorText } from "@/lib/client/api";
import { notify } from "@/lib/client/notify";
import type { BillPlace } from "@/lib/lunch/place";
import type { TripView } from "@/lib/client/trip";
import { useFormReceipt } from "@/lib/client/useFormReceipt";
import { useUnsavedGuard } from "@/lib/client/useUnsavedGuard";
import { useReceiptStep } from "./useReceiptStep";
import { computeBill } from "./shares";
import { buildDraftBody, buildPublishBody } from "./payload";
import { findDraftRowForLocalParticipant, type DraftDbParticipant } from "./draftRows";
import { readRefusal, type Refusal } from "./draft";
import { stateFromDraft, type SavedDraft } from "./reopenDraft";
import { formProblems, formReducer, initialFormState, isDirty, statusPill } from "./formState";
import type { SplitType } from "./types";

export type Contact = { _id: string; name: string; email: string };
/** The trip a new bill is put on: its people are the ones to choose from. */
export type FormTrip = { _id: string; name: string };

const makeId = () =>
  typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `${Date.now()}_${Math.random().toString(16).slice(2)}`;

/** `draftId`: a saved draft to open again; "" = a new bill. Read once: later the form itself writes the address, so that a reload opens its draft again. */
export function useCreateBill(initialType: SplitType, draftId = "", initialTripId = "") {
  const [state, dispatch] = useReducer(formReducer, undefined, () => initialFormState(initialType, makeId(), makeId()));
  const [contacts, setContacts] = useState<Contact[]>([]);
  const [place, setPlace] = useState<BillPlace | null>(null);
  const [trips, setTrips] = useState<FormTrip[]>([]);
  const [trip, setTrip] = useState<(FormTrip & { people: Contact[] }) | null>(null);
  const [meId, setMeId] = useState("");
  const [contactsFailed, setContactsFailed] = useState(false);
  const [loadTick, setLoadTick] = useState(0);
  const [attempted, setAttempted] = useState(false);
  const [refusal, setRefusal] = useState<Refusal | null>(null);
  const [draftBillId, setDraftBillId] = useState("");
  const [draftToOpen, setDraftToOpen] = useState(draftId);
  const [inviteLinks, setInviteLinks] = useState<Record<string, string>>({});
  const [copied, setCopied] = useState("");
  const [inviting, setInviting] = useState("");
  const [inviteNote, setInviteNote] = useState("");
  const busyRef = useRef(false);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const draftRef = useRef("");
  draftRef.current = draftBillId;
  const getDraftBillId = useCallback(() => draftRef.current, []);
  // The photo belongs to this form only: one holder per mounted form (#58, #52).
  const receipt = useFormReceipt();
  const receiptStep = useReceiptStep({ receipt, getDraftBillId, dispatchForm: dispatch, newId: makeId });
  const { restore: restorePhoto, settle: settlePhoto } = receiptStep.actions;
  const { leave, setParam } = useUnsavedGuard(isDirty(state, { hasReceipt: receiptStep.card.phase !== "empty" }));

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

  // The open trips to choose from. Without them the form works as it did.
  useEffect(() => {
    api<{ trips: Array<FormTrip & { status: string }> }>("/api/trips")
      .then((data) => setTrips(data.trips.filter((t) => t.status === "open")))
      .catch(() => setTrips([]));
  }, []);

  /** Puts the bill on a trip ("" for none). Everyone on the trip comes onto the bill, and nobody else stays. */
  const pickTrip = useCallback(
    async (tripId: string) => {
      setRefusal(null);
      if (!tripId) {
        setTrip(null);
        setParam("trip", "");
        return;
      }
      try {
        const { trip: found } = await api<{ trip: TripView }>(`/api/trips/${tripId}`);
        if (found.status !== "open") throw new ApiError("ทริปนี้สรุปยอดแล้ว", 409);
        const people = found.people.map((p) => ({ _id: p.userId, name: p.name, email: "" }));
        setTrip({ _id: found._id, name: found.name, people });
        setParam("trip", found._id);
        dispatch({ type: "onlyPeople", people: people.filter((p) => p._id !== found.meId).map((p) => ({ localId: makeId(), kind: "user", userId: p._id, name: p.name })) });
      } catch (error) {
        setParam("trip", "");
        setRefusal({ text: errorText(error), restartable: false });
      }
    },
    [setParam],
  );
  const tripAsked = useRef(initialTripId);
  useEffect(() => {
    // After the caller's own row is there, and after a draft of the address brought its rows: the people of the trip join them.
    if (!meId || draftToOpen || !tripAsked.current) return;
    const asked = tripAsked.current;
    tripAsked.current = "";
    void pickTrip(asked);
  }, [draftToOpen, meId, pickTrip]);

  const retryContacts = useCallback(() => setLoadTick((n) => n + 1), []);

  // The draft of the address, once the caller is known: only its Owner can go on with it.
  useEffect(() => {
    if (!draftToOpen || !meId) return;
    let cancelled = false;
    // Nothing to come back to: a reload then starts a new bill.
    const gone = (text: string): Refusal => {
      setParam("draft", "");
      return { text, restartable: false };
    };
    const open = async (): Promise<Refusal | null> => {
      const res = await fetch(`/api/bills/${encodeURIComponent(draftToOpen)}`, { cache: "no-store" });
      const raw = await res.text();
      if (cancelled) return null;
      if (res.status === 404) return gone("ไม่พบฉบับร่างนี้ อาจหมดอายุแล้ว กรุณาเริ่มสร้างบิลใหม่");
      if (res.status === 403) return gone("ไม่มีสิทธิ์แก้บิลนี้");
      if (!res.ok) return readRefusal(res.status, raw);
      const { bill } = JSON.parse(raw) as { bill: SavedDraft };
      if (bill.createdBy?._id !== meId) return gone("ไม่มีสิทธิ์แก้บิลนี้");
      if (bill.stage !== "draft") return gone("บิลนี้เปิดไปแล้ว");
      dispatch({ type: "openDraft", state: stateFromDraft(bill, makeId) });
      if (bill.receiptImageUrl) restorePhoto(bill.receiptImageUrl, bill.receiptImagePublicId ?? "");
      setPlace(bill.place ?? null);
      setDraftBillId(bill._id);
      return null;
    };
    open()
      .catch((): Refusal => ({ text: "เปิดฉบับร่างไม่สำเร็จ กรุณาโหลดหน้านี้ใหม่แล้วลองอีกครั้ง", restartable: false }))
      .then((refused) => {
        if (cancelled) return;
        if (refused) setRefusal(refused);
        setDraftToOpen("");
      });
    return () => {
      cancelled = true;
    };
  }, [draftToOpen, meId, restorePhoto, setParam]);

  // While a draft exists a Guest may open the link at any time: ask the server
  // for the draft's rows now, every 3 s while the tab is visible and when the
  // person comes back to it. A failed read leaves the form as it is.
  useEffect(() => {
    if (!draftBillId) return;
    let cancelled = false;
    const refresh = async () => {
      try {
        const res = await fetch(`/api/bills/${draftBillId}`, { cache: "no-store" });
        if (!res.ok) return;
        const data = (await res.json().catch(() => null)) as { bill?: { participants?: DraftDbParticipant[] } } | null;
        const rows = data?.bill?.participants;
        if (!cancelled && Array.isArray(rows)) dispatch({ type: "syncDraft", rows, idsOnly: true });
      } catch {
        // the next round tries again
      }
    };
    void refresh();
    const timer = window.setInterval(() => {
      if (document.visibilityState === "visible") void refresh();
    }, 3000);
    const onBack = () => void refresh();
    window.addEventListener("focus", onBack);
    document.addEventListener("visibilitychange", onBack);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      window.removeEventListener("focus", onBack);
      document.removeEventListener("visibilitychange", onBack);
    };
  }, [draftBillId]);

  /** Saves the form as a draft (the first time) or updates it. Throws a Refusal the screen shows. */
  const syncDraft = useCallback(async (): Promise<{ id: string; rows: DraftDbParticipant[] }> => {
    // A photo still on its way to the store belongs to the draft too.
    await settlePhoto();
    const first = !draftBillId;
    const res = await fetch(first ? "/api/bills/draft" : `/api/bills/${draftBillId}/draft`, {
      method: first ? "POST" : "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(buildDraftBody({ ...state, ...receipt.forSave() })),
    });
    const raw = await res.text();
    let data: { bill?: { _id?: string; participants?: DraftDbParticipant[] } } | null = null;
    try {
      data = JSON.parse(raw);
    } catch {
      data = null;
    }
    if (!res.ok || !data?.bill?._id) throw readRefusal(res.status, raw);
    const id = String(data.bill._id);
    const rows = Array.isArray(data.bill.participants) ? data.bill.participants : [];
    setDraftBillId(id);
    setParam("draft", id);
    dispatch({ type: "syncDraft", rows });
    return { id, rows };
  }, [draftBillId, receipt, setParam, settlePhoto, state]);

  const input = state;
  const computed = useMemo(() => computeBill(input), [input]);
  const pill = useMemo(() => statusPill(state), [state]);

  const allProblems = useMemo(() => formProblems(state), [state]);
  // Problems show once the person has tried to save, and follow edits after that.
  const problems = attempted ? allProblems : [];
  // A discount or a rounding that leaves no bill is said at once, under the lines or under the switch.
  const chargeProblems = useMemo(() => allProblems.filter((p) => p.field === "charges" || p.field === "wholeBaht"), [allProblems]);

  const save = useCallback(async () => {
    // An invite saves the draft itself: a save beside it could make a second one.
    if (savingRef.current || busyRef.current) return;
    if (allProblems.length > 0) {
      setAttempted(true);
      setRefusal(null);
      const el = document.getElementById(`field-${allProblems[0].field}`);
      el?.scrollIntoView({ block: "center", behavior: "smooth" });
      (el?.querySelector("input,textarea,button") as HTMLElement | null)?.focus({ preventScroll: true });
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setRefusal(null);
    try {
      // A photo still on its way to the store: its address is part of what is saved.
      await settlePhoto();
      // A form with a Guest on it always goes through a draft: the server alone
      // decides whether it may open (the one-step route would drop the Guest).
      const throughDraft = !!draftBillId || state.participants.some((p) => p.kind === "guest" || p.kind === "guest_placeholder");
      const id = throughDraft ? (draftBillId || (await syncDraft()).id) : "";
      const res = await fetch(id ? `/api/bills/${id}/publish` : "/api/bills", {
        method: id ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...buildPublishBody({ ...input, ...receipt.forSave() }), ...(trip ? { tripId: trip._id } : {}) }),
      });
      const raw = await res.text();
      if (!res.ok) {
        const r = readRefusal(res.status, raw);
        setRefusal({ text: `บันทึกบิลไม่สำเร็จ: ${r.text}`, restartable: r.restartable && !!id });
        return;
      }
      let data: { bill?: { _id?: string }; billId?: string; _id?: string } = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = {};
      }
      notify(id ? "เปิดบิลสำเร็จ!" : "สร้างบิลสำเร็จ!");
      const billId = String(data.bill?._id ?? data.billId ?? data._id ?? id).trim();
      if (trip) {
        setParam("draft", "");
        leave(`/trips/${trip._id}`);
        return;
      }
      setParam("draft", ""); // it is a bill now: Back must not ask for the draft
      leave(billId ? `/history?billId=${encodeURIComponent(billId)}` : "/history");
    } catch (err) {
      const r = err as Partial<Refusal>;
      if (typeof r?.text === "string") setRefusal({ text: `บันทึกบิลไม่สำเร็จ: ${r.text}`, restartable: !!r.restartable && !!draftBillId });
      else setRefusal({ text: err instanceof Error ? err.message : "เกิดข้อผิดพลาด", restartable: false });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [allProblems, draftBillId, input, leave, receipt, setParam, settlePhoto, state.participants, syncDraft, trip]);

  const addFriend = useCallback((c: Contact) => {
    dispatch({ type: "addPerson", person: { localId: makeId(), kind: "user", userId: c._id, name: c.name } });
  }, []);

  /** Saves the draft if needed, makes the slot's one-use link and copies it. */
  const invite = useCallback(
    async (localId: string) => {
      if (busyRef.current || savingRef.current) return;
      const target = state.participants.find((p) => p.localId === localId);
      if (!target) return;
      busyRef.current = true;
      setInviting(localId);
      setRefusal(null);
      try {
        let url = inviteLinks[localId];
        if (!url) {
          const { id, rows } = await syncDraft();
          const participantId = String(findDraftRowForLocalParticipant(state.participants, target, rows)?._id ?? "");
          if (!participantId) throw { text: "สร้างลิงก์เชิญไม่สำเร็จ ลองใหม่อีกครั้ง", restartable: false } satisfies Refusal;
          const res = await fetch(`/api/bills/${id}/invite`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ participantId, maxUses: 1 }),
          });
          const raw = await res.text();
          let data: { invitePath?: string } | null = null;
          try {
            data = JSON.parse(raw);
          } catch {
            data = null;
          }
          if (!res.ok || !data?.invitePath) throw readRefusal(res.status, raw);
          url = `${window.location.origin}${data.invitePath}`;
          setInviteLinks((prev) => ({ ...prev, [localId]: url as string }));
        }
        try {
          await navigator.clipboard.writeText(url);
          setInviteNote(`คัดลอกลิงก์ของ ${target.name} แล้ว ส่งให้เขาเปิดได้เลย`);
        } catch {
          setInviteNote(`คัดลอกอัตโนมัติไม่ได้ ลิงก์ของ ${target.name}: ${url}`);
        }
        setCopied(localId);
        window.setTimeout(() => setCopied((prev) => (prev === localId ? "" : prev)), 1500);
      } catch (err) {
        const r = err as Partial<Refusal>;
        if (typeof r?.text === "string") setRefusal({ text: r.text, restartable: !!r.restartable });
        else setRefusal({ text: err instanceof Error ? err.message : "เกิดข้อผิดพลาด", restartable: false });
      } finally {
        busyRef.current = false;
        setInviting("");
      }
    },
    [inviteLinks, state.participants, syncDraft],
  );

  /** The draft is gone: a fresh form that still holds what was typed. */
  const restart = useCallback(() => {
    dispatch({ type: "restartKeepingItems" });
    setDraftBillId("");
    setParam("draft", "");
    setInviteLinks({});
    setCopied("");
    setInviteNote("");
    setRefusal(null);
  }, [setParam]);

  /** The address follows the choice, so that a reload keeps it. */
  const changeType = useCallback(
    (splitType: SplitType) => {
      dispatch({ type: "setSplitType", splitType });
      setParam("type", splitType);
    },
    [setParam],
  );

  const addGuest = useCallback(() => dispatch({ type: "addGuest", localId: makeId() }), []);

  return {
    /** A saved draft is on its way: there is nothing to type into yet. */
    opening: draftToOpen !== "",
    draftBillId,
    inviteLinks,
    copied,
    inviting,
    inviteNote,
    refusal,
    dismissRefusal: () => setRefusal(null),
    state,
    receiptStep,
    place,
    trips,
    trip,
    derived: { computed, pill, contacts: trip?.people ?? contacts, meId, chargeProblems },
    problems,
    saving,
    contactsFailed,
    retryContacts,
    actions: { dispatch, changeType, save, retryContacts, addFriend, addGuest, pickTrip, invite, restart, newId: makeId },
  };
}

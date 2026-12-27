"use client";

// The receipt step behind one interface: the card's state, the read waiting for
// the person's check, and the photo. Reading and uploading are here; the rules
// they follow (what the card says, what a late answer may do) are in
// receiptStep.ts and lib/client/formReceipt.ts.
import { useCallback, useEffect, useRef, useState, type Dispatch } from "react";
import { messageFrom } from "@/lib/client/api";
import { compressForOcr } from "@/lib/client/compressForOcr";
import { fetchJsonWithLimit } from "@/lib/client/fetchJsonWithLimit";
import type { FormReceipt } from "@/lib/client/formReceipt";
import type { FormAction } from "./formState";
import { readToFormPatch, type AcceptedRead } from "./ocrAccept";
import type { OcrRead } from "./ocrReview";
import { initialReceiptStep, parseReadResponse, readFailureReason, receiptStepReducer, type PickMode, type ReceiptStep, type StepAction } from "./receiptStep";

/** The one limit the read runs under, as on the old pages. */
const READ_LIMIT_MS = 90_000;
/** The photo's upload: the save waits for it, so it cannot wait for ever. Not measured (no real upload may be made here): the owner sizes it from real calls. */
const UPLOAD_LIMIT_MS = 60_000;

export type PendingReview = { pick: number; read: OcrRead; fileName: string };

export function useReceiptStep({
  receipt,
  getDraftBillId,
  dispatchForm,
  newId,
}: {
  receipt: FormReceipt;
  getDraftBillId: () => string;
  dispatchForm: Dispatch<FormAction>;
  newId: () => string;
}) {
  const [step, setStep] = useState<ReceiptStep>(initialReceiptStep);
  const stepRef = useRef<ReceiptStep>(initialReceiptStep);
  const [review, setReview] = useState<PendingReview | null>(null);
  // The picture of the pick being read, and that of the photo the bill has (#69).
  const [urls, setUrls] = useState({ picked: "", held: "" });
  const urlsRef = useRef(urls);
  // The compressed file of the pick in hand, kept until the read is accepted or dropped.
  const fileRef = useRef<{ pick: number; file: File; receiptPick: number } | null>(null);
  const uploadRef = useRef<Promise<void> | null>(null);
  // The read in flight: a new pick, a rejected read or leaving the form stops it (it is billed per call).
  const readAbortRef = useRef<AbortController | null>(null);

  const send = useCallback((action: StepAction) => {
    stepRef.current = receiptStepReducer(stepRef.current, action);
    setStep(stepRef.current);
    return stepRef.current;
  }, []);

  const changeUrls = useCallback((next: { picked: string; held: string }) => {
    for (const url of [urlsRef.current.picked, urlsRef.current.held]) {
      if (url && url !== next.picked && url !== next.held) URL.revokeObjectURL(url);
    }
    urlsRef.current = next;
    setUrls(next);
  }, []);
  const showPicked = useCallback((file: File | null) => changeUrls({ ...urlsRef.current, picked: file ? URL.createObjectURL(file) : "" }), [changeUrls]);
  /** The pick was used: its picture is the bill's now. */
  const holdPicked = useCallback(() => changeUrls({ picked: "", held: urlsRef.current.picked }), [changeUrls]);

  useEffect(
    () => () => {
      for (const url of [urlsRef.current.picked, urlsRef.current.held]) if (url) URL.revokeObjectURL(url);
      readAbortRef.current?.abort();
    },
    [],
  );

  /** Stores the photo (in the draft's folder when a draft exists); throws the server's sentence. */
  const postPhoto = useCallback(
    async (file: File): Promise<{ url: string; publicId: string }> => {
      const fd = new FormData();
      fd.append("file", file);
      const billId = getDraftBillId();
      if (billId) fd.append("billId", billId);
      let res: Awaited<ReturnType<typeof fetchJsonWithLimit>>;
      try {
        res = await fetchJsonWithLimit("/api/ocr/upload-receipt", { method: "POST", body: fd }, UPLOAD_LIMIT_MS);
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") throw new Error("อัปโหลดรูปบิลใช้เวลานานเกินไป โปรดลองใหม่อีกครั้ง");
        throw err;
      }
      const body = res.body as { url?: string; publicId?: string } | null;
      if (!res.ok || !body?.url) throw new Error(messageFrom(body, res.status));
      return { url: body.url, publicId: body.publicId || "" };
    },
    [getDraftBillId],
  );

  const upload = useCallback(
    (file: File, pick: number, receiptPick: number): Promise<void> => {
      const run = (async () => {
        const stored = await postPhoto(file);
        receipt.set(stored.url, stored.publicId, receiptPick);
      })();
      const tracked = run.then(
        () => {
          send({ type: "photoSaved", pick });
        },
        () => {
          send({ type: "photoFailed", pick });
        },
      );
      uploadRef.current = tracked;
      return tracked;
    },
    [postPhoto, receipt, send],
  );

  /** A new photo: "scan" reads it, "keep" only stores it. */
  const choose = useCallback(
    async (picked: File, mode: PickMode) => {
      const { pick } = send({ type: "pick", fileName: picked.name, mode });
      const receiptPick = receipt.begin();
      readAbortRef.current?.abort();
      readAbortRef.current = null;
      fileRef.current = null;
      setReview(null);
      showPicked(null);
      const mine = () => stepRef.current.pick === pick;
      try {
        const file = await compressForOcr(picked);
        if (!mine()) return;
        showPicked(file);
        fileRef.current = { pick, file, receiptPick };

        if (mode === "keep") {
          let stored: { url: string; publicId: string };
          try {
            stored = await postPhoto(file);
          } catch (err) {
            if (mine()) send({ type: "readFailed", pick, reason: err instanceof Error ? err.message : "อัปโหลดรูปบิลไม่สำเร็จ" });
            return;
          }
          if (!mine()) return;
          receipt.set(stored.url, stored.publicId, receiptPick);
          holdPicked();
          send({ type: "kept", pick });
          return;
        }

        const fd = new FormData();
        fd.append("file", file);
        const controller = new AbortController();
        readAbortRef.current = controller;
        const res = await fetchJsonWithLimit("/api/ocr", { method: "POST", body: fd, signal: controller.signal }, READ_LIMIT_MS);
        if (!mine()) return;
        const parsed = parseReadResponse(res.status, res.body);
        if (!parsed.ok) {
          send({ type: "readFailed", pick, reason: parsed.reason });
          return;
        }
        setReview({ pick, read: parsed.read, fileName: picked.name });
        send({ type: "readyForReview", pick });
      } catch (err) {
        if (!mine()) return;
        const timedOut = err instanceof Error && err.name === "AbortError";
        send({ type: "readFailed", pick, reason: readFailureReason(timedOut ? { kind: "timeout" } : { kind: "network" }) });
      }
    },
    [holdPicked, postPhoto, receipt, send, showPicked],
  );

  /** "ใช้ข้อมูลนี้": the form takes the title and items; the photo is stored in the background. */
  const accept = useCallback(
    (accepted: AcceptedRead) => {
      const current = review;
      if (!current || current.pick !== stepRef.current.pick) return;
      const patch = readToFormPatch(accepted, newId);
      dispatchForm({ type: "applyRead", ...patch });
      const count = patch.items.filter((it) => it.name.trim()).length;
      send({ type: "accepted", pick: current.pick, count });
      setReview(null);
      const photo = fileRef.current;
      if (!photo || photo.pick !== current.pick) return;
      receipt.use(photo.receiptPick);
      holdPicked();
      void upload(photo.file, current.pick, photo.receiptPick);
    },
    [dispatchForm, holdPicked, newId, receipt, review, send, upload],
  );

  /** "ไม่ใช้ข้อมูลนี้": the form stays as it was, with the photo it had before this pick, if any. */
  const reject = useCallback(() => {
    readAbortRef.current?.abort();
    send({ type: "rejected" });
    receipt.drop();
    fileRef.current = null;
    setReview(null);
    showPicked(null);
  }, [receipt, send, showPicked]);

  /** The photo of a draft that was opened again. The bill has it already; its file name was not kept. */
  const restore = useCallback(
    (url: string, publicId: string) => {
      receipt.set(url, publicId);
      changeUrls({ picked: "", held: url });
      send({ type: "restored", fileName: "รูปใบเสร็จ" });
    },
    [changeUrls, receipt, send],
  );

  /** "กรอกเอง" / "ไม่มีใบเสร็จ": nothing is read; this pick is forgotten. */
  const manual = reject;

  /** Waits for a photo upload that is still on its way (the save needs its address). */
  const settle = useCallback(async () => {
    if (uploadRef.current) await uploadRef.current;
  }, []);

  // While a pick is read or checked its own picture shows; otherwise the bill's.
  const photoUrl = step.card.phase === "reading" || step.card.phase === "review" ? urls.picked : urls.held;

  return { card: step.card, held: step.held, review, photoUrl, actions: { choose, accept, reject, manual, settle, restore } };
}

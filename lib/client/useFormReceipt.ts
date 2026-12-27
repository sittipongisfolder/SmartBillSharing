"use client";

import { useRef } from "react";
import { createFormReceipt, type FormReceipt } from "@/lib/client/formReceipt";

/**
 * One receipt holder per mounted create-bill form. A ref rather than state: the
 * background upload sets it outside a render, and the save reads it at once.
 */
export function useFormReceipt(): FormReceipt {
  const ref = useRef<FormReceipt | null>(null);
  if (ref.current === null) ref.current = createFormReceipt();
  return ref.current;
}

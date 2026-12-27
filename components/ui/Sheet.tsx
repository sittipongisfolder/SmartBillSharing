"use client";

import type { ReactNode } from "react";
import { Dialog, DialogBackdrop, DialogPanel, DialogTitle } from "@headlessui/react";
import { XMarkIcon } from "@heroicons/react/24/outline";

const WIDTH = { sm: "sm:max-w-sm", md: "sm:max-w-lg", lg: "sm:max-w-2xl" } as const;

/**
 * A dialog: a sheet rising from the bottom of a phone, a centred box on a wider
 * screen. It has a name, traps the keyboard, closes on Escape and gives the
 * focus back to what opened it.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  size = "md",
  footer,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
  size?: keyof typeof WIDTH;
  /** Buttons that stay in view while the body scrolls. */
  footer?: ReactNode;
}) {
  return (
    <Dialog open={open} onClose={onClose} className="relative z-[60]">
      <DialogBackdrop className="fixed inset-0 animate-fade-in bg-ink/45" />
      <div className="fixed inset-0 flex items-end justify-center sm:items-center sm:p-4">
        <DialogPanel
          className={`flex max-h-[92dvh] w-full animate-sheet-up flex-col rounded-t-2xl bg-paper shadow-xl sm:rounded-2xl ${WIDTH[size]}`}
        >
          <div className="flex items-start justify-between gap-3 px-5 pt-5">
            <DialogTitle className="text-lg font-bold text-ink">{title}</DialogTitle>
            <button
              type="button"
              onClick={onClose}
              className="-m-2 grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-table hover:text-ink"
              aria-label="ปิด"
            >
              <XMarkIcon className="h-6 w-6" aria-hidden="true" />
            </button>
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-5 pt-3">{children}</div>
          {footer ? (
            <div className="border-t border-line-soft px-5 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))]">
              {footer}
            </div>
          ) : null}
        </DialogPanel>
      </div>
    </Dialog>
  );
}

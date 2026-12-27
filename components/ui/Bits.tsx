"use client";

import { useId, useState, type InputHTMLAttributes, type ReactNode } from "react";
import { EyeIcon, EyeSlashIcon } from "@heroicons/react/24/outline";

/** The first letter of a name on a coloured disc. The colour follows the name, so a person keeps theirs. */
const AVATAR_TONES = [
  "bg-[#dfe7f7] text-[#1f3a7a]",
  "bg-[#fde6c8] text-[#8a4a00]",
  "bg-[#d9efe4] text-[#0c5a40]",
  "bg-[#f3def0] text-[#73296b]",
  "bg-[#e3e6ec] text-[#3a4558]",
];

export function Avatar({ name, size = "md" }: { name: string; size?: "sm" | "md" | "lg" }) {
  const text = (name ?? "").trim();
  let hash = 0;
  for (const ch of text) hash = (hash * 31 + ch.codePointAt(0)!) >>> 0;
  const tone = AVATAR_TONES[hash % AVATAR_TONES.length];
  const box = size === "sm" ? "h-8 w-8 text-sm" : size === "lg" ? "h-14 w-14 text-xl" : "h-10 w-10 text-base";
  // Thai combining marks cannot stand alone: take the first whole character.
  const initial = Array.from(text)[0]?.toUpperCase() ?? "?";
  return (
    <span
      className={`grid shrink-0 place-items-center rounded-full font-display font-bold ${box} ${tone}`}
      aria-hidden="true"
    >
      {initial}
    </span>
  );
}

export function Spinner({ label = "กำลังโหลด", className = "" }: { label?: string; className?: string }) {
  return (
    <span className={`inline-flex items-center gap-2 text-ink-soft ${className}`} role="status">
      <span
        className="h-4 w-4 animate-spin rounded-full border-2 border-line border-t-ink"
        aria-hidden="true"
      />
      <span>{label}</span>
    </span>
  );
}

/** What a list shows when it has nothing: what that means, and the thing to do about it. */
export function EmptyState({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-line px-5 py-8 text-center">
      <p className="font-display text-lg font-semibold text-ink">{title}</p>
      {children ? <p className="mx-auto mt-1 max-w-sm text-ink-soft">{children}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

/** A labelled input. The label is tied to the field, and so are its hint and its error. */
export function TextField({
  label,
  hint,
  error,
  className = "",
  id,
  ...input
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
} & InputHTMLAttributes<HTMLInputElement>) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const describedBy = [hint ? `${fieldId}-hint` : "", error ? `${fieldId}-error` : ""].filter(Boolean).join(" ");
  return (
    <div className={className}>
      <label className="label" htmlFor={fieldId}>
        {label}
      </label>
      <input
        id={fieldId}
        className="field"
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        {...input}
      />
      {hint && !error ? (
        <p className="hint" id={`${fieldId}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="error-text" id={`${fieldId}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** A password field with a button to show what was typed. */
export function PasswordField({
  label,
  hint,
  error,
  className = "",
  id,
  ...input
}: {
  label: string;
  hint?: ReactNode;
  error?: string | null;
} & Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const autoId = useId();
  const fieldId = id ?? autoId;
  const [shown, setShown] = useState(false);
  const describedBy = [hint ? `${fieldId}-hint` : "", error ? `${fieldId}-error` : ""].filter(Boolean).join(" ");
  return (
    <div className={className}>
      <label className="label" htmlFor={fieldId}>
        {label}
      </label>
      <div className="relative">
        <input
          id={fieldId}
          type={shown ? "text" : "password"}
          className="field pr-12"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          {...input}
        />
        <button
          type="button"
          onClick={() => setShown((v) => !v)}
          className="absolute right-0 top-0 grid h-11 w-11 place-items-center rounded-lg text-ink-soft hover:text-ink"
          aria-label={shown ? "ซ่อนรหัสผ่าน" : "แสดงรหัสผ่าน"}
          aria-pressed={shown}
        >
          {shown ? (
            <EyeSlashIcon className="h-5 w-5" aria-hidden="true" />
          ) : (
            <EyeIcon className="h-5 w-5" aria-hidden="true" />
          )}
        </button>
      </div>
      {hint && !error ? (
        <p className="hint" id={`${fieldId}-hint`}>
          {hint}
        </p>
      ) : null}
      {error ? (
        <p className="error-text" id={`${fieldId}-error`} role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

/** The title of a page, with the one action that belongs to the whole page. */
export function PageHeader({
  title,
  lead,
  action,
}: {
  title: string;
  lead?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <header className="mb-5 flex flex-wrap items-end justify-between gap-x-4 gap-y-3">
      <div className="min-w-0">
        <h1 className="text-2xl font-bold text-ink sm:text-[1.75rem]">{title}</h1>
        {lead ? <p className="mt-1 max-w-prose text-ink-soft">{lead}</p> : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

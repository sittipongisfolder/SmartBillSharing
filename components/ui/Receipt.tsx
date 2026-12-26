import type { ReactNode } from "react";
import { isZeroShare } from "@/lib/billStatus";
import { chargeRows, shareRows, type OwnShare, type ShownChargeLine } from "@/lib/chargeView";
import { formatAmount } from "@/lib/money";
import { paidSoFarParts, type ShareMoney } from "@/lib/shareMoney";

/**
 * A bill, shown as the paper receipt it stands for: a sheet with a torn lower
 * edge. Only bills use this; forms and settings stay flat.
 */
export function Receipt({
  children,
  className = "",
  as: Tag = "div",
}: {
  children: ReactNode;
  className?: string;
  as?: "div" | "article" | "li" | "section";
}) {
  return (
    <Tag className={`receipt-wrap ${className}`}>
      <div className="receipt">{children}</div>
    </Tag>
  );
}

/** One printed line: a label, dots, an amount at the right edge. */
export function Leader({
  label,
  amount,
  strong = false,
  muted = false,
  children,
}: {
  label: ReactNode;
  /** A number is printed as money; anything else is shown as given. */
  amount?: number | ReactNode;
  strong?: boolean;
  muted?: boolean;
  children?: ReactNode;
}) {
  return (
    <div className={`leader ${muted ? "text-ink-soft" : ""}`}>
      <span className={`leader-label ${strong ? "font-semibold" : ""}`}>{label}</span>
      <span className="leader-dots" aria-hidden="true" />
      <span className={`amount ${strong ? "text-lg font-bold" : "font-semibold"}`}>
        {typeof amount === "number" ? formatAmount(amount) : amount}
      </span>
      {children}
    </div>
  );
}

/** Quiet printed lines, one per row. */
export function MoneyLines({ rows }: { rows: ReturnType<typeof chargeRows> }) {
  return rows.map((row, i) => <Leader key={i} label={row.label} amount={row.amount} muted />);
}

/** The Charge lines of a bill, one printed line each; nothing for a bill without them. */
export function ChargeLines({ lines }: { lines?: readonly ShownChargeLine[] }) {
  return <MoneyLines rows={chargeRows(lines)} />;
}

/**
 * What the reader's own Share is made of, set in under it: it explains the
 * amount above and adds nothing to it. Nothing for a Share without parts.
 */
export function ShareBreakdown({ lines, row }: { lines?: readonly ShownChargeLine[]; row: OwnShare }) {
  const parts = shareRows(lines, row);
  if (parts.length === 0) return null;
  return (
    <div role="group" aria-label="ที่มาของยอดของคุณ" className="space-y-1 border-l-2 border-line pl-3 text-sm">
      <MoneyLines rows={parts} />
    </div>
  );
}

/** What was paid so far and what is still due, or to hand back. A narrow row breaks between the two, not inside one. */
export function PaidSoFar({ money, className = "" }: { money: ShareMoney; className?: string }) {
  const parts = paidSoFarParts(money);
  if (parts.length === 0) return null;
  return (
    <p className={`text-sm font-medium text-ink ${className}`}>
      {parts.map((part, i) => (
        <span key={part}>
          <span className="whitespace-nowrap">{i < parts.length - 1 ? `${part} ·` : part}</span>{" "}
        </span>
      ))}
    </p>
  );
}

export type StampKind = "paid" | "owe" | "wait" | "draft";

const STAMP_CLASS: Record<StampKind, string> = {
  paid: "stamp-paid",
  owe: "stamp-owe",
  wait: "stamp-wait",
  draft: "stamp-draft",
};

/**
 * The payment status, as the rubber stamp a cashier puts on a bill.
 * `fresh` plays the stamp coming down once, for a status that just changed.
 */
export function Stamp({
  kind,
  children,
  fresh = false,
  className = "",
}: {
  kind: StampKind;
  children: ReactNode;
  fresh?: boolean;
  className?: string;
}) {
  return (
    <span className={`stamp ${STAMP_CLASS[kind]} ${fresh ? "animate-stamp" : ""} ${className}`}>{children}</span>
  );
}

/** The stamp for a whole bill's status. */
export function BillStamp({ status, stage }: { status?: string; stage?: string }) {
  if (stage === "draft") return <Stamp kind="draft">ฉบับร่าง</Stamp>;
  if (status === "paid") return <Stamp kind="paid">จ่ายครบแล้ว</Stamp>;
  if (status === "pending") return <Stamp kind="wait">จ่ายบางส่วน</Stamp>;
  return <Stamp kind="owe">ยังไม่มีใครจ่าย</Stamp>;
}

/**
 * The stamp for one person's share. A caller that passes `stage` and `amount`
 * gets "unpaid" only when something is owed: no "unpaid" stamp on a draft (the
 * owner may still change the shares) or on a share of 0.00. "Paid" stays.
 */
export function ShareStamp({
  paid,
  fresh = false,
  amount,
  stage,
}: {
  paid: boolean;
  fresh?: boolean;
  amount?: number;
  stage?: string;
}) {
  if (!paid && stage === "draft") return null;
  if (!paid && typeof amount === "number" && isZeroShare(amount)) return null;
  return paid ? (
    <Stamp kind="paid" fresh={fresh}>
      จ่ายแล้ว
    </Stamp>
  ) : (
    <Stamp kind="owe">ยังไม่จ่าย</Stamp>
  );
}

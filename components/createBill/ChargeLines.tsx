"use client";

// The Charge lines under the Items total: one card per line, and the buttons
// that add one. Every amount comes from computeBill, the same numbers the saved
// bill carries. Each control is 44 px high or more.
import { useEffect, useRef, type Dispatch } from "react";
import { PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import { defaultRule, type ChargeLine, type ChargeUnit, type SplitRule } from "@/lib/charges";
import { QUICK_CHARGES, chargeText, hasCharge } from "@/lib/createBill/charges";
import type { FormAction } from "@/lib/createBill/formState";
import type { ChargeRow } from "@/lib/createBill/types";
import { formatAmount, parseMoney } from "@/lib/money";
import { MoneyField, Segmented } from "./kit";

const UNITS: ReadonlyArray<{ value: ChargeUnit; label: string }> = [
  { value: "baht", label: "฿" },
  { value: "percent", label: "%" },
];
const RULES: ReadonlyArray<{ value: SplitRule; label: string }> = [
  { value: "in_proportion", label: "ตามสัดส่วน" },
  { value: "equally", label: "เท่ากัน" },
];

/** By item only: how one line is divided between the people. */
function RuleSwitch({ name, value, onChange }: { name: string; value: SplitRule; onChange: (rule: SplitRule) => void }) {
  return (
    <div className="mt-2">
      <Segmented label={`วิธีแบ่ง${name}`} options={RULES} value={value} onChange={onChange} />
    </div>
  );
}

export function ChargeLines({
  lines,
  amounts,
  byItem,
  discountTooLarge,
  newId,
  dispatch,
}: {
  lines: ChargeRow[];
  /** What each card adds to the Bill total, by its id. */
  amounts: Record<string, number>;
  byItem: boolean;
  /** The discounts leave no bill: their fields are marked. */
  discountTooLarge: boolean;
  newId: () => string;
  dispatch: Dispatch<FormAction>;
}) {
  // The button that was pressed goes away (a removed card) or is no longer the
  // next thing to use (a new card): where the focus goes once the change is drawn.
  const focusNext = useRef("");
  useEffect(() => {
    if (focusNext.current) document.getElementById(focusNext.current)?.focus();
    focusNext.current = "";
  }, [lines]);

  const lowers = (line: ChargeRow) => (amounts[line.id] ?? 0) < 0;
  const add = (charge: (typeof QUICK_CHARGES)[number]) => {
    const id = newId();
    focusNext.current = `charge-${id}`;
    dispatch({ type: "addCharge", id, charge });
  };
  const remove = (index: number) => {
    const next = lines[index + 1] ?? lines[index - 1];
    focusNext.current = next ? `charge-remove-${next.id}` : `charge-add-${lines[index].kind}`;
    dispatch({ type: "removeCharge", id: lines[index].id });
  };

  return (
    <div className="mt-3" role="group" aria-label="ค่าใช้จ่ายเพิ่มเติมและส่วนลด">
      {lines.length > 0 ? (
        <ul className="space-y-2">
          {lines.map((line, index) => (
            <li key={line.id} className="rounded-[var(--radius-control)] border-[1.5px] border-line-soft p-2.5" data-testid={`charge-${line.kind}`}>
              <div className="flex items-center gap-2">
                <label htmlFor={`charge-${line.id}`} className="min-w-0 flex-1 break-words font-medium">
                  {line.name}
                </label>
                <span className="amount shrink-0 font-semibold" data-testid="charge-amount">
                  {formatAmount(amounts[line.id] ?? 0)} ฿
                </span>
                <button
                  type="button"
                  id={`charge-remove-${line.id}`}
                  className="grid h-11 w-11 shrink-0 place-items-center rounded-lg text-ink-soft hover:bg-table"
                  aria-label={`ลบ${line.name}`}
                  onClick={() => remove(index)}
                >
                  <TrashIcon className="h-5 w-5" aria-hidden="true" />
                </button>
              </div>
              <div className="mt-1 flex items-center gap-2">
                <div className="min-w-0 flex-1">
                  <MoneyField
                    id={`charge-${line.id}`}
                    label={`${line.name} (${line.unit === "percent" ? "เปอร์เซ็นต์" : "บาท"})`}
                    suffix={line.unit === "percent" ? "%" : "฿"}
                    value={line.value === "" ? "" : parseMoney(line.value)}
                    normalize={(raw) => chargeText(line.unit, raw, line.value)}
                    invalid={discountTooLarge && lowers(line)}
                    describedBy={discountTooLarge && lowers(line) ? "err-charges" : undefined}
                    onText={(text) => dispatch({ type: "typeCharge", id: line.id, text })}
                  />
                </div>
                {line.kind === "food_discount" ? (
                  <div className="w-28 shrink-0">
                    <Segmented label={`หน่วยของ${line.name}`} options={UNITS} value={line.unit} onChange={(unit) => dispatch({ type: "setChargeUnit", id: line.id, unit })} />
                  </div>
                ) : null}
              </div>
              {byItem ? (
                <RuleSwitch name={line.name} value={line.rule ?? defaultRule(line.kind)} onChange={(rule) => dispatch({ type: "setChargeRule", id: line.id, rule })} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 flex flex-wrap gap-2">
        {QUICK_CHARGES.map((charge) => (
          <button
            key={charge.kind}
            type="button"
            id={`charge-add-${charge.kind}`}
            className="btn btn-quiet px-3"
            aria-label={`เพิ่ม${charge.name}`}
            disabled={hasCharge(lines, charge)}
            onClick={() => add(charge)}
          >
            <PlusIcon className="h-4 w-4" aria-hidden="true" />
            {charge.name}
          </button>
        ))}
      </div>
    </div>
  );
}

/** The difference a typed Bill total leaves, and the way back to the computed one. */
export function AdjustmentLine({
  line,
  byItem,
  onReset,
  dispatch,
}: {
  line: ChargeLine;
  byItem: boolean;
  /** Runs after the way back was taken: this line, with the button in it, is gone then. */
  onReset: () => void;
  dispatch: Dispatch<FormAction>;
}) {
  return (
    <div className="mt-2" data-testid="adjustment">
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-saffron-deep">
        <span>
          {line.name}{" "}
          <span className="amount font-semibold">
            {line.amount > 0 ? "+" : ""}
            {formatAmount(line.amount)} ฿
          </span>
        </span>
        <button
          type="button"
          className="btn btn-quiet min-h-11 px-3 text-sm"
          onClick={() => {
            dispatch({ type: "useItemsTotal" });
            onReset();
          }}
        >
          ใช้ยอดที่คิดได้
        </button>
      </div>
      {byItem ? <RuleSwitch name={line.name} value={line.rule ?? defaultRule(line.kind)} onChange={(rule) => dispatch({ type: "setAdjustmentRule", rule })} /> : null}
    </div>
  );
}

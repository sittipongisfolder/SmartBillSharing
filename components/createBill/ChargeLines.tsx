"use client";

// The Charge lines under the Items total: one card per line, and the buttons
// that add one. Every amount comes from computeBill, the same numbers the saved
// bill carries. Each control is 44 px high or more.
import { useEffect, useRef, useState, type Dispatch } from "react";
import { PlusIcon, TrashIcon } from "@heroicons/react/24/outline";
import { MAX_CHARGE_NAME, defaultRule, unitsOf, type ChargeLine, type ChargeUnit, type SplitRule } from "@/lib/charges";
import {
  PRESETS,
  QUICK_CHARGES,
  SUGGESTED_CHARGES,
  chargeName,
  chargeText,
  hasCharge,
  isCutToFees,
  isFull,
  isNameCut,
  nameProblem,
  namedCharge,
  roomNote,
  withPreset,
  type NewCharge,
  type Preset,
} from "@/lib/createBill/charges";
import type { FormChargeProblem } from "@/lib/createBill/chargeProblem";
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

const NAMED_KINDS: ReadonlyArray<{ value: "fee" | "fee_discount"; label: string }> = [
  { value: "fee", label: "ค่าใช้จ่าย" },
  { value: "fee_discount", label: "ลดค่าส่ง/ค่าอื่น ๆ" },
];
const OTHER_BUTTON = "charge-add-other";

/** "อื่น ๆ": a name to tap, which adds its line at once, or one to type. */
function OtherCharge({ lines, onAdd }: { lines: ChargeRow[]; onAdd: (charge: NewCharge) => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"fee" | "fee_discount">("fee");
  const [problem, setProblem] = useState("");
  const [wasCut, setWasCut] = useState(false);
  return (
    <div id="charge-other" role="group" aria-label="เพิ่มรายการอื่น ๆ" className="mt-2 rounded-[var(--radius-control)] border-[1.5px] border-line-soft p-2.5">
      <div className="flex flex-wrap gap-2">
        {SUGGESTED_CHARGES.map((charge) => (
          <button key={charge.name} type="button" className="btn btn-quiet px-3" aria-label={`เพิ่ม${charge.name}`} disabled={hasCharge(lines, charge)} onClick={() => onAdd(charge)}>
            {charge.name}
          </button>
        ))}
      </div>
      <form
        className="mt-3"
        noValidate
        onSubmit={(e) => {
          e.preventDefault();
          const found = nameProblem(lines, name);
          setProblem(found);
          if (found) document.getElementById("charge-name")?.focus();
          else onAdd(namedCharge(name, kind === "fee_discount"));
        }}
      >
        <label htmlFor="charge-name" className="label">
          หรือตั้งชื่อเอง
        </label>
        <Segmented label="ชนิดของรายการ" options={NAMED_KINDS} value={kind} onChange={setKind} />
        <div className="mt-2 flex gap-2">
          <input
            id="charge-name"
            className="field min-w-0 flex-1"
            placeholder="เช่น ค่าจอดรถ"
            autoComplete="off"
            enterKeyHint="done"
            value={name}
            aria-invalid={problem !== "" || undefined}
            aria-describedby={problem || wasCut ? "charge-name-note" : undefined}
            onChange={(e) => {
              setName(chargeName(e.target.value));
              setWasCut(isNameCut(e.target.value));
              setProblem("");
            }}
          />
          <button type="submit" className="btn btn-ink shrink-0" aria-label="เพิ่มรายการที่ตั้งชื่อเอง">
            เพิ่ม
          </button>
        </div>
        <div id="charge-name-note" role="status">
          {problem ? <p className="error-text break-words">{problem}</p> : wasCut ? <p className="mt-1 text-sm text-ink-soft">ชื่อยาวได้ไม่เกิน {MAX_CHARGE_NAME} ตัวอักษร</p> : null}
        </div>
      </form>
    </div>
  );
}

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
  problem,
  newId,
  dispatch,
}: {
  lines: ChargeRow[];
  /** What each card adds to the Bill total, by its id. */
  amounts: Record<string, number>;
  byItem: boolean;
  /** Why the lines leave no bill: the fields of the discounts at fault are marked. */
  problem: FormChargeProblem | null;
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

  const [naming, setNaming] = useState(false);
  const full = isFull(lines);
  const isNaming = naming && !full;
  const note = roomNote(lines);

  const isMarked = (line: ChargeRow) => problem?.marked.includes(line.id) ?? false;
  const isCut = (line: ChargeRow) => isCutToFees(line, amounts[line.id]);
  const notesOf = (line: ChargeRow) => [isMarked(line) ? "err-charges" : "", isCut(line) ? `charge-cut-${line.id}` : ""].filter(Boolean).join(" ");
  const add = (charge: NewCharge) => {
    const id = newId();
    focusNext.current = `charge-${id}`;
    setNaming(false);
    dispatch({ type: "addCharge", id, charge });
  };
  const addPreset = (preset: Preset) => {
    const ids = [newId(), newId()];
    const first = withPreset(lines, preset, ids).find((line) => !lines.includes(line));
    // An amount to type gets the keypad; a card filled in already is only shown.
    if (first) focusNext.current = first.value === "" ? `charge-${first.id}` : `charge-card-${first.id}`;
    setNaming(false);
    dispatch({ type: "addPreset", preset: preset.id, ids });
  };
  const remove = (index: number) => {
    const next = lines[index + 1] ?? lines[index - 1];
    // The last card gone: the button that adds it again, "อื่น ๆ" for a name of the Owner's own.
    const quick = QUICK_CHARGES.find((charge) => charge.kind === lines[index].kind && charge.name === lines[index].name);
    focusNext.current = next ? `charge-remove-${next.id}` : quick ? `charge-add-${quick.kind}` : OTHER_BUTTON;
    dispatch({ type: "removeCharge", id: lines[index].id });
  };

  return (
    <div className="mt-3" role="group" aria-label="ค่าใช้จ่ายเพิ่มเติมและส่วนลด">
      {lines.length > 0 ? (
        <ul className="space-y-2">
          {lines.map((line, index) => (
            <li key={line.id} id={`charge-card-${line.id}`} tabIndex={-1} className="rounded-[var(--radius-control)] border-[1.5px] border-line-soft p-2.5" data-testid={`charge-${line.kind}`}>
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
                    invalid={isMarked(line)}
                    describedBy={notesOf(line) || undefined}
                    onText={(text) => dispatch({ type: "typeCharge", id: line.id, text })}
                  />
                </div>
                {unitsOf(line.kind).length > 1 ? (
                  <div className="w-28 shrink-0">
                    <Segmented label={`หน่วยของ${line.name}`} options={UNITS} value={line.unit} onChange={(unit) => dispatch({ type: "setChargeUnit", id: line.id, unit })} />
                  </div>
                ) : null}
              </div>
              {isCut(line) ? <p id={`charge-cut-${line.id}`} className="mt-1 text-sm text-saffron-deep">ลดได้ไม่เกินค่าส่งและค่าอื่น ๆ ที่เป็นบาท</p> : null}
              {byItem ? (
                <RuleSwitch name={line.name} value={line.rule ?? defaultRule(line.kind)} onChange={(rule) => dispatch({ type: "setChargeRule", id: line.id, rule })} />
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 grid grid-cols-2 gap-2">
        {PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className="btn btn-quiet flex-col gap-0 px-2"
            disabled={withPreset(lines, preset, []) === lines}
            onClick={() => addPreset(preset)}
          >
            {preset.name} <span className="text-xs font-normal text-ink-soft">{preset.about}</span>
          </button>
        ))}
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        {QUICK_CHARGES.map((charge) => (
          <button
            key={charge.kind}
            type="button"
            id={`charge-add-${charge.kind}`}
            className="btn btn-quiet px-3"
            aria-label={`เพิ่ม${charge.name}`}
            disabled={full || hasCharge(lines, charge)}
            onClick={() => add(charge)}
          >
            <PlusIcon className="h-4 w-4" aria-hidden="true" />
            {charge.name}
          </button>
        ))}
        <button
          type="button"
          id={OTHER_BUTTON}
          className="btn btn-quiet px-3"
          aria-expanded={isNaming}
          aria-controls={isNaming ? "charge-other" : undefined}
          disabled={full}
          onClick={() => setNaming(!naming)}
        >
          <PlusIcon className="h-4 w-4" aria-hidden="true" />
          อื่น ๆ
        </button>
      </div>
      {isNaming ? <OtherCharge lines={lines} onAdd={add} /> : null}
      <p role="status" className={note ? "mt-2 text-sm text-ink-soft" : ""}>
        {note}
      </p>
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

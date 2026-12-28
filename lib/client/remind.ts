// "Remind now" (#147) as the bill page shows it.

/** Whether a person who owes can be asked now: already asked today, or they turned reminders off. */
export type RemindState = "ready" | "today" | "off";
/** One row of GET /api/bills/[billId]/remind. */
export type RemindPerson = { userId: string; name: string; state: RemindState };

/** What came of asking: `line` and `app` reached them (`app` alone when LINE is not linked), `lineFailed` only in the app. */
export type RemindOutcome = "line" | "app" | "lineFailed" | "today" | "off" | "failed";
/** One row of the answer to POST /api/bills/[billId]/remind. */
export type RemindResult = { userId: string; name: string; outcome: RemindOutcome };

const LINES: Array<[RemindOutcome, string]> = [
  ["line", "ส่งทาง LINE และในแอปแล้ว"],
  ["app", "แจ้งในแอปแล้ว (ยังไม่ได้เชื่อม LINE)"],
  ["lineFailed", "แจ้งในแอปแล้ว แต่ส่งทาง LINE ไม่สำเร็จ"],
  ["today", "ทวงไปแล้ววันนี้"],
  ["off", "ปิดรับการทวงไว้"],
  ["failed", "ส่งไม่สำเร็จ ลองใหม่ได้"],
];

/** Who was reached and who was not, a line for each kind of answer. */
export function remindSummary(people: Array<{ name: string; outcome: RemindOutcome }>): string[] {
  return LINES.flatMap(([outcome, text]) => {
    const names = people.filter((person) => person.outcome === outcome).map((person) => person.name);
    return names.length > 0 ? [`${text}: ${names.join(", ")}`] : [];
  });
}

/** Before anything is pressed: the people who cannot be asked now, and why. */
export const notReadySummary = (people: RemindPerson[]): string[] =>
  remindSummary(people.flatMap(({ name, state }) => (state === "ready" ? [] : [{ name, outcome: state }])));

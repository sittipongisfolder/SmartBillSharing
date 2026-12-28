// "Remind now" (#147) as the bill page shows it.

/** How often one person is reminded of one bill, or one Transfer of a trip, in all. */
export const REMINDERS_PER_BILL = 3;

/** Whether a person who owes can be asked now: already asked today, asked as often as is allowed (`limit`), or they turned reminders off. */
export type RemindState = "ready" | "today" | "limit" | "off";
/** One row of GET /api/bills/[billId]/remind. */
export type RemindPerson = { userId: string; name: string; state: RemindState };

/** What came of asking: `line` and `app` reached them (`app` alone when LINE is not linked), `lineFailed` only in the app, and so did `appOnly`, when the month's LINE messages are nearly used up. */
export type RemindOutcome = "line" | "app" | "lineFailed" | "appOnly" | "today" | "limit" | "off" | "failed";
/** One row of the answer to POST /api/bills/[billId]/remind. */
export type RemindResult = { userId: string; name: string; outcome: RemindOutcome };

const LINES: Array<[RemindOutcome, string]> = [
  ["line", "ส่งทาง LINE และในแอปแล้ว"],
  ["app", "แจ้งในแอปแล้ว (ยังไม่ได้เชื่อม LINE)"],
  ["lineFailed", "แจ้งในแอปแล้ว แต่ส่งทาง LINE ไม่สำเร็จ"],
  ["appOnly", "แจ้งในแอปแล้ว ไม่ได้ส่งทาง LINE เพราะโควตา LINE ของเดือนนี้ใกล้เต็ม"],
  ["today", "ทวงไปแล้ววันนี้"],
  ["limit", `ทวงครบ ${REMINDERS_PER_BILL} ครั้งแล้ว`],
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

/** Whether the person has the reminder, by whatever way. */
export const wasReminded = ({ outcome }: { outcome: RemindOutcome }) => outcome === "line" || outcome === "app" || outcome === "lineFailed" || outcome === "appOnly";

/** Before anything is pressed: the people who cannot be asked now, and why. */
export const notReadySummary = (people: RemindPerson[]): string[] =>
  remindSummary(people.flatMap(({ name, state }) => (state === "ready" ? [] : [{ name, outcome: state }])));

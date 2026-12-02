// The banks an account can name, in one place. Accounts store the bank's Thai
// name (that is what older records hold), so this list is also the list of
// values a profile may save, and `normalizeBankName` brings an older or
// misspelt value back to the one spelling.

export type Bank = { id: string; name: string; logoPath: string };

export const BANKS: readonly Bank[] = [
  { id: "kbank", name: "กสิกรไทย", logoPath: "/banks/kbank.svg" },
  { id: "ktb", name: "กรุงไทย", logoPath: "/banks/ktb.svg" },
  { id: "bbl", name: "กรุงเทพ", logoPath: "/banks/bbl.svg" },
  { id: "scb", name: "ไทยพาณิชย์", logoPath: "/banks/scb.svg" },
  { id: "bay", name: "กรุงศรีอยุธยา", logoPath: "/banks/bay.svg" },
  { id: "ttb", name: "ทหารไทยธนชาต (ttb)", logoPath: "/banks/ttb.svg" },
  { id: "gsb", name: "ออมสิน", logoPath: "/banks/gsb.svg" },
  { id: "baac", name: "ธ.ก.ส.", logoPath: "/banks/baac.svg" },
  { id: "uob", name: "ยูโอบี (UOB)", logoPath: "/banks/uob.svg" },
  { id: "cimb", name: "ซีไอเอ็มบี ไทย (CIMB Thai)", logoPath: "/banks/cimb.svg" },
  { id: "kkp", name: "เกียรตินาคินภัทร (KKP)", logoPath: "/banks/kkp.svg" },
  { id: "lhb", name: "แลนด์ แอนด์ เฮ้าส์ (LH Bank)", logoPath: "/banks/lhb.svg" },
  { id: "icbc", name: "ไอซีบีซี (ICBC Thai)", logoPath: "/banks/icbc.svg" },
  { id: "sc", name: "สแตนดาร์ดชาร์เตอร์ด (ไทย)", logoPath: "/banks/sc.svg" },
];

/** Spellings that were offered by a page once, mapped to the bank they meant. */
const ALIASES: Record<string, string> = {
  // The settings page offered ICBC without its second "ี".
  "ไอซีบซี (ICBC Thai)": "icbc",
};

export function findBank(value: unknown): Bank | undefined {
  if (typeof value !== "string") return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const lower = text.toLowerCase();
  return (
    BANKS.find((bank) => bank.name === text) ??
    BANKS.find((bank) => bank.id === lower) ??
    BANKS.find((bank) => bank.id === ALIASES[text])
  );
}

/** The bank's one spelling, or the text as given when it is not a known bank. */
export function normalizeBankName(value: unknown): string {
  const text = typeof value === "string" ? value.trim() : "";
  return findBank(text)?.name ?? text;
}

export function isKnownBank(value: unknown): boolean {
  return findBank(value) !== undefined;
}

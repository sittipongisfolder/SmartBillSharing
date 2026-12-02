// What the receipt reader hands to the create pages, one line per item.

export type OcrItem = {
  name: string;
  qty: number;
  unit_price: number;
  line_total: number;
};

/**
 * The create pages work a line out as quantity × unit price. When the receipt's
 * line total cannot be written that way in whole satang ("3 for 100" is
 * 33.333… each, so 3 × 33.33 = 99.99), the line is given as one item at its
 * printed total, with the quantity kept in its name.
 */
export function keepLineTotal(item: OcrItem): OcrItem {
  const lineSatang = Math.round(item.line_total * 100);
  const rebuilt = Math.round(item.unit_price * 100) * item.qty;
  if (item.qty <= 1 || lineSatang <= 0 || rebuilt === lineSatang) return item;
  return { name: `${item.name} (×${item.qty})`, qty: 1, unit_price: item.line_total, line_total: item.line_total };
}

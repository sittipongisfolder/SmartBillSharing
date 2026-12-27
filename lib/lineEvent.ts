// Values read from a LINE webhook body are only typed, not checked: the JSON
// can hold an object or an array where a string is expected. A value that goes
// into a Mongo filter must be a plain string, or `{ $ne: null }` would be read
// as an operator.
export function asLineString(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 && value.length <= 200 ? value : null;
}

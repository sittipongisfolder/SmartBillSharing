'use client';

import { useState, type ChangeEvent, type InputHTMLAttributes } from 'react';
import { draftOnFocus } from '@/lib/moneyInputDraft';

type MoneyInputProps = Omit<InputHTMLAttributes<HTMLInputElement>, 'value' | 'type' | 'inputMode'> & {
  /** The stored amount; '' when the field is empty. */
  value: number | '';
  /** Keeps a typed text to digits and at most two decimals. */
  normalize: (text: string) => string;
  /** The amount was worked out by the screen, not typed: focusing starts an empty field and shows it as the placeholder. */
  derived?: boolean;
};

/**
 * A money field that can be typed into. While it has focus it shows what the
 * person typed ("12", "12.", "12.5"); when it loses focus it shows the amount
 * with two decimals. Formatting on every key press made typing impossible:
 * "1" became "1.00" and the next digit landed after the decimals.
 */
export default function MoneyInput({ value, normalize, derived = false, onChange, onFocus, onBlur, placeholder, ...rest }: MoneyInputProps) {
  const [draft, setDraft] = useState<string | null>(null);

  const formatted = value === '' ? '' : Number(value).toFixed(2);

  const handleChange = (e: ChangeEvent<HTMLInputElement>) => {
    setDraft(normalize(e.target.value));
    onChange?.(e);
  };

  return (
    <input
      {...rest}
      type="text"
      inputMode="decimal"
      placeholder={derived && formatted ? formatted : placeholder}
      value={draft ?? formatted}
      onChange={handleChange}
      onFocus={(e) => {
        // Start from the plain number, so "200.00" is edited as "200".
        setDraft(draftOnFocus(value, derived));
        onFocus?.(e);
      }}
      onBlur={(e) => {
        setDraft(null);
        onBlur?.(e);
      }}
    />
  );
}

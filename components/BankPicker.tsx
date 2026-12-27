'use client';

import Image from 'next/image';
import { useState } from 'react';
import { Listbox, ListboxButton, ListboxOption, ListboxOptions } from '@headlessui/react';
import { CheckIcon, ChevronUpDownIcon } from '@heroicons/react/24/outline';
import { BANKS, findBank } from '@/lib/banks';

function BankLogo({ id, name, logoPath }: { id: string; name: string; logoPath: string }) {
  const [broken, setBroken] = useState(false);
  if (broken) {
    const latin = name.match(/[A-Za-z]{2,}/)?.[0];
    return (
      <span className="grid h-6 w-6 shrink-0 place-items-center rounded bg-table text-[0.625rem] font-bold text-ink-soft" aria-hidden="true">
        {latin ? latin.slice(0, 2).toUpperCase() : Array.from(name)[0]}
      </span>
    );
  }
  return (
    <Image
      key={id}
      src={logoPath}
      alt=""
      width={24}
      height={24}
      className="h-6 w-6 shrink-0 rounded object-contain"
      onError={() => setBroken(true)}
    />
  );
}

/** Choosing a bank from the one list the server also checks against. */
export default function BankPicker({
  value,
  onChange,
  label = 'ธนาคาร',
  error,
}: {
  value: string;
  onChange: (bankName: string) => void;
  label?: string;
  error?: string | null;
}) {
  const selected = findBank(value);
  return (
    <div>
      <Listbox value={selected?.name ?? ''} onChange={onChange}>
        <span className="label">{label}</span>
        <div className="relative">
          <ListboxButton
            className="field flex items-center gap-2 text-left"
            aria-invalid={error ? true : undefined}
            aria-label={selected ? `${label}: ${selected.name}` : label}
          >
            {selected ? (
              <>
                <BankLogo {...selected} />
                <span className="min-w-0 flex-1 truncate">{selected.name}</span>
              </>
            ) : (
              <span className="flex-1 text-ink-faint">เลือกธนาคาร</span>
            )}
            <ChevronUpDownIcon className="h-5 w-5 shrink-0 text-ink-faint" aria-hidden="true" />
          </ListboxButton>
          <ListboxOptions
            anchor="bottom start"
            className="z-[65] mt-1 max-h-72 w-[var(--button-width)] overflow-auto rounded-xl border border-line bg-paper p-1 shadow-lg focus:outline-none"
          >
            {BANKS.map((bank) => (
              <ListboxOption
                key={bank.id}
                value={bank.name}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg px-2 data-[focus]:bg-table"
              >
                {({ selected: isSelected }) => (
                  <>
                    <BankLogo {...bank} />
                    <span className="min-w-0 flex-1 truncate">{bank.name}</span>
                    {isSelected ? <CheckIcon className="h-5 w-5 text-ink" aria-hidden="true" /> : null}
                  </>
                )}
              </ListboxOption>
            ))}
          </ListboxOptions>
        </div>
      </Listbox>
      {error ? (
        <p className="error-text" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  );
}

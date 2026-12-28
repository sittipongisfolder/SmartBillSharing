import Link from 'next/link';

/** The dark band on top of a trip; the page's first card is laid over its lower edge. */
export default function TripHeader({ name, line }: { name: string; line: string }) {
  return (
    <header className="bg-ink pb-12 pt-3 text-white">
      <div className="mx-auto max-w-5xl px-4">
        <Link href="/history?tab=trips" className="inline-flex min-h-11 items-center underline-offset-4 hover:underline">
          กลับไปที่ทริปทั้งหมด
        </Link>
        <h1 className="mt-1 text-[1.75rem] font-bold leading-tight text-white wrap-anywhere">{name}</h1>
        <p className="mt-1 text-white/80 wrap-anywhere">{line}</p>
      </div>
    </header>
  );
}

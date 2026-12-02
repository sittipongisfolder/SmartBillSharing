'use client';

export default function Pager({
  page,
  limit,
  total,
  onPage,
}: {
  page: number;
  limit: number;
  total: number;
  onPage: (page: number) => void;
}) {
  const pages = Math.max(1, Math.ceil(total / limit));
  if (total === 0) return null;
  const first = (page - 1) * limit + 1;
  const last = Math.min(total, page * limit);
  return (
    <nav aria-label="เลื่อนหน้า" className="mt-4 flex items-center justify-between gap-3 text-sm text-ink-soft">
      <span>
        {first.toLocaleString('th-TH')}–{last.toLocaleString('th-TH')} จาก {total.toLocaleString('th-TH')}
      </span>
      <div className="flex gap-2">
        <button type="button" className="btn btn-quiet btn-sm" disabled={page <= 1} onClick={() => onPage(page - 1)}>
          ก่อนหน้า
        </button>
        <button type="button" className="btn btn-quiet btn-sm" disabled={page >= pages} onClick={() => onPage(page + 1)}>
          ถัดไป
        </button>
      </div>
    </nav>
  );
}

import { Leader, Receipt } from '@/components/ui/Receipt';
import { formatThaiDate } from '@/lib/dates';
import { distanceText, walkText, type Shop, type ShopStats } from '@/lib/lunch/pick';
import { formatAmount } from '@/lib/money';

/** The shop the spin gave, printed as the bill it will be: its items are still blank. */
export default function ResultReceipt({ shop, stats, turn, people }: { shop: Shop; stats?: ShopStats; turn: number; people: string[] }) {
  const about = [shop.own ? 'ร้านของเรา' : shop.kind, shop.distanceM === undefined ? '' : [distanceText(shop.distanceM), walkText(shop.distanceM)].filter(Boolean).join(' ')].filter(Boolean);
  return (
    <div>
      <div className="printer-slot" aria-hidden="true" />
      {/* The paper comes out from under the slot. */}
      <div className="-mt-1.5 overflow-hidden px-3.5 pb-3">
        <Receipt as="section" className="printing">
          <div className="px-5 pb-2 pt-6" aria-live="polite">
            <p className="text-sm text-ink-soft">สุ่มครั้งที่ {turn}</p>
            <h1 className="text-[2rem] font-bold leading-tight text-ink wrap-anywhere">{shop.name}</h1>
            {about.length > 0 ? <p className="text-ink-soft">{about.join(' · ')}</p> : null}
            <hr className="perforation my-3" />
            {stats ? (
              <div className="space-y-1">
                <Leader label="เคยไป" amount={`${stats.visits} ครั้ง`} />
                <Leader label="เฉลี่ยคนละ" amount={formatAmount(stats.perPerson)} />
                <Leader label="ไปครั้งล่าสุด" amount={formatThaiDate(stats.lastAt)} />
              </div>
            ) : (
              <p className="text-ink-soft">ยังไม่เคยมีบิลที่ร้านนี้</p>
            )}
            <hr className="perforation my-3" />
            <p className="mb-2 text-sm text-ink-soft">รายการอาหาร รอถ่ายใบเสร็จหลังกิน</p>
            <div className="space-y-2.5" aria-hidden="true">
              {[
                ['w-36', 'w-12'],
                ['w-28', 'w-10'],
                ['w-40', 'w-12'],
              ].map(([name, price]) => (
                <div key={name} className="flex justify-between">
                  <span className={`h-2.5 rounded-full bg-line-soft ${name}`} />
                  <span className={`h-2.5 rounded-full bg-line-soft ${price}`} />
                </div>
              ))}
            </div>
            <hr className="perforation my-3" />
            <p className="text-[0.9375rem] wrap-anywhere">
              ไปกับ <span className="font-semibold">{people.join(', ')}</span>
            </p>
          </div>
        </Receipt>
      </div>
    </div>
  );
}

'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { startTransition } from 'react';
import MessagePage from '@/components/ui/MessagePage';

/** Shown in place of a page that broke. `digest` is the number of the same error in the server's log. */
export default function ErrorPage({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  const router = useRouter();
  // reset() alone draws the same failed answer again: the page is asked for anew first.
  const again = () =>
    startTransition(() => {
      router.refresh();
      reset();
    });
  return (
    <MessagePage
      title="เปิดหน้านี้ไม่สำเร็จ"
      code={error.digest}
      action={
        <>
          <button type="button" className="btn btn-primary" onClick={again}>
            ลองใหม่
          </button>
          <Link href="/" className="btn btn-quiet">
            กลับหน้าหลัก
          </Link>
        </>
      }
    >
      ลองใหม่อีกครั้ง ถ้ายังไม่ได้ ให้กลับหน้าหลักแล้วเข้ามาใหม่
    </MessagePage>
  );
}

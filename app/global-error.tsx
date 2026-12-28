'use client';

import './globals.css';
import MessagePage from '@/components/ui/MessagePage';

/** Shown when the frame around every page broke, so it brings its own document and loads the site afresh. */
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  return (
    <html lang="th">
      <body className="antialiased">
        <title>เปิดเว็บไม่สำเร็จ</title>
        <MessagePage
          title="เปิดเว็บไม่สำเร็จ"
          code={error.digest}
          action={
            <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
              โหลดใหม่
            </button>
          }
        >
          ลองโหลดใหม่อีกครั้ง ถ้ายังไม่ได้ ให้รอสักครู่แล้วเข้ามาใหม่
        </MessagePage>
      </body>
    </html>
  );
}

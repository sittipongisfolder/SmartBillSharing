import type { Metadata } from 'next';
import Link from 'next/link';
import MessagePage from '@/components/ui/MessagePage';

export const metadata: Metadata = { title: 'ไม่พบหน้านี้' };

export default function NotFound() {
  return (
    <MessagePage title="ไม่พบหน้านี้" action={<Link href="/" className="btn btn-primary">กลับหน้าหลัก</Link>}>
      ลิงก์อาจพิมพ์ผิดหรือใช้ไม่ได้แล้ว ถ้าเพื่อนส่งมาให้ ขอลิงก์ใหม่จากเจ้าของบิลได้เลย
    </MessagePage>
  );
}

import { Suspense } from 'react';
import type { Metadata } from 'next';
import VerifyEmailClient from './VerifyEmailClient';

export const metadata: Metadata = { title: 'ยืนยันอีเมล', robots: { index: false } };

export default function VerifyEmailPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <VerifyEmailClient />
    </Suspense>
  );
}

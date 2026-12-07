'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import CreateBillForm from '@/components/createBill/CreateBillForm';
import type { SplitType } from '@/lib/createBill';

const TYPES: SplitType[] = ['equal', 'percentage', 'personal'];

function Inner() {
  const asked = useSearchParams().get('type');
  const type = TYPES.find((t) => t === asked) ?? 'equal';
  return <CreateBillForm initialType={type} />;
}

export default function NewBillPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <Inner />
    </Suspense>
  );
}

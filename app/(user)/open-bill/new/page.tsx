'use client';

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import CreateBillForm from '@/components/createBill/CreateBillForm';
import { SPLIT_TYPE_ORDER } from '@/lib/labels';

function Inner() {
  const params = useSearchParams();
  const asked = params.get('type');
  const type = SPLIT_TYPE_ORDER.find((t) => t === asked) ?? 'equal';
  return <CreateBillForm initialType={type} draftId={params.get('draft') ?? ''} tripId={params.get('trip') ?? ''} />;
}

export default function NewBillPage() {
  return (
    <Suspense fallback={<div className="min-h-dvh" />}>
      <Inner />
    </Suspense>
  );
}

'use client';

import { useState, type FormEvent } from 'react';
import { TextField } from '@/components/ui/Bits';

/**
 * A guest's name for the bill. Sent once (a second tap while it is on its way
 * does nothing), and a refusal is shown here as a sentence, not as raw data.
 */
export default function JoinForm({ token }: { token: string }) {
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (sending) return;
    const displayName = name.trim();
    if (!displayName) {
      setError('กรุณากรอกชื่อที่จะแสดงในบิล');
      return;
    }
    setSending(true);
    setError('');
    try {
      const form = new FormData();
      form.set('token', token);
      form.set('displayName', displayName);
      const res = await fetch('/api/guest/join', { method: 'POST', body: form });
      if (res.redirected) {
        window.location.assign(res.url);
        return;
      }
      const data = (await res.json().catch(() => null)) as { error?: string } | null;
      setError(data?.error ?? 'เข้าร่วมบิลไม่สำเร็จ กรุณาลองอีกครั้ง');
    } catch {
      setError('เชื่อมต่อไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง');
    }
    setSending(false);
  };

  return (
    <form onSubmit={handleSubmit} className="mt-6 space-y-4" noValidate>
      <TextField
        label="ชื่อของคุณในบิลนี้"
        name="displayName"
        maxLength={80}
        autoComplete="nickname"
        value={name}
        onChange={(e) => setName(e.target.value)}
        hint="เจ้าของบิลและเพื่อนในบิลจะเห็นชื่อนี้"
        error={error || null}
      />
      <button type="submit" className="btn btn-primary btn-block" disabled={sending}>
        {sending ? 'กำลังเข้าร่วม…' : 'เข้าร่วมบิล'}
      </button>
      <p className="text-center text-sm text-ink-soft">ไม่ต้องสมัครสมาชิก</p>
    </form>
  );
}

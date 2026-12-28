"use client";

// Adding people to the bill, in a bottom sheet: friends and people already on
// the owner's bills, or a search for anyone else. A stranger cannot be added
// until they accept a friend request, so their row offers one.
import { useEffect, useRef, useState } from "react";
import { MagnifyingGlassIcon } from "@heroicons/react/24/outline";
import { Avatar, Spinner } from "@/components/ui/Bits";
import { Sheet } from "@/components/ui/Sheet";
import { api, errorText } from "@/lib/client/api";
import { notify } from "@/lib/client/notify";
import { MIN_SEARCH_LENGTH, useUserSearch } from "@/lib/client/useUserSearch";
import type { Contact } from "@/lib/createBill/useCreateBill";

type Tab = "friends" | "search";

function Row({ name, email, action }: { name: string; email: string; action: React.ReactNode }) {
  return (
    <li className="flex min-h-[3.75rem] items-center gap-3 rounded-lg px-1">
      <Avatar name={name} size="sm" />
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium text-ink">{name}</span>
        <span className="block truncate text-xs text-ink-soft">{email}</span>
      </span>
      {action}
    </li>
  );
}

export function PeopleSheet({
  open,
  onClose,
  contacts,
  contactsLoading,
  usedUserIds,
  meId,
  onAdd,
  onTrip = false,
}: {
  open: boolean;
  onClose: () => void;
  contacts: Contact[];
  contactsLoading: boolean;
  usedUserIds: Set<string>;
  meId: string;
  onAdd: (c: Contact) => void;
  /** The bill is on a trip: `contacts` are its people, and nobody else can be added. */
  onTrip?: boolean;
}) {
  const [chosenTab, setTab] = useState<Tab>("friends");
  const tab = onTrip ? "friends" : chosenTab;
  const [query, setQuery] = useState("");
  const [sendingTo, setSendingTo] = useState<string | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const search = useUserSearch(tab === "search" && open ? query : "");

  useEffect(() => {
    if (open && tab === "search") searchRef.current?.focus();
  }, [open, tab]);

  const friends = contacts.filter((c) => c._id !== meId);
  const available = friends.filter((c) => !usedUserIds.has(c._id));
  const results = search.results.filter((u) => !usedUserIds.has(u._id) && u._id !== meId);

  const sendRequest = async (userId: string) => {
    setSendingTo(userId);
    try {
      await api("/api/friends/request", { method: "POST", json: { targetUserId: userId } });
      search.patch(userId, { friendStatus: "request-sent" });
      notify("ส่งคำขอเป็นเพื่อนแล้ว", "ok");
    } catch (error) {
      notify(errorText(error), "error");
    } finally {
      setSendingTo(null);
    }
  };

  const tabs: Array<[Tab, string]> = [
    ["friends", `เพื่อนและคนที่เคยหารด้วย (${available.length})`],
    ["search", "ค้นหาคนอื่น"],
  ];

  return (
    <Sheet
      open={open}
      onClose={onClose}
      title="เพิ่มผู้ร่วมบิล"
      footer={
        <button type="button" className="btn btn-primary btn-block min-h-12" onClick={onClose}>
          เสร็จ
        </button>
      }
    >
      {onTrip ? null : (
      <div className="grid grid-cols-2 gap-1 rounded-lg bg-table p-1" role="tablist" aria-label="วิธีเลือกผู้ร่วมบิล">
        {tabs.map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            onClick={() => setTab(key)}
            className={`min-h-11 rounded-md px-2 text-sm font-semibold leading-tight ${tab === key ? "bg-paper text-ink shadow-sm" : "text-ink-soft"}`}
          >
            {label}
          </button>
        ))}
      </div>
      )}

      {tab === "friends" ? (
        <div className="mt-3">
          {contactsLoading ? (
            <div className="py-4 text-center">
              <Spinner />
            </div>
          ) : available.length === 0 ? (
            <p className="py-4 text-center text-ink-soft">
              {friends.length === 0 ? "ยังไม่มีเพื่อน ค้นหาด้วยชื่อหรืออีเมลได้ที่แท็บ “ค้นหาคนอื่น”" : (onTrip ? "คนในทริปอยู่ในบิลครบแล้ว" : "เพิ่มเพื่อนทุกคนแล้ว")}
            </p>
          ) : (
            <ul className="space-y-1">
              {available.map((c) => (
                <Row
                  key={c._id}
                  name={c.name}
                  email={c.email}
                  action={
                    <button type="button" className="btn btn-quiet min-h-11" onClick={() => onAdd(c)}>
                      เพิ่ม
                    </button>
                  }
                />
              ))}
            </ul>
          )}
        </div>
      ) : (
        <div className="mt-3">
          <label htmlFor="participant-search" className="label">
            ค้นหาด้วยชื่อหรืออีเมล
          </label>
          <div className="relative">
            <MagnifyingGlassIcon className="pointer-events-none absolute left-3 top-1/2 h-5 w-5 -translate-y-1/2 text-ink-faint" aria-hidden="true" />
            <input
              ref={searchRef}
              id="participant-search"
              type="search"
              autoComplete="off"
              placeholder="ชื่อ หรือต้นอีเมล"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="field pl-10"
            />
          </div>

          <div className="mt-2" aria-live="polite">
            {query.trim().length < MIN_SEARCH_LENGTH ? (
              <p className="py-4 text-center text-ink-soft">พิมพ์อย่างน้อย {MIN_SEARCH_LENGTH} ตัวอักษร</p>
            ) : search.loading ? (
              <div className="py-4 text-center">
                <Spinner label="กำลังค้นหา" />
              </div>
            ) : search.error ? (
              <p className="note note-error">{search.error}</p>
            ) : results.length === 0 ? (
              <p className="py-4 text-center text-ink-soft">ไม่พบใครที่ชื่อหรืออีเมลขึ้นต้นด้วย &ldquo;{query.trim()}&rdquo;</p>
            ) : (
              <ul className="space-y-1">
                <li className="px-1 pb-1 text-xs text-ink-soft">
                  เพิ่มเข้าบิลได้เมื่อเป็นเพื่อนกันแล้ว หรือเคยอยู่ในบิลของคุณ ถ้ายังไม่ใช่ ใช้ปุ่ม &ldquo;เพิ่ม Guest&rdquo; แล้วส่งลิงก์ให้แทนได้
                </li>
                {results.map((user) => (
                  <Row
                    key={user._id}
                    name={user.name}
                    email={user.email}
                    action={
                      // The server checks the same rule: a friend, or someone already on one of your bills.
                      user.friendStatus === "friend" || friends.some((f) => f._id === user._id) ? (
                        <button type="button" className="btn btn-quiet min-h-11" onClick={() => onAdd({ _id: user._id, name: user.name, email: user.email })}>
                          เพิ่ม
                        </button>
                      ) : user.friendStatus === "none" ? (
                        <button type="button" className="btn btn-quiet min-h-11" disabled={sendingTo === user._id} onClick={() => void sendRequest(user._id)}>
                          ขอเป็นเพื่อน
                        </button>
                      ) : (
                        <span className="max-w-[9rem] text-right text-xs text-ink-soft">
                          {user.friendStatus === "request-sent" ? "รอตอบรับ" : "รอคุณตอบรับในหน้าเพื่อน"}
                        </span>
                      )
                    }
                  />
                ))}
              </ul>
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}

// One way for a page to call the app's API: JSON in, JSON out, and a failure
// that carries the server's own message so the page can show it.

export class ApiError extends Error {
  status: number;
  /** What the server answered, for a page that shows more than the message; null when it was not JSON. */
  body: unknown;
  constructor(message: string, status: number, body: unknown = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.body = body;
  }
}

export const OFFLINE = "เชื่อมต่อไม่ได้ กรุณาตรวจอินเทอร์เน็ตแล้วลองอีกครั้ง";

const FALLBACK: Record<number, string> = {
  401: "กรุณาเข้าสู่ระบบอีกครั้ง",
  403: "คุณไม่มีสิทธิ์ทำรายการนี้",
  404: "ไม่พบข้อมูลที่ต้องการ",
  413: "ไฟล์ใหญ่เกินไป",
  429: "ทำรายการถี่เกินไป กรุณารอสักครู่แล้วลองใหม่",
};

export function messageFrom(body: unknown, status: number): string {
  if (body && typeof body === "object") {
    const record = body as Record<string, unknown>;
    for (const key of ["error", "message"]) {
      const value = record[key];
      // Short English codes ("Unauthorized", "Server error") are not for people.
      if (typeof value === "string" && value.trim() && /[฀-๿]/.test(value)) return value.trim();
    }
  }
  return FALLBACK[status] ?? "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง";
}

type Options = Omit<RequestInit, "body"> & {
  /** Sent as JSON. For a file, pass `form` instead. */
  json?: unknown;
  form?: FormData;
};

export async function api<T = unknown>(url: string, options: Options = {}): Promise<T> {
  const { json, form, headers, ...rest } = options;

  let response: Response;
  try {
    response = await fetch(url, {
      cache: "no-store",
      ...rest,
      headers: json !== undefined ? { "Content-Type": "application/json", ...headers } : headers,
      body: json !== undefined ? JSON.stringify(json) : form,
    });
  } catch {
    throw new ApiError(OFFLINE, 0);
  }

  let body: unknown = null;
  try {
    body = await response.json();
  } catch {
    body = null;
  }

  // Some routes answer 200 with { ok: false, message }.
  const refused = body && typeof body === "object" && (body as { ok?: unknown }).ok === false;
  if (!response.ok || refused) {
    throw new ApiError(messageFrom(body, response.status), response.status, body);
  }

  return body as T;
}

/** The text to show for anything a `catch` receives. */
export function errorText(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  return "ทำรายการไม่สำเร็จ กรุณาลองอีกครั้ง";
}

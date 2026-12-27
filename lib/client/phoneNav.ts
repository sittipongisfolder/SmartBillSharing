/** Pages where a bill is being made: the phone's tab bar is hidden (focus mode). */
export function showsPhoneTabBar(pathname: string): boolean {
  return !(pathname === "/open-bill/new" || pathname.startsWith("/open-bill/new/"));
}

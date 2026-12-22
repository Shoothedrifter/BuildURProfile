import type { PublishedShare } from "./paymentApi";

// Only a one-time UI message. Access and entitlement always come from the project API.
type Notice = { message?: string; github?: boolean; payment?: boolean; published?: PublishedShare & { revision: number } };
const notices = new Map<string, Notice>();
export function notifyRelease(id: string, notice: Notice) {
  notices.set(id, notice);
}
export function takeReleaseNotice(id: string) {
  const notice = notices.get(id);
  notices.delete(id);
  return notice;
}

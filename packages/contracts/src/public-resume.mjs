/** Web-only opt-in attachment. Never derived from private parsing assets. */
export const MAX_PUBLIC_RESUME_BYTES = 2 * 1024 * 1024;
export function validPublicResume(value) {
  if (!value || typeof value.filename !== 'string' || !/^[^/\\\x00-\x1f]{1,100}\.pdf$/i.test(value.filename)) return false;
  const data = value.dataUrl;
  if (typeof data !== 'string' || data.length > 28 + 4 * Math.ceil(MAX_PUBLIC_RESUME_BYTES / 3) || !/^data:application\/pdf;base64,JVBERi0[A-Za-z0-9+/]*={0,2}$/.test(data)) return false;
  const encoded = data.slice(28);
  return encoded.length % 4 === 0 && encoded.length * 3 / 4 - (encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0) <= MAX_PUBLIC_RESUME_BYTES;
}

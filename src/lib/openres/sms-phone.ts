/** Accept international numbers with common display punctuation. */
export function smsNumber(phone: string) {
  if (!/^\+[\d() .-]+$/.test(phone)) return null;
  const normalized = phone.replace(/[() .-]/g, "");
  return /^\+[1-9]\d{6,14}$/.test(normalized) ? normalized : null;
}

// WhatsApp hand-off links for the library assistant. ONLY builds a wa.me link with a prepared text: nothing is sent
// until the customer taps the button and presses send inside WhatsApp, and files are attached by the customer there.
// The site never receives or stores the customer's file.

export const WA_MAX_TEXT = 900;

/** "مرحبا مكتبة دير شرف 👋\nبدي أستفسر عن: …\n- …" — short lines, no personal data added by the site */
export function waText(subject: string, details: readonly string[] = [], footer: string | null = null): string {
  const lines = ['مرحبا مكتبة دير شرف 👋', subject.trim(), ...details.filter(Boolean).map((d) => `- ${d}`)];
  if (footer) lines.push(footer);
  const text = lines.join('\n');
  return text.length > WA_MAX_TEXT ? `${text.slice(0, WA_MAX_TEXT - 1)}…` : text;
}

/** https://wa.me/<intl>?text=… — the international number without "+" (as wa.me expects) */
export function waLink(intlNumber: string, text: string): string {
  const n = String(intlNumber).replace(/\D/g, '');
  if (!/^9627\d{8}$/.test(n)) throw new Error('invalid store WhatsApp number');
  return `https://wa.me/${n}?text=${encodeURIComponent(text)}`;
}

/**
 * HTML-E-Mails mit Signatur (Dokumente, Mahnungen): the plain text stays the source; the HTML part
 * shows the same text plus a signature from the company data and, if there is one, the logo of
 * the letterhead (inline image). Everything is escaped – no markup from templates or users.
 */

/** Company data for the signature (Firmendaten, as on the letterhead). */
export interface SignatureCompany {
  name: string | null
  street: string | null
  postalCode: string | null
  city: string | null
  phone: string | null
  email: string | null
  website: string | null
  managerName: string | null
  registerCourt: string | null
  registerNumber: string | null
  vatId: string | null
}

const join = (parts: (string | null)[], separator: string) =>
  parts.filter((p): p is string => Boolean(p?.trim())).join(separator) || null

/** Lines of the signature; the first is the company name. Empty lines are left out. */
export function signatureLines(c: SignatureCompany): string[] {
  return [
    c.name,
    c.street,
    join([c.postalCode, c.city], ' '),
    join([c.phone ? `Tel. ${c.phone}` : null, c.email, c.website], ' · '),
    c.managerName ? `Geschäftsführung: ${c.managerName}` : null,
    join([c.registerCourt, c.registerNumber], ' '),
    c.vatId ? `USt-IdNr. ${c.vatId}` : null,
  ].filter((l): l is string => Boolean(l?.trim()))
}

/** Plain text with the signature below the usual delimiter („-- “). */
export function textWithSignature(text: string, lines: readonly string[]): string {
  return lines.length ? `${text.trimEnd()}\n\n-- \n${lines.join('\n')}` : text
}

const escapeHtml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')

/** A line that is only a web address becomes a link (accept an offer, withdraw). */
const lineHtml = (line: string) =>
  /^https?:\/\/\S+$/.test(line.trim())
    ? `<a href="${escapeHtml(line.trim())}">${escapeHtml(line.trim())}</a>`
    : escapeHtml(line)

/** HTML part: paragraphs and line breaks of the text, then the signature (logo, name bold). */
export function emailHtml(
  text: string,
  lines: readonly string[],
  logo: { contentId: string } | null,
): string {
  const paragraphs = text
    .trim()
    .split(/\n\s*\n/)
    .map((p) => `<p>${p.split('\n').map(lineHtml).join('<br>')}</p>`)
    .join('\n')
  const [name, ...rest] = lines
  const signature = [
    logo
      ? `<img src="cid:${escapeHtml(logo.contentId)}" alt="${escapeHtml(name ?? 'Logo')}" style="max-height:60px;max-width:200px;display:block;margin-bottom:8px">`
      : '',
    name ? `<strong>${escapeHtml(name)}</strong>` : '',
    ...rest.map(escapeHtml),
  ]
    .filter(Boolean)
    .join('<br>\n')
  return [
    '<!doctype html>',
    '<html lang="de"><head><meta charset="utf-8"></head>',
    '<body style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1f2933">',
    paragraphs,
    signature
      ? `<p style="margin-top:24px;padding-top:12px;border-top:1px solid #d0d5dd;font-size:12px;color:#52606d">${signature}</p>`
      : '',
    '</body></html>',
  ]
    .filter(Boolean)
    .join('\n')
}

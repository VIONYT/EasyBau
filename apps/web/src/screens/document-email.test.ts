import { describe, expect, it } from 'vitest'
import { withOfferLink } from './document-email'

describe('Link zur Online-Annahme in the e-mail text', () => {
  const text = 'Guten Tag,\n\nanbei unser Angebot.\n\nMit freundlichen Grüßen\nHuber'

  it('goes before the closing, once', () => {
    const first = withOfferLink(text, 'https://bau.example/annahme#a')
    expect(first).toBe(
      'Guten Tag,\n\nanbei unser Angebot.\n\nAngebot online ansehen und annehmen:\nhttps://bau.example/annahme#a\n\nMit freundlichen Grüßen\nHuber',
    )
    // A newer link replaces the earlier one (which no longer works).
    expect(withOfferLink(first, 'https://bau.example/annahme#b')).toBe(first.replace('#a', '#b'))
    // Closed again: nothing of it stays in the text.
    expect(withOfferLink(first, null)).toBe(text)
    expect(withOfferLink('Hallo', 'https://x')).toContain('Hallo\n\nAngebot online')
  })
})

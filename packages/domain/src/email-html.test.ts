import { describe, expect, it } from 'vitest'
import { emailHtml, signatureLines, textWithSignature } from './email-html.js'

const company = {
  name: 'Fliesen Huber GmbH',
  street: 'Werkstraße 2',
  postalCode: '30169',
  city: 'Hannover',
  phone: '0511 123',
  email: 'info@huber.example',
  website: null,
  managerName: 'Anna Huber',
  registerCourt: 'Amtsgericht Hannover',
  registerNumber: 'HRB 1234',
  vatId: 'DE999999999',
}

describe('email signature', () => {
  it('builds the lines from the company data and leaves out empty ones', () => {
    expect(signatureLines(company)).toEqual([
      'Fliesen Huber GmbH',
      'Werkstraße 2',
      '30169 Hannover',
      'Tel. 0511 123 · info@huber.example',
      'Geschäftsführung: Anna Huber',
      'Amtsgericht Hannover HRB 1234',
      'USt-IdNr. DE999999999',
    ])
    expect(
      signatureLines({
        ...company,
        street: ' ',
        postalCode: null,
        city: null,
        phone: null,
        email: null,
        managerName: null,
        registerCourt: null,
        registerNumber: null,
        vatId: null,
      }),
    ).toEqual(['Fliesen Huber GmbH'])
  })

  it('appends the signature to the text', () => {
    expect(textWithSignature('Hallo\n', ['A', 'B'])).toBe('Hallo\n\n-- \nA\nB')
    expect(textWithSignature('Hallo', [])).toBe('Hallo')
  })

  it('renders escaped paragraphs, the logo and the signature', () => {
    const html = emailHtml(
      'Guten Tag <Kunde>,\nanbei.\n\nGrüße & Dank',
      ['Huber "GmbH"', 'Weg 1'],
      {
        contentId: 'logo@easybau',
      },
    )
    expect(html).toContain('<p>Guten Tag &lt;Kunde&gt;,<br>anbei.</p>\n<p>Grüße &amp; Dank</p>')
    expect(html).toContain('<img src="cid:logo@easybau" alt="Huber &quot;GmbH&quot;"')
    expect(html).toContain('<strong>Huber &quot;GmbH&quot;</strong><br>\nWeg 1')
    expect(html).not.toContain('<script')
  })

  it('links a line that is only a web address, escaped', () => {
    const html = emailHtml('Öffnen:\nhttps://bau.example/annahme#a"b\nsiehe https://x.y', [], null)
    expect(html).toContain(
      '<a href="https://bau.example/annahme#a&quot;b">https://bau.example/annahme#a&quot;b</a>',
    )
    expect(html).toContain('siehe https://x.y</p>')
  })

  it('works without logo and without signature', () => {
    const html = emailHtml("It's", [], null)
    expect(html).toContain('<p>It&#39;s</p>')
    expect(html).not.toContain('border-top')
    expect(emailHtml('x', [], { contentId: 'c' })).toContain('alt="Logo"')
  })
})

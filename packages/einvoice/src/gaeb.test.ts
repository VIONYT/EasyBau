import { describe, expect, it } from 'vitest'
import { GaebError, readGaeb, toGaebX84 } from './gaeb.js'
import { readXml, textAt } from './xml-read.js'

const outline = (short: string) =>
  `<OutlineText><OutlTxt><TextOutlTxt><span>${short}</span></TextOutlTxt></OutlTxt></OutlineText>`

let ids = 0
const item = (part: string, body: string, short: string, long = '') => `
  <Item ID="I_${++ids}" RNoPart="${part}">${body}
    <Description>${
      long
        ? `<CompleteText><DetailTxt><Text><p><span>${long}</span></p><p><span>Zweite Zeile</span><br/><span>dritte</span></p></Text></DetailTxt>${outline(short)}</CompleteText>`
        : outline(short)
    }</Description>
  </Item>`

export const X83 = `<?xml version="1.0" encoding="UTF-8"?>
<GAEB xmlns="http://www.gaeb.de/GAEB_DA_XML/DA83/3.3">
  <GAEBInfo><Version>3.3</Version><VersDate>2021-05</VersDate><Date>2026-12-01</Date></GAEBInfo>
  <PrjInfo><NamePrj>Schule Nord</NamePrj><LblPrj>Sanierung Schule Nord</LblPrj><Cur>EUR</Cur></PrjInfo>
  <Award><DP>83</DP><AwardInfo><Cur>EUR</Cur></AwardInfo>
    <BoQ ID="BoQ_1">
      <BoQInfo><Name>LV1</Name><LblBoQ>LV Rohbau</LblBoQ><OutlCompl>AllTxt</OutlCompl>
        <BoQBkdn><Type>BoQLevel</Type><Length>2</Length><Num>Yes</Num></BoQBkdn>
        <BoQBkdn><Type>BoQLevel</Type><Length>2</Length><Num>Yes</Num></BoQBkdn>
        <BoQBkdn><Type>Item</Type><Length>4</Length><Num>Yes</Num></BoQBkdn>
        <BoQBkdn><Type>Index</Type><Length>1</Length><Num>No</Num></BoQBkdn>
      </BoQInfo>
      <BoQBody>
        <Remark ID="R1"><Description><CompleteText><DetailTxt><Text><p><span>Vorbemerkung &amp; Hinweise</span></p></Text></DetailTxt></CompleteText></Description></Remark>
        <PerfDescr ID="P1"><PerfNo>1</PerfNo><PerfLbl>Beton allgemein</PerfLbl><Description><CompleteText><DetailTxt><Text><p><span>C25/30</span></p></Text></DetailTxt></CompleteText></Description></PerfDescr>
        <BoQCtgy ID="C01" RNoPart="01"><LblTx><p><span>Erdarbeiten</span></p></LblTx>
          <BoQBody>
            <BoQCtgy ID="C0101" RNoPart="01"><LblTx><span>Aushub</span></LblTx>
              <BoQBody><Itemlist>
                ${item('0010', '<Qty>120.500</Qty><QU>m3</QU>', 'Boden lösen', 'Boden Klasse 3-5 lösen')}
                ${item('0020', '<LumpSumItem>Yes</LumpSumItem><Qty>1.000</Qty><QU>psch</QU>', 'Baustelle einrichten')}
                ${item('0030', '<Provis>WithoutTotal</Provis><Qty>10</Qty><QU>Std</QU>', 'Stundenlohn Bedarf')}
                ${item('0040', '<ALNGroupNo>1</ALNGroupNo><ALNSerNo>1</ALNSerNo><Qty>120.5</Qty><QU>m3</QU>', 'Alternativ: Bagger')}
                <Item ID="I_idx" RNoPart="0060" RNoIndex="A"><QtyTBD>Yes</QtyTBD><QU>m2</QU></Item>
              </Itemlist></BoQBody>
            </BoQCtgy>
            <BoQCtgy ID="C0102" RNoPart="02"><LblTx><span>Entfällt</span></LblTx><NotApplBoQ>Yes</NotApplBoQ>
              <BoQBody><Itemlist>${item('0010', '<Qty>1</Qty><QU>St</QU>', 'Entfällt')}</Itemlist></BoQBody>
            </BoQCtgy>
          </BoQBody>
        </BoQCtgy>
      </BoQBody>
    </BoQ>
  </Award>
</GAEB>`

describe('GAEB DA XML', () => {
  it('reads an X83 with titles, position kinds, texts and the OZ mask', () => {
    const lv = readGaeb(X83)
    expect(lv.phase).toBe('83')
    expect(lv.problems).toEqual([])
    expect(lv.meta).toMatchObject({
      version: '3.3',
      boqId: 'BoQ_1',
      boqName: 'LV Rohbau',
      projectName: 'Schule Nord',
    })
    expect(lv.meta.breakdown.map((b) => b.type)).toEqual(['BoQLevel', 'BoQLevel', 'Item', 'Index'])
    expect(lv.nodes[0]).toEqual({
      kind: 'text',
      shortText: null,
      longText: 'Vorbemerkung & Hinweise',
    })
    expect(lv.nodes[1]).toEqual({ kind: 'text', shortText: 'Beton allgemein', longText: 'C25/30' })
    const title = lv.nodes[2]
    expect(title).toMatchObject({ kind: 'title', oz: '01', text: 'Erdarbeiten' })
    // A title marked NotApplBoQ is left out.
    expect(title?.kind === 'title' && title.children).toHaveLength(1)
    const sub = title?.kind === 'title' ? title.children[0] : null
    expect(sub).toMatchObject({ kind: 'title', oz: '01.01', text: 'Aushub' })
    const items = sub?.kind === 'title' ? sub.children : []
    expect(
      items.map((i) => (i.kind === 'item' ? [i.oz, i.positionType, i.quantity, i.unit] : null)),
    ).toEqual([
      ['01.01.0010', 'item', '120.5', 'm3'],
      ['01.01.0020', 'lump_sum', '1', 'psch'],
      ['01.01.0030', 'optional', '10', 'Std'],
      ['01.01.0040', 'alternative', '120.5', 'm3'],
      ['01.01.0060.A', 'item', '0', 'm2'],
    ])
    expect(items[0]).toMatchObject({
      shortText: 'Boden lösen',
      longText: 'Boden Klasse 3-5 lösen\nZweite Zeile\ndritte',
    })
    // Without outline text the short text comes from the OZ.
    expect(items[4]).toMatchObject({ shortText: '01.01.0060.A', longText: null })
  })

  it('rejects other versions, phases and broken files', () => {
    expect(() => readGaeb(X83.replace('<Version>3.3', '<Version>3.1'))).toThrow(/nur 3.2 und 3.3/)
    expect(() => readGaeb(X83.replace('<DP>83', '<DP>86'))).toThrow(/X86/)
    expect(() => readGaeb('<x/>')).toThrow(GaebError)
    expect(() => readGaeb('<!DOCTYPE x><GAEB/>')).toThrow(/kein gültiges XML/)
    expect(() => readGaeb(X83.replace(/<BoQBkdn><Type>Item.*?<\/BoQBkdn>/, ''))).toThrow(/OZ-Maske/)
    const bad = readGaeb(
      X83.replace('<Qty>10</Qty>', '<Qty>1,5</Qty>').replace(
        '</Itemlist>',
        '<MarkupItem RNoPart="0070"/></Itemlist>',
      ),
    )
    expect(bad.problems).toEqual([
      'Position 01.01.0030: Menge „1,5“ ist ungültig.',
      'Zuschlagsposition 01.01.0070 wird nicht unterstützt.',
    ])
  })

  it('writes the bid (X84) with prices and title totals', () => {
    const { meta } = readGaeb(X83)
    const bid = {
      meta,
      projectName: 'Projekt',
      date: '2026-12-08',
      programName: 'EasyBau',
      bidder: { name: 'Bau & Co', street: 'Weg 1', postalCode: '12345', city: 'Ort' },
      items: [
        { oz: '01.01.0010', unitPriceCents: 1250n, totalCents: 150625n, counted: true },
        { oz: '01.01.0030', unitPriceCents: 5000n, totalCents: 50000n, counted: false },
        { oz: '01.01.0060.A', unitPriceCents: 999n, totalCents: 0n, counted: true },
      ],
    }
    const xml = toGaebX84(bid)
    const root = readXml(xml)
    expect(textAt(root, 'Award', 'DP')).toBe('84')
    expect(textAt(root, 'Award', 'CTR', 'Address', 'Name1')).toBe('Bau & Co')
    expect(textAt(root, 'Award', 'BoQ', 'BoQInfo', 'Totals', 'Total')).toBe('1506.25')
    expect(xml).toContain('<BoQ ID="BoQ_1">')
    expect(xml).toContain('<Item ID="I3" RNoPart="0010"><UP>12.50</UP><IT>1506.25</IT></Item>')
    expect(xml).toContain('RNoPart="0060" RNoIndex="A"><UP>9.99</UP>')
    expect(xml).not.toContain('LblTx')
    expect(xml).toContain('DA84/3.3')
    const v32 = toGaebX84({ ...bid, meta: { ...meta, version: '3.2' } })
    expect(v32).toContain('<Version>3.2</Version><VersDate>2013-10</VersDate>')
    expect(xml.match(/<Total>1506.25<\/Total>/g)).toHaveLength(3)
    expect(() =>
      toGaebX84({
        meta,
        projectName: 'P',
        date: '2026-12-08',
        programName: 'E',
        bidder: { name: 'B', street: '', postalCode: '', city: '' },
        items: [{ oz: '1.1', unitPriceCents: 0n, totalCents: 0n, counted: true }],
      }),
    ).toThrow(/passt nicht/)
  })
})

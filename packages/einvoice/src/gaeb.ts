import { escapeXml } from './xml.js'
import { child, childrenOf, readXml, textAt, type XmlElement, XmlReadError } from './xml-read.js'

/**
 * GAEB DA XML 3.2/3.3/3.4: read a Leistungsverzeichnis (X81, X82, X83) or an award (X86) and write
 * the bid (X84).
 * Pure, no I/O. The Ordnungszahl is the RNoPart of every level joined with "." (plus RNoIndex);
 * the bid is matched by it, so imported positions keep their OZ (document.gaeb).
 */

/** OZ mask of the tender (BoQBkdn), kept on the document for the bid. */
export interface GaebBreakdown {
  type: 'BoQLevel' | 'Item' | 'Index'
  length: number
  numeric: boolean
}

export interface GaebMeta {
  version: string
  boqId: string
  boqName: string
  projectName: string
  breakdown: GaebBreakdown[]
  /** OZ of Zuschlagspositionen (MarkupItem): imported as lump sum, written back as MarkupItem. */
  markups?: string[]
}

/** What the client's award (X86) says about a position. */
export interface GaebAward {
  /** Awarded unit price in euro as written (e.g. "12.50"); null = none. */
  unitPrice: string | null
  /** Alternative chosen (Accepted) or Bedarfsposition awarded (ProvisAccpt). */
  accepted: boolean
  /** Position entfällt (NotAppl). */
  notApplicable: boolean
}

export type GaebPositionType = 'item' | 'lump_sum' | 'optional' | 'alternative'

export type GaebNode =
  | { kind: 'title'; oz: string; text: string; children: GaebNode[] }
  | {
      kind: 'item'
      oz: string
      positionType: GaebPositionType
      quantity: string
      unit: string
      shortText: string
      longText: string | null
      /** Zuschlagsposition (MarkupItem). */
      markup?: boolean
      /** Only in an award (X86). */
      award?: GaebAward
    }
  | { kind: 'text'; shortText: string | null; longText: string | null }

export interface GaebLv {
  phase: string
  meta: GaebMeta
  nodes: GaebNode[]
  /** Reasons the LV cannot be imported as it is (shown in the preview). */
  problems: string[]
}

export class GaebError extends Error {
  override name = 'GaebError'
}

const READABLE_PHASES = ['81', '82', '83', '86']
/** Version → VersDate of the official schemas the files are checked against. */
const VERSIONS: Record<string, string> = { '3.2': '2013-10', '3.3': '2021-05', '3.4': '2026-09' }
const PRICE = /^-?\d{1,14}(\.\d+)?$/
const QUANTITY = /^-?\d{1,14}(\.\d+)?$/

/** Plain text of a GAEB formatted text (p/span/br …); paragraphs become lines. */
function plain(element: XmlElement | null): string {
  if (!element) return ''
  const walk = (el: XmlElement): string => {
    if (el.name === 'br') return '\n'
    // shortcut: own text before child text – GAEB puts text in <span>, mixed content loses order.
    const inner = el.text + el.children.map(walk).join('')
    return el.name === 'p' ? `${inner.trim()}\n` : inner
  }
  return walk(element)
    .replace(/[ \t ]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

function descriptionOf(el: XmlElement) {
  const description = child(el, 'Description')
  const complete = child(description, 'CompleteText')
  // The short text sits in CompleteText or, without a long text, directly in Description.
  const outline = child(complete, 'OutlineText') ?? child(description, 'OutlineText')
  const short = plain(child(outline, 'OutlTxt'))
  const long = plain(child(complete, 'DetailTxt', 'Text'))
  return { short, long: long || null }
}

const yes = (el: XmlElement, name: string) => textAt(el, name)?.toLowerCase() === 'yes'

/** Reads an LV (X81/X82/X83) or award (X86). Throws GaebError for anything else. */
export function readGaeb(xml: string): GaebLv {
  let root: XmlElement
  try {
    root = readXml(xml)
  } catch (error) {
    if (error instanceof XmlReadError)
      throw new GaebError(`Die Datei ist kein gültiges XML: ${error.message}`)
    throw error
  }
  if (root.name !== 'GAEB') throw new GaebError('Die Datei ist keine GAEB-DA-XML-Datei.')
  const version = textAt(root, 'GAEBInfo', 'Version') ?? ''
  if (!VERSIONS[version]) {
    throw new GaebError(
      `GAEB DA XML ${version || '(ohne Version)'} wird nicht unterstützt, nur 3.2, 3.3 und 3.4.`,
    )
  }
  const award = child(root, 'Award')
  const phase = textAt(award, 'DP') ?? ''
  if (!READABLE_PHASES.includes(phase)) {
    throw new GaebError(
      `Austauschphase X${phase || '?'} kann nicht eingelesen werden, nur Leistungsverzeichnisse (X81, X82, X83) und Aufträge (X86).`,
    )
  }
  const boq = child(award, 'BoQ')
  if (!boq) throw new GaebError('Die Datei enthält kein Leistungsverzeichnis.')
  const info = child(boq, 'BoQInfo')
  const breakdown = childrenOf(info, 'BoQBkdn').map((b) => ({
    type: textAt(b, 'Type') as GaebBreakdown['type'],
    length: Number(textAt(b, 'Length')),
    numeric: textAt(b, 'Num') !== 'No',
  }))
  if (
    !breakdown.length ||
    breakdown.some(
      (b) => !['BoQLevel', 'Item', 'Index'].includes(b.type) || !(b.length >= 1 && b.length <= 14),
    ) ||
    breakdown.filter((b) => b.type === 'Item').length !== 1
  ) {
    throw new GaebError('Die OZ-Maske (BoQBkdn) des Leistungsverzeichnisses ist ungültig.')
  }

  const problems: string[] = []
  const markups: string[] = []
  // A Zuschlagsposition has no unit price, its amount (IT) is the price of the lump sum.
  const awardOf = (el: XmlElement, price: 'UP' | 'IT' = 'UP'): GaebAward => {
    const up = textAt(el, price)
    if (up !== null && !PRICE.test(up))
      problems.push(`Position ${el.attrs.RNoPart ?? ''}: Einheitspreis „${up}“ ist ungültig.`)
    return {
      unitPrice: up !== null && PRICE.test(up) ? up : null,
      accepted: yes(el, 'Accepted') || yes(el, 'ProvisAccpt'),
      notApplicable: yes(el, 'NotAppl'),
    }
  }
  const walk = (body: XmlElement | null, prefix: string[]): GaebNode[] => {
    const nodes: GaebNode[] = []
    const entries = (body?.children ?? []).flatMap((c) =>
      c.name === 'Itemlist' ? c.children : [c],
    )
    for (const el of entries) {
      const parts = el.attrs.RNoPart ? [...prefix, el.attrs.RNoPart] : prefix
      const oz = [...parts, ...(el.attrs.RNoIndex ? [el.attrs.RNoIndex] : [])].join('.')
      if (el.name === 'BoQCtgy') {
        if (yes(el, 'NotApplBoQ')) continue // Titel entfällt
        nodes.push({
          kind: 'title',
          oz,
          text: (plain(child(el, 'LblTx')) || oz).slice(0, 500),
          children: walk(child(el, 'BoQBody'), parts),
        })
      } else if (el.name === 'Item') {
        const { short, long } = descriptionOf(el)
        const quantity = textAt(el, 'Qty') ?? (yes(el, 'QtyTBD') ? '0' : '')
        if (!QUANTITY.test(quantity))
          problems.push(`Position ${oz}: Menge „${quantity}“ ist ungültig.`)
        else if ((quantity.split('.')[1] ?? '').replace(/0+$/, '').length > 4) {
          problems.push(`Position ${oz}: Menge mit mehr als 4 Nachkommastellen.`)
        }
        const alternative = Number(textAt(el, 'ALNSerNo') ?? 0) > 0
        const provis = textAt(el, 'Provis')
        nodes.push({
          kind: 'item',
          oz,
          positionType: alternative
            ? 'alternative'
            : provis === 'WithoutTotal'
              ? 'optional'
              : yes(el, 'LumpSumItem')
                ? 'lump_sum'
                : 'item',
          quantity: quantity.replace(/(\.\d*?)0+$/, '$1').replace(/\.$/, ''),
          unit: textAt(el, 'QU') ?? '',
          shortText: (short || long?.split('\n')[0] || oz).slice(0, 500),
          longText: long ? long.slice(0, 20_000) : null,
          ...(phase === '86' ? { award: awardOf(el) } : {}),
        })
      } else if (el.name === 'Remark' || el.name === 'PerfDescr') {
        // PerfDescr = Ausführungsbeschreibung, referenced by positions; kept as text.
        const { short, long } = descriptionOf(el)
        const label = el.name === 'PerfDescr' ? (textAt(el, 'PerfLbl') ?? '') : ''
        const shortText = (label || short).slice(0, 500) || null
        if (shortText || long) nodes.push({ kind: 'text', shortText, longText: long })
      } else if (el.name === 'MarkupItem') {
        // shortcut: the Zuschlag (percent on other positions) is entered as a lump sum amount, not
        // computed from the referenced positions – until a percent position type exists.
        const { short, long } = descriptionOf(el)
        markups.push(oz)
        nodes.push({
          kind: 'item',
          oz,
          positionType: 'lump_sum',
          quantity: '1',
          unit: 'psch',
          shortText: (short || `Zuschlag ${oz}`).slice(0, 500),
          longText: [long, 'Zuschlagsposition: Betrag als Pauschale eintragen.']
            .filter(Boolean)
            .join('\n\n')
            .slice(0, 20_000),
          markup: true,
          ...(phase === '86' ? { award: awardOf(el, 'IT') } : {}),
        })
      }
    }
    return nodes
  }

  const lv: GaebLv = {
    phase,
    meta: {
      version,
      boqId: boq.attrs.ID ?? 'BoQ',
      boqName: plain(child(info, 'LblBoQ')) || (textAt(info, 'Name') ?? ''),
      projectName: textAt(root, 'PrjInfo', 'NamePrj') ?? '',
      breakdown,
    },
    nodes: walk(child(boq, 'BoQBody'), []),
    problems,
  }
  if (markups.length) lv.meta.markups = markups
  return lv
}

export interface GaebBidItem {
  oz: string
  unitPriceCents: bigint
  totalCents: bigint
  /** Counts in the title totals (not alternative/optional). */
  counted: boolean
  /** Zuschlagsposition: written as MarkupItem with its amount only. */
  markup?: boolean
}

export interface GaebBid {
  meta: GaebMeta
  projectName: string
  date: string
  programName: string
  bidder: { name: string; street: string; postalCode: string; city: string }
  items: GaebBidItem[]
}

const money = (cents: bigint) => {
  const sign = cents < 0n ? '-' : ''
  const abs = cents < 0n ? -cents : cents
  return `${sign}${abs / 100n}.${String(abs % 100n).padStart(2, '0')}`
}
const tag = (name: string, value: string) => `<${name}>${escapeXml(value)}</${name}>`

interface Ctgy {
  part: string
  children: Map<string, Ctgy>
  items: GaebBidItem[]
  total: bigint
}

/**
 * Writes the bid (X84, in the GAEB DA XML version of the tender): only what phase 84 allows – no title texts and no
 * position markers (the client's software takes them from its tender), UP/IT per item, Totals
 * per title. Throws GaebError for an OZ that does not fit the mask of the tender.
 */
export function toGaebX84(bid: GaebBid): string {
  const levels = bid.meta.breakdown.filter((b) => b.type === 'BoQLevel').length
  const indexed = bid.meta.breakdown.some((b) => b.type === 'Index')
  const root: Ctgy = { part: '', children: new Map(), items: [], total: 0n }
  for (const item of bid.items) {
    const parts = item.oz.split('.')
    if (parts.length !== levels + 1 && !(indexed && parts.length === levels + 2)) {
      throw new GaebError(
        `Die OZ ${item.oz} passt nicht zur Gliederung des Leistungsverzeichnisses.`,
      )
    }
    let node = root
    for (const part of parts.slice(0, levels)) {
      const next = node.children.get(part) ?? { part, children: new Map(), items: [], total: 0n }
      node.children.set(part, next)
      if (item.counted) next.total += item.totalCents
      node = next
    }
    if (item.counted) root.total += item.totalCents
    node.items.push(item)
  }

  let ids = 0
  const id = (prefix: string) => `${prefix}${++ids}`
  const itemXml = (item: GaebBidItem) => {
    const parts = item.oz.split('.')
    const index = parts.length > levels + 1 ? parts.at(-1) : null
    const rno = parts[levels] as string
    const attrs = `RNoPart="${escapeXml(rno)}"${index ? ` RNoIndex="${escapeXml(index)}"` : ''}`
    return item.markup
      ? `<MarkupItem ID="${id('M')}" ${attrs}>${tag('IT', money(item.totalCents))}</MarkupItem>`
      : `<Item ID="${id('I')}" ${attrs}>${tag('UP', money(item.unitPriceCents))}${tag('IT', money(item.totalCents))}</Item>`
  }
  const bodyXml = (node: Ctgy): string =>
    node.children.size
      ? [...node.children.values()]
          .map(
            (c) =>
              `<BoQCtgy ID="${id('C')}" RNoPart="${escapeXml(c.part)}"><BoQBody>${bodyXml(c)}</BoQBody><Totals>${tag('Total', money(c.total))}</Totals></BoQCtgy>`,
          )
          .join('')
      : `<Itemlist>${node.items.map(itemXml).join('')}</Itemlist>`
  const bkdn = bid.meta.breakdown
    .map(
      (b) =>
        `<BoQBkdn>${tag('Type', b.type)}${tag('Length', String(b.length))}${tag('Num', b.numeric ? 'Yes' : 'No')}</BoQBkdn>`,
    )
    .join('')
  const b = bid.bidder
  // Answer in the version of the tender; checked against the official XSD of 3.2, 3.3 and 3.4.
  const version = VERSIONS[bid.meta.version] ? bid.meta.version : '3.3'
  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<GAEB xmlns="http://www.gaeb.de/GAEB_DA_XML/DA84/${version}">`,
    `<GAEBInfo>${tag('Version', version)}${tag('VersDate', VERSIONS[version] as string)}${tag('Date', bid.date)}${tag('ProgSystem', bid.programName)}</GAEBInfo>`,
    `<PrjInfo>${tag('NamePrj', bid.meta.projectName || bid.projectName)}</PrjInfo>`,
    `<Award>${tag('DP', '84')}<AwardInfo>${tag('Cur', 'EUR')}${tag('CurLbl', 'Euro')}</AwardInfo>`,
    `<CTR><Address>${tag('Name1', b.name)}${tag('Street', b.street)}${tag('PCode', b.postalCode)}${tag('City', b.city)}</Address></CTR>`,
    `<BoQ ID="${escapeXml(bid.meta.boqId)}"><BoQInfo>${tag('Name', bid.meta.boqName || bid.projectName)}${bkdn}<Totals>${tag('Total', money(root.total))}</Totals></BoQInfo>`,
    `<BoQBody>${bodyXml(root)}</BoQBody></BoQ></Award></GAEB>`,
  ].join('\n')
}

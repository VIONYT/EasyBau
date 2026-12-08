import type { GaebDeviation, GaebImportResult } from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { useId, useState } from 'react'
import { type ApiError, api } from '../api'
import { formatCents, formatInputNumber } from '../format'
import { FormError } from '../forms'
import { type TextKey, t, tf } from '../i18n'

/** The file as Base64, kept unchanged in the project's Ablage. */
const base64Of = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '')
    reader.onerror = () => reject(reader.error)
    reader.readAsDataURL(file)
  })

const change = (d: GaebDeviation) =>
  d.kind === 'quantity'
    ? `${formatInputNumber(d.from)} → ${formatInputNumber(d.to)}`
    : d.kind === 'price'
      ? `${formatCents(Number(d.from))} → ${formatCents(Number(d.to))}`
      : ''

/** Decodes the file with the encoding of its XML declaration (GAEB files are often ISO-8859-1). */
function decodeXml(buffer: ArrayBuffer): string {
  const head = new TextDecoder('ascii').decode(buffer.slice(0, 200))
  const label = /encoding=["']([\w.-]+)["']/i.exec(head)?.[1] ?? 'utf-8'
  try {
    return new TextDecoder(label).decode(buffer)
  } catch {
    return new TextDecoder('utf-8').decode(buffer)
  }
}

/**
 * GAEB DA XML: LV (X81–X83) → preview → new quote; award (X86) → differences to the GAEB quote →
 * order confirmation. Nothing is written by the preview.
 */
export function GaebImport({
  projectId,
  onImported,
  onClose,
}: {
  projectId: string
  onImported: (documentId: string) => void
  onClose: () => void
}) {
  const id = useId()
  const [xml, setXml] = useState<string | null>(null)
  const [file, setFile] = useState<{ name: string; original: string } | null>(null)
  const [result, setResult] = useState<GaebImportResult | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const run = async (dryRun: boolean) => {
    if (!xml) return
    setBusy(true)
    setError(null)
    try {
      const res = await api<GaebImportResult>('POST', `/api/v1/projects/${projectId}/gaeb-import`, {
        xml,
        dryRun,
        ...(file ? { filename: file.name, original: file.original } : {}),
      })
      setResult(res)
      if (res.documentId) onImported(res.documentId)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }
  const read = async (file: File | undefined) => {
    setResult(null)
    setError(null)
    setXml(file ? decodeXml(await file.arrayBuffer()) : null)
    setFile(file ? { name: file.name, original: await base64Of(file) } : null)
  }

  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <div className="panel-head">
        <h2 id={`${id}-title`}>{t('gaeb.import')}</h2>
        <Button type="button" variant="ghost" onClick={onClose}>
          {t('contacts.close')}
        </Button>
      </div>
      <p className="hint">{t('gaeb.hint')}</p>
      <div className="field">
        <label htmlFor={`${id}-file`}>{t('gaeb.file')}</label>
        <input
          id={`${id}-file`}
          type="file"
          accept=".x81,.x82,.x83,.x86,.xml"
          onChange={(e) => void read(e.target.files?.[0])}
        />
      </div>
      <FormError>{error}</FormError>
      <div className="button-row">
        <Button type="button" variant="ghost" disabled={!xml || busy} onClick={() => run(true)}>
          {t('cc.preview')}
        </Button>
        {result?.dryRun && !result.problems.length ? (
          <Button type="button" variant="primary" disabled={busy} onClick={() => run(false)}>
            {t(result.phase === '86' ? 'gaeb.runAward' : 'gaeb.run')}
          </Button>
        ) : null}
      </div>
      {result ? (
        <>
          <p role="status">
            {tf('gaeb.summary', {
              phase: result.phase,
              version: result.version,
              name: result.boqName || result.projectName || '–',
              titles: String(result.titles),
              items: String(result.items),
              texts: String(result.texts),
            })}
          </p>
          {result.award && !result.problems.length ? (
            <>
              <p>
                {tf('gaeb.award', {
                  quote: result.award.quoteNumber ?? '–',
                  n: String(result.award.deviations.length),
                })}
              </p>
              {result.award.deviations.length ? (
                <ul className="list plain import-rows">
                  {result.award.deviations.map((d) => (
                    <li key={`${d.oz}-${d.kind}`}>
                      <strong>{d.oz}</strong> {d.shortText} ·{' '}
                      {t(`gaeb.deviation.${d.kind}` as TextKey)} {change(d)}
                    </li>
                  ))}
                </ul>
              ) : null}
            </>
          ) : null}
          {result.hints.map((h) => (
            <p key={h} className="warning">
              {h}
            </p>
          ))}
          {result.problems.length ? (
            <ul className="list plain import-rows">
              {result.problems.slice(0, 200).map((p) => (
                <li key={p} className="import-error">
                  {p}
                </li>
              ))}
            </ul>
          ) : null}
        </>
      ) : null}
    </section>
  )
}

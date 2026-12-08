import type { BillableDeliveryNote, DocumentDetail } from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { useEffect, useId, useState } from 'react'
import { type ApiError, api, apiWithEtag } from '../api'
import { formatDateTime } from '../format'
import { FormError } from '../forms'
import { t, tf } from '../i18n'
import {
  initialChoice,
  resolveSignature,
  type SignatureChoice,
  SignatureImage,
  SignatureInput,
} from '../signature'

type Apply = (result: { data: DocumentDetail; etag: string | null }) => void

/**
 * Empfangsbestätigung (Entscheidung Nutzer): the recipient signs on the device and the
 * Lieferschein is finalized in the same step, so the archived PDF contains the signature.
 */
export function DeliveryReceiptPanel({
  doc,
  onDone,
  onCancel,
}: {
  doc: DocumentDetail
  onDone: Apply
  onCancel: () => void
}) {
  const headingId = useId()
  const [name, setName] = useState('')
  const [choice, setChoice] = useState<SignatureChoice>(initialChoice(false))
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const drawn = choice.mode === 'drawn' && Boolean(choice.png)
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      const signatureAssetId = await resolveSignature(choice, null)
      onDone(
        await apiWithEtag<DocumentDetail>('POST', `/api/v1/documents/${doc.id}/finalize`, {
          receipt: { name, signatureAssetId },
        }),
      )
    } catch (err) {
      const e = err as ApiError
      setError([e.message, ...Object.values(e.fieldErrors ?? {})].join(' '))
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="finalize-panel" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('dn.receiptTitle')}</h2>
      <p className="hint">{t('dn.receiptHint')}</p>
      <div className="field">
        <label htmlFor={`${headingId}-name`}>{t('dn.receiptName')}</label>
        <input
          id={`${headingId}-name`}
          value={name}
          maxLength={200}
          autoComplete="off"
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <SignatureInput
        id={`${headingId}-sig`}
        label={t('dn.receiptSignature')}
        own={false}
        mine={null}
        choice={choice}
        onChange={setChoice}
      />
      <FormError>{error}</FormError>
      <div className="button-row">
        <Button
          type="button"
          variant="primary"
          disabled={busy || !name.trim() || !drawn}
          onClick={submit}
        >
          {t('dn.receiptSubmit')}
        </Button>
        <Button type="button" variant="ghost" width="natural" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  )
}

/** Storno of a Lieferschein: it keeps its number and stays cancelled; no Stornobeleg. */
export function DeliveryNoteCancel({
  doc,
  onDone,
  onCancel,
}: {
  doc: DocumentDetail
  onDone: Apply
  onCancel: () => void
}) {
  const headingId = useId()
  const [reason, setReason] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      onDone(
        await apiWithEtag<DocumentDetail>(
          'POST',
          `/api/v1/documents/${doc.id}/cancel-delivery-note`,
          { reason },
        ),
      )
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="finalize-panel" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('dn.cancelTitle')}</h2>
      <p>{tf('dn.cancelExplain', { number: doc.number ?? '' })}</p>
      <div className="field">
        <label htmlFor={`${headingId}-reason`}>{t('dn.cancelReason')}</label>
        <textarea
          id={`${headingId}-reason`}
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
      </div>
      <FormError>{error}</FormError>
      <div className="button-row">
        <Button
          type="button"
          variant="destructive"
          disabled={busy || reason.trim().length < 3}
          onClick={submit}
        >
          {t('inv.cancelNow')}
        </Button>
        <Button type="button" variant="ghost" width="natural" onClick={onCancel}>
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  )
}

/** Finalized Lieferschein: who confirmed the receipt, and the invoice that bills it. */
export function DeliveryNoteStatus({
  doc,
  openDocument,
}: {
  doc: DocumentDetail
  openDocument: (id: string) => void
}) {
  const info = doc.deliveryNote
  if (!info || doc.status === 'draft') return null
  return (
    <div className="delivery-status">
      {doc.status === 'cancelled' ? (
        <p className="notice inline">{tf('dn.cancelled', { reason: doc.cancelReason ?? '' })}</p>
      ) : null}
      {info.receipt ? (
        <>
          <p>
            {tf('dn.received', {
              name: info.receipt.name,
              date: formatDateTime(info.receipt.signedAt),
            })}
          </p>
          <SignatureImage
            url={`/api/v1/assets/${info.receipt.signatureAssetId}`}
            alt={tf('dn.receivedAlt', { name: info.receipt.name })}
          />
        </>
      ) : doc.status === 'cancelled' ? null : (
        <p className="hint">{t('dn.notReceived')}</p>
      )}
      <p className="hint">
        {doc.status === 'cancelled' ? null : info.billedIn ? (
          <a
            href={`/dokumente/${info.billedIn.id}`}
            onClick={(e) => {
              e.preventDefault()
              openDocument(info.billedIn?.id as string)
            }}
          >
            {tf('dn.billedIn', { number: info.billedIn.number })}
          </a>
        ) : (
          t('dn.open')
        )}
      </p>
    </div>
  )
}

/** „Lieferscheine übernehmen“ (Sammelrechnung) on an invoice draft. */
export function DeliveryNoteApplyPanel({ doc, apply }: { doc: DocumentDetail; apply: Apply }) {
  const id = useId()
  const [notes, setNotes] = useState<BillableDeliveryNote[] | null>(null)
  const [open, setOpen] = useState(false)
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  // Reload whenever the positions change (a removed title makes the Lieferschein available again).
  const itemCount = doc.items.length
  useEffect(() => {
    if (!open || itemCount < 0) return
    api<BillableDeliveryNote[]>('GET', `/api/v1/documents/${doc.id}/delivery-notes`)
      .then(setNotes)
      .catch((err: ApiError) => setError(err.message))
  }, [doc.id, open, itemCount])

  if (!open) {
    return (
      <Button
        type="button"
        variant="ghost"
        width="natural"
        size="small"
        onClick={() => setOpen(true)}
      >
        {t('dn.apply.title')}
      </Button>
    )
  }
  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      apply(
        await apiWithEtag<DocumentDetail>(
          'POST',
          `/api/v1/documents/${doc.id}/apply-delivery-notes`,
          { documentIds: [...selected] },
        ),
      )
      setSelected(new Set())
      setOpen(false)
    } catch (err) {
      setError((err as ApiError).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('dn.apply.title')}</h2>
      <p className="hint">{t('dn.apply.hint')}</p>
      {!notes ? <p className="muted">{t('common.loading')}</p> : null}
      {notes && !notes.length ? <p className="muted">{t('dn.apply.empty')}</p> : null}
      {notes?.length ? (
        <ul className="list plain">
          {notes.map((n) => (
            <li key={n.id}>
              <label className="check">
                <input
                  type="checkbox"
                  disabled={Boolean(n.blocked) || n.inThisDocument}
                  checked={selected.has(n.id) || n.inThisDocument}
                  onChange={(e) => {
                    const next = new Set(selected)
                    if (e.target.checked) next.add(n.id)
                    else next.delete(n.id)
                    setSelected(next)
                  }}
                />
                <span>
                  <strong>
                    {n.number} · {formatDateTime(n.documentDate, 'date')}
                  </strong>
                  <span className="muted block">
                    {[
                      n.subject,
                      n.received ? t('dn.apply.received') : '',
                      n.inThisDocument ? t('rep.apply.inThis') : n.blocked,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                </span>
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      <FormError>{error}</FormError>
      <div className="button-row">
        <Button type="button" variant="primary" disabled={busy || !selected.size} onClick={submit}>
          {t('rep.apply.submit')}
        </Button>
        <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
          {t('common.cancel')}
        </Button>
      </div>
    </section>
  )
}

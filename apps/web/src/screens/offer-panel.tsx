import type { DocumentDetail, OfferLink } from '@easybau/schemas'
import { Button, buttonClass, Notice } from '@easybau/ui'
import { useEffect, useId, useState } from 'react'
import { type ApiError, api, apiWithEtag } from '../api'
import { formatDateTime } from '../format'
import { FormError } from '../forms'
import { type TextKey, t, tf } from '../i18n'

type Apply = (r: { data: DocumentDetail; etag: string | null }) => void

/**
 * Online-Annahme in the document (ADR 0015): make a link for the customer, see the answer, the
 * confirmation e-mail and a withdrawal – on an Auftragsbestätigung those of its Angebot.
 */
export function OfferPanel({
  doc,
  canWrite,
  apply,
  onLink,
}: {
  doc: DocumentDetail
  canWrite: boolean
  apply: Apply
  /** A new link was made (the e-mail form takes it over) or the link was closed (null). */
  onLink: (url: string | null) => void
}) {
  const { offer } = doc
  if (!offer) return null
  if (offer.response) return <OfferAnswer doc={doc} canWrite={canWrite} apply={apply} />
  // Decided, replaced or expired: a link that is still there leads nowhere any more.
  if (!canWrite || offer.blocked) return null
  return <OfferLinkForm doc={doc} apply={apply} onLink={onLink} />
}

function OfferLinkForm({
  doc,
  apply,
  onLink,
}: {
  doc: DocumentDetail
  apply: Apply
  onLink: (url: string | null) => void
}) {
  const id = useId()
  const offer = doc.offer as NonNullable<DocumentDetail['offer']>
  const [consumer, setConsumer] = useState(offer.suggestConsumer)
  const [expiresOn, setExpiresOn] = useState('')
  const [created, setCreated] = useState<OfferLink | null>(null)
  const [copied, setCopied] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const run = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      apply(await apiWithEtag<DocumentDetail>('GET', `/api/v1/documents/${doc.id}`))
    } catch (err) {
      const e = err as ApiError
      setError(e.fieldErrors?.expiresOn ?? e.message)
    } finally {
      setBusy(false)
    }
  }
  const create = () =>
    run(async () => {
      const link = await api<OfferLink>('POST', `/api/v1/documents/${doc.id}/offer-link`, {
        consumer,
        expiresOn: expiresOn || null,
      })
      setCreated(link)
      setCopied(false)
      onLink(link.url)
    })
  const revoke = () =>
    run(async () => {
      await api('DELETE', `/api/v1/documents/${doc.id}/offer-link`)
      setCreated(null)
      onLink(null)
    })
  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>{t('offer.title')}</h2>
      <p className="hint">{t('offer.intro')}</p>
      {offer.link ? (
        <p role="status">
          {tf(offer.link.consumer ? 'offer.activeConsumer' : 'offer.active', {
            date: formatDateTime(offer.link.expiresOn, 'date'),
          })}
        </p>
      ) : null}
      {created ? (
        <div className="field">
          <label htmlFor={`${id}-url`}>{t('offer.url')}</label>
          <input
            id={`${id}-url`}
            readOnly
            value={created.url}
            onFocus={(e) => e.currentTarget.select()}
          />
          <p className="hint">{t('offer.urlOnce')}</p>
          <Button
            type="button"
            variant="ghost"
            width="natural"
            onClick={() =>
              navigator.clipboard
                .writeText(created.url)
                .then(() => setCopied(true))
                .catch(() => setError(t('offer.copyFailed')))
            }
          >
            {t(copied ? 'offer.copied' : 'offer.copy')}
          </Button>
        </div>
      ) : (
        <>
          <label className="check">
            <input
              type="checkbox"
              checked={consumer}
              onChange={(e) => setConsumer(e.target.checked)}
            />
            <span>{t('offer.consumer')}</span>
          </label>
          <p className="hint">{t('offer.consumerHint')}</p>
          {consumer && offer.consumerBlocked ? (
            <p className="field-error">{offer.consumerBlocked}</p>
          ) : null}
          <div className="field">
            <label htmlFor={`${id}-until`}>{t('offer.expiresOn')}</label>
            <input
              id={`${id}-until`}
              type="date"
              value={expiresOn}
              max={doc.validUntil ?? undefined}
              onChange={(e) => setExpiresOn(e.target.value)}
            />
            <p className="hint">
              {doc.validUntil
                ? tf('offer.expiresValid', { date: formatDateTime(doc.validUntil, 'date') })
                : t('offer.expiresDefault')}
            </p>
          </div>
        </>
      )}
      <FormError>{error}</FormError>
      <div className="button-row">
        {created ? null : (
          <Button
            type="button"
            variant="primary"
            disabled={busy || (consumer && Boolean(offer.consumerBlocked))}
            onClick={create}
          >
            {t(offer.link ? 'offer.createNew' : 'offer.create')}
          </Button>
        )}
        {offer.link ? (
          <Button type="button" variant="ghost" danger disabled={busy} onClick={revoke}>
            {t('offer.revoke')}
          </Button>
        ) : null}
      </div>
    </section>
  )
}

function OfferAnswer({
  doc,
  canWrite,
  apply,
}: {
  doc: DocumentDetail
  canWrite: boolean
  apply: Apply
}) {
  const id = useId()
  const r = doc.offer?.response as NonNullable<NonNullable<DocumentDetail['offer']>['response']>
  const own = doc.type !== 'order_confirmation'
  const [to, setTo] = useState(r.withdrawal?.email ?? r.email ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => setTo(r.withdrawal?.email ?? r.email ?? ''), [r.withdrawal?.email, r.email])
  const resend = async () => {
    setBusy(true)
    setError(null)
    try {
      apply(
        await apiWithEtag<DocumentDetail>(
          'POST',
          `/api/v1/documents/${doc.id}/offer-confirmation`,
          {
            to: to.trim(),
          },
        ),
      )
    } catch (err) {
      const e = err as ApiError
      setError(e.fieldErrors?.to ?? e.message)
    } finally {
      setBusy(false)
    }
  }
  const facts: [TextKey, string | null][] = [
    ['offer.by', [r.name, r.email].filter(Boolean).join(', ')],
    ['offer.message', r.message],
    ['offer.earlyStart', r.earlyStart ? t('offer.earlyStartYes') : null],
    ['offer.withdrawalUntil', r.withdrawalUntil ? formatDateTime(r.withdrawalUntil, 'date') : null],
  ]
  return (
    <section className="panel" aria-labelledby={`${id}-title`}>
      <h2 id={`${id}-title`}>
        {tf(r.decision === 'accepted' ? 'offer.accepted' : 'offer.rejected', {
          number: r.documentNumber,
          date: formatDateTime(r.decidedAt),
        })}
      </h2>
      {r.withdrawal ? (
        <Notice tone="warning">
          <strong>
            {tf('offer.withdrawn', {
              date: formatDateTime(r.withdrawal.receivedAt),
              name: r.withdrawal.name,
            })}
          </strong>
          {/* Not settled by itself: too late, or an Auftragsbestätigung or invoice exists. */}
          {own && doc.status === 'accepted' ? (
            <span className="block">
              {t(r.withdrawal.late ? 'offer.withdrawnLate' : 'offer.withdrawnBuilt')}
            </span>
          ) : null}
          {r.withdrawal.message ? <span className="block">{r.withdrawal.message}</span> : null}
        </Notice>
      ) : null}
      <dl className="facts">
        {facts.map(([label, text]) =>
          text ? (
            <FactRow key={label} label={t(label)}>
              {text}
            </FactRow>
          ) : null,
        )}
      </dl>
      {own && r.decision === 'accepted' && !doc.purgedAt ? (
        <>
          <p>
            <a
              className={buttonClass({ variant: 'ghost', width: 'natural' })}
              href={`/api/v1/documents/${doc.id}/offer-response/pdf`}
              target="_blank"
              rel="noopener"
            >
              {t('offer.declaration')}
            </a>
          </p>
          {r.confirmation ? (
            <p role="status">
              <span className={`chip chip--mail-${r.confirmation.status}`}>
                {tf(`dun.mail.${r.confirmation.status}` as TextKey, { to: r.confirmation.to })}
              </span>
            </p>
          ) : null}
          {canWrite && (r.consumer || r.confirmation) ? (
            <details>
              <summary>{t('offer.resend')}</summary>
              <div className="field">
                <label htmlFor={`${id}-to`}>{t('mail.to')}</label>
                <input
                  id={`${id}-to`}
                  type="email"
                  autoComplete="off"
                  value={to}
                  onChange={(e) => setTo(e.target.value)}
                />
              </div>
              <Button type="button" variant="ghost" disabled={busy || !to.trim()} onClick={resend}>
                {t('mail.submit')}
              </Button>
            </details>
          ) : null}
        </>
      ) : null}
      <FormError>{error}</FormError>
    </section>
  )
}

function FactRow({ label, children }: { label: string; children: string }) {
  return (
    <>
      <dt>{label}</dt>
      <dd>{children}</dd>
    </>
  )
}

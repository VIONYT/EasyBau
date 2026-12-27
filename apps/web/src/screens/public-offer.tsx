import type { PublicOffer, PublicOfferAnswer } from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { type FormEvent, useEffect, useState } from 'react'
import { ApiError, api, downloadFile } from '../api'
import { formatCents, formatDateTime, formatInputNumber, formatQuantity } from '../format'
import { Field, FormError, TextArea, value } from '../forms'
import { type TextKey, t, tf } from '../i18n'
import { SignaturePad } from '../signature'

/**
 * Online-Annahme for the customer (ADR 0015), opened from a link without login: /annahme#<token>.
 * The token stays in the URL fragment, so it never reaches server logs or the Referer header – and
 * the page can be opened again from the e-mail to withdraw (§ 356a BGB).
 */
export const PUBLIC_OFFER_PATH = '/annahme'

const post = <T,>(path: string, body: unknown) =>
  api<T>('POST', `/api/v1/public/offer/${path}`, body)

async function base64Of(blob: Blob): Promise<string> {
  const bytes = new Uint8Array(await blob.arrayBuffer())
  let binary = ''
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function PublicOfferScreen() {
  const [token] = useState(() => window.location.hash.slice(1))
  const [offer, setOffer] = useState<PublicOffer | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    post<PublicOffer>('lookup', { token })
      .then((o) => {
        setOffer(o)
        document.title = `${t(`offer.type.${o.type}`)} ${o.number} – ${o.company.name}`
      })
      .catch((err: ApiError) => setError(err.message))
  }, [token])

  /**
   * Sends an answer. When the connection breaks, the server may have it already: ask before
   * showing an error, so nobody thinks an order or a withdrawal failed although it counts.
   */
  const send = async (path: string, body: object, done: (o: PublicOffer) => boolean) => {
    try {
      const next = await post<PublicOffer>(path, { token, ...body })
      setOffer(next)
    } catch (err) {
      if (err instanceof ApiError && err.status === 0) {
        const now = await post<PublicOffer>('lookup', { token }).catch(() => null)
        if (now && done(now)) {
          setOffer(now)
          return
        }
      }
      throw err
    }
  }

  return (
    <main className="page public-offer">
      <div className="card">
        {offer ? (
          <>
            <p className="muted">{offer.company.name}</p>
            <h1>
              {t(`offer.type.${offer.type}`)} {offer.number}
            </h1>
            <p>
              {[
                tf('offer.from', { date: formatDateTime(offer.documentDate, 'date') }),
                offer.subject,
              ]
                .filter(Boolean)
                .join(' · ')}
            </p>
            <PdfButton token={token} />
            {offer.answer ? (
              <Answered offer={offer} send={send} />
            ) : (
              <AnswerForm offer={offer} send={send} />
            )}
            <p className="muted public-offer__contact">
              {tf('offer.questions', { company: offer.company.name })}
              {offer.company.phone ? (
                <>
                  {' '}
                  <a href={`tel:${offer.company.phone.replace(/[^+\d]/g, '')}`}>
                    {offer.company.phone}
                  </a>
                </>
              ) : null}
              {offer.company.email ? (
                <>
                  {' · '}
                  <a href={`mailto:${offer.company.email}`}>{offer.company.email}</a>
                </>
              ) : null}
            </p>
          </>
        ) : error ? (
          <>
            <h1>{t('offer.closedTitle')}</h1>
            <FormError>{error}</FormError>
          </>
        ) : (
          <p className="muted">{t('common.loading')}</p>
        )}
      </div>
    </main>
  )
}

function PdfButton({ token }: { token: string }) {
  const [error, setError] = useState<string | null>(null)
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        width="natural"
        onClick={() => {
          setError(null)
          downloadFile('/api/v1/public/offer/pdf', { token }).catch((err: ApiError) =>
            setError(err.message),
          )
        }}
      >
        {t('offer.pdf')}
      </Button>
      <FormError>{error}</FormError>
    </>
  )
}

type Send = (path: string, body: object, done: (o: PublicOffer) => boolean) => Promise<void>

/** Submitting state and errors of one form on the page. */
function useSubmit() {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const run = async (action: () => Promise<void>) => {
    if (busy) return
    setBusy(true)
    setError(null)
    setFieldErrors({})
    try {
      await action()
    } catch (err) {
      setError((err as Error).message)
      if (err instanceof ApiError) setFieldErrors(err.fieldErrors)
    } finally {
      setBusy(false)
    }
  }
  return { busy, error, fieldErrors, run }
}

function AnswerForm({ offer, send }: { offer: PublicOffer; send: Send }) {
  const [signature, setSignature] = useState<Blob | null>(null)
  const [rejecting, setRejecting] = useState(false)
  const { busy, error, fieldErrors, run } = useSubmit()
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const decision = rejecting ? 'rejected' : 'accepted'
    void run(async () => {
      const body: Omit<PublicOfferAnswer, 'token'> = {
        decision,
        name: value(data, 'name'),
        email: value(data, 'email') || null,
        message: value(data, 'message') || null,
        earlyStart: data.get('earlyStart') === 'on',
        signature: signature && !rejecting ? await base64Of(signature) : null,
      }
      await send('answer', body, (o) => o.answer?.decision === decision)
      window.scrollTo(0, 0)
    })
  }
  const optionalItems = offer.items.some(
    (i) => i.positionType === 'alternative' || i.positionType === 'optional',
  )
  return (
    <>
      <p>
        {tf('offer.until', { date: formatDateTime(offer.expiresOn, 'date') })}{' '}
        {t(offer.taxLines.some((l) => l.taxCents !== 0) ? 'offer.grossWithTax' : 'offer.gross')}:
      </p>
      <p className="amount-hero">{formatCents(offer.grossCents)}</p>
      <form onSubmit={submit} noValidate>
        {offer.withdrawalNotice && !rejecting ? (
          <section className="panel" aria-labelledby="offer-notice">
            <h2 id="offer-notice">{t('offer.notice')}</h2>
            <p className="pre">{offer.withdrawalNotice}</p>
          </section>
        ) : null}
        <h2>{t('offer.yourDetails')}</h2>
        <Field
          label={t('offer.name')}
          name="name"
          autoComplete="name"
          required
          error={fieldErrors.name}
        />
        {rejecting ? null : (
          <Field
            label={t(offer.consumer ? 'offer.email' : 'offer.emailOptional')}
            name="email"
            type="email"
            autoComplete="email"
            required={offer.consumer}
            hint={t('offer.emailHint')}
            error={fieldErrors.email}
          />
        )}
        <TextArea
          label={t(rejecting ? 'offer.reason' : 'offer.messageOptional')}
          name="message"
          error={fieldErrors.message}
        />
        {rejecting ? null : (
          <>
            <SignaturePad
              id="offer-signature"
              label={t('offer.signature')}
              onChange={setSignature}
            />
            <p className="hint">{t('offer.signatureHint')}</p>
            {fieldErrors.signature ? (
              <p className="field-error" role="alert">
                {fieldErrors.signature}
              </p>
            ) : null}
            {offer.earlyStartText ? (
              <label className="check">
                <input type="checkbox" name="earlyStart" />
                <span>{offer.earlyStartText}</span>
              </label>
            ) : null}
            {/* § 312j Abs. 2 BGB: what is ordered and the total price directly above the button. */}
            <h2>{t('offer.order')}</h2>
            <OrderSummary offer={offer} optionalItems={optionalItems} />
          </>
        )}
        <FormError>{error}</FormError>
        <div className="button-row">
          <Button type="submit" variant="primary" width="full" disabled={busy}>
            {t(rejecting ? 'offer.rejectConfirm' : 'offer.accept')}
          </Button>
        </div>
      </form>
      <Button
        type="button"
        variant="ghost"
        width="full"
        disabled={busy}
        onClick={() => {
          // The drawing field starts empty again, so nothing drawn before may be sent.
          setSignature(null)
          setRejecting(!rejecting)
        }}
      >
        {t(rejecting ? 'common.back' : 'offer.reject')}
      </Button>
    </>
  )
}

function OrderSummary({ offer, optionalItems }: { offer: PublicOffer; optionalItems: boolean }) {
  return (
    <>
      <ul className="list public-offer__items">
        {offer.items.map((i) =>
          i.positionType === 'title' ? (
            <li key={i.id} className="list-row">
              <strong>{[i.oz, i.shortText].filter(Boolean).join(' ')}</strong>
            </li>
          ) : i.positionType === 'text' || i.positionType === 'subtotal' ? null : (
            <li key={i.id} className="list-row">
              <span>
                {[i.oz, i.shortText].filter(Boolean).join(' ')}
                <span className="muted block">
                  {[
                    i.quantity
                      ? `${formatQuantity(i.quantity, i.decimals)} ${i.unit ?? ''}`.trim()
                      : null,
                    i.positionType === 'alternative' || i.positionType === 'optional'
                      ? t(`offer.item.${i.positionType}`)
                      : null,
                  ]
                    .filter(Boolean)
                    .join(' · ')}
                </span>
              </span>
              <span className="amount">
                {i.totalCents !== null ? formatCents(i.totalCents) : ''}
              </span>
            </li>
          ),
        )}
      </ul>
      {optionalItems ? <p className="hint">{t('offer.optionalNote')}</p> : null}
      {offer.notes.map((note) => (
        <p key={note} className="hint">
          {note}
        </p>
      ))}
      <dl className="facts public-offer__totals">
        {offer.discountCents ? (
          <>
            <dt>{t('offer.itemsNet')}</dt>
            <dd>{formatCents(offer.itemsNetCents)}</dd>
            <dt>
              {offer.discountPercent
                ? tf('offer.discountPercent', { percent: formatInputNumber(offer.discountPercent) })
                : t('offer.discount')}
            </dt>
            <dd>{formatCents(-offer.discountCents)}</dd>
          </>
        ) : null}
        <dt>{t('offer.net')}</dt>
        <dd>{formatCents(offer.netCents)}</dd>
        {/* 0 %: the note above says why (§ 13b, § 19). */}
        {offer.taxLines
          .filter((line) => line.taxCents !== 0)
          .map((line) => (
            <TaxRow key={line.ratePercent} rate={line.ratePercent} cents={line.taxCents} />
          ))}
        <dt>
          <strong>{t('offer.gross')}</strong>
        </dt>
        <dd>
          <strong>{formatCents(offer.grossCents)}</strong>
        </dd>
      </dl>
    </>
  )
}

function TaxRow({ rate, cents }: { rate: string; cents: number }) {
  return (
    <>
      <dt>{tf('offer.tax', { rate: formatInputNumber(rate) })}</dt>
      <dd>{formatCents(cents)}</dd>
    </>
  )
}

function Answered({ offer, send }: { offer: PublicOffer; send: Send }) {
  const answer = offer.answer as NonNullable<PublicOffer['answer']>
  const name = `${t(`offer.type.${offer.type}` as TextKey)} ${offer.number}`
  if (answer.decision === 'rejected') {
    return (
      <p className="success" role="status">
        {tf('offer.rejectedDone', { date: formatDateTime(answer.decidedAt) })}
      </p>
    )
  }
  if (answer.withdrawal) {
    // Eingangsbestätigung (§ 356a Abs. 4 BGB): content, date and time; also sent by e-mail.
    return (
      <section aria-labelledby="offer-receipt">
        <h2 id="offer-receipt">{t('offer.receipt')}</h2>
        <p className="success" role="status">
          {tf('offer.receiptAt', { date: formatDateTime(answer.withdrawal.receivedAt) })}
        </p>
        <p>
          {tf('offer.receiptText', {
            offer: name,
            date: formatDateTime(answer.decidedAt),
            name: answer.withdrawal.name,
          })}
        </p>
        <p className="hint">
          {answer.withdrawal.confirmationTo
            ? tf('offer.sentTo', { to: answer.withdrawal.confirmationTo })
            : t('offer.keepReceipt')}
        </p>
        <Button type="button" variant="ghost" width="natural" onClick={() => window.print()}>
          {t('offer.print')}
        </Button>
      </section>
    )
  }
  return (
    <>
      <p className="success" role="status">
        {tf('offer.acceptedDone', { date: formatDateTime(answer.decidedAt) })}
      </p>
      {answer.confirmationTo ? <p>{tf('offer.sentTo', { to: answer.confirmationTo })}</p> : null}
      <OrderSummary offer={offer} optionalItems={false} />
      {offer.consumer ? <Withdraw offer={offer} name={name} send={send} /> : null}
    </>
  )
}

/** „Vertrag widerrufen“ → „Widerruf bestätigen“ (§ 356a BGB), without login. */
function Withdraw({ offer, name, send }: { offer: PublicOffer; name: string; send: Send }) {
  const answer = offer.answer as NonNullable<PublicOffer['answer']>
  const [open, setOpen] = useState(false)
  const { busy, error, fieldErrors, run } = useSubmit()
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    void run(async () => {
      await send(
        'withdraw',
        {
          name: value(data, 'name'),
          email: value(data, 'email'),
          message: value(data, 'message') || null,
        },
        (o) => Boolean(o.answer?.withdrawal),
      )
      window.scrollTo(0, 0)
    })
  }
  return (
    <section className="panel" aria-labelledby="offer-withdraw">
      <h2 id="offer-withdraw">{t('offer.withdrawTitle')}</h2>
      <p>{tf('offer.withdrawUntil', { date: formatDateTime(answer.withdrawalUntil, 'date') })}</p>
      {open ? (
        <form onSubmit={submit} noValidate>
          <p>{tf('offer.withdrawText', { offer: name, date: formatDateTime(answer.decidedAt) })}</p>
          <Field
            label={t('offer.name')}
            name="name"
            autoComplete="name"
            required
            defaultValue={answer.name}
            error={fieldErrors.name}
          />
          <Field
            label={t('offer.email')}
            name="email"
            type="email"
            autoComplete="email"
            required
            hint={t('offer.withdrawEmailHint')}
            defaultValue={answer.confirmationTo ?? ''}
            error={fieldErrors.email}
          />
          <TextArea label={t('offer.messageOptional')} name="message" error={fieldErrors.message} />
          <FormError>{error}</FormError>
          <div className="button-row">
            <Button type="submit" variant="primary" disabled={busy}>
              {t('offer.withdrawConfirm')}
            </Button>
            <Button type="button" variant="ghost" width="natural" onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <Button type="button" variant="secondary" onClick={() => setOpen(true)}>
          {t('offer.withdraw')}
        </Button>
      )}
    </section>
  )
}

import type { Me, MfaMethod, OidcCallbackResponse } from '@easybau/schemas'
import { Button } from '@easybau/ui'
import { useEffect, useState } from 'react'
import { type ApiError, api } from '../api'
import { formatDateTime } from '../format'
import { FormError, useForm } from '../forms'
import { t, tf } from '../i18n'

/** Anmeldung über einen OIDC-Anbieter (ADR 0014), e.g. VoidAuth. */

/** The provider sends the browser back to this page (registered there as redirect URL). */
export const OIDC_CALLBACK_PATH = '/anmelden/oidc'

/** Page to open after signing in, e.g. a link from a notification e-mail. */
const RETURN_KEY = 'easybau.oidc-return'

/** Leaves the app for the provider; the server keeps the pending request (HttpOnly cookie). */
export async function goToOidcProvider(purpose: 'login' | 'link') {
  const { url } = await api<{ url: string }>('POST', `/api/v1/auth/oidc/${purpose}`)
  // Without the fragment, it can carry a one-time token.
  if (purpose === 'login') {
    sessionStorage.setItem(RETURN_KEY, window.location.href.replace(/#.*/, ''))
  }
  window.location.assign(url)
}

/** Back from the provider: hands the answer to the server, for sign-in and link alike. */
export function OidcCallbackScreen({
  appName,
  onDone,
  onSecondFactor,
}: {
  appName: string
  onDone: (me: Me) => void
  onSecondFactor: (methods: MfaMethod[]) => void
}) {
  const [error, setError] = useState<string | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the answer is valid once
  useEffect(() => {
    const { search } = window.location
    // Already handed over (the effect runs twice in development).
    if (!search) return
    // The one-time code leaves the address bar and the history.
    window.history.replaceState(null, '', sessionStorage.getItem(RETURN_KEY) ?? '/')
    sessionStorage.removeItem(RETURN_KEY)
    api<OidcCallbackResponse>('POST', '/api/v1/auth/oidc/callback', { search })
      .then((result) => {
        if (result.status === 'ok') onDone(result.me)
        else if (result.status === 'mfa_required') onSecondFactor(result.methods)
        else window.location.replace('/sicherheit')
      })
      .catch((err: ApiError) => setError(err.message))
  }, [])
  return (
    <main className="page">
      <div className="card">
        <h1>{appName}</h1>
        {error ? (
          <>
            <FormError>{error}</FormError>
            <Button
              type="button"
              variant="primary"
              width="natural"
              onClick={() => window.location.reload()}
            >
              {t('auth.oidcContinue')}
            </Button>
          </>
        ) : (
          <p className="muted" role="status">
            {t('auth.oidcBusy')}
          </p>
        )}
      </div>
    </main>
  )
}

/** Sicherheit: link the own login with the provider or remove the link. */
export function OidcCard({
  name,
  linkedAt,
  onChanged,
}: {
  name: string
  linkedAt: string | null
  onChanged: () => void
}) {
  const form = useForm(
    () => (linkedAt ? api('DELETE', '/api/v1/auth/oidc/link') : goToOidcProvider('link')),
    () => {
      if (linkedAt) onChanged()
    },
  )
  return (
    <form className="panel" onSubmit={form.onSubmit}>
      <h2>{tf('security.oidc', { name })}</h2>
      <p className="muted">
        {linkedAt
          ? tf('security.oidcLinked', { date: formatDateTime(linkedAt) })
          : tf('security.oidcIntro', { name })}
      </p>
      <FormError>{form.error}</FormError>
      <Button type="submit" variant="ghost" width="natural" disabled={form.busy}>
        {linkedAt ? t('security.oidcUnlink') : tf('security.oidcLink', { name })}
      </Button>
    </form>
  )
}

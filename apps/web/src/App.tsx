import type { Me, MfaMethod, SetupStatus } from '@easybau/schemas'
import { useEffect, useState } from 'react'
import { ApiError, api } from './api'
import { t } from './i18n'
import { clearOfflineData, setOfflineOwner } from './offline/client'
import { EmailChangeScreen, EmailVerifyScreen, PasswordResetScreen } from './screens/account'
import { LoginScreen, SetupScreen } from './screens/auth'
import { InvitationScreen } from './screens/invitation'
import { OIDC_CALLBACK_PATH, OidcCallbackScreen } from './screens/oidc'
import { PUBLIC_OFFER_PATH, PublicOfferScreen } from './screens/public-offer'
import { Workspace } from './screens/workspace'

type State =
  | { screen: 'loading' }
  | { screen: 'error'; message: string }
  | { screen: 'setup' }
  | { screen: 'login'; methods?: MfaMethod[] }
  | { screen: 'workspace'; me: Me }
  | { screen: 'invitation' }
  | { screen: 'passwordReset' }
  | { screen: 'emailVerify' }
  | { screen: 'emailChange' }
  | { screen: 'oidcCallback' }

/** The customer's page has no session, no app data and no setup: it is its own small app. */
export function App() {
  return window.location.pathname === PUBLIC_OFFER_PATH ? <PublicOfferScreen /> : <OfficeApp />
}

/** Start: setup required? → Ersteinrichtung; session valid? → workspace; otherwise login. */
function OfficeApp() {
  const [state, setState] = useState<State>({ screen: 'loading' })
  const [appName, setAppName] = useState('EasyBau')
  const [oidcName, setOidcName] = useState<string | null>(null)

  useEffect(() => {
    api<{ name: string; oidcName: string | null }>('GET', '/api/v1/meta')
      .then((meta) => {
        setAppName(meta.name)
        setOidcName(meta.oidcName)
        document.title = meta.name
      })
      .catch(() => undefined)
    if (window.location.pathname === '/einladung') {
      setState({ screen: 'invitation' })
      return
    }
    if (window.location.pathname === '/passwort-zuruecksetzen') {
      setState({ screen: 'passwordReset' })
      return
    }
    if (window.location.pathname === '/email-bestaetigen') {
      setState({ screen: 'emailVerify' })
      return
    }
    if (window.location.pathname === '/email-aendern') {
      setState({ screen: 'emailChange' })
      return
    }
    if (window.location.pathname === OIDC_CALLBACK_PATH && window.location.search) {
      setState({ screen: 'oidcCallback' })
      return
    }
    ;(async () => {
      try {
        const status = await api<SetupStatus>('GET', '/api/v1/setup/status').catch(
          (error: unknown) => {
            // Without network the app opens with the data stored on the device (ADR 0010).
            if (error instanceof ApiError && error.status === 0) return { setupRequired: false }
            throw error
          },
        )
        if (status.setupRequired) return setState({ screen: 'setup' })
        const me = await api<Me>('GET', '/api/v1/auth/me')
        await setOfflineOwner(me)
        setState({ screen: 'workspace', me })
      } catch (error) {
        if (error instanceof ApiError && error.status === 401) setState({ screen: 'login' })
        else setState({ screen: 'error', message: (error as Error).message })
      }
    })()
  }, [])

  const signedIn = (me: Me) => {
    void setOfflineOwner(me)
    setState({ screen: 'workspace', me })
  }

  switch (state.screen) {
    case 'loading':
      return <p className="page muted">{t('common.loading')}</p>
    case 'error':
      return (
        <p className="page form-error" role="alert">
          {state.message}
        </p>
      )
    case 'setup':
      return <SetupScreen onDone={(me) => setState({ screen: 'workspace', me })} />
    case 'login':
      return (
        <LoginScreen
          appName={appName}
          oidcName={oidcName}
          initialMethods={state.methods}
          onDone={signedIn}
        />
      )
    case 'workspace':
      return (
        <Workspace
          me={state.me}
          onLogout={() => {
            void clearOfflineData()
            setState({ screen: 'login' })
          }}
          onMeChanged={(me) => setState({ screen: 'workspace', me })}
        />
      )
    case 'passwordReset':
      return <PasswordResetScreen appName={appName} onLogin={() => setState({ screen: 'login' })} />
    case 'emailVerify':
      return <EmailVerifyScreen appName={appName} onContinue={() => window.location.assign('/')} />
    case 'emailChange':
      return <EmailChangeScreen appName={appName} onContinue={() => window.location.assign('/')} />
    case 'oidcCallback':
      return (
        <OidcCallbackScreen
          appName={appName}
          onDone={signedIn}
          onSecondFactor={(methods) => setState({ screen: 'login', methods })}
        />
      )
    case 'invitation':
      return (
        <InvitationScreen
          onDone={(me) => setState({ screen: 'workspace', me })}
          onLogin={() => setState({ screen: 'login' })}
        />
      )
  }
}

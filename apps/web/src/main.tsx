import { registerSW } from 'virtual:pwa-register'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { App } from './App'
import { applyContrast } from './contrast'
import { startOfflineSync } from './offline/client'
import { PUBLIC_OFFER_PATH } from './screens/public-offer'
import '@easybau/ui/tokens.css'
import '@easybau/ui/components.css'
import './styles.css'

// Offline shell (ADR 0010): the service worker updates itself; data sync runs in the app.
// Nothing of it on a customer's device (Online-Annahme).
if (window.location.pathname !== PUBLIC_OFFER_PATH) {
  if ('serviceWorker' in navigator && import.meta.env.PROD) registerSW({ immediate: true })
  startOfflineSync()
}
applyContrast()

const root = document.getElementById('root')
if (!root) throw new Error('#root missing')
createRoot(root).render(
  <StrictMode>
    <App />
  </StrictMode>,
)

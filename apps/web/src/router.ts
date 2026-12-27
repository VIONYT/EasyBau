import { useCallback, useEffect, useState } from 'react'

/** Minimal client-side routing with real URLs, so the browser back button works on phones. */
export type Route =
  | { view: 'dashboard' }
  | { view: 'search'; q: string }
  | { view: 'notifications' }
  | { view: 'deadlines' }
  | { view: 'projects' }
  | { view: 'schedule' }
  | { view: 'time' }
  | { view: 'contacts'; id?: string }
  | { view: 'invoices' }
  | { view: 'incoming' }
  | { view: 'incomingInvoice'; id: string }
  | { view: 'users' }
  | { view: 'security' }
  | { view: 'catalog'; id?: string }
  | { view: 'settings'; section?: string }
  | { view: 'audit' }
  | { view: 'project'; id: string; section: ProjectSection }
  | { view: 'document'; id: string }
  | { view: 'print'; id: string }
  | { view: 'measurement'; id: string }
  | { view: 'report'; id: string }
  | { view: 'defect'; id: string }

export type ProjectSection =
  | 'overview'
  | 'documents'
  | 'measurements'
  | 'diary'
  | 'reports'
  | 'defects'
  | 'files'

const UUID = '[0-9a-f-]{36}'
const SECTIONS = {
  dokumente: 'documents',
  aufmass: 'measurements',
  bautagebuch: 'diary',
  berichte: 'reports',
  maengel: 'defects',
  ablage: 'files',
} as const

export function parseRoute(path: string, search = ''): Route {
  const project = new RegExp(
    `^/projekte/(${UUID})(?:/(dokumente|aufmass|bautagebuch|berichte|maengel|ablage))?/?$`,
  ).exec(path)
  if (project) {
    const section = project[2] as keyof typeof SECTIONS | undefined
    return {
      view: 'project',
      id: project[1] as string,
      section: section ? SECTIONS[section] : 'overview',
    }
  }
  const print = new RegExp(`^/dokumente/(${UUID})/druck/?$`).exec(path)
  if (print) return { view: 'print', id: print[1] as string }
  const document = new RegExp(`^/dokumente/(${UUID})/?$`).exec(path)
  if (document) return { view: 'document', id: document[1] as string }
  const measurement = new RegExp(`^/aufmass/(${UUID})/?$`).exec(path)
  if (measurement) return { view: 'measurement', id: measurement[1] as string }
  const incoming = new RegExp(`^/eingangsrechnungen/(${UUID})/?$`).exec(path)
  if (incoming) return { view: 'incomingInvoice', id: incoming[1] as string }
  if (path.startsWith('/eingangsrechnungen')) return { view: 'incoming' }
  const report = new RegExp(`^/berichte/(${UUID})/?$`).exec(path)
  if (report) return { view: 'report', id: report[1] as string }
  const defect = new RegExp(`^/maengel/(${UUID})/?$`).exec(path)
  if (defect) return { view: 'defect', id: defect[1] as string }
  const catalogItem = new RegExp(`^/stammdaten/(${UUID})/?$`).exec(path)
  if (catalogItem) return { view: 'catalog', id: catalogItem[1] as string }
  if (path.startsWith('/stammdaten')) return { view: 'catalog' }
  if (path.startsWith('/projekte')) return { view: 'projects' }
  if (path.startsWith('/plantafel')) return { view: 'schedule' }
  if (path.startsWith('/zeiten')) return { view: 'time' }
  if (path.startsWith('/benachrichtigungen')) return { view: 'notifications' }
  if (path.startsWith('/fristen')) return { view: 'deadlines' }
  if (path.startsWith('/suche')) {
    return { view: 'search', q: new URLSearchParams(search).get('q') ?? '' }
  }
  if (path.startsWith('/einstellungen')) {
    const section = new URLSearchParams(search).get('bereich')
    return section ? { view: 'settings', section } : { view: 'settings' }
  }
  const contact = new RegExp(`^/kontakte/(${UUID})/?$`).exec(path)
  if (contact) return { view: 'contacts', id: contact[1] as string }
  if (path.startsWith('/kontakte')) return { view: 'contacts' }
  if (path.startsWith('/rechnungen')) return { view: 'invoices' }
  if (path.startsWith('/benutzer')) return { view: 'users' }
  if (path.startsWith('/pruefung')) return { view: 'audit' }
  if (path.startsWith('/sicherheit')) return { view: 'security' }
  return { view: 'dashboard' }
}

export function pathOf(route: Route): string {
  switch (route.view) {
    case 'dashboard':
      return '/'
    case 'projects':
      return '/projekte'
    case 'schedule':
      return '/plantafel'
    case 'time':
      return '/zeiten'
    case 'notifications':
      return '/benachrichtigungen'
    case 'deadlines':
      return '/fristen'
    case 'search':
      return `/suche?q=${encodeURIComponent(route.q)}`
    case 'contacts':
      return route.id ? `/kontakte/${route.id}` : '/kontakte'
    case 'catalog':
      return route.id ? `/stammdaten/${route.id}` : '/stammdaten'
    case 'settings':
      return route.section
        ? `/einstellungen?bereich=${encodeURIComponent(route.section)}`
        : '/einstellungen'
    case 'users':
      return '/benutzer'
    case 'security':
      return '/sicherheit'
    case 'invoices':
      return '/rechnungen'
    case 'incoming':
      return '/eingangsrechnungen'
    case 'incomingInvoice':
      return `/eingangsrechnungen/${route.id}`
    case 'audit':
      return '/pruefung'
    case 'project': {
      const segment = {
        overview: '',
        documents: '/dokumente',
        measurements: '/aufmass',
        diary: '/bautagebuch',
        reports: '/berichte',
        defects: '/maengel',
        files: '/ablage',
      }
      return `/projekte/${route.id}${segment[route.section]}`
    }
    case 'document':
      return `/dokumente/${route.id}`
    case 'print':
      return `/dokumente/${route.id}/druck`
    case 'measurement':
      return `/aufmass/${route.id}`
    case 'report':
      return `/berichte/${route.id}`
    case 'defect':
      return `/maengel/${route.id}`
  }
}

export type Navigate = (route: Route) => void

export function useRoute(): [Route, Navigate] {
  const [route, setRoute] = useState<Route>(() =>
    parseRoute(window.location.pathname, window.location.search),
  )
  useEffect(() => {
    const onPop = () => setRoute(parseRoute(window.location.pathname, window.location.search))
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])
  const navigate = useCallback((next: Route) => {
    const path = pathOf(next)
    if (path !== window.location.pathname + window.location.search) {
      window.history.pushState(null, '', path)
    }
    setRoute(next)
    window.scrollTo(0, 0)
  }, [])
  return [route, navigate]
}

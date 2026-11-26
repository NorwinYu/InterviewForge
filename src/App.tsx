import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Layout, ProfilesPage } from './components/Layout'
import { ErrorBoundary } from './components/error-boundary'
import { useRoute } from './state'
import { useLang } from './i18n'
import Dashboard from './pages/Dashboard'
// Everything except the landing screen is split out: the first paint only needs the shell
// and the overview, and a local app should feel instant.
const NewInterview = lazy(() => import('./pages/NewInterview'))
const ReviewCenter = lazy(() => import('./pages/Review').then((m) => ({ default: m.ReviewCenter })))
const Heatmap = lazy(() => import('./pages/Heatmap'))
const Knowledge = lazy(() => import('./pages/Knowledge'))
const Lineage = lazy(() => import('./pages/Lineage'))
const ProfilePage = lazy(() => import('./pages/Profile'))
const Resume = lazy(() => import('./pages/Resume'))
const Providers = lazy(() => import('./pages/Providers'))
const Settings = lazy(() => import('./pages/Settings'))
const Admin = lazy(() => import('./pages/Admin'))
const NotFound = lazy(() => import('./pages/NotFound'))
const Assistant = lazy(() => import('./pages/Assistant'))
const Kernel = lazy(() => import('./pages/Kernel'))
const LiveInterview = lazy(() => import('./pages/LiveInterview'))
const LiveReport = lazy(() => import('./pages/LiveReport'))

const PageFallback = ({ label }: { label?: string }) => (
  <div className="page" style={{ minHeight: '60vh', display: 'grid', placeItems: 'center' }}>
    <div className="col gap-2" style={{ alignItems: 'center', color: 'var(--ink-3)' }}>
      <span className="page-spinner" aria-hidden />
      <span className="tiny">{label ?? '正在载入…'}</span>
    </div>
  </div>
)

export default function App() {
  const { route, segments } = useRoute()
  const [authed, setAuthed] = useState(() => {
    try {
      return Boolean(localStorage.getItem('ifg-profile-token'))
    } catch {
      return false
    }
  })

  useEffect(() => {
    const sync = () => {
      try {
        setAuthed(Boolean(localStorage.getItem('ifg-profile-token')))
      } catch {
        setAuthed(false)
      }
    }
    window.addEventListener('ifg-auth', sync)
    return () => window.removeEventListener('ifg-auth', sync)
  }, [])
  // Subscribe to language changes so the whole tree re-renders with __t().
  useLang()

  useEffect(() => {
    window.scrollTo({ top: 0 })
  }, [route, segments[1]])

  if (route === 'profiles') return <ErrorBoundary><ProfilesPage /></ErrorBoundary>
  if (!authed) {
    try {
      sessionStorage.setItem('ifg-return', window.location.hash || '#/dashboard')
    } catch {
      /* ignore */
    }
    return <ErrorBoundary><ProfilesPage /></ErrorBoundary>
  }
  if (route === 'live')
    return (
      <ErrorBoundary key={`live-${segments[1] ?? ''}`}>
        <Suspense fallback={<PageFallback label="正在载入面试间…" />}>
          <LiveInterview sessionId={segments[1] ?? ''} />
        </Suspense>
      </ErrorBoundary>
    )

  let page: ReactNode
  switch (route) {
    case 'dashboard':
      page = <Dashboard />
      break
    case 'new':
      page = <NewInterview />
      break
    case 'review':
      page = segments[1] ? <LiveReport sessionId={segments[1]} /> : <ReviewCenter />
      break
    case 'heatmap':
      page = <Heatmap />
      break
    case 'knowledge':
      page = <Knowledge />
      break
    case 'lineage':
      page = <Lineage />
      break
    case 'profile':
      page = <ProfilePage />
      break
    case 'resume':
      page = <Resume />
      break
    case 'providers':
      page = <Providers />
      break
    case 'settings':
      page = <Settings />
      break
    case 'admin':
      page = <Admin />
      break
    case 'assistant':
      page = <Assistant />
      break
    case 'kernel':
      page = <Kernel />
      break
    case 'live-report':
      page = <LiveReport sessionId={segments[1] ?? ''} />
      break
    case '':
      // `#/` has no segment: that is the dashboard, not a 404.
      page = <Dashboard />
      break
    default:
      // An unknown hash used to silently render the dashboard under the wrong URL.
      page = <NotFound route={route} />
  }

  return (
    <ErrorBoundary key={route}>
      <Layout>
        <Suspense fallback={<PageFallback />}>{page}</Suspense>
      </Layout>
    </ErrorBoundary>
  )
}


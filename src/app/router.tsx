import { Suspense, lazy, useEffect } from 'react'
import { useTranslation } from 'react-i18next'
import { Navigate, Outlet, createBrowserRouter } from 'react-router-dom'
import { Login } from '../features/login/login'
import { CandidatesState } from '../features/candidates/candidates-state'
import { PagePlaceholder } from '../features/placeholders'
import { RequireDemoSession } from './demo-session'
import { usePageLabel } from './page-labels'
import { Shell } from './shell'

const Showcase = import.meta.env.DEV ? lazy(() => import('../features/showcase')) : null
const Overview = lazy(() => import('../features/overview/overview'))
const Candidates = lazy(() => import('../features/candidates/candidates'))
const CandidateProfile = lazy(() => import('../features/candidate-profile/candidate-profile'))
const AIMonitor = lazy(() => import('../features/ai-monitor/ai-monitor'))
const Settings = lazy(() => import('../features/settings/settings'))

function DocumentTitle() {
  const { t } = useTranslation()
  const page = usePageLabel()
  const title = t(page)
  useEffect(() => { document.title = `${title} | FOODCOM ATS` }, [title])
  return <Outlet />
}

function RouteLoading() {
  const { t } = useTranslation()
  return <p role="status">{t('loading')}</p>
}

export const router = createBrowserRouter([
  {
    Component: DocumentTitle,
    children: [
      { index: true, element: <Navigate to="/dashboard" replace /> },
      { path: 'login', id: 'login', Component: Login },
      {
        Component: RequireDemoSession,
        children: [{
          Component: Shell,
          children: [
            { path: 'dashboard', id: 'dashboard', element: <Suspense fallback={<RouteLoading />}><Overview /></Suspense> },
            { path: 'candidates', Component: CandidatesState, children: [
              { index: true, id: 'candidates', element: <Suspense fallback={<RouteLoading />}><Candidates /></Suspense> },
              { path: ':id', id: 'candidate', element: <Suspense fallback={<RouteLoading />}><CandidateProfile /></Suspense> },
            ] },
            { path: 'ai-monitor', id: 'ai-monitor', element: <Suspense fallback={<RouteLoading />}><AIMonitor /></Suspense> },
            { path: 'settings', id: 'settings', element: <Suspense fallback={<RouteLoading />}><Settings /></Suspense> },
            ...(Showcase ? [{
              path: '__showcase', id: 'showcase',
              element: <Suspense fallback={<RouteLoading />}><Showcase /></Suspense>,
            }] : []),
            { path: '*', id: 'not-found', element: <PagePlaceholder title="notFound" description="notFoundBody" /> },
          ],
        }],
      },
    ],
  },
])

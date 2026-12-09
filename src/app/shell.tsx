import {
  ChevronDown, ChevronRight, House, LogOut, Menu, PanelLeftClose, PanelLeftOpen,
  ScanLine, Settings2, UsersRound,
} from 'lucide-react'
import { useLayoutEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router-dom'
import { normalizeLanguage } from '../shared/i18n'
import { useMediaQuery } from '../shared/use-media-query'
import { Button } from '../shared/ui/controls'
import { Avatar, Toast } from '../shared/ui/feedback'
import { Drawer, DropdownMenu, Tooltip } from '../shared/ui/overlays'
import { useDemoSession } from './demo-session'
import { googleMode } from '../data/http-dashboard'
import { usePageLabel } from './page-labels'
import { useWorkspacePreferences } from './workspace-preferences'

const navigation = [
  { to: '/dashboard', label: 'overview', icon: House },
  { to: '/candidates', label: 'candidates', icon: UsersRound },
  { to: '/ai-monitor', label: 'monitor', icon: ScanLine },
  { to: '/settings', label: 'settings', icon: Settings2 },
] as const

const mobileQuery = '(max-width: 767px)'
const compactQuery = '(max-width: 1023px)'

export function Brand() {
  const { t } = useTranslation()
  return <span className="brand"><strong lang="en" dir="ltr">FOODCOM</strong><span>{t('product')}</span></span>
}

export function LanguageSwitch() {
  const { t, i18n } = useTranslation()
  const current = normalizeLanguage(i18n.resolvedLanguage)
  const next = current === 'ar' ? 'en' : 'ar'
  return (
    <Button variant="ghost" className="language-switch" onClick={() => { void i18n.changeLanguage(next) }}>
      <span className="sr-only">{t('language')} </span>
      <span lang={next} dir={next === 'ar' ? 'rtl' : 'ltr'}>{t(next === 'ar' ? 'languageAr' : 'languageEn')}</span>
    </Button>
  )
}

function AccountIdentity() {
  const { t, i18n } = useTranslation()
  return <>
    <Avatar initials={i18n.resolvedLanguage === 'ar' ? 'فت' : 'RT'} />
    <span className="account-text"><strong>{t(googleMode ? 'settingsRoleAdmin' : 'demoAccount')}</strong><span>{t(googleMode ? 'adminReadOnly' : 'demoRole')}</span></span>
  </>
}

function SidebarContent({ collapsed = false, onNavigate, onSignOut }: { collapsed?: boolean; onNavigate?: () => void; onSignOut: () => void }) {
  const { t } = useTranslation()
  return (
    <>
      <Link to="/dashboard" className="sidebar-brand" onClick={onNavigate} aria-label={`FOODCOM · ${t('overview')}`}>
        {collapsed ? <strong className="brand-compact" lang="en" dir="ltr">ATS</strong> : <Brand />}
      </Link>
      <nav className="sidebar-nav" aria-label={t('navigation')}>
        <ul>
          {navigation.map(({ to, icon: Icon, label }) => {
            const link = (
              <NavLink to={to} className="sidebar-link" onClick={onNavigate}>
                <Icon aria-hidden="true" /><span className={collapsed ? 'sr-only' : undefined}>{t(label)}</span>
              </NavLink>
            )
            return (
              <li key={to}>{collapsed ? <Tooltip position="inline" label={t(label)}>{link}</Tooltip> : link}</li>
            )
          })}
        </ul>
      </nav>
      <div className="sidebar-footer">
        {!collapsed && <div className="sidebar-account"><AccountIdentity /></div>}
        <Tooltip position={collapsed ? 'inline' : 'top'} label={t('signOut')}>
          <Button iconOnly variant="ghost" aria-label={t('signOut')} onClick={() => {
            onNavigate?.()
            onSignOut()
          }}>
            <LogOut className="directional" aria-hidden="true" />
          </Button>
        </Tooltip>
      </div>
    </>
  )
}

function Breadcrumbs() {
  const { t } = useTranslation()
  const page = usePageLabel()
  return (
    <nav className="breadcrumbs" aria-label={t('breadcrumb')}>
      <ol>
        {page !== 'overview' && <li className="breadcrumb-root"><Link to="/dashboard">{t('workspace')}</Link></li>}
        {page === 'candidate' && (
          <li><ChevronRight aria-hidden="true" className="directional breadcrumb-first-divider" /><Link to="/candidates">{t('candidates')}</Link></li>
        )}
        <li aria-current="page">
          {page !== 'overview' && <ChevronRight aria-hidden="true" className={`directional${page !== 'candidate' ? ' breadcrumb-first-divider' : ''}`} />}
          <span>{t(page)}</span>
        </li>
      </ol>
    </nav>
  )
}

export function Shell() {
  const { t } = useTranslation()
  const navigate = useNavigate()
  const { end } = useDemoSession()
  const { pathname } = useLocation()
  const main = useRef<HTMLElement>(null)
  const priorPath = useRef(pathname)
  const { preferences, sidebar, updateSidebar } = useWorkspacePreferences()
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [signOutError, setSignOutError] = useState(false)
  const mobile = useMediaQuery(mobileQuery)
  const compact = useMediaQuery(compactQuery)
  const collapsed = sidebar ? sidebar === 'collapsed' : compact

  function signOut() {
    void end().then(() => navigate('/login', { replace: true }), () => setSignOutError(true))
  }

  useLayoutEffect(() => {
    if (!mobile) setDrawerOpen(false)
  }, [mobile])

  useLayoutEffect(() => {
    if (priorPath.current !== pathname) {
      priorPath.current = pathname
      main.current?.focus({ preventScroll: true })
    }
  }, [pathname])

  function toggleNavigation() {
    if (mobile) {
      setDrawerOpen(true)
      return
    }
    updateSidebar(collapsed ? 'expanded' : 'collapsed')
  }

  const ToggleIcon = mobile ? Menu : collapsed ? PanelLeftOpen : PanelLeftClose
  return (
    <div className="app-shell" data-collapsed={collapsed} data-density={preferences.density}>
      {signOutError && <Toast message={t('apiSignOutError')} onDismiss={() => setSignOutError(false)} />}
      <a href="#workspace-main" className="skip-link">{t('skip')}</a>
      {!mobile && <aside id="desktop-sidebar" className="sidebar"><SidebarContent collapsed={collapsed} onSignOut={signOut} /></aside>}
      <div className="workspace">
        <header className="topbar">
          <div className="topbar-context">
            <Button iconOnly variant="ghost" className="sidebar-toggle"
              aria-label={t(mobile ? 'openNavigation' : collapsed ? 'expandSidebar' : 'collapseSidebar')}
              aria-controls={mobile ? 'mobile-navigation' : 'desktop-sidebar'}
              aria-haspopup={mobile ? 'dialog' : undefined}
              aria-expanded={mobile ? drawerOpen : !collapsed}
              onClick={toggleNavigation}>
              <ToggleIcon className={mobile ? undefined : 'directional'} aria-hidden="true" />
            </Button>
            <Breadcrumbs />
          </div>
          <div className="topbar-actions">
            <LanguageSwitch />
            <DropdownMenu label={t('account', { name: t(googleMode ? 'settingsRoleAdmin' : 'demoAccount') })} trigger={<><AccountIdentity /><ChevronDown className="account-chevron" aria-hidden="true" /></>}
              items={[
                { id: 'settings', label: t('settings'), icon: <Settings2 aria-hidden="true" />, onSelect: () => navigate('/settings') },
                { id: 'sign-out', label: t('signOut'), icon: <LogOut className="directional" aria-hidden="true" />, onSelect: signOut },
              ]} />
          </div>
        </header>
        <main ref={main} tabIndex={-1} id="workspace-main" className="workspace-main"><Outlet /></main>
      </div>
      {mobile && <Drawer id="mobile-navigation" open={drawerOpen} title={t('navigation')} closeLabel={t('closeNavigation')}
        onClose={() => setDrawerOpen(false)}>
        <div className="drawer-sidebar"><SidebarContent onNavigate={() => setDrawerOpen(false)} onSignOut={signOut} /></div>
      </Drawer>}
    </div>
  )
}

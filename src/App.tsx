// ============================================================================
// App shell: sidebar navigation with auth, role-based tabs, and login gate.
// ============================================================================

import { useCallback, useEffect, useState } from 'react'
import { ToastProvider } from './components/ui'
import { loadMasters, type MasterData } from './services/ledgerService'
import { useAuth } from './services/authStore'
import { LoginScreen } from './components/LoginScreen'
import { FirstRunWizard } from './components/FirstRunWizard'
import { getSavedServerUrl } from './services/serverDiscovery'
import DashboardSummary from './components/DashboardSummary'
import ImportContainerForm from './components/ImportContainerForm'
import TransferForm from './components/TransferForm'
import ModernTradeGrnForm from './components/ModernTradeGrnForm'
import SalesForm from './components/SalesForm'
import WastageForm from './components/WastageForm'
import MastersAndBackups from './components/MastersAndBackups'
import UsersManagement from './components/UsersManagement'

type Tab =
  | 'dashboard'
  | 'import'
  | 'transfer'
  | 'po'
  | 'sales'
  | 'wastage'
  | 'users'
  | 'masters'

const ALL_TABS: Array<{ id: Tab; label: string; icon: string; roles: UserRole[] }> = [
  { id: 'dashboard', label: 'Dashboard & Stock', icon: '📊', roles: ['ADMIN', 'OPERATOR', 'VIEWER'] },
  { id: 'import', label: 'Container Import', icon: '🚢', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'transfer', label: 'Transfers', icon: '🔄', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'po', label: 'Modern Trade PO / GRN', icon: '🛒', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'sales', label: 'Sales', icon: '💵', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'wastage', label: 'Wastage', icon: '🗑', roles: ['ADMIN', 'OPERATOR'] },
  { id: 'users', label: 'Users', icon: '👥', roles: ['ADMIN'] },
  { id: 'masters', label: 'Masters & Backups', icon: '⚙️', roles: ['ADMIN'] },
]

type UserRole = 'ADMIN' | 'OPERATOR' | 'VIEWER'

export default function App() {
  const { user, hydrated, isAdmin, isOperatorOrAdmin, logout, serverUrl, setServerUrl } = useAuth()
  const [tab, setTab] = useState<Tab>('dashboard')
  const [masters, setMasters] = useState<MasterData | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showWizard, setShowWizard] = useState(false)

  const refreshMasters = useCallback(async () => {
    try {
      setMasters(await loadMasters())
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    }
  }, [])

  useEffect(() => {
    if (hydrated && user) {
      void refreshMasters()
    }
  }, [hydrated, user, refreshMasters])

  // When the user switches server, the old token is invalid — force re-login.
  const changeServer = useCallback(() => {
    logout()
    setShowWizard(true)
  }, [logout])

  // Show wizard on first run (no saved server URL)
  useEffect(() => {
    if (hydrated && !user && !getSavedServerUrl()) {
      setShowWizard(true)
    }
  }, [hydrated, user])

  // Filter tabs by role
  const tabs = ALL_TABS.filter((t) => user && t.roles.includes(user.role))

  // Ensure current tab is allowed for role
  useEffect(() => {
    if (user && !tabs.some((t) => t.id === tab)) {
      setTab(tabs[0]?.id ?? 'dashboard')
    }
  }, [user, tabs, tab])

  if (!hydrated) {
    return (
      <ToastProvider>
        <div className="flex h-full items-center justify-center text-avocado-700">
          <div className="animate-pulse text-sm font-semibold">Loading auth…</div>
        </div>
      </ToastProvider>
    )
  }

  if (showWizard) {
    return (
      <ToastProvider>
        <FirstRunWizard onComplete={() => setShowWizard(false)} />
      </ToastProvider>
    )
  }

  if (!user) {
    return (
      <ToastProvider>
        <LoginScreen />
      </ToastProvider>
    )
  }

  if (error) {
    return (
      <ToastProvider>
        <div className="flex h-full items-center justify-center p-8">
          <div className="max-w-md rounded-xl border border-red-300 bg-white p-6 text-center shadow">
            <h2 className="text-lg font-bold text-red-700">Could not load data</h2>
            <p className="mt-2 text-sm text-slate-600">{error}</p>
            {serverUrl && (
              <p className="mt-2 text-xs text-slate-400 break-all">Server: {serverUrl}</p>
            )}
            <div className="mt-5 flex flex-col gap-2">
              <button
                onClick={() => { setError(null); void refreshMasters() }}
                className="rounded-lg bg-avocado-600 px-4 py-2 text-sm font-semibold text-white hover:bg-avocado-700"
              >
                🔁 Retry connection
              </button>
              <button
                onClick={changeServer}
                className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
              >
                🖧 Change server address
              </button>
            </div>
          </div>
        </div>
      </ToastProvider>
    )
  }

  if (!masters) {
    return (
      <ToastProvider>
        <div className="flex h-full items-center justify-center text-avocado-700">
          <div className="animate-pulse text-sm font-semibold">Loading stock database…</div>
        </div>
      </ToastProvider>
    )
  }

  return (
    <ToastProvider>
      <div className="flex h-full">
        {/* Sidebar */}
        <aside className="flex w-64 shrink-0 flex-col border-r border-avocado-200 bg-avocado-950 text-avocado-100">
          <div className="border-b border-avocado-800 px-5 py-5">
            <div className="text-xl font-black tracking-tight text-white">🥑 Abacate</div>
            <div className="text-xs font-medium text-avocado-300">Avocado Stock Manager</div>
          </div>
          <nav className="flex-1 space-y-1 px-3 py-4">
            {tabs.map((t) => (
              <button
                key={t.id}
                onClick={() => setTab(t.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm font-semibold transition-colors ${
                  tab === t.id
                    ? 'bg-avocado-600 text-white shadow'
                    : 'text-avocado-200 hover:bg-avocado-900'
                }`}
              >
                <span>{t.icon}</span>
                {t.label}
              </button>
            ))}
          </nav>
          <div className="border-t border-avocado-800 px-4 py-3 space-y-2">
            {serverUrl && (
              <div className="flex items-center justify-between gap-2 text-xs text-avocado-400">
                <span className="truncate" title={serverUrl}>🖧 {serverUrl}</span>
                <button
                  onClick={changeServer}
                  className="shrink-0 rounded px-2 py-0.5 text-[11px] font-semibold text-avocado-300 hover:bg-avocado-900 hover:text-white"
                >
                  Change
                </button>
              </div>
            )}
            <div className="flex items-center gap-2 text-xs text-avocado-400">
              <span className="font-medium">{user.username}</span>
              <span className="px-1.5 py-0.5 rounded text-[10px] font-semibold bg-avocado-700 text-white">
                {user.role}
              </span>
            </div>
            <button
              onClick={logout}
              className="flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium text-avocado-200 hover:bg-avocado-900"
            >
              <span>🚪</span> Sign Out
            </button>
          </div>
        </aside>

        {/* Main area */}
        <main className="min-w-0 flex-1 overflow-y-auto p-6">
          {tab === 'dashboard' && <DashboardSummary masters={masters} onNavigate={(t) => setTab(t)} />}
          {tab === 'import' && <ImportContainerForm masters={masters} onSaved={refreshMasters} />}
          {tab === 'transfer' && <TransferForm masters={masters} onSaved={refreshMasters} />}
          {tab === 'po' && <ModernTradeGrnForm masters={masters} onSaved={refreshMasters} />}
          {tab === 'sales' && <SalesForm masters={masters} onSaved={refreshMasters} />}
          {tab === 'wastage' && <WastageForm masters={masters} onSaved={refreshMasters} />}
          {tab === 'users' && <UsersManagement onSaved={refreshMasters} />}
          {tab === 'masters' && <MastersAndBackups masters={masters} onSaved={refreshMasters} />}
        </main>
      </div>
    </ToastProvider>
  )
}

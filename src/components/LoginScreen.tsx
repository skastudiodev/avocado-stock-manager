// ============================================================================
// Login screen — username/password, server URL setup on first launch.
// ============================================================================

import { useEffect, useState } from 'react'
import { useAuth } from '../services/authStore'
import { httpClient } from '../services/httpClient'
import { Button, Card, Field, Input, Select, useToast } from './ui'

export function LoginScreen() {
  const { login, serverUrl, setServerUrl, hydrated } = useAuth()
  const toast = useToast()
  const [username, setUsername] = useState('admin')
  const [password, setPassword] = useState('')
  const [serverUrlInput, setServerUrlInput] = useState('')
  const [showServerSetup, setShowServerSetup] = useState(false)
  const [busy, setBusy] = useState(false)

  // Initialize httpClient with server URL once hydrated
  useEffect(() => {
    if (hydrated && serverUrl) {
      httpClient.init().catch(console.error)
    }
  }, [hydrated, serverUrl])

  // First launch: no server URL configured
  useEffect(() => {
    if (hydrated && !serverUrl) {
      setShowServerSetup(true)
    }
  }, [hydrated, serverUrl])

  async function handleLogin(e: React.FormEvent) {
    e.preventDefault()
    if (!username.trim() || !password) return
    setBusy(true)
    try {
      await login(username.trim(), password)
      toast('success', `Welcome, ${username}!`)
      // Force a small delay to allow state to propagate before UI updates
      await new Promise(resolve => setTimeout(resolve, 100))
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Login failed')
    } finally {
      setBusy(false)
    }
  }

  async function handleServerSetup(e: React.FormEvent) {
    e.preventDefault()
    if (!serverUrlInput.trim()) return
    try {
      const url = serverUrlInput.trim().replace(/\/+$/, '')
      // Test connection
      const res = await fetch(`${url}/health`)
      if (!res.ok) throw new Error('Server unreachable')
      await setServerUrl(url)
      httpClient.init().catch(console.error)
      setShowServerSetup(false)
      setServerUrlInput('')
      toast('success', 'Server connected!')
    } catch (err) {
      toast('error', err instanceof Error ? err.message : 'Connection failed')
    }
  }

  if (!hydrated) {
    return (
      <div className="flex h-full items-center justify-center">
        <div className="animate-pulse text-avocado-700">Loading…</div>
      </div>
    )
  }

  if (showServerSetup) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        <Card className="w-full max-w-md" title="First Launch — Server Setup">
          <p className="mb-4 text-sm text-slate-600">
            Enter the URL of your Avocado Stock API server (running on the Linux laptop).
            Example: <code className="text-avocado-700">http://192.168.1.50:3001</code>
          </p>
          <form onSubmit={handleServerSetup} className="space-y-4">
            <Field label="Server URL" required>
              <Input
                type="url"
                value={serverUrlInput}
                onChange={(e) => setServerUrlInput(e.target.value)}
                placeholder="http://192.168.1.50:3001"
                autoFocus
              />
            </Field>
            <div className="flex justify-end gap-2">
              <Button type="submit" variant="primary">
                Test & Save
              </Button>
            </div>
          </form>
        </Card>
      </div>
    )
  }

  return (
    <div className="flex h-full items-center justify-center p-4">
      <Card className="w-full max-w-md" title="🥑 Abacate Stock Manager">
        <form onSubmit={handleLogin} className="space-y-4">
          <Field label="Username">
            <Input
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin"
              autoFocus
            />
          </Field>
          <Field label="Password">
            <Input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••"
            />
          </Field>
          <div className="flex justify-end gap-2">
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? 'Signing in…' : 'Sign In'}
            </Button>
          </div>
          <p className="text-xs text-slate-500 text-center">
            Default: <code>admin</code> / <code>admin123</code> (change on first login)
          </p>
        </form>
      </Card>
    </div>
  )
}
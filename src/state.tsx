import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import { api } from './api/client'
import { profiles } from './data/mock'
import type { Profile } from './data/types'

type Theme = 'dark' | 'light'

interface AppCtxValue {
  theme: Theme
  setTheme: (t: Theme) => void
  toggleTheme: () => void
  profile: Profile
  setProfile: (p: Profile) => void
}

const AppCtx = createContext<AppCtxValue>({
  theme: 'dark',
  setTheme: () => {},
  toggleTheme: () => {},
  profile: profiles[0],
  setProfile: () => {},
})

export function AppProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<Theme>(() => {
    const saved = window.localStorage.getItem('ifg-theme')
    return saved === 'dark' ? 'dark' : 'light'
  })
  const [profile, setProfileState] = useState<Profile>(() => {
    try {
      return profiles.find((p) => p.id === window.localStorage.getItem('ifg-profile')) ?? profiles[0]
    } catch {
      return profiles[0]
    }
  })
  const setProfile = (p: Profile) => {
    setProfileState(p)
    try {
      window.localStorage.setItem('ifg-profile', p.id)
    } catch {
      /* ignore */
    }
  }

  // Reconcile the shell identity with the live Profile row: after a reload (or a rename)
  // the mock bootstrap copy would otherwise keep showing the old name/role/initials.
  useEffect(() => {
    if (!window.localStorage.getItem('ifg-profile-token')) return
    api
      .profiles()
      .then((d: any) => {
        const id = window.localStorage.getItem('ifg-profile')
        const row = (d.profiles ?? []).find((x: any) => x.id === id) ?? (d.profiles ?? [])[0]
        if (!row) return
        setProfileState((cur) =>
          cur.id === row.id && cur.name === row.name && cur.title === row.title
            ? cur
            : {
                ...cur,
                id: row.id,
                name: row.name,
                initials: String(row.name ?? '?').slice(0, 1),
                role: row.role === 'admin' ? '管理员' : '成员',
                title: row.title ?? cur.title,
                accent: row.avatar ?? cur.accent,
                sessions: typeof row.sessions === 'number' ? row.sessions : cur.sessions,
              },
        )
      })
      .catch(() => {})
  }, [])

  useEffect(() => {
    document.documentElement.dataset.theme = theme
    window.localStorage.setItem('ifg-theme', theme)
    const meta = document.querySelector('meta[name="theme-color"]')
    if (meta) meta.setAttribute('content', theme === 'light' ? '#f1eee5' : '#0a0b0d')
  }, [theme])

  const value = useMemo<AppCtxValue>(
    () => ({
      theme,
      setTheme: setThemeState,
      toggleTheme: () => setThemeState((t) => (t === 'dark' ? 'light' : 'dark')),
      profile,
      setProfile,
    }),
    [theme, profile],
  )

  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>
}

export function useApp() {
  return useContext(AppCtx)
}

/* ---------------- tiny hash router ---------------- */

export function navigate(path: string) {
  window.location.hash = `#/${path.replace(/^#?\/?/, '')}`
}

export function useRoute() {
  const [hash, setHash] = useState(() => window.location.hash || '#/dashboard')
  useEffect(() => {
    const onHash = () => setHash(window.location.hash || '#/dashboard')
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [])
  const path = hash.replace(/^#\/?/, '')
  const [pathname, search = ''] = path.split('?')
  const segments = pathname.split('/').filter(Boolean)
  return {
    route: segments[0] || 'dashboard',
    segments,
    param: segments[1] || null,
    query: new URLSearchParams(search),
    navigate,
  }
}

/* ---------------- formats ---------------- */

export function fmtPercent(v: number, digits = 0) {
  return `${(v * 100).toFixed(digits)}%`
}

export function fmtNumber(v: number) {
  return new Intl.NumberFormat('zh-CN').format(v)
}

export function scoreTone(score: number): 'ok' | 'warn' | 'bad' {
  if (score >= 80) return 'ok'
  if (score >= 70) return 'warn'
  return 'bad'
}

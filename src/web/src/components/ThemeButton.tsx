// #257: cycles System, Light, Dark. The choice is the data-theme attribute on
// <html>, which styles.css reads; public/theme.js restores it on the next load.
import { useState } from 'react'

const KEY = 'openchat.theme'
const NAMES = { system: 'System', light: 'Light', dark: 'Dark' }
type Theme = keyof typeof NAMES
const NEXT: Record<Theme, Theme> = { system: 'light', light: 'dark', dark: 'system' }

function apply(theme: Theme) {
  if (theme === 'system') delete document.documentElement.dataset.theme
  else document.documentElement.dataset.theme = theme
  try {
    if (theme === 'system') localStorage.removeItem(KEY)
    else localStorage.setItem(KEY, theme)
  } catch {
    // Not remembered. It still applies until the page is closed.
  }
}

/** `labelled` also shows the choice in words, as in the side menu (#302). */
export function ThemeButton({ labelled = false }: { labelled?: boolean }) {
  const [theme, setTheme] = useState(() => (document.documentElement.dataset.theme ?? 'system') as Theme)
  const label = `Theme: ${NAMES[theme]}`

  return (
    <button
      type="button"
      className={labelled ? 'button theme-button theme-button-labelled' : 'theme-button'}
      aria-label={label}
      title={label}
      onClick={() => {
        apply(NEXT[theme])
        setTheme(NEXT[theme])
      }}
    >
      <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
        {theme === 'system' && (
          <>
            <circle cx="12" cy="12" r="8" />
            <path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" />
          </>
        )}
        {theme === 'light' && (
          <>
            <circle cx="12" cy="12" r="4" />
            <path d="M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9 7 7M17 17l2.1 2.1M4.9 19.1 7 17M17 7l2.1-2.1" />
          </>
        )}
        {theme === 'dark' && <path d="M20 14.5A8.5 8.5 0 0 1 9.5 4a8.5 8.5 0 1 0 10.5 10.5z" />}
      </svg>
      {labelled && <span>{label}</span>}
    </button>
  )
}

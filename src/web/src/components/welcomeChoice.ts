// Whether this browser asked not to see the welcome again (#167). Nothing is sent to the server.
const KEY = 'openchat.welcome.hidden'

/** Storage can be blocked, and then even reading it throws. */
export function welcomeHidden(): boolean {
  try {
    return localStorage.getItem(KEY) === 'true'
  } catch {
    return false
  }
}

export function remember(hidden: boolean) {
  try {
    if (hidden) localStorage.setItem(KEY, 'true')
    else localStorage.removeItem(KEY)
  } catch {
    // Not remembered, so it shows again next time. It still closes.
  }
}

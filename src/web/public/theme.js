// #257: applies the saved theme before the first paint. A file of its own, loaded
// in <head>, because the Content Security Policy does not allow inline script.
// With nothing saved, the styles follow the browser or system setting.
try {
  const theme = localStorage.getItem('openchat.theme')
  if (theme === 'light' || theme === 'dark') document.documentElement.dataset.theme = theme
} catch {
  // Storage is blocked: follow the system.
}

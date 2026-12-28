/** As a browser that ticked "Don't show again": the welcome (#167) has its own tests. */
export const hideWelcome = () => localStorage.setItem('openchat.welcome.hidden', 'true')

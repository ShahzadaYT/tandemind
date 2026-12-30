// The desktop app's preload sets these; in a browser they are missing.
const w = (typeof window === 'undefined' ? {} : window) as { __FREEAPI_DESKTOP__?: boolean; __FREEAPI_PLATFORM__?: string }

export const isDesktopApp = w.__FREEAPI_DESKTOP__ === true
export const isMacDesktop = isDesktopApp
  && (w.__FREEAPI_PLATFORM__ ? w.__FREEAPI_PLATFORM__ === 'darwin' : /Macintosh|Mac OS X/.test(navigator.userAgent))
export const isMac = typeof navigator !== 'undefined' && /mac/i.test(navigator.platform)

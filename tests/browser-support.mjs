import assert from 'node:assert/strict'
import { chromium, firefox, webkit } from 'playwright'

/** CHROME_CHANNEL applies only to Chromium; other engines use their installed bundle. */
export async function launchBrowser() {
  const engine = process.env.BROWSER_ENGINE || 'chromium'
  const engines = { chromium, firefox, webkit }
  assert.ok(Object.hasOwn(engines, engine), 'BROWSER_ENGINE must be chromium, firefox or webkit')
  return engines[engine].launch({
    headless: true,
    ...(engine === 'chromium' && process.env.CHROME_CHANNEL ? { channel: process.env.CHROME_CHANNEL } : {}),
  })
}

/** Firefox supports touch and mobile viewports, but not the isMobile context option. */
export function mobileOptions(browser, options = {}) {
  return {
    ...(browser.browserType().name() === 'firefox' ? {} : { isMobile: true }),
    hasTouch: true,
    ...options,
  }
}

/**
 * Hold or drag a real input source. Keep Chromium's native touch coverage;
 * Playwright has no sustained-touch API for WebKit/Firefox, so those engines use
 * their trusted mouse pointer through the same pointer capture/release handlers.
 */
export async function holdControl(page, { x, y }) {
  const context = page.context()
  if (context.browser().browserType().name() === 'chromium') {
    const cdp = await context.newCDPSession(page)
    try {
      await cdp.send('Input.dispatchTouchEvent', {
        type: 'touchStart',
        touchPoints: [{ x, y, id: 1 }],
      })
    } catch (error) {
      await cdp.detach()
      throw error
    }
    let active = true
    const finish = async (type) => {
      if (!active) return
      active = false
      try {
        await cdp.send('Input.dispatchTouchEvent', { type, touchPoints: [] })
      } finally {
        await cdp.detach()
      }
    }
    return {
      type: 'Native touch',
      move(x, y) {
        return cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y, id: 1 }] })
      },
      release: () => finish('touchEnd'),
      cancel: () => finish('touchCancel'),
    }
  }
  await page.mouse.move(x, y)
  await page.mouse.down()
  let active = true
  const release = () => {
    if (!active) return
    active = false
    return page.mouse.up()
  }
  return { type: 'Native pointer', move: (x, y) => page.mouse.move(x, y), release, cancel: release }
}

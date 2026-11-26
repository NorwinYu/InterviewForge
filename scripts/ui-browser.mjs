import { chromium } from 'playwright-core'

/**
 * Launch the headless shell when it is installed: it is a plain binary, so macOS
 * never registers a Dock tile for it. Falls back to the installed Chrome app.
 */
export async function launchUi(options = {}) {
  if (options.channel === 'chrome') {
    // Launching Chrome.app registers a Dock tile on macOS even with --headless.
    throw new Error("launchUi: do not pass channel 'chrome'; use the headless shell")
  }
  try {
    return await chromium.launch({ headless: true, channel: 'chromium-headless-shell', ...options })
  } catch {
    return await chromium.launch({ headless: true, ...options })
  }
}

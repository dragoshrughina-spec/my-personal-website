import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)(process.env.PLAYWRIGHT_PATH || 'playwright');

export async function isolatedBrowser(executablePath, check, {hasTouch=false, isMobile=false}={}) {
  const browser = await chromium.launch({executablePath, headless:true});
  try {
    const page = await browser.newPage({hasTouch,isMobile,viewport:{width:1280,height:844},serviceWorkers:'block'});
    await page.route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
      ? route.continue() : route.abort());
    return await check(page);
  } finally { await browser.close(); }
}

export function snapshot(browser, url, selector) {
  return isolatedBrowser(browser, async page => {
    await page.goto(url);
    await page.waitForSelector(selector,{state:'attached',timeout:10000});
    return page.content();
  });
}

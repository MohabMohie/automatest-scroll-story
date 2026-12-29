// Fault-injection & throttled-network E2E suite (Caliber v2.1 / [P01]..[P04]).
// Verifies: transient abort recovery (frames 30..80), permanent WebP->JPEG fallback,
// rapid scrubbing under slow-3G throttling, zero stuck blank canvas, bounded backoff telemetry, and CLS <= 0.05.
// Usage: BASE=http://127.0.0.1:8765/ node tools/fault-test.js
const fs = require('fs');
const { chromium } = require('playwright-core');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';

function launchOpts() {
  const opts = { args: ['--no-sandbox'] };
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  else if (process.env.USE_PLAYWRIGHT_CHROMIUM === '1') return opts;
  else if (fs.existsSync('/usr/bin/google-chrome')) opts.executablePath = '/usr/bin/google-chrome';
  else if (fs.existsSync('/usr/bin/chromium-browser')) opts.executablePath = '/usr/bin/chromium-browser';
  else if (fs.existsSync('/usr/bin/chromium')) opts.executablePath = '/usr/bin/chromium';
  return opts;
}

async function attachMetrics(page) {
  await page.addInitScript(() => {
    window.__cls = 0;
    try {
      new PerformanceObserver(l => {
        for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value;
      }).observe({ type: 'layout-shift', buffered: true });
    } catch (e) {}
  });
}

async function canvasNonBlank(page) {
  return page.evaluate(() => {
    const cv = document.getElementById('canvas');
    if (!cv || !cv.classList.contains('ready')) return 0;
    const d = cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data;
    let nonwash = 0;
    for (let i = 0; i < d.length; i += 4 * 37) {
      if (Math.abs(d[i] - 242) + Math.abs(d[i + 1] - 247) + Math.abs(d[i + 2] - 252) > 45) nonwash++;
    }
    return nonwash;
  });
}

async function waitForFrame(page, expected, timeoutMs) {
  try {
    await page.waitForFunction(exp => window.__story && window.__story.frame === exp, expected, { timeout: timeoutMs });
    return true;
  } catch (e) {
    return false;
  }
}

(async () => {
  const b = await chromium.launch(launchOpts());
  let bad = 0;
  try {
    // 1. Mobile transient network abort (frames 30..80) + permanent WebP->JPEG fallback on frame 95
    const ctx = await b.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    const page = await ctx.newPage();
    await attachMetrics(page);
    const seen = new Set();
    let aborted = 0, jpgFallbackServed = 0;
    await page.route('**/frames/mobile/*.webp', route => {
      const m = route.request().url().match(/(\d+)\.webp/);
      const n = m ? parseInt(m[1], 10) : -1;
      if (n === 95) return route.fulfill({ status: 500, body: 'forced webp error' });
      if (n >= 30 && n <= 80 && !seen.has(n)) { seen.add(n); aborted++; return route.abort('failed'); }
      return route.continue();
    });
    await page.route('**/frames/mobile/095.jpg', route => { jpgFallbackServed++; return route.continue(); });

    await page.goto(BASE, { waitUntil: 'load' });
    await page.waitForFunction(() => window.__story && window.__story.ready, null, { timeout: 5000 });
    const geo = await page.evaluate(() => { const s = document.getElementById('story'); return { H: s.offsetHeight, top: s.offsetTop, vh: innerHeight }; });
    for (const pc of [30, 45, 52, 60, 75]) {
      const targetY = geo.top + pc / 100 * (geo.H - geo.vh);
      await page.evaluate(y => window.scrollTo(0, y), targetY);
      const exp = Math.round((pc / 100) * 111);
      await waitForFrame(page, exp, 6000);
      const s = await page.evaluate(() => ({ p: __story.progress, f: __story.frame, r: __story.retries, x: __story.failed, rec: __story.recovered, maxB: __story.maxBackoffMs }));
      const nb = await canvasNonBlank(page);
      const realExp = Math.round(s.p * 111);
      console.log('mobile-abort', pc + '%', 'frame', s.f, 'expected', realExp, 'retries', s.r, 'failed', s.x, 'recovered', s.rec, 'nonwash', nb);
      if (s.f !== realExp || nb < 3) bad++;
    }
    const before95 = await page.evaluate(() => ({ retries: __story.retries, recovered: __story.recovered, fallbacks: __story.fallbacks }));
    // Scrub directly to frame 95 (95 / 111 = 0.8559) to verify permanent WebP failure falls back to JPEG
    await page.evaluate(y => window.scrollTo(0, y), geo.top + (95 / 111) * (geo.H - geo.vh));
    await waitForFrame(page, 95, 7000);
    const fb = await page.evaluate(() => ({
      f: __story.frame, fallbacks: __story.fallbacks, retries: __story.retries,
      recovered: __story.recovered, maxBackoffMs: __story.maxBackoffMs, cls: +window.__cls.toFixed(4)
    }));
    const fbNonBlank = await canvasNonBlank(page);
    const deltaRetries = fb.retries - before95.retries;
    const deltaRecovered = fb.recovered - before95.recovered;
    const deltaFallbacks = fb.fallbacks - before95.fallbacks;
    console.log('webp->jpg fallback @95:', fb, 'delta:', { deltaRetries, deltaRecovered, deltaFallbacks }, 'jpgServed:', jpgFallbackServed, 'nonwash:', fbNonBlank);
    if (fb.f !== 95 || deltaFallbacks < 1 || jpgFallbackServed < 1 || fbNonBlank < 3) bad++;
    if (deltaRetries < 1 || deltaRecovered < 1 || fb.maxBackoffMs <= 0 || fb.maxBackoffMs > 2000) bad++;
    if (fb.cls > 0.05) { console.error('FAIL mobile-abort CLS > 0.05:', fb.cls); bad++; }
    console.log('aborted first requests:', aborted);
    await ctx.close();

    // 2. Desktop rapid scroll scrubbing under slow-3G throttling + dropped final frame 167
    const ctx2 = await b.newContext({ viewport: { width: 1440, height: 900 } });
    const page2 = await ctx2.newPage();
    await attachMetrics(page2);
    const cdp = await ctx2.newCDPSession(page2);
    await cdp.send('Network.enable');
    await cdp.send('Network.emulateNetworkConditions', {
      offline: false, latency: 400, downloadThroughput: 500 * 1024 / 8, uploadThroughput: 250 * 1024 / 8
    });
    const dropped = new Set();
    await page2.route('**/frames/desktop/*.webp', route => {
      if (route.request().resourceType() !== 'fetch') return route.continue();
      const m = route.request().url().match(/(\d+)\.webp/);
      const n = m ? parseInt(m[1], 10) : -1;
      if (n === 167 && !dropped.has(n)) { dropped.add(n); return route.abort('failed'); }
      return route.continue();
    });
    await page2.goto(BASE, { waitUntil: 'load' });
    await page2.waitForFunction(() => window.__story && window.__story.ready && window.__story.draws >= 1, null, { timeout: 8000 });
    const geo2 = await page2.evaluate(() => { const s = document.getElementById('story'); return { H: s.offsetHeight, top: s.offsetTop, vh: innerHeight }; });
    // Rapid scrub across story beats straight to final frame (100%), asserting canvas never turns blank mid-scrub
    let minMidNonBlank = 999999;
    for (const pc of [10, 35, 65, 85, 100]) {
      await page2.evaluate(y => window.scrollTo(0, y), geo2.top + pc / 100 * (geo2.H - geo2.vh));
      await page2.waitForTimeout(120);
      minMidNonBlank = Math.min(minMidNonBlank, await canvasNonBlank(page2));
    }
    await page2.waitForFunction(() => window.__story && Math.round(window.__story.progress * 167) === 167, null, { timeout: 3000 });
    const expEnd = 167;
    await waitForFrame(page2, expEnd, 10000);
    const end = await page2.evaluate(() => ({
      f: __story.frame, p: __story.progress, draws: __story.draws, retries: __story.retries,
      recovered: __story.recovered, cls: +window.__cls.toFixed(4)
    }));
    const endNonBlank = await canvasNonBlank(page2);
    console.log('slow-3g rapid-scrub @100%:', end, 'expected', expEnd, 'midNonBlank', minMidNonBlank, 'endNonBlank', endNonBlank, 'dropped167', dropped.has(167));
    if (end.f !== expEnd || minMidNonBlank < 3 || endNonBlank < 3 || end.cls > 0.05) bad++;
    if (!dropped.has(167) || end.retries < 1 || end.recovered < 1) bad++;
    await ctx2.close();
  } finally {
    await b.close();
  }
  console.log(bad ? 'FAIL (' + bad + ' failures)' : 'PASS');
  process.exit(bad ? 1 : 0);
})();

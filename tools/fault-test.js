// Fault injection: the first request for every frame 30..80 fails (network error). Frames must still end up correct after retries.
// Usage: BASE=http://127.0.0.1:8765/ NODE_PATH=... node tools/fault-test.js
const { chromium } = require('playwright-core');
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  const page = await ctx.newPage();
  const seen = new Set(); let aborted = 0;
  await page.route('**/frames/mobile/*.webp', route => {
    const n = parseInt(route.request().url().match(/(\d+)\.webp/)[1], 10);
    if (n >= 30 && n <= 80 && !seen.has(n)) { seen.add(n); aborted++; return route.abort('failed'); }
    return route.continue();
  });
  await page.goto(BASE); await page.waitForTimeout(800);
  const geo = await page.evaluate(() => { const s = document.getElementById('story'); return { H: s.offsetHeight, top: s.offsetTop, vh: innerHeight }; });
  let bad = 0;
  for (const pc of [30, 45, 52, 60, 75]) {
    await page.evaluate(y => window.scrollTo(0, y), geo.top + pc / 100 * (geo.H - geo.vh));
    await page.waitForTimeout(2500);
    const s = await page.evaluate(() => ({ p: __story.progress, f: __story.frame, r: __story.retries, x: __story.failed }));
    const exp = Math.round(s.p * 111);
    console.log(pc + '%', 'frame', s.f, 'expected', exp, 'retries', s.r, 'failed', s.x);
    if (s.f !== exp) bad++;
  }
  console.log('aborted first requests:', aborted, bad ? 'FAIL' : 'PASS'); await b.close(); process.exit(bad ? 1 : 0);
})();

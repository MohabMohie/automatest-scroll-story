// Headless scroll test (slice 2). Usage: BASE=http://127.0.0.1:8765/ NODE_PATH=... node tools/test.js
const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path');
const PFX = process.env.PFX || 'v3';
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = path.join(__dirname, '..', 'screenshots');
const BB = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'frames', 'figure-bbox.json')));
const MAN = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'frames', 'manifest.json')));
const PCTS = [0, 7, 15, 22, 30, 37, 45, 52, 60, 67, 75, 82, 90, 97, 100];
const results = { issues: [], runs: {} };
const issue = (m) => { results.issues.push(m); console.log('ISSUE', m); };
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

function lum(c) { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); }
const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05); };

async function touchTo(page, vp, y) {
  // real touch drags via CDP Input.dispatchTouchEvent (synthesizeScrollGesture is a no-op in headless Chrome);
  // chunks <= 60 % of the viewport height, a short hold before touchEnd so no fling adds distance
  const cdp = page.__cdp || (page.__cdp = await page.context().newCDPSession(page));
  const tp = (type, yy) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: Math.round(vp.width / 2), y: Math.round(yy) }] });
  let stuck = 0;
  for (let guard = 0; guard < 120; guard++) {
    const cur = await page.evaluate(() => scrollY); const d = y - cur;
    if (Math.abs(d) < 6 || stuck >= 3) return;
    const slop = 12, step = Math.max(-0.6 * vp.height, Math.min(0.6 * vp.height, d)) + Math.sign(d) * slop;
    const y0 = d > 0 ? vp.height * 0.85 : vp.height * 0.15, y1 = y0 - step;
    await tp('touchStart', y0);
    const n = Math.max(6, Math.round(Math.abs(step) / 22));
    for (let i = 1; i <= n; i++) { await tp('touchMove', y0 + (y1 - y0) * i / n); await page.waitForTimeout(14); }
    await page.waitForTimeout(140); await tp('touchEnd', y1); await page.waitForTimeout(80);
    const after = await page.evaluate(() => scrollY); stuck = Math.abs(after - cur) < 1 ? stuck + 1 : 0;
  }
}

async function run(name, ctxOpts, o = {}) {
  const { js = true, url = '', shots = true, throttle = false, clickLang = false, touch = false } = o;
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  const ctx = await b.newContext({ javaScriptEnabled: js, ...ctxOpts });
  const page = await ctx.newPage();
  let respBytes = 0, nresp = 0;
  const errs = [];
  page.on('response', async r => { try { const buf = await r.body(); respBytes += buf.length; nresp++; } catch (e) {} });
  page.on('pageerror', e => errs.push(String(e))); page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  if (throttle) {
    const c = await ctx.newCDPSession(page);
    await c.send('Network.enable');
    await c.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 1.6 * 1024 * 1024 / 8, uploadThroughput: 750 * 1024 / 8 });
    await c.send('Emulation.setCPUThrottlingRate', { rate: 4 });
  }
  await page.addInitScript(() => {
    window.__cls = 0; window.__lcp = 0; window.__long = 0;
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__lcp = e.startTime; }).observe({ type: 'largest-contentful-paint', buffered: true }); } catch (e) {}
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) window.__long++; }).observe({ type: 'longtask', buffered: true }); } catch (e) {}
  });
  await page.goto(BASE + url, { waitUntil: 'load' });
  await page.waitForTimeout(throttle ? 3000 : 900);
  const r = { viewport: ctxOpts.viewport, mode: null, steps: {}, shots: {} };
  r.initialTransferBytes = respBytes; r.initialRequests = nresp;
  r.lcpMs = await page.evaluate(() => Math.round(window.__lcp));
  if (js) {
    r.mode = await page.evaluate(() => window.__story && window.__story.mode);
    r.set = await page.evaluate(() => window.__story && window.__story.set);
    r.ext = await page.evaluate(() => window.__story && window.__story.ext);
    r.initialFrameBytes = await page.evaluate(() => window.__story && window.__story.bytes);
    const geo = await page.evaluate(() => { const s = document.getElementById('story'); return { H: s.offsetHeight, top: s.offsetTop, vh: innerHeight }; });
    r.storyHeightVh = +(geo.H / geo.vh).toFixed(2);
    if (r.mode === 'scrub') {
      const man = MAN.sets[r.set.includes('mobile') ? 'mobile' : 'desktop'];
      const key = r.set.includes('mobile') ? 'mobile' : 'desktop';
      const N = man.count;
      let prevF = -1;
      for (const pc of PCTS) {
        const p = pc / 100, y = geo.top + p * (geo.H - geo.vh);
        if (touch) await touchTo(page, ctxOpts.viewport, y); else await page.evaluate(y => window.scrollTo(0, y), y);
        await page.waitForTimeout(throttle ? 1500 : 800);
        const s = await page.evaluate(({ N }) => {
          const st = window.__story; const cv = document.getElementById('canvas');
          const cr = cv.getBoundingClientRect(); const cs = getComputedStyle(cv);
          const on = document.querySelector('.beat.on');
          let card = null, fits = true, minContrast = 99, tabLeak = 0, dirOk = true;
          if (on) {
            const rc = on.getBoundingClientRect(); card = { x: rc.left, y: rc.top, w: rc.width, h: rc.height };
            fits = rc.top >= 0 && rc.bottom <= innerHeight && rc.left >= 0 && rc.right <= innerWidth + 0.5 && on.scrollHeight <= on.clientHeight + 1;
          }
          let minFont = 99; if (on) on.querySelectorAll('h3, p, .legend li, .btn, span').forEach(e => { if (e.offsetParent !== null && e.innerText && e.innerText.trim()) minFont = Math.min(minFont, parseFloat(getComputedStyle(e).fontSize)); });
          document.querySelectorAll('.beat:not(.on) a').forEach(a => { if (a.tabIndex >= 0) tabLeak++; });
          // contrast of the active card text
          const texts = on ? [...on.querySelectorAll('h3 span:not([style*="none"]), p span, .legend li')].filter(e => e.offsetParent !== null) : [];
          const colors = on ? [...on.querySelectorAll('h3, p, .legend li, .btn')].map(e => { const c = getComputedStyle(e); return { fg: c.color, bg: c.backgroundColor, t: e.className || e.tagName }; }) : [];
          // canvas non-blank
          const ctx2 = cv.getContext('2d'); const d = ctx2.getImageData(0, 0, cv.width, cv.height).data; let nonwash = 0;
          for (let i = 0; i < d.length; i += 4 * 37) if (Math.abs(d[i] - 242) + Math.abs(d[i + 1] - 247) + Math.abs(d[i + 2] - 252) > 45) nonwash++;
          // figure bbox mapped to css px
          const pos = (cs.objectPosition || '50% 50%').split(' ').map(v => v.endsWith('%') ? parseFloat(v) / 100 : 0.5);
          return { minFont, p: st.progress, f: st.frame, beat: st.beat, dec: st.decoded, card, fits, tabLeak, colors, nonwash,
                   cr: { x: cr.left, y: cr.top, w: cr.width, h: cr.height }, fit: cs.objectFit, pos, cw: cv.width, ch: cv.height,
                   dir: getComputedStyle(document.documentElement).direction, beatText: on ? on.querySelector('h3').innerText.trim() : null };
        }, { N });
        const expF = Math.round(s.p * (N - 1));
        if (Math.abs(s.f - expF) > 0) issue(`${name} @${pc}%: frame ${s.f} != expected ${expF}`);
        if (s.f < prevF) issue(`${name} @${pc}%: frame went backwards`); prevF = s.f;
        if (!s.card) issue(`${name} @${pc}%: no active card`);
        r.minFont = Math.min(r.minFont || 99, s.minFont); if (s.minFont < 11) issue(`${name} @${pc}%: text too small (${s.minFont}px)`);
        if (s.card && !s.fits) issue(`${name} @${pc}%: card clipped/overflowing ${JSON.stringify(s.card)}`);
        if (s.tabLeak) issue(`${name} @${pc}%: ${s.tabLeak} focusable link(s) inside hidden cards`);
        if (s.nonwash < 3) issue(`${name} @${pc}%: canvas looks blank`);
        // figure vs card overlap
        const bb = BB[key][s.f];
        if (bb && s.card) {
          const sc = s.fit === 'contain' ? Math.min(s.cr.w / s.cw, s.cr.h / s.ch) : Math.max(s.cr.w / s.cw, s.cr.h / s.ch);
          const dw = s.cw * sc, dh = s.ch * sc, ox = s.cr.x + (s.cr.w - dw) * s.pos[0], oy = s.cr.y + (s.cr.h - dh) * s.pos[1];
          const fb = { x0: ox + bb[0] * sc, y0: oy + bb[1] * sc, x1: ox + bb[2] * sc, y1: oy + bb[3] * sc };
          const m = 6; const c = s.card;
          const overlap = !(c.x + c.w + m < fb.x0 || c.x - m > fb.x1 || c.y + c.h + m < fb.y0 || c.y - m > fb.y1);
          s.figure = fb; s.overlap = overlap;
          if (overlap) issue(`${name} @${pc}%: card overlaps the figure (card ${JSON.stringify(s.card)}, figure ${JSON.stringify(fb)})`);
          // figure inside the viewport (not cropped away)
          const vw = ctxOpts.viewport.width, vh = ctxOpts.viewport.height;
          if (fb.x0 < -2 || fb.y0 < -2 || fb.x1 > vw + 2 || fb.y1 > vh + 2) issue(`${name} @${pc}%: figure cropped by the viewport ${JSON.stringify(fb)}`);
        }
        // contrast
        const parse = c => (c.match(/[\d.]+/g) || []).map(Number);
        for (const k of s.colors) {
          const fg = parse(k.fg), bgp = parse(k.bg); let bg = bgp.length >= 3 && (bgp[3] === undefined || bgp[3] > 0) ? bgp.slice(0, 3) : [255, 255, 255];
          if (bgp.length === 4 && bgp[3] < 1) bg = bg.map((v, i) => Math.round(v * bgp[3] + 255 * (1 - bgp[3])));
          const cr = ratio(fg.slice(0, 3), bg); if (cr < 4.5) issue(`${name} @${pc}%: low contrast ${cr.toFixed(2)} for ${k.t} (${k.fg} on ${k.bg})`);
          r.minContrast = Math.min(r.minContrast || 99, +cr.toFixed(2));
        }
        if (url.includes('lang=en') ? s.dir !== 'ltr' : s.dir !== 'rtl') issue(`${name} @${pc}%: wrong direction ${s.dir}`);
        r.steps[pc] = { p: +s.p.toFixed(4), f: s.f, beat: s.beat, dec: s.dec, card: s.card && { x: Math.round(s.card.x), y: Math.round(s.card.y), w: Math.round(s.card.w), h: Math.round(s.card.h) }, figure: s.figure && Object.fromEntries(Object.entries(s.figure).map(([a, v]) => [a, Math.round(v)])), overlap: s.overlap, title: s.beatText };
        if (shots) { const fn = `${PFX}-${name}-${String(pc).padStart(3, '0')}.png`; await page.screenshot({ path: path.join(OUT, fn) }); r.shots[pc] = fn; }
      }
      // scroll back to the top: frame 0 again; keyboard scroll works
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(500);
      r.afterTopFrame = await page.evaluate(() => window.__story.frame);
      if (r.afterTopFrame !== 0) issue(`${name}: frame ${r.afterTopFrame} after scrolling back to top`);
      await page.keyboard.press('PageDown'); await page.waitForTimeout(500);
      const ky = await page.evaluate(() => scrollY); r.keyboardPageDownScrolled = ky > 100; if (ky <= 100) issue(`${name}: PageDown did not scroll`);
      r.frameBytesFetched = await page.evaluate(() => window.__story.bytes); r.framesFetched = await page.evaluate(() => window.__story.loaded);
      r.decodedMax = Math.max(...Object.values(r.steps).map(s => s.dec));
      r.longTasks = await page.evaluate(() => window.__long);
      // tab order at the end: footer links reachable
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
      const order = []; for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); order.push(await page.evaluate(() => { const a = document.activeElement; return (a.className || a.tagName) + '|' + (a.getAttribute('href') || a.id || ''); })); }
      r.tabOrder = order;
    } else if (!/reduced|no-js/.test(name)) { issue(`${name}: expected scrub mode, got ${r.mode}`); }
  }
  if (!js || r.mode === 'static') {
    const fn = `${PFX}-${name}.png`; await page.screenshot({ path: path.join(OUT, fn), fullPage: true }); r.shots.full = fn;
    r.visibleBeats = await page.evaluate(() => [...document.querySelectorAll('.beat')].map(e => { const c = getComputedStyle(e), rc = e.getBoundingClientRect(); return { shown: c.visibility !== 'hidden' && c.opacity !== '0' && rc.height > 20, h3: e.querySelector('h3').innerText.trim() }; }));
    if (r.visibleBeats.some(v => !v.shown) || r.visibleBeats.length !== 7) issue(`${name}: not all 7 beats visible in the static fallback`);
    r.finalImgLoaded = await page.evaluate(() => { const i = document.querySelector('.final img'); return i.complete && i.naturalWidth > 0 && getComputedStyle(i).display !== 'none'; });
  }
  r.cls = await page.evaluate(() => +window.__cls.toFixed(4));
  if (r.cls > 0.05) issue(`${name}: CLS ${r.cls} > 0.05`);
  r.horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1);
  if (r.horizontalOverflow) issue(`${name}: horizontal overflow`);
  r.errors = errs; if (errs.length) issue(`${name}: console/page errors ${JSON.stringify(errs).slice(0, 200)}`);
  results.runs[name] = r;
  await b.close();
}

const D = { width: 1280, height: 720 };
const UA_AND = (m) => `Mozilla/5.0 (Linux; Android 14; ${m}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/156.0.0.0 Mobile Safari/537.36`;
const UA_IPAD = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
const dev = (w, h, dpr, ua) => ({ viewport: { width: w, height: h }, deviceScaleFactor: dpr, isMobile: true, hasTouch: true, userAgent: ua });
const PHONES = [
  ['dev-galaxy-s24-ultra-412x915', dev(412, 915, 3.5, UA_AND('SM-S928B')), { touch: true }],
  ['dev-iphone-15-393x852', dev(393, 852, 3, UA_IPHONE), { touch: true }],
  ['dev-iphone-14-pro-393x852', dev(393, 852, 3, UA_IPHONE), { touch: true, shots: false }],
  ['dev-iphone-se-375x667', dev(375, 667, 2, UA_IPHONE), { touch: true }],
  ['dev-pixel-7-412x915', dev(412, 915, 2.625, UA_AND('Pixel 7')), { touch: true }],
  ['dev-android-small-360x740', dev(360, 740, 3, UA_AND('SM-G960F')), { touch: true }],
  ['dev-ipad-820x1180', { viewport: { width: 820, height: 1180 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_IPAD }, { touch: true }],
  ['dev-iphone-15-pro-max-430x932', dev(430, 932, 3, UA_IPHONE), { touch: true, shots: false }],
  ['dev-xperia-1-411x960', dev(411, 960, 2.6, UA_AND('XQ-EC72')), { touch: true }],
  ['dev-galaxy-z-fold-cover-344x882', dev(344, 882, 3, UA_AND('SM-F946B')), { touch: true }],
];
const M = { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_IPHONE };
(async () => {
  const only = process.argv[2];
  const jobs = [
    ['desktop', { viewport: D }],
    ['mobile', M],
    ['en', { viewport: D }, { url: '?lang=en' }],
    ['mobile-en', M, { url: '?lang=en', shots: false }],
    ['jpg-fallback', { viewport: D }, { url: '?fmt=jpg', shots: false }],
    ['reduced-motion', { viewport: D, reducedMotion: 'reduce' }],
    ['reduced-motion-mobile', { ...M, reducedMotion: 'reduce' }],
    ['no-js', { viewport: D }, { js: false }],
    ['mobile-throttled', { ...M, deviceScaleFactor: 1 }, { throttle: true, shots: false }],
    ['vp-360x640', { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true }, { shots: false }],
    ['vp-320x568', { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true }, { shots: false }],
    ['vp-430x932', { viewport: { width: 430, height: 932 }, isMobile: true, hasTouch: true }, { shots: false }],
    ['vp-1440x900', { viewport: { width: 1440, height: 900 } }, { shots: false }],
    ['vp-1920x1080', { viewport: { width: 1920, height: 1080 } }, { shots: false }],
    ['vp-2560x1080', { viewport: { width: 2560, height: 1080 } }, { shots: false }],
    ['vp-1024x768', { viewport: { width: 1024, height: 768 } }, { shots: false }],
    ['vp-768x1024', { viewport: { width: 768, height: 1024 } }, { shots: false }],
  ].filter(j => !only || j[0] === only || j[0].startsWith(only));
  if (process.env.DEVICES) { jobs.length = 0; for (const j of PHONES) if (!only || j[0].startsWith(only)) jobs.push(j); }
  for (const [n, c, o] of jobs) { console.log('run', n); await run(n, c, o || {}); }
  fs.writeFileSync(path.join(OUT, only ? `results-${only}.json` : `results-${PFX}.json`), JSON.stringify(results, null, 2));
  console.log('ISSUES', results.issues.length);
})();

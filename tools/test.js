// Headless scroll + Caliber v2.1 E2E suite. Fail-closed (exit 1 on any issue).
// Usage: BASE=http://127.0.0.1:8765/ [OUT_DIR=/tmp/shots] node tools/test.js [filter]
const { chromium } = require('playwright-core');
const fs = require('fs'), path = require('path');
const PFX = process.env.PFX || 'v3';
const BASE = process.env.BASE || 'http://127.0.0.1:8765/';
const OUT = process.env.OUT_DIR || path.join(__dirname, '..', 'screenshots');
fs.mkdirSync(OUT, { recursive: true });
const ROOT = path.join(__dirname, '..');
const BB = JSON.parse(fs.readFileSync(path.join(ROOT, 'frames', 'figure-bbox.json')));
const MAN = JSON.parse(fs.readFileSync(path.join(ROOT, 'frames', 'manifest.json')));
const PCTS = [0, 7, 15, 22, 30, 37, 45, 52, 60, 67, 75, 82, 90, 97, 100];
const results = { issues: [], runs: {} };
const issue = (m) => { results.issues.push(m); console.log('ISSUE', m); };
const UA_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1';

// Caliber v2.1 forbidden legacy hexes + Automatest forbidden hexes (#526378, #474747)
const BANNED_HEXES = [
  '#06080D', '#10141C', '#161C28', '#F2F7FF', '#FF3B4D', '#2F7DFF', '#61D4FF', '#1B5FD6',
  '#0A6FBF', '#0060A8', '#006EC0', '#0162AB', '#00E5FF', '#474747', '#484848', '#083344',
  '#06B6D4', '#0B1220', '#07111F', '#102A31', '#00263F', '#AF0505', '#FFB547', '#FFC46B',
  '#7FD8C4', '#4CC2FF', '#8CC8FF', '#7CC4FA', '#F5FDFF', '#DFF5F4', '#0EA5E9', '#14B8A6',
  '#E11D48', '#526378'
];

function launchOpts() {
  const opts = { args: ['--no-sandbox'] };
  if (process.env.CHROME_PATH) opts.executablePath = process.env.CHROME_PATH;
  else if (process.env.USE_PLAYWRIGHT_CHROMIUM === '1') return opts;
  else if (fs.existsSync('/usr/bin/google-chrome')) opts.executablePath = '/usr/bin/google-chrome';
  else if (fs.existsSync('/usr/bin/chromium-browser')) opts.executablePath = '/usr/bin/chromium-browser';
  else if (fs.existsSync('/usr/bin/chromium')) opts.executablePath = '/usr/bin/chromium';
  return opts;
}

function auditBannedHexes() {
  for (const rel of ['story.css', 'index.html', 'story.js']) {
    const txt = fs.readFileSync(path.join(ROOT, rel), 'utf8').toUpperCase();
    for (const hex of BANNED_HEXES) {
      if (txt.includes(hex)) issue(`caliber-v2.1: banned hex ${hex} found in ${rel}`);
    }
  }
}

function auditResponsiveCss() {
  const css = fs.readFileSync(path.join(ROOT, 'story.css'), 'utf8');
  const requiredTokens = [
    'env(safe-area-inset-bottom',
    'inset-inline',
    'inset-block-end',
    'padding-inline',
    'margin-inline',
    'text-align: start',
  ];
  for (const tok of requiredTokens) {
    if (!css.includes(tok)) issue(`caliber-v2.1 [R01..R05]: missing ${tok} in story.css`);
  }
}

function lum(c) { const f = v => { v /= 255; return v <= .03928 ? v / 12.92 : Math.pow((v + .055) / 1.055, 2.4); }; return .2126 * f(c[0]) + .7152 * f(c[1]) + .0722 * f(c[2]); }
const ratio = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05); };
const parseRgb = c => (c.match(/[\d.]+/g) || []).map(Number);

function composite(over, under) {
  const a = over.length === 4 ? over[3] : 1;
  return [
    Math.round(over[0] * a + under[0] * (1 - a)),
    Math.round(over[1] * a + under[1] * (1 - a)),
    Math.round(over[2] * a + under[2] * (1 - a)),
  ];
}

function checkContrastItems(name, label, items, r) {
  for (const k of items) {
    const fg = parseRgb(k.fg);
    const base = parseRgb(k.baseBg).slice(0, 3);
    const parent = parseRgb(k.parentBg);
    const effParent = parent.length >= 3 && (parent[3] === undefined || parent[3] > 0) ? composite(parent, base) : base;
    const own = parseRgb(k.bg);
    const bg = own.length >= 3 && (own[3] === undefined || own[3] > 0) ? composite(own, effParent) : effParent;
    const cr = ratio(fg.slice(0, 3), bg);
    if (cr < 4.5) issue(`${name} ${label}: low contrast ${cr.toFixed(2)} for ${k.t} (${k.fg} on rgb(${bg.join(',')}))`);
    r.minContrast = Math.min(r.minContrast || 99, +cr.toFixed(2));
  }
}

async function touchTo(page, vp, y) {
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

async function run(browser, name, ctxOpts, o = {}) {
  const { js = true, url = '', shots = false, throttle = false, touch = false, expectStatic = false, checkFocus = false } = o;
  const ctx = await browser.newContext({ javaScriptEnabled: js, ...ctxOpts });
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
  const r = { viewport: ctxOpts.viewport, colorScheme: ctxOpts.colorScheme || 'light', mode: null, steps: {}, shots: {} };
  r.initialTransferBytes = respBytes; r.initialRequests = nresp;
  r.lcpMs = await page.evaluate(() => Math.round(window.__lcp));

  // Verify dark-mode Stealth Obsidian canvas (#0F172A) and #64748B interactive borders when colorScheme === 'dark'
  if (ctxOpts.colorScheme === 'dark') {
    const darkCheck = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      const langBorder = getComputedStyle(document.getElementById('lang-toggle')).borderTopColor;
      return { bodyBg, langBorder };
    });
    r.darkTokens = darkCheck;
    if (darkCheck.bodyBg !== 'rgb(15, 23, 42)') issue(`${name}: dark canvas expected rgb(15, 23, 42), got ${darkCheck.bodyBg}`);
    if (darkCheck.langBorder !== 'rgb(100, 116, 139)') issue(`${name}: dark interactive border expected rgb(100, 116, 139), got ${darkCheck.langBorder}`);
  }

  // Header Automatest wordmark + language toggle ergonomics & touch targets ([R01]..[R05])
  const chromeGeo = await page.evaluate(() => {
    const overlap = (a, b) => !(a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5);
    const logo = document.querySelector('.top .logo');
    const lang = document.getElementById('lang-toggle');
    const h1 = document.querySelector('.intro h1');
    const lr = logo.getBoundingClientRect();
    const br = lang.getBoundingClientRect();
    const hr = h1.getBoundingClientRect();
    const gap = Math.max(br.left - lr.right, lr.left - br.right);
    const afterBtns = [...document.querySelectorAll('.after .btn')].map(e => {
      const r = e.getBoundingClientRect();
      return { w: Math.round(r.width), h: Math.round(r.height) };
    });
    return {
      dir: getComputedStyle(document.documentElement).direction,
      gap: Math.round(gap),
      logo: { l: Math.round(lr.left), r: Math.round(lr.right), w: Math.round(lr.width), h: Math.round(lr.height), b: Math.round(lr.bottom) },
      lang: { l: Math.round(br.left), r: Math.round(br.right), w: Math.round(br.width), h: Math.round(br.height), b: Math.round(br.bottom) },
      logoOverlapLang: overlap(lr, br),
      logoOverlapH1: overlap(lr, hr),
      langOverlapH1: overlap(br, hr),
      afterBtns,
    };
  });
  r.chromeGeo = chromeGeo;
  if (chromeGeo.logoOverlapLang || chromeGeo.gap < 8) {
    issue(`${name}: header wordmark/lang-toggle collision or crowding (gap=${chromeGeo.gap}px)`);
  }
  if (chromeGeo.logoOverlapH1 || chromeGeo.langOverlapH1) {
    issue(`${name}: header collides with .intro h1 (${JSON.stringify(chromeGeo)})`);
  }
  if (chromeGeo.lang.w < 44 || chromeGeo.lang.h < 44) {
    issue(`${name}: #lang-toggle touch target < 44px (${chromeGeo.lang.w}x${chromeGeo.lang.h})`);
  }
  if (chromeGeo.lang.h > 54) {
    issue(`${name}: #lang-toggle wrapped onto multiple lines (h=${chromeGeo.lang.h}px)`);
  }
  for (const b of chromeGeo.afterBtns) {
    if (b.w < 44 || b.h < 44) issue(`${name}: .after .btn touch target < 44px (${b.w}x${b.h})`);
  }

  // Page chrome & intro/after contrast audit across ALL modes (scrub, static, reduced-motion, no-js, Light & Dark)
  const pageColors = await page.evaluate(() => {
    const bodyBg = getComputedStyle(document.body).backgroundColor;
    const sels = ['.skip', '.lang', '.intro h1', '.intro p', '.after h2', '.after p', '.after .btn', '.after .btn.alt', '.fine'];
    return sels.flatMap(sel => [...document.querySelectorAll(sel)].map(e => {
      const c = getComputedStyle(e);
      const pBg = e.closest('.beat') ? getComputedStyle(e.closest('.beat')).backgroundColor : bodyBg;
      return { fg: c.color, bg: c.backgroundColor, parentBg: pBg, baseBg: bodyBg, t: sel };
    }));
  });
  checkContrastItems(name, 'chrome', pageColors, r);

  // Keyboard :focus-visible outline check (.skip, #lang-toggle, and CTA .btn)
  if (checkFocus) {
    await page.evaluate(() => window.scrollTo(0, 0));
    const focusChecks = [];
    for (let i = 0; i < 4; i++) {
      await page.keyboard.press('Tab');
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        const cs = getComputedStyle(el);
        return { tag: el.tagName, cls: el.className, outlineStyle: cs.outlineStyle, outlineWidth: parseFloat(cs.outlineWidth), focusVisible: el.matches(':focus-visible') };
      });
      focusChecks.push(info);
      if (!info.focusVisible || info.outlineStyle === 'none' || info.outlineWidth < 2) {
        issue(`${name}: missing :focus-visible outline on ${info.tag}.${info.cls} (${JSON.stringify(info)})`);
      }
    }
    r.focusChecks = focusChecks;
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
  }

  // Reduced-motion 0ms check
  if (ctxOpts.reducedMotion === 'reduce') {
    const td = await page.evaluate(() => getComputedStyle(document.querySelector('.beat')).transitionDuration);
    r.reducedMotionTransition = td;
    if (td !== '0s') issue(`${name}: expected prefers-reduced-motion transitionDuration 0s, got ${td}`);
  }

  if (js) {
    r.mode = await page.evaluate(() => window.__story && window.__story.mode);
    r.set = await page.evaluate(() => window.__story && window.__story.set);
    r.ext = await page.evaluate(() => window.__story && window.__story.ext);
    r.firstFrameMs = await page.evaluate(() => window.__story && window.__story.firstFrameMs);
    r.firstFrameSource = await page.evaluate(() => window.__story && window.__story.firstFrameSource);
    r.initialFrameBytes = await page.evaluate(() => window.__story && window.__story.bytes);
    const geo = await page.evaluate(() => { const s = document.getElementById('story'); return { H: s.offsetHeight, top: s.offsetTop, vh: innerHeight }; });
    r.storyHeightVh = +(geo.H / geo.vh).toFixed(2);
    if (r.mode === 'scrub') {
      if (!throttle && (r.firstFrameMs === null || r.firstFrameMs > 400)) {
        issue(`${name}: cold-start firstFrameMs ${r.firstFrameMs}ms violates <= 400ms budget`);
      }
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
          let card = null, fits = true, tabLeak = 0, wordmarkCollision = false, smallBtns = [];
          const overlaps = (a, b) => !(a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5);
          if (on) {
            const rc = on.getBoundingClientRect(); card = { x: rc.left, y: rc.top, w: rc.width, h: rc.height };
            fits = rc.top >= 0 && rc.bottom <= innerHeight && rc.left >= 0 && rc.right <= innerWidth + 0.5
              && on.scrollHeight <= on.clientHeight + 1 && on.scrollWidth <= on.clientWidth + 1;
            const topLogo = document.querySelector('.top .logo');
            if (topLogo) {
              const tlr = topLogo.getBoundingClientRect();
              if (tlr.bottom > 0 && tlr.top < innerHeight && overlaps(rc, tlr)) wordmarkCollision = true;
            }
            const beatLogo = on.querySelector('.beat-logo');
            if (beatLogo && getComputedStyle(beatLogo).display !== 'none') {
              const blr = beatLogo.getBoundingClientRect();
              if (blr.left < rc.left - 0.5 || blr.right > rc.right + 0.5 || blr.top < rc.top - 0.5 || blr.bottom > rc.bottom + 0.5) wordmarkCollision = true;
              on.querySelectorAll('h3, p, .beat-cta').forEach(el => {
                if (overlaps(blr, el.getBoundingClientRect())) wordmarkCollision = true;
              });
            }
            on.querySelectorAll('.beat-cta .btn').forEach(btn => {
              const br = btn.getBoundingClientRect();
              if (br.width < 44 || br.height < 44) smallBtns.push({ w: Math.round(br.width), h: Math.round(br.height) });
            });
          }
          let minFont = 99; if (on) on.querySelectorAll('h3, p, .legend li, .btn, span').forEach(e => { if (e.offsetParent !== null && e.innerText && e.innerText.trim()) minFont = Math.min(minFont, parseFloat(getComputedStyle(e).fontSize)); });
          document.querySelectorAll('.beat:not(.on) a').forEach(a => { if (a.tabIndex >= 0) tabLeak++; });
          const bodyBg = getComputedStyle(document.body).backgroundColor;
          const cardBg = on ? getComputedStyle(on).backgroundColor : bodyBg;
          const colors = on ? [...on.querySelectorAll('h3, p, .legend li, .btn')].map(e => {
            const c = getComputedStyle(e);
            return { fg: c.color, bg: c.backgroundColor, parentBg: cardBg, baseBg: bodyBg, t: e.className || e.tagName };
          }) : [];
          const ctx2 = cv.getContext('2d'); const d = ctx2.getImageData(0, 0, cv.width, cv.height).data; let nonwash = 0;
          for (let i = 0; i < d.length; i += 4 * 37) if (Math.abs(d[i] - 242) + Math.abs(d[i + 1] - 247) + Math.abs(d[i + 2] - 252) > 45) nonwash++;
          const pos = (cs.objectPosition || '50% 50%').split(' ').map(v => v.endsWith('%') ? parseFloat(v) / 100 : 0.5);
          return { minFont, p: st.progress, f: st.frame, beat: st.beat, dec: st.decoded, card, fits, tabLeak, wordmarkCollision, smallBtns, colors, nonwash,
                   cr: { x: cr.left, y: cr.top, w: cr.width, h: cr.height }, fit: cs.objectFit, pos, cw: cv.width, ch: cv.height,
                   dir: getComputedStyle(document.documentElement).direction, beatText: on ? on.querySelector('h3').innerText.trim() : null };
        }, { N });
        const expF = Math.round(s.p * (N - 1));
        if (Math.abs(s.f - expF) > 0) issue(`${name} @${pc}%: frame ${s.f} != expected ${expF}`);
        if (s.f < prevF) issue(`${name} @${pc}%: frame went backwards`); prevF = s.f;
        if (!s.card) issue(`${name} @${pc}%: no active card`);
        r.minFont = Math.min(r.minFont || 99, s.minFont); if (s.minFont < 11) issue(`${name} @${pc}%: text too small (${s.minFont}px)`);
        if (s.card && !s.fits) issue(`${name} @${pc}%: card clipped/overflowing ${JSON.stringify(s.card)}`);
        if (s.wordmarkCollision) issue(`${name} @${pc}%: beat caption collides with Automatest wordmark`);
        if (s.smallBtns.length) issue(`${name} @${pc}%: beat CTA touch target < 44px ${JSON.stringify(s.smallBtns)}`);
        if (s.tabLeak) issue(`${name} @${pc}%: ${s.tabLeak} focusable link(s) inside hidden cards`);
        if (s.nonwash < 3) issue(`${name} @${pc}%: canvas looks blank`);
        const bb = BB[key][s.f];
        if (bb && s.card) {
          const sc = s.fit === 'contain' ? Math.min(s.cr.w / s.cw, s.cr.h / s.ch) : Math.max(s.cr.w / s.cw, s.cr.h / s.ch);
          const dw = s.cw * sc, dh = s.ch * sc, ox = s.cr.x + (s.cr.w - dw) * s.pos[0], oy = s.cr.y + (s.cr.h - dh) * s.pos[1];
          const fb = { x0: ox + bb[0] * sc, y0: oy + bb[1] * sc, x1: ox + bb[2] * sc, y1: oy + bb[3] * sc };
          const m = 6; const c = s.card;
          const overlap = !(c.x + c.w + m < fb.x0 || c.x - m > fb.x1 || c.y + c.h + m < fb.y0 || c.y - m > fb.y1);
          s.figure = fb; s.overlap = overlap;
          if (overlap) issue(`${name} @${pc}%: card overlaps the figure (card ${JSON.stringify(s.card)}, figure ${JSON.stringify(fb)})`);
          const vw = ctxOpts.viewport.width, vh = ctxOpts.viewport.height;
          if (fb.x0 < -2 || fb.y0 < -2 || fb.x1 > vw + 2 || fb.y1 > vh + 2) issue(`${name} @${pc}%: figure cropped by the viewport ${JSON.stringify(fb)}`);
        }
        checkContrastItems(name, `@${pc}%`, s.colors, r);
        if (url.includes('lang=en') ? s.dir !== 'ltr' : s.dir !== 'rtl') issue(`${name} @${pc}%: wrong direction ${s.dir}`);
        r.steps[pc] = { p: +s.p.toFixed(4), f: s.f, beat: s.beat, dec: s.dec, card: s.card && { x: Math.round(s.card.x), y: Math.round(s.card.y), w: Math.round(s.card.w), h: Math.round(s.card.h) }, figure: s.figure && Object.fromEntries(Object.entries(s.figure).map(([a, v]) => [a, Math.round(v)])), overlap: s.overlap, title: s.beatText };
        if (shots) { const fn = `${PFX}-${name}-${String(pc).padStart(3, '0')}.png`; await page.screenshot({ path: path.join(OUT, fn) }); r.shots[pc] = fn; }
      }
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(500);
      r.afterTopFrame = await page.evaluate(() => window.__story.frame);
      if (r.afterTopFrame !== 0) issue(`${name}: frame ${r.afterTopFrame} after scrolling back to top`);
      await page.keyboard.press('PageDown'); await page.waitForTimeout(500);
      const ky = await page.evaluate(() => scrollY); r.keyboardPageDownScrolled = ky > 100; if (ky <= 100) issue(`${name}: PageDown did not scroll`);
      r.frameBytesFetched = await page.evaluate(() => window.__story.bytes); r.framesFetched = await page.evaluate(() => window.__story.loaded);
      r.decodedMax = Math.max(...Object.values(r.steps).map(s => s.dec));
      r.longTasks = await page.evaluate(() => window.__long);
      await page.evaluate(() => window.scrollTo(0, 0)); await page.waitForTimeout(300);
      const order = []; for (let i = 0; i < 4; i++) { await page.keyboard.press('Tab'); order.push(await page.evaluate(() => { const a = document.activeElement; return (a.className || a.tagName) + '|' + (a.getAttribute('href') || a.id || ''); })); }
      r.tabOrder = order;
    } else if (!expectStatic && !/reduced|no-js|static/.test(name)) { issue(`${name}: expected scrub mode, got ${r.mode}`); }
  }
  if (!js || r.mode === 'static') {
    if (shots) { const fn = `${PFX}-${name}.png`; await page.screenshot({ path: path.join(OUT, fn), fullPage: true }); r.shots.full = fn; }
    r.visibleBeats = await page.evaluate(() => [...document.querySelectorAll('.beat')].map(e => { const c = getComputedStyle(e), rc = e.getBoundingClientRect(); return { shown: c.visibility !== 'hidden' && c.opacity !== '0' && rc.height > 20, h3: e.querySelector('h3').innerText.trim() }; }));
    if (r.visibleBeats.some(v => !v.shown) || r.visibleBeats.length !== 7) issue(`${name}: not all 7 beats visible in the static fallback`);
    r.finalImgLoaded = await page.evaluate(() => { const i = document.querySelector('.final img'); return i.complete && i.naturalWidth > 0 && getComputedStyle(i).display !== 'none'; });
    if (!r.finalImgLoaded) issue(`${name}: static fallback final image not loaded/visible`);
    // Contrast audit on all visible static beat cards
    const staticColors = await page.evaluate(() => {
      const bodyBg = getComputedStyle(document.body).backgroundColor;
      return [...document.querySelectorAll('.beat')].flatMap(b => {
        const cardBg = getComputedStyle(b).backgroundColor;
        return [...b.querySelectorAll('h3, p, .legend li')].map(e => {
          const c = getComputedStyle(e);
          return { fg: c.color, bg: c.backgroundColor, parentBg: cardBg, baseBg: bodyBg, t: 'static.' + (e.className || e.tagName) };
        });
      });
    });
    checkContrastItems(name, 'static-beats', staticColors, r);
  }
  r.cls = await page.evaluate(() => +window.__cls.toFixed(4));
  if (r.cls > 0.05) issue(`${name}: CLS ${r.cls} > 0.05`);
  r.horizontalOverflow = await page.evaluate(() => document.documentElement.scrollWidth > document.documentElement.clientWidth);
  if (r.horizontalOverflow) issue(`${name}: horizontal overflow`);
  r.errors = errs; if (errs.length) issue(`${name}: console/page errors ${JSON.stringify(errs).slice(0, 200)}`);
  results.runs[name] = r;
  await ctx.close();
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
const M375 = { viewport: { width: 375, height: 667 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_IPHONE };
const M320 = { viewport: { width: 320, height: 568 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: UA_IPHONE };
const BILINGUAL_PCTS = [0, 15, 30, 45, 60, 75, 97, 100];

async function runBilingualToggleJourney(browser, name, ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errs = [];
  page.on('pageerror', e => errs.push(String(e)));
  page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
  await page.addInitScript(() => {
    window.__cls = 0;
    try { new PerformanceObserver(l => { for (const e of l.getEntries()) if (!e.hadRecentInput) window.__cls += e.value; }).observe({ type: 'layout-shift', buffered: true }); } catch (e) {}
  });
  await page.goto(BASE, { waitUntil: 'load' });
  await page.waitForFunction(() => window.__story && window.__story.ready && window.__story.draws >= 1, null, { timeout: 6000 });

  const r = { viewport: ctxOpts.viewport, colorScheme: ctxOpts.colorScheme || 'light', headerToggle: {}, beats: {} };
  const checkHeader = async (expectedLang) => {
    const h = await page.evaluate(() => {
      const overlap = (a, b) => !(a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5);
      const html = document.documentElement;
      const logo = document.querySelector('.top .logo').getBoundingClientRect();
      const lang = document.getElementById('lang-toggle');
      const br = lang.getBoundingClientRect();
      const h1 = document.querySelector('.intro h1').getBoundingClientRect();
      const sw = html.scrollWidth, cw = html.clientWidth;
      return {
        ui: html.getAttribute('data-ui'), langAttr: html.getAttribute('lang'), dir: html.getAttribute('dir'),
        computedDir: getComputedStyle(html).direction,
        hasPressed: lang.hasAttribute('aria-pressed'), ariaLabel: lang.getAttribute('aria-label') || '',
        sw, cw, gap: Math.round(Math.max(br.left - logo.right, logo.left - br.right)),
        logoLeft: Math.round(logo.left), langLeft: Math.round(br.left),
        langW: Math.round(br.width), langH: Math.round(br.height),
        logoOverlapLang: overlap(logo, br), logoOverlapH1: overlap(logo, h1), langOverlapH1: overlap(br, h1),
      };
    });
    const expDir = expectedLang === 'ar' ? 'rtl' : 'ltr';
    if (h.ui !== expectedLang || h.langAttr !== expectedLang || h.dir !== expDir || h.computedDir !== expDir) {
      issue(`${name} header(${expectedLang}): direction/lang mismatch ${JSON.stringify(h)}`);
    }
    if (h.hasPressed) {
      issue(`${name} header(${expectedLang}): #lang-toggle should not combine aria-pressed with dynamic action aria-label`);
    }
    if (!h.ariaLabel.includes('EN / عربي')) {
      issue(`${name} header(${expectedLang}): aria-label missing WCAG 2.5.3 visible label "EN / عربي"`);
    }
    const expTargetLang = expectedLang === 'ar' ? 'English' : 'Arabic';
    if (!h.ariaLabel.includes(expTargetLang)) {
      issue(`${name} header(${expectedLang}): aria-label "${h.ariaLabel}" should describe switching to ${expTargetLang}`);
    }
    if (h.sw > h.cw) issue(`${name} header(${expectedLang}): horizontal overflow scrollWidth=${h.sw} > clientWidth=${h.cw}`);
    if (h.logoOverlapLang || h.gap < 8) issue(`${name} header(${expectedLang}): wordmark/toggle crowding gap=${h.gap}px`);
    if (h.logoOverlapH1 || h.langOverlapH1) issue(`${name} header(${expectedLang}): header collides with intro heading`);
    if (h.langW < 44 || h.langH < 44) issue(`${name} header(${expectedLang}): #lang-toggle < 44px (${h.langW}x${h.langH})`);
    if (h.langH > 54) issue(`${name} header(${expectedLang}): #lang-toggle wrapped to multiple lines (h=${h.langH}px)`);
    // Verify RTL/LTR logical flex reversal of header logo vs toggle
    if (expectedLang === 'ar' && h.logoLeft <= h.langLeft) issue(`${name} header(ar): expected RTL logo right of toggle`);
    if (expectedLang === 'en' && h.logoLeft >= h.langLeft) issue(`${name} header(en): expected LTR logo left of toggle`);
    return h;
  };

  // Real user pointer clicks at top of page: AR -> EN -> AR
  r.headerToggle.arInitial = await checkHeader('ar');
  await page.click('#lang-toggle');
  await page.waitForTimeout(100);
  r.headerToggle.enAfterClick = await checkHeader('en');
  await page.click('#lang-toggle');
  await page.waitForTimeout(100);
  r.headerToggle.arAfterBackClick = await checkHeader('ar');

  const key = await page.evaluate(() => window.__story.set.includes('mobile') ? 'mobile' : 'desktop');
  const seenBeats = new Set();

  for (const pc of BILINGUAL_PCTS) {
    const geo = await page.evaluate(() => { const s = document.getElementById('story'); return { H: s.offsetHeight, top: s.offsetTop, vh: innerHeight }; });
    await page.evaluate(y => window.scrollTo(0, y), geo.top + (pc / 100) * (geo.H - geo.vh));
    await page.waitForTimeout(550);

    const inspectBeat = async (expectedLang) => {
      const s = await page.evaluate((expLang) => {
        const overlaps = (a, b) => !(a.right <= b.left + 0.5 || a.left >= b.right - 0.5 || a.bottom <= b.top + 0.5 || a.top >= b.bottom - 0.5);
        const html = document.documentElement;
        const st = window.__story;
        const cv = document.getElementById('canvas');
        const cr = cv.getBoundingClientRect();
        const cs = getComputedStyle(cv);
        const on = document.querySelector('.beat.on');
        const otherLang = expLang === 'ar' ? 'en' : 'ar';
        let card = null, fits = false, wordmarkCollision = false, smallBtns = [], hiddenLeak = 0, minFont = 99, textAlign = null, renderedAlignOk = false, h3Text = '', pText = '';
        if (on) {
          const rc = on.getBoundingClientRect();
          card = { x: rc.left, y: rc.top, w: rc.width, h: rc.height };
          fits = rc.top >= 0 && rc.bottom <= innerHeight + 0.5 && rc.left >= 0 && rc.right <= innerWidth + 0.5
            && on.scrollHeight <= on.clientHeight + 1 && on.scrollWidth <= on.clientWidth + 1;
          textAlign = getComputedStyle(on).textAlign;
          const h3 = on.querySelector('h3'), p = on.querySelector('p');
          h3Text = h3 ? h3.innerText.trim() : '';
          pText = p ? p.innerText.trim() : '';
          // Verify actual rendered text alignment by grouping Range client rects into true visual lines (handles <bdi> inline runs)
          const activeH3Span = h3 && h3.querySelector(`span[lang="${expLang}"]`);
          if (activeH3Span) {
            const h3Rect = h3.getBoundingClientRect();
            const rng = document.createRange();
            rng.selectNodeContents(activeH3Span);
            const rects = [...rng.getClientRects()].filter(rr => rr.width > 1 && rr.height > 1);
            if (rects.length) {
              const lines = [];
              for (const rr of rects) {
                const ln = lines.find(l => Math.abs(l.top - rr.top) < 6);
                if (ln) { ln.left = Math.min(ln.left, rr.left); ln.right = Math.max(ln.right, rr.right); }
                else lines.push({ top: rr.top, left: rr.left, right: rr.right });
              }
              lines.sort((a, b) => a.top - b.top);
              const lastLine = lines[lines.length - 1];
              const distL = Math.abs(lastLine.left - h3Rect.left);
              const distR = Math.abs(h3Rect.right - lastLine.right);
              if (on.classList.contains('beat-final')) {
                renderedAlignOk = textAlign === 'center' && Math.abs(distL - distR) <= 4;
              } else if (expLang === 'ar') {
                renderedAlignOk = textAlign === 'start' && distR <= 3 && distR <= distL + 2;
              } else {
                renderedAlignOk = textAlign === 'start' && distL <= 3 && distL <= distR + 2;
              }
            }
          }
          on.querySelectorAll(`span[lang="${otherLang}"]`).forEach(sp => {
            if (getComputedStyle(sp).display !== 'none') hiddenLeak++;
          });
          on.querySelectorAll('h3, p, .legend li, .btn, span').forEach(el => {
            if (el.offsetParent !== null && el.innerText && el.innerText.trim()) {
              minFont = Math.min(minFont, parseFloat(getComputedStyle(el).fontSize));
            }
          });
          const topLogo = document.querySelector('.top .logo');
          if (topLogo) {
            const tlr = topLogo.getBoundingClientRect();
            if (tlr.bottom > 0 && tlr.top < innerHeight && overlaps(rc, tlr)) wordmarkCollision = true;
          }
          const beatLogo = on.querySelector('.beat-logo');
          if (beatLogo && getComputedStyle(beatLogo).display !== 'none') {
            const blr = beatLogo.getBoundingClientRect();
            if (blr.left < rc.left - 0.5 || blr.right > rc.right + 0.5 || blr.top < rc.top - 0.5 || blr.bottom > rc.bottom + 0.5) wordmarkCollision = true;
            on.querySelectorAll('h3, p, .beat-cta').forEach(el => {
              if (overlaps(blr, el.getBoundingClientRect())) wordmarkCollision = true;
            });
          }
          on.querySelectorAll('.beat-cta .btn').forEach(btn => {
            const br = btn.getBoundingClientRect();
            if (br.width < 44 || br.height < 44) smallBtns.push({ w: Math.round(br.width), h: Math.round(br.height) });
          });
        }
        const bodyBg = getComputedStyle(document.body).backgroundColor;
        const cardBg = on ? getComputedStyle(on).backgroundColor : bodyBg;
        const colors = on ? [...on.querySelectorAll('h3, p, .legend li, .btn')].map(el => {
          const c = getComputedStyle(el);
          return { fg: c.color, bg: c.backgroundColor, parentBg: cardBg, baseBg: bodyBg, t: el.className || el.tagName };
        }) : [];
        const pos = (cs.objectPosition || '50% 50%').split(' ').map(v => v.endsWith('%') ? parseFloat(v) / 100 : 0.5);
        return {
          sw: html.scrollWidth, cw: html.clientWidth,
          ui: html.getAttribute('data-ui'), dir: getComputedStyle(html).direction,
          beat: st.beat, frame: st.frame, isFinal: !!(on && on.classList.contains('beat-final')),
          card, fits, wordmarkCollision, smallBtns, hiddenLeak, minFont, textAlign, renderedAlignOk, h3Text, pText, colors,
          cr: { x: cr.left, y: cr.top, w: cr.width, h: cr.height }, fit: cs.objectFit, pos, cwCv: cv.width, chCv: cv.height,
        };
      }, expectedLang);

      const expDir = expectedLang === 'ar' ? 'rtl' : 'ltr';
      if (s.sw > s.cw) issue(`${name} @${pc}% (${expectedLang}): horizontal overflow scrollWidth=${s.sw} > clientWidth=${s.cw}`);
      if (s.ui !== expectedLang || s.dir !== expDir) issue(`${name} @${pc}% (${expectedLang}): wrong ui/dir (${s.ui}/${s.dir})`);
      if (!s.card || !s.fits) issue(`${name} @${pc}% (${expectedLang}): beat card missing or clipped ${JSON.stringify(s.card)}`);
      if (!s.h3Text || !s.pText) issue(`${name} @${pc}% (${expectedLang}): empty beat caption`);
      if (s.hiddenLeak > 0) issue(`${name} @${pc}% (${expectedLang}): ${s.hiddenLeak} inactive-language spans still visible`);
      if (s.minFont < 12) issue(`${name} @${pc}% (${expectedLang}): caption font too small (${s.minFont}px < 12px)`);
      if (s.wordmarkCollision) issue(`${name} @${pc}% (${expectedLang}): caption collides with Automatest wordmark`);
      if (s.smallBtns.length) issue(`${name} @${pc}% (${expectedLang}): CTA touch target < 44px ${JSON.stringify(s.smallBtns)}`);
      if (s.isFinal && s.textAlign !== 'center') {
        issue(`${name} @${pc}% (${expectedLang}): final beat expected textAlign center, got ${s.textAlign}`);
      }
      if (!s.renderedAlignOk) {
        issue(`${name} @${pc}% (${expectedLang}): rendered text alignment mismatch (isFinal=${s.isFinal}, textAlign=${s.textAlign}, dir=${s.dir})`);
      }
      const bb = BB[key][s.frame];
      if (bb && s.card) {
        const sc = s.fit === 'contain' ? Math.min(s.cr.w / s.cwCv, s.cr.h / s.chCv) : Math.max(s.cr.w / s.cwCv, s.cr.h / s.chCv);
        const dw = s.cwCv * sc, dh = s.chCv * sc, ox = s.cr.x + (s.cr.w - dw) * s.pos[0], oy = s.cr.y + (s.cr.h - dh) * s.pos[1];
        const fb = { x0: ox + bb[0] * sc, y0: oy + bb[1] * sc, x1: ox + bb[2] * sc, y1: oy + bb[3] * sc };
        const m = 6, c = s.card;
        if (!(c.x + c.w + m < fb.x0 || c.x - m > fb.x1 || c.y + c.h + m < fb.y0 || c.y - m > fb.y1)) {
          issue(`${name} @${pc}% (${expectedLang}): beat card overlaps figure (card ${JSON.stringify(c)}, fig ${JSON.stringify(fb)})`);
        }
      }
      checkContrastItems(name, `@${pc}%-${expectedLang}`, s.colors, r);
      seenBeats.add(s.beat);
      return { beat: s.beat, frame: s.frame, sw: s.sw, cw: s.cw, minFont: s.minFont, textAlign: s.textAlign, h3: s.h3Text };
    };

    const arInfo = await inspectBeat('ar');
    // Toggle live AR -> EN mid-story via trusted keyboard activation without losing active beat or clipping
    await page.evaluate(() => document.getElementById('lang-toggle').focus({ preventScroll: true }));
    await page.keyboard.press('Enter');
    await page.waitForTimeout(120);
    const enInfo = await inspectBeat('en');
    if (arInfo.beat !== enInfo.beat) {
      issue(`${name} @${pc}%: beat jumped on AR->EN toggle (${arInfo.beat} -> ${enInfo.beat})`);
    }
    // Toggle live EN -> AR back via trusted keyboard activation
    await page.keyboard.press('Enter');
    await page.evaluate(() => document.activeElement && document.activeElement.blur());
    await page.waitForTimeout(120);
    const arBack = await inspectBeat('ar');
    if (arBack.beat !== arInfo.beat) {
      issue(`${name} @${pc}%: beat jumped on EN->AR toggle (${enInfo.beat} -> ${arBack.beat})`);
    }
    r.beats[pc] = { ar: arInfo, en: enInfo };
  }

  if (seenBeats.size !== 7) issue(`${name}: expected all 7 beats covered, saw ${seenBeats.size} (${[...seenBeats].join(',')})`);
  r.cls = await page.evaluate(() => +window.__cls.toFixed(4));
  if (r.cls > 0.05) issue(`${name}: CLS ${r.cls} > 0.05`);

  // Verify asymmetric physical safe-area insets (both left-heavy and right-heavy) protect sticky bottom controls and stay physically pinned in BOTH RTL and LTR
  if (ctxOpts.viewport.width <= 430) {
    const safeCheck = await page.evaluate(() => {
      const html = document.documentElement;
      const measure = () => {
        const mr = document.querySelector('.meter').getBoundingClientRect();
        const cr = document.querySelector('.beat.on').getBoundingClientRect();
        return {
          dir: html.getAttribute('dir'),
          meterBottomGap: Math.round(innerHeight - mr.bottom),
          cardBottomGap: Math.round(innerHeight - cr.bottom),
          cardLeft: Math.round(cr.left),
          cardRightGap: Math.round(innerWidth - cr.right),
        };
      };
      html.style.setProperty('--safe-bottom', '34px');
      html.style.setProperty('--safe-left', '44px');
      html.style.setProperty('--safe-right', '0px');
      const leftHeavyRtl = measure();
      document.getElementById('lang-toggle').click();
      const leftHeavyLtr = measure();
      html.style.setProperty('--safe-left', '0px');
      html.style.setProperty('--safe-right', '44px');
      const rightHeavyLtr = measure();
      document.getElementById('lang-toggle').click();
      const rightHeavyRtl = measure();
      html.style.removeProperty('--safe-bottom');
      html.style.removeProperty('--safe-left');
      html.style.removeProperty('--safe-right');
      return { leftHeavyRtl, leftHeavyLtr, rightHeavyLtr, rightHeavyRtl };
    });
    r.safeAreaCheck = safeCheck;
    for (const [mode, m] of Object.entries(safeCheck)) {
      if (m.meterBottomGap < 33 || m.meterBottomGap > 36) issue(`${name} safe-area(${mode}): .meter bottom gap expected ~34px, got ${m.meterBottomGap}px`);
      if (m.cardBottomGap < 47 || m.cardBottomGap > 50) issue(`${name} safe-area(${mode}): .beat.on bottom gap expected ~48px, got ${m.cardBottomGap}px`);
      if (mode.startsWith('leftHeavy')) {
        if (m.cardLeft < 43) issue(`${name} safe-area(${mode}): physical left inset not honored (${m.cardLeft}px < 44px)`);
        if (m.cardRightGap > 20) issue(`${name} safe-area(${mode}): physical left inset leaked onto right edge (${m.cardRightGap}px)`);
      } else {
        if (m.cardRightGap < 43) issue(`${name} safe-area(${mode}): physical right inset not honored (${m.cardRightGap}px < 44px)`);
        if (m.cardLeft > 20) issue(`${name} safe-area(${mode}): physical right inset leaked onto left edge (${m.cardLeft}px)`);
      }
    }
  }

  r.errors = errs;
  if (errs.length) issue(`${name}: console/page errors ${JSON.stringify(errs).slice(0, 200)}`);
  results.runs[name] = r;
  await ctx.close();
}

(async () => {
  auditBannedHexes();
  auditResponsiveCss();
  const only = process.argv[2];
  const takeShots = process.env.SHOTS === '1';
  const jobs = [
    ['desktop', { viewport: D }, { shots: takeShots, checkFocus: true }],
    ['mobile', M, { shots: takeShots }],
    ['en', { viewport: D }, { url: '?lang=en', shots: takeShots }],
    ['mobile-en', M, { url: '?lang=en' }],
    ['jpg-fallback', { viewport: D }, { url: '?fmt=jpg' }],
    ['static-param', { viewport: { width: 1440, height: 900 } }, { url: '?static=1', expectStatic: true, checkFocus: true }],
    ['static-param-dark', { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' }, { url: '?static=1', expectStatic: true, checkFocus: true }],
    ['reduced-motion', { viewport: D, reducedMotion: 'reduce' }, { expectStatic: true, checkFocus: true }],
    ['reduced-motion-mobile', { ...M, reducedMotion: 'reduce' }, { expectStatic: true }],
    ['no-js', { viewport: D }, { js: false, expectStatic: true }],
    ['mobile-throttled', { ...M, deviceScaleFactor: 1 }, { throttle: true }],
    ['vp-360x640', { viewport: { width: 360, height: 640 }, isMobile: true, hasTouch: true }],
    ['vp-320x568', { viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true }],
    ['vp-375x667-light', M375, { checkFocus: true }],
    ['vp-375x667-dark', { ...M375, colorScheme: 'dark' }, { checkFocus: true }],
    ['vp-430x932', { viewport: { width: 430, height: 932 }, isMobile: true, hasTouch: true }],
    ['vp-1440x900-light', { viewport: { width: 1440, height: 900 } }, { checkFocus: true }],
    ['vp-1440x900-dark', { viewport: { width: 1440, height: 900 }, colorScheme: 'dark' }, { checkFocus: true }],
    ['vp-1920x1080', { viewport: { width: 1920, height: 1080 } }],
    ['vp-2560x1080', { viewport: { width: 2560, height: 1080 } }],
    ['vp-1024x768', { viewport: { width: 1024, height: 768 } }],
    ['vp-768x1024', { viewport: { width: 768, height: 1024 } }],
  ].filter(j => !only || j[0] === only || j[0].startsWith(only));
  const bilingualJobs = [
    ['bilingual-1440x900', { viewport: { width: 1440, height: 900 } }],
    ['bilingual-800x1000', { viewport: { width: 800, height: 1000 } }],
    ['bilingual-390x844', M],
    ['bilingual-375x667-light', M375],
    ['bilingual-375x667-dark', { ...M375, colorScheme: 'dark' }],
    ['bilingual-320x568', M320],
  ].filter(j => !only || j[0] === only || j[0].startsWith(only));
  if (process.env.DEVICES) {
    jobs.length = 0;
    bilingualJobs.length = 0;
    for (const j of PHONES) if (!only || j[0].startsWith(only)) jobs.push(j);
  }

  const browser = await chromium.launch(launchOpts());
  try {
    for (const [n, c, o] of jobs) { console.log('run', n); await run(browser, n, c, o || {}); }
    for (const [n, c] of bilingualJobs) { console.log('run', n); await runBilingualToggleJourney(browser, n, c); }
  } finally {
    await browser.close();
  }
  fs.writeFileSync(path.join(OUT, only ? `results-${only}.json` : `results-${PFX}.json`), JSON.stringify(results, null, 2));
  console.log('ISSUES', results.issues.length);
  process.exit(results.issues.length ? 1 : 0);
})();

/* Automatest scroll-story (Caliber v2.1): canvas image sequence driven by scroll.
 * Vanilla JS, no dependencies, no CDN. Progressive enhancement:
 *   - no JS, prefers-reduced-motion, ?static=1: static end-state figure + all text (CSS only)
 *   - otherwise: sticky 100svh stage, immediate poster paint -> canvas frame = round(progress * (N-1)),
 *     prioritized sliding-window WebP preload with per-frame JPEG fallback & bounded exponential-backoff retry telemetry.
 */
(function () {
  'use strict';
  var root = document.documentElement;
  var qs = new URLSearchParams(location.search);
  var state = {
    mode: 'static', progress: 0, frame: 0, loaded: 0, bytes: 0, decoded: 0,
    set: null, ext: null, draws: 0, ready: false, beat: -1,
    failed: 0, retries: 0, recovered: 0, fallbacks: 0,
    firstFrameMs: null, firstFrameSource: null, maxBackoffMs: 0, retryLog: []
  };
  window.__story = state;

  var tg = document.getElementById('lang-toggle');
  var storyEl = document.getElementById('story');
  var onScrollHook = null;

  function setUi(ui, preserveScroll) {
    var prevTop = (preserveScroll && storyEl) ? storyEl.offsetTop : null;
    var prevY = preserveScroll ? window.scrollY : 0;
    root.setAttribute('data-ui', ui);
    root.setAttribute('lang', ui);
    root.setAttribute('dir', ui === 'ar' ? 'rtl' : 'ltr');
    document.title = ui === 'en'
      ? 'Automatest | Automation, AI and CI/CD in one loop'
      : 'Automatest | الـ automation والـ AI والـ CI/CD في لوب واحد';
    if (tg) {
      tg.setAttribute('aria-label', ui === 'en'
        ? 'EN / عربي: Switch language to Arabic / التبديل إلى العربية'
        : 'EN / عربي: Switch language to English / التبديل إلى الإنجليزية');
    }
    if (preserveScroll) {
      try { localStorage.setItem('as-ui', ui); } catch (e) {}
    }
    if (prevTop !== null && storyEl) {
      var delta = storyEl.offsetTop - prevTop;
      if (delta !== 0 && prevY >= prevTop - 1) {
        var targetY = Math.max(0, prevY + delta);
        if (Math.abs(window.scrollY - targetY) > 1) {
          window.scrollTo(0, targetY);
        }
      }
      if (onScrollHook) onScrollHook();
    }
  }
  var saved = qs.get('lang');
  try { saved = saved || localStorage.getItem('as-ui'); } catch (e) {}
  setUi(saved === 'en' ? 'en' : 'ar', false);
  if (tg) tg.addEventListener('click', function () { setUi(root.getAttribute('data-ui') === 'ar' ? 'en' : 'ar', true); });

  var rmQuery = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)');
  if ((rmQuery && rmQuery.matches) || qs.get('static') === '1') {
    root.classList.remove('scrub');
    return;
  }

  var story = document.getElementById('story');
  var canvas = document.getElementById('canvas');
  var posterImg = document.getElementById('poster');
  var ctx = canvas && canvas.getContext('2d', { alpha: false });
  var meter = document.getElementById('meter');
  var beats = [].slice.call(document.querySelectorAll('.beat'));
  if (!story || !ctx || !meter) { root.classList.remove('scrub'); return; }

  var WINDOW = 12, CONCURRENCY = 6, MAX_RETRIES = 4, BASE_BACKOFF_MS = 120, MAX_BACKOFF_MS = 2000, MAX_LOG = 32;
  var MAX_EXHAUST_RESETS = 1;
  var set, N, ext, fallbackExt;
  var cache = new Map(), inflight = new Map(), controllers = new Map(), retryTimers = new Map();
  var webpFailed = new Set(), fails = {}, exhaustedAt = {}, exhaustResets = {};
  var want = 0, prevWant = 0, dir = 1, lastDrawn = -1, raf = 0, stopped = false;

  function pad(n, p) { n = String(n); while (n.length < p) n = '0' + n; return n; }
  function urlFor(i, useExt) { return set.path + pad(i, set.pad) + '.' + (useExt || ext); }
  function pickSet(m) { return m.sets[window.matchMedia('(max-aspect-ratio: 4/5)').matches ? 'mobile' : 'desktop']; }
  function webpOk() {
    return new Promise(function (res) {
      if (qs.get('fmt') === 'jpg') { res(false); return; }
      var im = new Image();
      im.onload = function () { res(im.width === 1); };
      im.onerror = function () { res(false); };
      im.src = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
    });
  }

  function recordRetry(entry) {
    if (state.retryLog.length >= MAX_LOG) state.retryLog.shift();
    state.retryLog.push(entry);
  }

  function markFirstFrame(src) {
    if (state.firstFrameMs === null) {
      state.firstFrameMs = Math.round(performance.now());
      state.firstFrameSource = src;
    }
    if (!canvas.classList.contains('ready')) canvas.classList.add('ready');
  }

  function decodeBlob(blob) {
    if (window.createImageBitmap) return createImageBitmap(blob);
    return new Promise(function (res, rej) {
      var im = new Image();
      var objUrl = URL.createObjectURL(blob);
      im.onload = function () { URL.revokeObjectURL(objUrl); res(im); };
      im.onerror = function (err) { URL.revokeObjectURL(objUrl); rej(err); };
      im.src = objUrl;
    });
  }

  function isCurrent(i, ctrl, p) {
    if (ctrl) return controllers.get(i) === ctrl;
    return inflight.get(i) === p;
  }

  function clearInflight(i, ctrl, p) {
    if (isCurrent(i, ctrl, p)) {
      inflight.delete(i);
      if (ctrl) controllers.delete(i);
    }
  }

  function abortStale() {
    controllers.forEach(function (ctrl, i) {
      if (i !== want && i !== 0 && i !== N - 1 && Math.abs(i - want) > WINDOW) {
        ctrl.abort();
        controllers.delete(i);
        inflight.delete(i);
      }
    });
  }

  function fetchFrame(i, forceExt) {
    if (stopped) return Promise.resolve(null);
    if (cache.has(i)) return Promise.resolve(cache.get(i));
    if (inflight.has(i)) return inflight.get(i);
    if (retryTimers.has(i)) { clearTimeout(retryTimers.get(i)); retryTimers.delete(i); }

    var activeExt = forceExt || (webpFailed.has(i) ? fallbackExt : ext);
    var ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    if (ctrl) controllers.set(i, ctrl);

    var reqOpts = ctrl ? { signal: ctrl.signal } : undefined;
    var p;
    p = fetch(urlFor(i, activeExt), reqOpts)
      .then(function (r) {
        if (!r.ok) {
          var err = new Error('HTTP ' + r.status);
          err.status = r.status;
          throw err;
        }
        return r.blob();
      })
      .then(function (b) {
        if (stopped || (ctrl && ctrl.signal && ctrl.signal.aborted)) return null;
        state.bytes += b.size;
        state.loaded++;
        return decodeBlob(b);
      })
      .then(function (bmp) {
        clearInflight(i, ctrl, p);
        if (!bmp || stopped || (ctrl && ctrl.signal && ctrl.signal.aborted)) {
          if (bmp && bmp.close) bmp.close();
          return null;
        }
        if (fails[i]) {
          state.recovered++;
          recordRetry({ frame: i, attempt: fails[i], ext: activeExt, recovered: true });
          delete fails[i];
          delete exhaustedAt[i];
        }
        cache.set(i, bmp);
        evict();
        schedule();
        return bmp;
      })
      .catch(function (err) {
        clearInflight(i, ctrl, p);
        if (stopped || (ctrl && ctrl.signal && ctrl.signal.aborted)) return null;

        fails[i] = (fails[i] || 0) + 1;
        state.failed++;
        var attempt = fails[i];
        var is404 = err && err.status === 404;

        if (attempt <= MAX_RETRIES) {
          // Switch to JPEG fallback immediately on WebP 404 or on the final retry attempt
          var switchToJpg = activeExt !== fallbackExt && (is404 || attempt === MAX_RETRIES);
          var nextExt = switchToJpg ? fallbackExt : activeExt;
          if (switchToJpg) {
            webpFailed.add(i);
            state.fallbacks++;
          }
          var delayMs = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, attempt - 1));
          if (delayMs > state.maxBackoffMs) state.maxBackoffMs = delayMs;
          recordRetry({ frame: i, attempt: attempt, delayMs: delayMs, ext: nextExt, recovered: false });
          var tid = setTimeout(function () {
            retryTimers.delete(i);
            if (stopped) return;
            if (i === want || i === 0 || i === N - 1 || Math.abs(i - want) <= WINDOW) {
              state.retries++;
              fetchFrame(i, nextExt);
            }
          }, delayMs);
          retryTimers.set(i, tid);
        } else if (activeExt !== fallbackExt) {
          webpFailed.add(i);
          state.fallbacks++;
          state.retries++;
          recordRetry({ frame: i, attempt: attempt, delayMs: 0, ext: fallbackExt, recovered: false });
          return fetchFrame(i, fallbackExt);
        } else {
          exhaustedAt[i] = Date.now();
        }
        return null;
      });
    inflight.set(i, p);
    return p;
  }

  function evict() {
    cache.forEach(function (bmp, i) {
      if (Math.abs(i - want) > WINDOW && i !== 0 && i !== N - 1) {
        if (bmp && bmp.close) bmp.close();
        cache.delete(i);
      }
    });
    state.decoded = cache.size;
  }

  function pump(scrolled) {
    if (stopped) return;
    abortStale();
    // Always prioritize the exact target frame even if prefetch slots are busy
    if (want >= 0 && want < N && !cache.has(want) && !inflight.has(want) && !retryTimers.has(want)) {
      if (scrolled && exhaustedAt[want] && (exhaustResets[want] || 0) < MAX_EXHAUST_RESETS && Date.now() - exhaustedAt[want] > 2000) {
        exhaustResets[want] = (exhaustResets[want] || 0) + 1;
        delete fails[want];
        delete exhaustedAt[want];
      }
      if (!exhaustedAt[want]) fetchFrame(want);
    }
    // Direction-biased sliding window prefetch
    for (var d = 1; d <= WINDOW && inflight.size < CONCURRENCY; d++) {
      var ahead = want + d * dir;
      var behind = want - d * dir;
      if (ahead >= 0 && ahead < N && !cache.has(ahead) && !inflight.has(ahead) && !retryTimers.has(ahead) && !exhaustedAt[ahead]) {
        fetchFrame(ahead);
      }
      if (inflight.size < CONCURRENCY && behind >= 0 && behind < N && !cache.has(behind) && !inflight.has(behind) && !retryTimers.has(behind) && !exhaustedAt[behind]) {
        fetchFrame(behind);
      }
    }
  }

  function nearest(i) {
    if (cache.has(i)) return i;
    for (var d = 1; d < N; d++) {
      if (cache.has(i - d)) return i - d;
      if (cache.has(i + d)) return i + d;
    }
    return -1;
  }

  function draw() {
    raf = 0;
    if (stopped) return;
    var use = nearest(want);
    if (use < 0 || use === lastDrawn) return;
    ctx.drawImage(cache.get(use), 0, 0, canvas.width, canvas.height);
    lastDrawn = use;
    state.frame = use;
    state.draws++;
    markFirstFrame('fetch');
  }

  function schedule() { if (!raf && !stopped) raf = requestAnimationFrame(draw); }

  function progress() {
    var r = story.getBoundingClientRect();
    var span = story.offsetHeight - window.innerHeight;
    return Math.max(0, Math.min(1, span > 0 ? (-r.top) / span : 0));
  }

  function onScroll() {
    if (stopped) return;
    var p = progress();
    state.progress = p;
    prevWant = want;
    want = Math.round(p * (N - 1));
    var scrolled = want !== prevWant;
    if (scrolled) dir = want > prevWant ? 1 : -1;
    meter.style.transform = 'scaleX(' + p.toFixed(4) + ')';
    for (var b = 0; b < beats.length; b++) {
      var on = p >= parseFloat(beats[b].dataset.from) && p < parseFloat(beats[b].dataset.to);
      beats[b].classList.toggle('on', on);
      if (on) state.beat = b;
      [].forEach.call(beats[b].querySelectorAll('a'), function (a) { a.tabIndex = on ? 0 : -1; });
    }
    pump(scrolled);
    evict();
    schedule();
  }

  function tryPaintPoster() {
    if (stopped || lastDrawn >= 0 || qs.get('fmt') === 'jpg') return false;
    if (posterImg && posterImg.complete && posterImg.naturalWidth === set.w && posterImg.naturalHeight === set.h) {
      ctx.drawImage(posterImg, 0, 0, canvas.width, canvas.height);
      lastDrawn = 0;
      state.frame = 0;
      state.draws++;
      markFirstFrame('poster');
      return true;
    }
    return false;
  }

  function teardownToStatic() {
    stopped = true;
    onScrollHook = null;
    if (raf) { cancelAnimationFrame(raf); raf = 0; }
    root.classList.remove('scrub');
    state.mode = 'static';
    window.removeEventListener('scroll', onScroll);
    window.removeEventListener('resize', onScroll);
    retryTimers.forEach(function (t) { clearTimeout(t); });
    retryTimers.clear();
    controllers.forEach(function (c) { c.abort(); });
    controllers.clear();
    inflight.clear();
    cache.forEach(function (bmp) { if (bmp && bmp.close) bmp.close(); });
    cache.clear();
    state.decoded = 0;
  }

  if (rmQuery && rmQuery.addEventListener) {
    rmQuery.addEventListener('change', function (ev) { if (ev.matches) teardownToStatic(); });
  }

  Promise.all([fetch('frames/manifest.json').then(function (r) { if (!r.ok) throw new Error(r.status); return r.json(); }), webpOk()])
    .then(function (v) {
      if (stopped) return;
      set = pickSet(v[0]);
      ext = v[1] ? set.ext : set.fallbackExt;
      fallbackExt = set.fallbackExt;
      N = set.count;
      state.set = set.path;
      state.ext = ext;
      canvas.width = set.w;
      canvas.height = set.h;
      root.classList.add('scrub');
      state.mode = 'scrub';

      // Cold-start [P01]: paint frame 0 immediately from preloaded poster (skip if ?fmt=jpg test hook)
      if (!tryPaintPoster() && posterImg && qs.get('fmt') !== 'jpg') {
        posterImg.addEventListener('load', tryPaintPoster, { once: true });
      }

      onScrollHook = onScroll;
      window.addEventListener('scroll', onScroll, { passive: true });
      window.addEventListener('resize', onScroll, { passive: true });
      fetchFrame(0).then(function (bmp) { if (!stopped && bmp && inflight.size < CONCURRENCY) fetchFrame(N - 1); });
      onScroll();
      state.ready = true;
    })
    .catch(function () { root.classList.remove('scrub'); });
})();

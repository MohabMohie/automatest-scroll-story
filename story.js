/* Automatest scroll-story prototype (slice 2): canvas image sequence driven by scroll.
 * Vanilla JS, no dependencies, no CDN. Progressive enhancement:
 *   - no JS, prefers-reduced-motion, ?static=1: static end-state figure + all text (CSS only)
 *   - otherwise: sticky stage, canvas draws frame = round(progress * (N-1)), WebP (JPG fallback)
 * Memory: only a sliding window of decoded frames is kept (WINDOW each side).
 */
(function () {
  'use strict';
  var root = document.documentElement;
  var qs = new URLSearchParams(location.search);
  var state = { mode: 'static', progress: 0, frame: 0, loaded: 0, bytes: 0, decoded: 0, set: null, ext: null, draws: 0, ready: false, beat: -1, failed: 0, retries: 0 };
  window.__story = state;

  function setUi(ui) {
    root.setAttribute('data-ui', ui); root.setAttribute('lang', ui); root.setAttribute('dir', ui === 'ar' ? 'rtl' : 'ltr');
    try { localStorage.setItem('as-ui', ui); } catch (e) {}
  }
  var saved = qs.get('lang'); try { saved = saved || localStorage.getItem('as-ui'); } catch (e) {}
  if (saved === 'en' || saved === 'ar') setUi(saved);
  var tg = document.getElementById('lang-toggle');
  if (tg) tg.addEventListener('click', function () { setUi(root.getAttribute('data-ui') === 'ar' ? 'en' : 'ar'); });

  var reduce = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  if (reduce || qs.get('static') === '1') { return; }

  var story = document.getElementById('story');
  var canvas = document.getElementById('canvas');
  var ctx = canvas.getContext('2d', { alpha: false });
  var meter = document.getElementById('meter');
  var beats = [].slice.call(document.querySelectorAll('.beat'));
  if (!ctx) { root.classList.remove('scrub'); return; }

  var WINDOW = 12, CONCURRENCY = 6;
  var set, N, ext, cache = new Map(), inflight = new Map(), fails = {}, want = 0, lastDrawn = -1, raf = 0;

  function pad(n, p) { n = String(n); while (n.length < p) n = '0' + n; return n; }
  function url(i) { return set.path + pad(i, set.pad) + '.' + ext; }
  // phones / tall windows use the portrait set, everything else the 16:9 set
  function pickSet(m) { return m.sets[window.matchMedia('(max-aspect-ratio: 4/5)').matches ? 'mobile' : 'desktop']; }
  function webpOk() {
    return new Promise(function (res) {
      var im = new Image();
      if (qs.get('fmt') === 'jpg') { res(false); return; }   // test hook: force the JPG fallback
      im.onload = function () { res(im.width === 1); }; im.onerror = function () { res(false); };
      im.src = 'data:image/webp;base64,UklGRhoAAABXRUJQVlA4TA0AAAAvAAAAEAcQERGIiP4HAA==';
    });
  }

  function fetchFrame(i) {
    if (cache.has(i)) return Promise.resolve(cache.get(i));
    if (inflight.has(i)) return inflight.get(i);
    var p = fetch(url(i)).then(function (r) { if (!r.ok) throw new Error(r.status); return r.blob(); })
      .then(function (b) {
        state.bytes += b.size; state.loaded++;
        if (window.createImageBitmap) return createImageBitmap(b);
        return new Promise(function (res, rej) { var im = new Image(); im.onload = function () { res(im); }; im.onerror = rej; im.src = URL.createObjectURL(b); });
      })
      .then(function (bmp) { cache.set(i, bmp); inflight.delete(i); evict(); schedule(); return bmp; })
      .catch(function () {
        // a transient network error must not leave the wrong frame on screen: retry up to 3 times with a growing delay
        inflight.delete(i); fails[i] = (fails[i] || 0) + 1; state.failed++;
        if (fails[i] <= 3) setTimeout(function () { if (Math.abs(i - want) <= WINDOW) { state.retries++; pump(); } }, 300 * fails[i]);
      });
    inflight.set(i, p);
    return p;
  }
  function evict() {
    cache.forEach(function (bmp, i) {
      if (Math.abs(i - want) > WINDOW && i !== 0 && i !== N - 1) { if (bmp.close) bmp.close(); cache.delete(i); }
    });
    state.decoded = cache.size;
  }
  function pump() {
    for (var d = 0; d <= WINDOW && inflight.size < CONCURRENCY; d++) {
      var a = want + d, b = want - d;
      if (a < N && !cache.has(a) && !inflight.has(a)) fetchFrame(a);
      if (d && b >= 0 && inflight.size < CONCURRENCY && !cache.has(b) && !inflight.has(b)) fetchFrame(b);
    }
  }
  function nearest(i) {
    if (cache.has(i)) return i;
    for (var d = 1; d < N; d++) { if (cache.has(i - d)) return i - d; if (cache.has(i + d)) return i + d; }
    return -1;
  }
  function draw() {
    raf = 0;
    var use = nearest(want);
    if (use < 0 || use === lastDrawn) return;
    ctx.drawImage(cache.get(use), 0, 0, canvas.width, canvas.height);
    lastDrawn = use; state.frame = use; state.draws++;
  }
  function schedule() { if (!raf) raf = requestAnimationFrame(draw); }

  function progress() {
    var r = story.getBoundingClientRect();
    var span = story.offsetHeight - window.innerHeight;
    return Math.max(0, Math.min(1, span > 0 ? (-r.top) / span : 0));
  }
  function onScroll() {
    var p = progress(); state.progress = p;
    want = Math.round(p * (N - 1));
    meter.style.transform = 'scaleX(' + p.toFixed(4) + ')';
    for (var b = 0; b < beats.length; b++) {
      var on = p >= parseFloat(beats[b].dataset.from) && p < parseFloat(beats[b].dataset.to);
      beats[b].classList.toggle('on', on);
      if (on) state.beat = b;
      // keep invisible links out of the tab order (their text stays in the DOM for screen readers)
      [].forEach.call(beats[b].querySelectorAll('a'), function (a) { a.tabIndex = on ? 0 : -1; });
    }
    pump(); evict(); schedule();
  }

  Promise.all([fetch('frames/manifest.json').then(function (r) { return r.json(); }), webpOk()]).then(function (v) {
    set = pickSet(v[0]); ext = v[1] ? set.ext : set.fallbackExt; N = set.count; state.set = set.path; state.ext = ext;
    canvas.width = set.w; canvas.height = set.h;
    root.classList.add('scrub'); state.mode = 'scrub';
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onScroll, { passive: true });
    fetchFrame(0).then(function () { fetchFrame(N - 1); });
    onScroll(); state.ready = true;
  }).catch(function () { root.classList.remove('scrub'); });
})();

/* PulseSync addon "Избранное": star button that adds/removes the current track in the user's playlist. */
var PLAYLIST_UUID = '84e5c834-ff22-d020-a657-5aaf1ce5a44e';
var PLAYLIST_TITLE = 'Избранное';
var STAR_D = 'M12 2.3l3.05 6.19 6.83 1-4.94 4.82 1.17 6.8L12 17.9l-6.11 3.21 1.17-6.8-4.94-4.82 6.83-1z';
var SVG_NS = 'http://www.w3.org/2000/svg';
var API = 'https://api.music.yandex.net';
var STAR_COLOR = '#ffcc00';
var api = null;
var active = false;
var observer = null;
var scanTimer = null;
var lastScanAt = 0;
var sizeGen = 0;
var warnCount = 0;
var state = {
  uid: null, token: null, kind: null, revision: 0, ids: {}, order: [], truncated: false, trackCount: 0, cover: null, meta: {}, favBlockBusy: false, title: PLAYLIST_TITLE,
  currentId: null, lockId: null, lockValue: false, busy: {}, lastReload: 0, lastProbe: 0, rowStarRight: null, rowStarSize: null, lastBlockTry: 0, blockRetry: 0, blockRetryTimer: null, warmed: []
};

/* ---------------- helpers ---------------- */
function warn(where, err) {
  if (warnCount > 20) return;
  warnCount++;
  try { if (api && api.logger && api.logger.warn) api.logger.warn('[psstar] ' + where, err); } catch (e) {}
}
function notifyError() {
  try { if (api && api.notifications && api.notifications.error) api.notifications.error('Не удалось обновить «Избранное»'); } catch (e) {}
}

/* ---------------- playlist api ---------------- */
function readCreds() {
  try {
    var o = JSON.parse(window.localStorage.getItem('oauth') || 'null');
    var u = JSON.parse(window.localStorage.getItem('ymUid') || 'null');
    state.token = o && o.value ? String(o.value) : state.token;
    state.uid = u && u.value ? String(u.value) : state.uid;
  } catch (e) {}
  return !!(state.token && state.uid);
}
function apiFetch(path, opts, isRetry) {
  readCreds();
  var init = opts || {};
  var headers = { Authorization: 'OAuth ' + state.token };
  if (init.headers) Object.keys(init.headers).forEach(function (k) { headers[k] = init.headers[k]; });
  init.credentials = 'include';
  init.headers = headers;
  return window.fetch(API + path, init).then(function (res) {
    if (res.status !== 401 || isRetry) return res;
    readCreds();
    var retryInit = {};
    Object.keys(init).forEach(function (k) { retryInit[k] = init[k]; });
    retryInit.headers = { Authorization: 'OAuth ' + state.token };
    return window.fetch(API + path, retryInit);
  });
}
async function resolveKind(force) {
  if (state.kind && !force) return state.kind;
  if (force) state.kind = null;
  if (!readCreds()) return null;
  try {
    var res = await apiFetch('/users/' + state.uid + '/playlists/list');
    var json = await res.json();
    var list = (json && json.result) || [];
    for (var i = 0; i < list.length; i++) {
      if (list[i] && list[i].playlistUuid === PLAYLIST_UUID) { state.kind = String(list[i].kind); return state.kind; }
    }
    for (var j = 0; j < list.length; j++) {
      var p = list[j];
      if (!p || !p.title) continue;
      if (String(p.title).trim() !== PLAYLIST_TITLE) continue;
      if (p.owner && p.owner.uid && String(p.owner.uid) !== String(state.uid)) continue;
      state.kind = String(p.kind);
      warn('playlist resolved by title', p.kind);
      return state.kind;
    }
  } catch (e) { warn('resolveKind', e); }
  return null;
}
async function reloadPlaylist(silent) {
  try {
    var kind = await resolveKind();
    if (!kind) { if (!silent) paintAll(); return false; }
    var res = await apiFetch('/users/' + state.uid + '/playlists/' + kind);
    if (res.status === 404) {
      kind = await resolveKind(true);
      if (!kind) { state.ids = {}; state.order = []; state.revision = 0; if (!silent) paintAll(); return false; }
      res = await apiFetch('/users/' + state.uid + '/playlists/' + kind);
    }
    if (!res.ok) { warn('reloadPlaylist status', res.status); return false; }
    var json = null;
    try { json = await res.json(); } catch (e) { return false; }
    var r = json && json.result;
    if (!r) return false;
    state.revision = r.revision || 0;
    var order = [];
    var ids = {};
    (r.tracks || []).forEach(function (t) {
      var id = String(t && typeof t === 'object' ? (t.id || '') : t);
      if (!id) return;
      order.push(id);
      ids[id] = true;
    });
    state.truncated = typeof r.trackCount === 'number' && r.trackCount > order.length;
    state.order = order;
    state.ids = ids;
    state.lastReload = Date.now();
    state.trackCount = typeof r.trackCount === 'number' ? r.trackCount : order.length;
    state.cover = (r.cover && r.cover.uri) ? String(r.cover.uri) : (r.ogImage ? String(r.ogImage) : state.cover);
    if (r.title) state.title = String(r.title);
    if (!silent) paintAll();
    prefetchBlockMeta();
    return true;
  } catch (e) { warn('reloadPlaylist', e); return false; }
}
async function postDiff(diff, revision) {
  var kind = await resolveKind();
  if (!kind) return null;
  return apiFetch('/users/' + state.uid + '/playlists/' + kind + '/change-relative', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ diff: JSON.stringify(diff), revision: String(revision) })
  });
}
async function applyDiff(buildDiff) {
  for (var attempt = 0; attempt < 3; attempt++) {
    var diff = buildDiff();
    if (!diff) return true;
    var res = null;
    try { res = await postDiff(diff, state.revision); } catch (e) { warn('postDiff', e); return false; }
    if (!res) return false;
    if (res.status === 412) { await reloadPlaylist(true); continue; }
    if (!res.ok) { warn('change status', res.status); return false; }
    return true;
  }
  return false;
}
function addTrack(id) {
  return applyDiff(function () {
    if (state.ids[id]) return null;
    return [{ op: 'insert', at: state.order.length, tracks: [{ id: id }] }];
  });
}
function removeTrack(id) {
  return applyDiff(function () {
    var idx = state.order.indexOf(id);
    if (idx < 0) return null;
    return [{ op: 'delete', from: idx, to: idx + 1 }];
  });
}
async function removeDuplicates(id) {
  for (var guard = 0; guard < 5; guard++) {
    await reloadPlaylist(true);
    var indexes = [];
    for (var i = 0; i < state.order.length; i++) if (state.order[i] === id) indexes.push(i);
    if (indexes.length <= 1) return true;
    var last = indexes[indexes.length - 1];
    var ok = await applyDiff(function () { return [{ op: 'delete', from: last, to: last + 1 }]; });
    if (!ok) return false;
  }
  return false;
}
async function toggle(trackId) {
  if (!trackId) return;
  var id = String(trackId);
  if (!/^\d+$/.test(id)) return;
  if (state.busy[id]) return;
  state.busy[id] = true;
  state.lockId = id;
  try {
    await reloadPlaylist(true);
    var wasIn = !!state.ids[id];
    var want = !wasIn;
    state.lockValue = want;
    if (wasIn) delete state.ids[id]; else state.ids[id] = true;
    paintAll();
    var retried = false;
    await (wasIn ? removeTrack(id) : addTrack(id));
    await reloadPlaylist(true);
    if (!!state.ids[id] !== want) {
      retried = true;
      await (wasIn ? removeTrack(id) : addTrack(id));
      await reloadPlaylist(true);
    }
    if (!!state.ids[id] !== want) {
      notifyError();
    } else if (want && (retried || state.truncated)) {
      await removeDuplicates(id);
      await reloadPlaylist(true);
    }
  } catch (e) {
    warn('toggle', e);
    notifyError();
  } finally {
    state.lockId = null;
    delete state.busy[id];
    paintAll();
    ensureCollectionBlock();
  }
}
function isSaved(trackId) {
  var id = String(trackId);
  if (state.lockId && state.lockId === id) return state.lockValue;
  return !!state.ids[id];
}

/* ---------------- dom ---------------- */
function starSvg() {
  var svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('width', '100%');
  svg.setAttribute('height', '100%');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  svg.style.transform = 'scale(1.08)';
  svg.style.transformOrigin = 'center';
  var outline = document.createElementNS(SVG_NS, 'path');
  outline.setAttribute('class', 'psstar-outline');
  outline.setAttribute('d', STAR_D);
  outline.setAttribute('stroke-linejoin', 'round');
  outline.setAttribute('stroke-linecap', 'round');
  outline.setAttribute('stroke-width', '1.8');
  outline.setAttribute('fill', 'none');
  outline.setAttribute('stroke', 'currentColor');
  svg.appendChild(outline);
  var filled = document.createElementNS(SVG_NS, 'path');
  filled.setAttribute('class', 'psstar-fill');
  filled.setAttribute('d', STAR_D);
  filled.setAttribute('stroke-linejoin', 'round');
  filled.setAttribute('stroke-width', '1.8');
  filled.setAttribute('fill', 'currentColor');
  filled.setAttribute('stroke', 'currentColor');
  filled.style.opacity = '0';
  svg.appendChild(filled);
  return svg;
}
function paintSvg(btn, on) {
  if (!btn) return;
  var want = !!on;
  if (btn.__psstarOn === want) return;
  btn.__psstarOn = want;
  var fillPath = btn.querySelector('.psstar-fill');
  var outlinePath = btn.querySelector('.psstar-outline');
  if (fillPath) fillPath.style.opacity = want ? '1' : '0';
  if (outlinePath) outlinePath.style.opacity = want ? '0' : '1';
  var label = want ? 'Убрать из избранного' : 'В избранное';
  btn.setAttribute('data-psstar-active', want ? '1' : '0');
  btn.setAttribute('aria-pressed', want ? 'true' : 'false');
  btn.setAttribute('aria-label', label);
  btn.setAttribute('title', label);
}
function applySpanSize(span, w, h) {
  if (!span || !w || !h) return;
  if (span.__psstarW === w && span.__psstarH === h) return;
  span.__psstarW = w;
  span.__psstarH = h;
  span.style.width = w + 'px';
  span.style.height = h + 'px';
}
/* Размер нативной кнопки меряем один раз на раскладку и переиспользуем:
   в обычном скане чтений геометрии нет. */
function templateSpanSize(templateSpan) {
  if (!templateSpan) return null;
  var cached = templateSpan.__psstarMeasure;
  if (cached && cached.gen === sizeGen) return cached;
  var r = templateSpan.getBoundingClientRect();
  if (!r.width || !r.height) return null;
  var rec = { gen: sizeGen, w: Math.round(r.width), h: Math.round(r.height) };
  templateSpan.__psstarMeasure = rec;
  return rec;
}
function syncSpanSize(btn, template) {
  if (!btn || !template) return;
  var span = btn.querySelector('span');
  if (!span) return;
  var size = templateSpanSize(template.querySelector('span'));
  if (size) applySpanSize(span, size.w, size.h);
}
function cleanRowTemplate(row) {
  if (!row) return row;
  Array.prototype.forEach.call(row.querySelectorAll('[data-psstar="1"]'), function (s) {
    try { s.remove(); } catch (e) {}
  });
  try { delete row.__psstarStar; } catch (e) { row.__psstarStar = null; }
  return row;
}
function reorderStar(rec) {
  var star = rec.star, anchor = rec.anchor;
  if (!star || !anchor || !anchor.parentNode) return;
  if (star.nextSibling !== anchor) anchor.parentNode.insertBefore(star, anchor.nextSibling);
}
/* Положение «слева от сердца» определяем один раз за сессию по первой
   измеримой паре: дальше порядок задаётся без чтения геометрии. */
function fixStarOrder(list) {
  if (state.rowStarRight === false) return;
  if (state.rowStarRight === true) {
    for (var k = 0; k < list.length; k++) reorderStar(list[k]);
    return;
  }
  for (var i = 0; i < list.length; i++) {
    var rec = list[i];
    if (!rec.star.isConnected || !rec.anchor || !rec.anchor.isConnected) continue;
    var s = rec.star.getBoundingClientRect();
    var a = rec.anchor.getBoundingClientRect();
    if (!s.width || !a.width) continue;
    state.rowStarRight = s.left >= a.left;
    if (state.rowStarRight) {
      for (var j = 0; j < list.length; j++) reorderStar(list[j]);
    }
    return;
  }
}
/* Два прохода: сначала все чтения раскладки, потом все записи стилей.
   Если перемешать — каждая звезда вызывает полный пересчёт раскладки. */
function finishStars(list, reuseSize) {
  if (!list || !list.length) return;
  var cached = reuseSize ? state.rowStarSize : null;
  var sizes = null;
  if (!cached) {
    sizes = new Array(list.length);
    for (var i = 0; i < list.length; i++) {
      var ts = list[i].templateSpan;
      var r = ts ? ts.getBoundingClientRect() : null;
      sizes[i] = r && r.width ? [Math.round(r.width), Math.round(r.height)] : null;
      if (reuseSize && !cached && sizes[i]) {
        cached = { w: sizes[i][0], h: sizes[i][1] };
        state.rowStarSize = cached;
      }
    }
    for (var j = 0; j < list.length; j++) {
      if (sizes[j]) applySpanSize(list[j].star.firstElementChild, sizes[j][0], sizes[j][1]);
    }
  } else {
    for (var k = 0; k < list.length; k++) {
      applySpanSize(list[k].star.firstElementChild, cached.w, cached.h);
    }
  }
  fixStarOrder(list);
}
function makeStar(template, noMeasure) {
  var btn = template.cloneNode(false);
  btn.setAttribute('data-psstar', '1');
  btn.removeAttribute('data-test-id');
  btn.removeAttribute('disabled');
  btn.removeAttribute('aria-disabled');
  btn.removeAttribute('aria-haspopup');
  btn.removeAttribute('aria-expanded');
  btn.removeAttribute('aria-controls');
  btn.removeAttribute('data-state');
  btn.setAttribute('type', 'button');
  btn.style.color = STAR_COLOR;
  var span = document.createElement('span');
  var templateSpan = template.querySelector('span');
  if (templateSpan && templateSpan.getAttribute('class')) span.setAttribute('class', templateSpan.getAttribute('class'));
  span.appendChild(starSvg());
  btn.appendChild(span);
  if (!noMeasure) {
    var size = templateSpanSize(templateSpan);
    if (size) applySpanSize(span, size.w, size.h);
  }
  btn.addEventListener('click', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
    var id = btn.getAttribute('data-psstar-track');
    if (id) toggle(id);
  });
  paintSvg(btn, false);
  return btn;
}
function placeStar(container, star, anchor, wantRight) {
  if (!container || !anchor || !anchor.parentNode) return;
  var insertAfter = function () {
    if (anchor.nextSibling !== star) container.insertBefore(star, anchor.nextSibling);
  };
  var insertBefore = function () {
    if (anchor.previousSibling !== star) container.insertBefore(star, anchor);
  };
  var check = function () {
    try {
      var s = star.getBoundingClientRect();
      var a = anchor.getBoundingClientRect();
      if (!s.width || !a.width) return null;
      return (s.left >= a.left) === !!wantRight;
    } catch (e) { return null; }
  };
  insertAfter();
  if (check() === false) insertBefore();
  if (check() === false) insertAfter();
}
function trackIdFromLink(root) {
  var links = root.querySelectorAll('a[href]');
  for (var i = 0; i < links.length; i++) {
    var m = /[?&]trackId=(\d+)/.exec(links[i].getAttribute('href') || '');
    if (m) return m[1];
  }
  return null;
}
function currentTrackId(bar, btn) {
  if (state.currentId) return state.currentId;
  var id = trackIdFromLink(bar);
  if (id) return id;
  id = btn.getAttribute('data-psstar-track');
  if (id) return id;
  if (Date.now() - state.lastProbe > 3000) {
    state.lastProbe = Date.now();
    try {
      var t = api && api.client && api.client.getCurrentTrack ? api.client.getCurrentTrack() : null;
      if (t && typeof t.then === 'function') {
        t.then(function (track) {
          if (track && track.id) { state.currentId = String(track.id); scheduleScan(); }
        }).catch(function () {});
      } else if (t && t.id) {
        state.currentId = String(t.id);
        return state.currentId;
      }
    } catch (e) {}
  }
  return null;
}
function updateBarStar(bar, star, template) {
  syncSpanSize(star, template);
  var id = currentTrackId(bar, star);
  var prev = star.getAttribute('data-psstar-track');
  if (id) { if (prev !== id) star.setAttribute('data-psstar-track', id); }
  else if (prev !== null) star.removeAttribute('data-psstar-track');
  paintSvg(star, id ? isSaved(id) : false);
}
function ensureDesktopBarStar() {
  var bar = document.querySelector('[data-test-id="PLAYERBAR_DESKTOP"]');
  if (!bar) return;
  var like = bar.querySelector('[data-test-id="LIKE_BUTTON"]');
  if (!like || !like.parentNode) return;
  var star = bar.querySelector('[data-psstar="1"]');
  if (!star) {
    star = makeStar(like);
    placeStar(like.parentNode, star, like, true);
  }
  updateBarStar(bar, star, like);
}
function ensureVibeBarStar() {
  var bar = document.querySelector('[data-test-id="VIBE_PLAYERBAR"]');
  if (!bar) return;
  var cast = bar.querySelector('button[aria-label="Выбор устройства"]');
  var like = bar.querySelector('[data-test-id="LIKE_BUTTON"]');
  if (!cast || !cast.parentNode) return;
  var holder = cast.parentNode;
  var star = holder.querySelector('[data-psstar="1"]');
  if (!star) {
    star = makeStar(like || cast);
    holder.insertBefore(star, cast);
  }
  if (cast.style.display !== 'none') cast.style.display = 'none';
  updateBarStar(bar, star, like || cast);
}
function ensureRowStars() {
  var rows = document.querySelectorAll('[data-test-id="TRACK_PLAYLIST"]');
  if (!rows.length) return;
  var sizing = null;
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    var id = row.getAttribute('data-pulsesync-track-id');
    if (!id) continue;
    var code = id.charCodeAt(0);
    if (code < 48 || code > 57) continue;
    var star = row.__psstarStar;
    if (star && !star.isConnected) star = null;
    if (!star) {
      var like = row.querySelector('[data-test-id="LIKE_BUTTON"]');
      if (!like || !like.parentNode) continue;
      star = makeStar(like, true);
      like.parentNode.insertBefore(star, like);
      row.__psstarStar = star;
      if (!sizing) sizing = [];
      sizing.push({ star: star, anchor: like, templateSpan: like.querySelector('span') });
    }
    if (star.getAttribute('data-psstar-track') !== id) star.setAttribute('data-psstar-track', id);
    paintSvg(star, isSaved(id));
  }
  if (sizing) finishStars(sizing, true);
}
function paintAll() {
  Array.prototype.forEach.call(document.querySelectorAll('[data-psstar="1"]'), function (btn) {
    var id = btn.getAttribute('data-psstar-track');
    paintSvg(btn, id ? isSaved(id) : false);
  });
}
function scan() {
  lastScanAt = Date.now();
  if (!isCollectionPage()) dropPlaceholder();
  try {
    ensureDesktopBarStar();
    ensureVibeBarStar();
    ensureRowStars();
    ensureCollectionBlock();
  } catch (e) { warn('scan', e); }
}
function scheduleScan(delay) {
  if (!active || scanTimer) return;
  var wait = typeof delay === 'number' ? delay : 150;
  var since = Date.now() - lastScanAt;
  if (since < 250) wait = Math.max(wait, 250 - since);
  scanTimer = window.setTimeout(function () {
    scanTimer = null;
    if (!active) return;
    if (document.hidden) { scheduleScan(400); return; }
    scan();
  }, wait);
}
/* Собственные вставки звёзд не должны запускать новый скан: иначе каждый
   проход будит следующий и список дёргается при прокрутке. */
function isOurMutation(rec) {
  var target = rec.target;
  if (target && target.nodeType === 1 && target.closest && target.closest('#psfav-collection')) return true;
  var seen = false;
  var lists = [rec.addedNodes, rec.removedNodes];
  for (var l = 0; l < lists.length; l++) {
    var nodes = lists[l];
    for (var i = 0; i < nodes.length; i++) {
      var n = nodes[i];
      if (n.nodeType !== 1) return false;
      var own = n.id === 'psfav-collection' || n.id === 'psfav-placeholder' || (n.hasAttribute && n.hasAttribute('data-psstar'));
      if (!own) return false;
      seen = true;
    }
  }
  return seen;
}
function cleanOldKeys() {
  try {
    var kill = [];
    for (var i = 0; i < window.localStorage.length; i++) {
      var k = window.localStorage.key(i);
      if (!k) continue;
      if (k.indexOf('pulsesync:addon-storage:"pulsesync-favorites-dev":') === 0) kill.push(k);
      if (k === 'pulsesync:addon-storage:"pulsesync-favorites":favorites.v1') kill.push(k);
    }
    kill.forEach(function (k) { window.localStorage.removeItem(k); });
  } catch (e) {}
}

/* ---------------- lifecycle ---------------- */
var definition = Object.freeze({
  id: 'pulsesync-favorites',
  name: 'Избранное',
  apiVersion: 1,
  activate: async function (a) {
    api = a;
    active = true;
    var staleNav = document.querySelector('[data-test-id="PULSESYNC_NAV_FAVORITES"]');
    if (staleNav) { var li = staleNav.closest('li'); (li || staleNav).remove(); }
    var staleBlock = document.getElementById('psfav-collection');
    if (staleBlock && staleBlock.parentNode) staleBlock.parentNode.removeChild(staleBlock);
    state.favRowTemplate = null;
    cleanOldKeys();
    readCreds();
    loadMetaCache();
    try { await resolveKind(); } catch (e) {}
    try { await reloadPlaylist(); } catch (e) {}
    prefetchBlockMeta();
    scan();
    observer = new MutationObserver(function (records) {
      for (var i = 0; i < records.length; i++) {
        if (isOurMutation(records[i])) continue;
        if (isCollectionPage() && !document.getElementById('psfav-collection') && Date.now() - state.lastBlockTry > 40) {
          state.lastBlockTry = Date.now();
          reserveBlockSpace();
          scheduleBlockBuild();
        }
        scheduleScan();
        return;
      }
    });
    observer.observe(document.body, { childList: true, subtree: true });
    var scanId = window.setInterval(function () {
      if (!active || document.hidden) return;
      scan();
    }, 2000);
    var reloadId = window.setInterval(function () { if (active && !document.hidden) reloadPlaylist(); }, 30000);
    var onResize = function () { sizeGen++; state.rowStarSize = null; state.rowStarRight = null; scheduleScan(); };
    var onVisible = function () {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - state.lastReload > 15000) reloadPlaylist();
      scheduleScan();
    };
    var onScroll = function () { scheduleScan(120); };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('visibilitychange', onVisible);
    var offTrack = null;
    var applyTrack = function (track) {
      if (track && track.id) state.currentId = String(track.id);
    };
    try {
      var seed = api.client.getCurrentTrack();
      if (seed && typeof seed.then === 'function') seed.then(applyTrack).catch(function () {});
      else applyTrack(seed);
    } catch (e) {}
    try {
      offTrack = api.client.onCurrentTrackChange(function (track) { applyTrack(track); scheduleScan(); });
    } catch (e) {}
    if (window.localStorage.getItem('psstar-debug') === '1') {
      window.__psstar = {
        scan: scan,
        state: function () { return { kind: state.kind, revision: state.revision, ids: Object.keys(state.ids) }; },
        reload: reloadPlaylist,
        toggle: toggle
      };
    }
    return function cleanup() {
      active = false;
      if (observer) { observer.disconnect(); observer = null; }
      if (scanTimer) { window.clearTimeout(scanTimer); scanTimer = null; }
      if (state.blockRetryTimer) { window.clearTimeout(state.blockRetryTimer); state.blockRetryTimer = null; }
      if (blockRaf) { window.cancelAnimationFrame(blockRaf); blockRaf = 0; }
      dropPlaceholder();
      window.clearInterval(scanId);
      window.clearInterval(reloadId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('visibilitychange', onVisible);
      if (offTrack) offTrack();
      Array.prototype.forEach.call(document.querySelectorAll('[data-psstar="1"]'), function (b) { b.remove(); });
      Array.prototype.forEach.call(document.querySelectorAll('[data-test-id="TRACK_PLAYLIST"]'), function (row) { try { delete row.__psstarStar; } catch (e) { row.__psstarStar = null; } });
      Array.prototype.forEach.call(document.querySelectorAll('[data-test-id="VIBE_PLAYERBAR"] button[aria-label="Выбор устройства"]'), function (c) { c.style.display = ''; });
      try { delete window.__psstar; } catch (e) { window.__psstar = null; }
      state.lockId = null;
      state.busy = {};
    };
  }
});
window.__PULSESYNC_ADDON_QUEUE__ = window.__PULSESYNC_ADDON_QUEUE__ || [];
window.__PULSESYNC_ADDON_QUEUE__.push(function () { return definition; });
/* ---------------- collection block: «Избранное» ---------------- */
var FAV_HREF = '/playlists?playlistUuid=' + PLAYLIST_UUID;
function isCollectionPage() {
  return location.pathname === '/collection' || location.pathname.indexOf('/collection/') === 0;
}
function pluralTracks(n) {
  var m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return 'трек';
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return 'трека';
  return 'треков';
}
function coverSrc(uri, size) {
  if (!uri) return '';
  return 'https://' + String(uri).replace('%%', size || '200x200');
}
function fmtDuration(ms) {
  var total = Math.round((Number(ms) || 0) / 1000);
  var m = Math.floor(total / 60), s = total % 60;
  return m + ':' + (s < 10 ? '0' + s : s);
}
function openPlaylistPage() {
  try {
    if (api && api.router && typeof api.router.navigate === 'function') { api.router.navigate(FAV_HREF); return; }
  } catch (e) { warn('openPlaylistPage router', e); }
  try {
    var r = window.next && window.next.router;
    if (r && typeof r.push === 'function') { r.push(FAV_HREF); return; }
  } catch (e1) { warn('openPlaylistPage next', e1); }
  try {
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (a.closest && a.closest('#psfav-collection')) continue;
      var href = a.getAttribute('href') || '';
      if (href.indexOf(PLAYLIST_UUID) < 0) continue;
      a.click();
      return;
    }
  } catch (e2) { warn('openPlaylistPage link', e2); }
  try { window.location.href = FAV_HREF; } catch (e3) {}
}
/* ---- кэш метаданных первых треков: блок заполняется без запроса ---- */
var META_KEY = 'psstar:meta:v1';
function metaSlim(t) {
  if (!t || !t.id) return null;
  return {
    id: String(t.id),
    title: t.title || '',
    durationMs: t.durationMs || 0,
    coverUri: t.coverUri || '',
    liked: !!t.liked,
    artists: (t.artists || []).map(function (a) { return { id: a && a.id, name: a && a.name }; }),
    albums: (t.albums || []).map(function (a) { return { id: a && a.id, title: a && a.title }; })
  };
}
function loadMetaCache() {
  try {
    var raw = window.localStorage.getItem(META_KEY);
    if (!raw) return;
    var obj = JSON.parse(raw);
    if (!obj || obj.v !== 1 || !obj.items) return;
    var keys = Object.keys(obj.items);
    for (var i = 0; i < keys.length; i++) {
      var m = obj.items[keys[i]];
      if (m && m.id) state.meta[String(m.id)] = m;
    }
  } catch (e) {}
}
function saveMetaCache() {
  try {
    var items = {};
    var ids = state.order.slice(0, 8);
    for (var i = 0; i < ids.length; i++) {
      var m = state.meta[String(ids[i])];
      var slim = m ? metaSlim(m) : null;
      if (slim) items[slim.id] = slim;
    }
    window.localStorage.setItem(META_KEY, JSON.stringify({ v: 1, t: Date.now(), items: items }));
  } catch (e) {}
}
function warmCover(uri) {
  if (!uri) return;
  try {
    var img = new Image();
    img.src = coverSrc(uri, '200x200');
    state.warmed.push(img);
    if (state.warmed.length > 12) state.warmed.shift();
  } catch (e) {}
}
/* Тянем метаданные первых треков сразу при старте, чтобы «Коллекция» открывалась готовой. */
function prefetchBlockMeta(force) {
  if (!state.order.length) return;
  var ids = state.order.slice(0, 8);
  warmCover(state.cover);
  var missing = [];
  for (var i = 0; i < ids.length; i++) {
    if (force || !state.meta[String(ids[i])]) missing.push(ids[i]);
  }
  if (!missing.length) {
    for (var j = 0; j < ids.length; j++) warmCover((state.meta[String(ids[j])] || {}).coverUri);
    return;
  }
  fetchTracksMeta(missing).then(function (metas) {
    if (!active) return;
    (metas || []).forEach(function (t) {
      if (t && t.id) { state.meta[String(t.id)] = metaSlim(t) || t; warmCover(t.coverUri); }
    });
    saveMetaCache();
    if (isCollectionPage()) ensureCollectionBlock();
  }).catch(function (e) { warn('prefetchBlockMeta', e); });
}
async function fetchTracksMeta(ids) {
  if (!ids.length) return [];
  try {
    var res = await apiFetch('/tracks?trackIds=' + encodeURIComponent(ids.join(',')));
    if (!res.ok) return [];
    var json = await res.json();
    return (json && json.result) || [];
  } catch (e) { warn('fetchTracksMeta', e); return []; }
}
function fillRow(row, t, sizing) {
  var title = t.title || 'Трек';
  var artists = t.artists || [];
  var names = artists.map(function (a) { return a && a.name; }).filter(Boolean).join(', ');
  row.setAttribute('data-psfav-row', '1');
  row.setAttribute('data-pulsesync-track-id', String(t.id));
  row.setAttribute('aria-label', (names ? names + ' ' : '') + title);
  var coverImg = row.querySelector('[data-test-id="PLAY_BUTTON_WITH_COVER"] img');
  if (coverImg) {
    var src = coverSrc(t.coverUri, '200x200');
    if (src) {
      coverImg.setAttribute('src', src);
      coverImg.setAttribute('srcset', src + ' 1x, ' + coverSrc(t.coverUri, '400x400') + ' 2x');
    }
    coverImg.setAttribute('alt', 'Трек ' + title);
  }
  var titleLink = row.querySelector('[data-test-id="TRACK_TITLE"]');
  if (titleLink) {
    var album = (t.albums && t.albums[0]) || null;
    titleLink.setAttribute('aria-label', 'Трек ' + title + ' ');
    titleLink.setAttribute('href', album && album.id ? '/album/track?albumId=' + album.id + '&trackId=' + t.id : '/track/' + t.id);
    var titleSpan = titleLink.querySelector('span');
    if (titleSpan) titleSpan.textContent = title;
  }
  var artistsBox = row.querySelector('[class*="SeparatedArtists_root"]');
  if (artistsBox) {
    artistsBox.textContent = '';
    artists.forEach(function (a, i) {
      if (i) artistsBox.appendChild(document.createTextNode(', '));
      var link = document.createElement('a');
      link.className = 'buOTZq_TKQOVyjMLrXvB Meta_text__Y5uYH Meta_link__IFDBA';
      link.setAttribute('target', '_self');
      link.setAttribute('rel', '');
      link.setAttribute('href', '/artist?artistId=' + a.id);
      link.setAttribute('aria-label', 'Артист ' + a.name);
      link.setAttribute('data-test-id', 'SEPARATED_ARTIST_TITLE');
      var span = document.createElement('span');
      span.className = '_MWOVuZRvUQdXKTMcOPx Z_WIr2W8JU4MPQek3hgR _3_Mxw7Si7j2g4kWjlpR Meta_text__Y5uYH Meta_artistCaption__JESZi';
      span.textContent = a.name;
      link.appendChild(span);
      artistsBox.appendChild(link);
    });
  }
  var duration = row.querySelector('[data-test-id="TRACK_DURATION"]');
  if (duration) {
    var secs = Math.round((Number(t.durationMs) || 0) / 1000);
    duration.setAttribute('aria-label', ' ' + Math.floor(secs / 60) + ' минуты, ' + (secs % 60) + ' секунд.');
    var inner = duration.querySelector('span[aria-hidden="true"]');
    if (inner) inner.textContent = fmtDuration(t.durationMs);
  }
  var heart = row.querySelector('[data-test-id="LIKE_BUTTON"]');
  if (heart) {
    heart.style.pointerEvents = 'none';
    if (typeof t.liked === 'boolean') {
      heart.setAttribute('aria-pressed', t.liked ? 'true' : 'false');
      var use = heart.querySelector('use');
      if (use) use.setAttribute('xlink:href', '/icons/sprite.svg#' + (t.liked ? 'liked_xxs' : 'like_xxs'));
    }
    var stale = row.querySelector('[data-psstar="1"]');
    if (stale && stale.parentNode) stale.parentNode.removeChild(stale);
    if (heart.parentNode) {
      var star = makeStar(heart, true);
      heart.parentNode.insertBefore(star, heart);
      star.setAttribute('data-psstar-track', String(t.id));
      paintSvg(star, isSaved(String(t.id)));
      row.__psstarStar = star;
      if (sizing) sizing.push({ star: star, anchor: heart, templateSpan: heart.querySelector('span') });
    }
  }
  row.addEventListener('click', function (ev) {
    if (ev.target && ev.target.closest && ev.target.closest('[data-psstar="1"]')) return;
    ev.preventDefault();
    ev.stopPropagation();
    openPlaylistPage();
  }, true);
  return row;
}
function buildCollectionSection(template) {
  var section = template.cloneNode(true);
  section.id = 'psfav-collection';
  section.setAttribute('data-test-id', 'PSFAV_COLLECTION_BLOCK');
  section.removeAttribute('data-intersection-property-id');
  var controls = section.querySelector('[data-test-id="CAROUSEL_CONTROLS"]');
  if (controls) controls.style.display = 'none';
  var heading = section.querySelector('h2');
  if (heading) { heading.textContent = state.title || PLAYLIST_TITLE; heading.removeAttribute('id'); }
  var desc = section.querySelector('[data-test-id="BLOCK_HEADER_DESCRIPTION"]');
  if (desc) desc.removeAttribute('id');
  var titleLink = section.querySelector('[data-test-id="BLOCK_HEADER_TITLE"]');
  if (titleLink) {
    titleLink.setAttribute('href', FAV_HREF);
    titleLink.addEventListener('click', function (ev) { ev.preventDefault(); ev.stopPropagation(); openPlaylistPage(); }, true);
  }
  var ol = section.querySelector('[data-test-id="CAROUSEL_WITH_COLUMNS_BLOCK_CAROUSEL"]');
  if (ol) ol.removeAttribute('aria-labelledby');
  return section;
}
function fillCollectionSection(section, ids) {
  var count = typeof state.trackCount === 'number' ? state.trackCount : ids.length;
  var heading = section.querySelector('h2');
  if (heading) heading.textContent = state.title || PLAYLIST_TITLE;
  var titleLink = section.querySelector('[data-test-id="BLOCK_HEADER_TITLE"]');
  if (titleLink) titleLink.setAttribute('href', FAV_HREF);
  var desc = section.querySelector('[data-test-id="BLOCK_HEADER_DESCRIPTION"]');
  if (desc) {
    var text = count + ' ' + pluralTracks(count);
    if (desc.textContent !== text) desc.textContent = text;
    desc.setAttribute('title', text);
  }
  var cover = section.querySelector('[data-test-id="BLOCK_HEADER_COVER"]');
  if (cover && state.cover) {
    var src = coverSrc(state.cover, '200x200');
    cover.setAttribute('src', src);
    cover.setAttribute('srcset', src + ' 1x, ' + coverSrc(state.cover, '400x400') + ' 2x');
  }
  var sig = ids.slice(0, 8).join(',') + '|' + count + '|' + (state.cover || '') + '|' + (state.title || '');
  if (section.getAttribute('data-psfav-sig') === sig && section.querySelector('[data-psfav-row="1"]')) return;
  section.setAttribute('data-psfav-sig', sig);
  var columns = section.querySelectorAll('[data-test-id="CAROUSEL_WITH_COLUMNS_BLOCK_COLUMN"]');
  var baseRow = state.favRowTemplate;
  if (!baseRow || columns.length < 2) return;
  var rowTemplate = cleanRowTemplate(baseRow.cloneNode(true));
  Array.prototype.forEach.call(columns, function (c) { c.textContent = ''; });
  var shown = 0;
  var sizing = [];
  for (var i = 0; i < ids.length && i < 8; i++) {
    var meta = state.meta[String(ids[i])];
    if (!meta) continue;
    var row = fillRow(rowTemplate.cloneNode(true), meta, sizing);
    var col = columns[Math.floor(i / 4)] || columns[0];
    col.appendChild(row);
    shown++;
  }
  finishStars(sizing);
  section.setAttribute('data-psfav-count', String(shown));
}
/* Место под блок резервируем сразу, в том же кадре, где появилась секция «Мне нравится»:
   иначе следующий блок («Мой 2026») сначала стоит на этом месте, а потом резко уезжает вниз. */
function reserveBlockSpace() {
  if (!isCollectionPage()) return null;
  var section = document.getElementById('psfav-collection');
  if (section) return section;
  var ph = document.getElementById('psfav-placeholder');
  if (ph) { updatePlaceholderHeight(ph); return ph; }
  var likes = document.querySelector('[data-test-id="COLLECTION_PLAYLIST_WITH_LIKES"]');
  if (!likes || !likes.parentNode) return null;
  var el = document.createElement('div');
  el.id = 'psfav-placeholder';
  el.setAttribute('aria-hidden', 'true');
  el.style.pointerEvents = 'none';
  el.style.overflow = 'hidden';
  try {
    var cs = window.getComputedStyle(likes);
    el.style.marginTop = cs.marginTop;
    el.style.marginBottom = cs.marginBottom;
  } catch (e) {}
  var h = likes.offsetHeight;
  if (h) el.style.height = h + 'px';
  likes.parentNode.insertBefore(el, likes.nextSibling);
  return el;
}
function updatePlaceholderHeight(ph) {
  var el = ph || document.getElementById('psfav-placeholder');
  if (!el || !el.parentNode) return;
  var likes = document.querySelector('[data-test-id="COLLECTION_PLAYLIST_WITH_LIKES"]');
  if (!likes) return;
  var h = likes.offsetHeight;
  if (!h) return;
  var want = h + 'px';
  if (el.style.height !== want) el.style.height = want;
}
function dropPlaceholder() {
  var ph = document.getElementById('psfav-placeholder');
  if (ph && ph.parentNode) ph.parentNode.removeChild(ph);
}
/* «Коллекция» рисует «Мне нравится» в несколько кадров: пробуем коротко и часто,
   чтобы наш блок появлялся сразу за ним, а не на следующем двухсекундном скане. */
function scheduleBlockRetry() {
  if (!active || state.blockRetryTimer || state.blockRetry >= 12) return;
  state.blockRetry++;
  var wait = 40 + state.blockRetry * 25;
  state.blockRetryTimer = window.setTimeout(function () {
    state.blockRetryTimer = null;
    if (!active) return;
    if (!isCollectionPage()) { state.blockRetry = 0; return; }
    ensureCollectionBlock();
  }, wait);
}
var blockRaf = 0;
/* Сборку блока делаем после кадра, а не внутри обработчика мутаций: не мешаем
   приложению дорисовать страницу и не ломаем React-коммит вставкой узлов. */
function scheduleBlockBuild() {
  if (!active || blockRaf) return;
  blockRaf = window.requestAnimationFrame(function () {
    blockRaf = 0;
    if (!active) return;
    if (!isCollectionPage()) return;
    ensureCollectionBlock();
  });
}
async function ensureCollectionBlock() {
  try {
    if (!isCollectionPage()) return;
    if (!document.getElementById('psfav-collection')) reserveBlockSpace();
    if (state.favBlockBusy) { state.favBlockPending = true; return; }
    var likes = document.querySelector('[data-test-id="COLLECTION_PLAYLIST_WITH_LIKES"]');
    if (!likes || !likes.parentNode) return;
    var likeRow = likes.querySelector('[data-test-id="TRACK_PLAYLIST"]');
    var likeTitle = likeRow ? likeRow.querySelector('a[data-test-id="TRACK_TITLE"]') : null;
    var likeCover = likes.querySelector('img[data-test-id="BLOCK_HEADER_COVER"]');
    if (!likeRow || !likeTitle || !likeCover || !likeCover.getAttribute('src')) {
      var stale = document.getElementById('psfav-collection');
      if (stale) stale.remove();
      scheduleBlockRetry();
      return;
    }
    state.blockRetry = 0;
    if (!state.favRowTemplate || !state.favRowTemplate.querySelector('a[data-test-id="TRACK_TITLE"]')) {
      state.favRowTemplate = cleanRowTemplate(likeRow.cloneNode(true));
    }
    state.favBlockBusy = true;
    try {
      var section = document.getElementById('psfav-collection');
      if (section && !section.querySelector('a[data-test-id="TRACK_TITLE"]')) { section.remove(); section = null; }
      if (!section) {
        section = buildCollectionSection(likes);
        var ph = document.getElementById('psfav-placeholder');
        if (ph && ph.parentNode) {
          ph.parentNode.insertBefore(section, ph);
          ph.parentNode.removeChild(ph);
        } else {
          likes.parentNode.insertBefore(section, likes.nextSibling);
        }
      }
      if (!state.kind) await resolveKind();
      if (!state.kind) return;
      if (!state.order.length && !state.lastReload) await reloadPlaylist(true);
      var ids = state.order.slice(0, 8);
      fillCollectionSection(section, ids);
      var missing = [];
      ids.forEach(function (id) { if (!state.meta[String(id)]) missing.push(id); });
      if (missing.length) {
        var metas = await fetchTracksMeta(missing);
        (metas || []).forEach(function (t) {
          if (t && t.id) { state.meta[String(t.id)] = metaSlim(t) || t; warmCover(t.coverUri); }
        });
        saveMetaCache();
        fillCollectionSection(section, ids);
      }
    } finally {
      state.favBlockBusy = false;
    }
    if (state.favBlockPending) {
      state.favBlockPending = false;
      window.setTimeout(function () { if (active) ensureCollectionBlock(); }, 80);
    }
  } catch (e) { warn('ensureCollectionBlock', e); }
}
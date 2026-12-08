/* PulseSync addon "Избранное": star button that adds/removes the current track in the user's playlist.
   Аддон работает как legacy-скрипт PulseSync: исполняется в main world страницы
   Яндекс Музыки. Только оттуда доступна нативная панель «Трек» и мост
   window.pulsesyncApi с клиентом плеера. */
(function () {
'use strict';
var PLAYLIST_TITLE = 'Избранное';
var PLAYLIST_STORE_KEY = 'psfav:playlist:v1';
var REFRESH_MS = 30000;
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
  uid: null, token: null, kind: null, uuid: null, revision: 0, ids: {}, order: [], truncated: false, trackCount: 0, cover: null, meta: {}, favBlockBusy: false, title: PLAYLIST_TITLE,
  currentId: null, lockId: null, lockValue: false, busy: {}, lastReload: 0, lastProbe: 0, rowStarRight: null, rowStarSize: null, lastBlockTry: 0, blockRetry: 0, blockRetryTimer: null, warmed: [], explicitIconTpl: null, downloadedIconTpl: null,
  isPlaying: false, lastPlayProbe: 0, playCls: null, rootStore: null, playToken: 0,
  playlistsCache: null, playlistsLoading: false,
  likesIds: {}, likesOrder: [], likesRevision: 0, likesLoadedAt: 0, likesCount: 0, likesTruncated: false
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
    var uid = u && u.value != null ? String(u.value) : null;
    if (uid) {
      if (state.uid && uid !== String(state.uid)) {
        state.kind = null;
        state.uuid = null;
        state.title = PLAYLIST_TITLE;
        state.playlistsCache = null;
        state.ids = {};
        state.order = [];
        state.revision = 0;
        state.trackCount = 0;
        state.cover = null;
        state.truncated = false;
        state.likesIds = {};
        state.likesOrder = [];
        state.likesRevision = 0;
        state.likesLoadedAt = 0;
        state.likesCount = 0;
        state.likesTruncated = false;
        likeOverrides = {};
      }
      state.uid = uid;
    }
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
    retryInit.headers = {};
    Object.keys(headers).forEach(function (k) { retryInit.headers[k] = headers[k]; });
    retryInit.headers.Authorization = 'OAuth ' + state.token;
    return window.fetch(API + path, retryInit);
  });
}
/* «Избранное» больше не привязано к одному аккаунту: UUID запоминаем
   в localStorage, чтобы переименование плейлиста не создавало новый.
   Если плейлиста нет ни по UUID, ни по названию, создаём приватный. */
function favUuidMap() {
  try {
    var obj = JSON.parse(window.localStorage.getItem(PLAYLIST_STORE_KEY) || 'null');
    return obj && typeof obj === 'object' ? obj : {};
  } catch (e) { return {}; }
}
function storedFavUuid() {
  if (!state.uid) return null;
  return favUuidMap()[String(state.uid)] || null;
}
function rememberFavUuid(uuid) {
  if (!state.uid || !uuid) return;
  try {
    var map = favUuidMap();
    if (map[String(state.uid)] === uuid) return;
    map[String(state.uid)] = String(uuid);
    window.localStorage.setItem(PLAYLIST_STORE_KEY, JSON.stringify(map));
  } catch (e) {}
}
function ownPlaylist(p) {
  return !p.owner || p.owner.uid == null || String(p.owner.uid) === String(state.uid);
}
var favCreating = null;
function createFavoritesPlaylist() {
  if (favCreating) return favCreating;
  favCreating = apiFetch('/users/' + state.uid + '/playlists/create?visibility=private&title=' + encodeURIComponent(PLAYLIST_TITLE), {
    method: 'POST'
  }).then(function (res) {
    if (!res.ok) { warn('createFavorites status', res.status); return null; }
    return res.json();
  }).then(function (json) {
    var p = json && json.result;
    if (!p || p.kind == null) return null;
    if (p.playlistUuid) return p;
    return apiFetch('/users/' + state.uid + '/playlists/' + p.kind).then(function (res) {
      if (!res.ok) return p;
      return res.json().then(function (json2) { return (json2 && json2.result) || p; });
    });
  }).catch(function (e) { warn('createFavorites', e); return null; }).then(function (p) {
    favCreating = null;
    if (p && p.kind != null) {
      state.playlistsCache = null;
      if (p.playlistUuid) rememberFavUuid(p.playlistUuid);
    }
    return p;
  });
  return favCreating;
}
var favResolving = null;
function resolveKind(force) {
  readCreds();
  if (state.kind && state.uuid && !force) return Promise.resolve(state.kind);
  if (favResolving) return favResolving;
  favResolving = (async function () {
    if (force) { state.kind = null; state.uuid = null; }
    if (!readCreds()) return null;
    var res = await apiFetch('/users/' + state.uid + '/playlists/list');
    if (!res.ok) { warn('resolveKind status', res.status); return null; }
    var json = await res.json();
    var list = (json && json.result) || [];
    var remembered = storedFavUuid();
    var byUuid = null, byTitle = null;
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || p.kind == null || String(p.kind) === '3') continue;
      if (!ownPlaylist(p)) continue;
      if (remembered && p.playlistUuid === remembered && !byUuid) byUuid = p;
      if (!byTitle && p.title && String(p.title).trim() === PLAYLIST_TITLE && !p.generatedPlaylistType) byTitle = p;
    }
    var found = byUuid || byTitle;
    if (!found) found = await createFavoritesPlaylist();
    if (!found || found.kind == null) return null;
    state.kind = String(found.kind);
    if (found.playlistUuid) {
      state.uuid = String(found.playlistUuid);
      rememberFavUuid(state.uuid);
    }
    if (found.title) state.title = String(found.title);
    return state.kind;
  })().catch(function (e) { warn('resolveKind', e); return null; }).then(function (kind) {
    favResolving = null;
    return kind;
  });
  return favResolving;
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
    if (r.playlistUuid) {
      state.uuid = String(r.playlistUuid);
      rememberFavUuid(state.uuid);
    }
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
/* «Мне нравится» — это обычный плейлист (kind 3). Членство в нём и есть лайк. */
async function loadLikes(force) {
  if (!readCreds() || !state.uid) return false;
  if (!force && state.likesLoadedAt && Date.now() - state.likesLoadedAt < 60000) return true;
  try {
    var res = await apiFetch('/users/' + state.uid + '/playlists/3');
    if (!res.ok) { warn('loadLikes status', res.status); return false; }
    var json = await res.json();
    var r = json && json.result;
    if (!r) return false;
    state.likesRevision = r.revision || 0;
    var ids = {}, order = [];
    (r.tracks || []).forEach(function (t) {
      var id = String(t && typeof t === 'object' ? (t.id || '') : t);
      if (!id) return;
      order.push(id);
      ids[id] = true;
    });
    state.likesOrder = order;
    state.likesIds = ids;
    state.likesCount = typeof r.trackCount === 'number' ? r.trackCount : order.length;
    state.likesTruncated = typeof r.trackCount === 'number' && r.trackCount > order.length;
    state.likesLoadedAt = Date.now();
    paintRowHearts();
    return true;
  } catch (e) { warn('loadLikes', e); return false; }
}
var likeOverrides = {};
/* Лайк храним локально из /playlists/3. bridge (isTrackLiked) в горячем пути не
   дёргаем — это межмировые вызовы, они упираются в rate limit PulseSync. */
function isLikedId(trackId) {
  var id = String(trackId);
  if (Object.prototype.hasOwnProperty.call(likeOverrides, id)) return likeOverrides[id];
  if (!state.likesLoadedAt) return null;
  return !!state.likesIds[id];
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
    /* Красим звезду через lockId/lockValue, а не правкой state.ids: addTrack
       проверяет state.ids, чтобы не вставлять дубль, и оптимистичная запись
       делала первый diff пустым — добавление уходило только со второй попытки. */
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
/* Отметка «играет»: приложение держит на обложке слой PLAYING_ANIMATION и
   переключает классы состояния. Клон строки должен сохранить этот слой, иначе
   в блоке «Избранное» никогда не появится пульсирующая точка. */
var PLAYING_NODE = '[data-test-id="PLAYING_ANIMATION"]';
function isPlayingNode(el) {
  try { return !!(el && el.matches && el.matches(PLAYING_NODE)); } catch (e) { return false; }
}
function stripPlayingState(row) {
  if (!row) return row;
  var nodes = [row].concat(Array.prototype.slice.call(row.querySelectorAll('*')));
  for (var i = 0; i < nodes.length; i++) {
    var el = nodes[i];
    if (!el || el.nodeType !== 1) continue;
    el.removeAttribute('data-state');
    el.removeAttribute('data-current');
    el.removeAttribute('data-playing');
    if (el.getAttribute && el.getAttribute('aria-current')) el.removeAttribute('aria-current');
    if (isPlayingNode(el)) continue;
    var cls = el.getAttribute && el.getAttribute('class');
    if (cls && /playing|paused|current|_active/i.test(cls)) {
      el.setAttribute('class', cls.split(/\s+/).filter(function (c) { return !/playing|paused|current|_active/i.test(c); }).join(' '));
    }
  }
  Array.prototype.forEach.call(row.querySelectorAll('[class*="playing"], [class*="Playing"]'), function (n) {
    if (isPlayingNode(n)) return;
    try { n.remove(); } catch (e) {}
  });
  return row;
}
/* Хэши в именах классов меняются от сборки к сборке, поэтому ищем актуальные
   имена в таблицах стилей и только при неудаче падаем на известные. */
function cssClassByPrefix(prefix) {
  try {
    var sheets = document.styleSheets;
    for (var i = 0; i < sheets.length; i++) {
      var rules;
      try { rules = sheets[i].cssRules; } catch (e) { continue; }
      if (!rules) continue;
      for (var j = 0; j < rules.length; j++) {
        var sel = (rules[j] && rules[j].selectorText) || '';
        var pos = sel.indexOf('.' + prefix);
        if (pos < 0) continue;
        var m = /^[A-Za-z0-9_-]+/.exec(sel.slice(pos + 1));
        if (m) return m[0];
      }
    }
  } catch (e) {}
  return null;
}
function playClasses() {
  if (state.playCls) return state.playCls;
  state.playCls = {
    coverCurrent: cssClassByPrefix('PlayButtonWithCover_root_current') || 'PlayButtonWithCover_root_current__2QYEm',
    coverPlaying: cssClassByPrefix('PlayButtonWithCover_root_playing') || 'PlayButtonWithCover_root_playing__tAgph',
    animStop: cssClassByPrefix('PlayingAnimation_root_stopAnimation') || 'PlayingAnimation_root_stopAnimation__qOw_g',
    animRoot: cssClassByPrefix('PlayingAnimation_root__') || 'PlayingAnimation_root__YrWz7',
    animWrap: cssClassByPrefix('PlayButtonWithCover_playingAnimation') || 'PlayButtonWithCover_playingAnimation__HWuOW'
  };
  return state.playCls;
}
function applyPlayingRow(row, id) {
  if (!row) return;
  var cls = playClasses();
  var current = !!(id && state.currentId && String(id) === String(state.currentId));
  var playing = current && !!state.isPlaying;
  try {
    var cover = row.querySelector('[data-test-id="PLAY_BUTTON_WITH_COVER"]');
    if (cover) {
      cover.classList.toggle(cls.coverCurrent, current);
      cover.classList.toggle(cls.coverPlaying, playing);
    }
    var anim = row.querySelector(PLAYING_NODE);
    if (anim) {
      if (!anim.classList.contains(cls.animRoot)) anim.classList.add(cls.animRoot);
      if (!anim.classList.contains(cls.animWrap)) anim.classList.add(cls.animWrap);
      anim.classList.toggle(cls.animStop, !playing);
    }
    /* Нативная обложка меняет саму кнопку, а не только классы: у играющего
       текущего трека это PAUSE_BUTTON с иконкой паузы, у остановленного —
       PLAY_BUTTON с иконкой play. Копируем это поведение один в один. */
    var btn = row.querySelector('[data-test-id="PLAY_BUTTON"], [data-test-id="PAUSE_BUTTON"]');
    if (btn) {
      var wantPause = playing;
      var testId = wantPause ? 'PAUSE_BUTTON' : 'PLAY_BUTTON';
      var label = wantPause ? 'Пауза' : 'Воспроизведение';
      if (btn.getAttribute('data-test-id') !== testId) btn.setAttribute('data-test-id', testId);
      if (btn.getAttribute('aria-label') !== label) btn.setAttribute('aria-label', label);
      var use = btn.querySelector('use');
      if (use) {
        var href = '/icons/sprite.svg#' + (wantPause ? 'pause_filled_xs' : 'play_filled_xs');
        if ((use.getAttribute('href') || use.getAttribute('xlink:href')) !== href) {
          use.setAttribute('href', href);
          try { use.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', href); } catch (e2) { use.setAttribute('xlink:href', href); }
        }
      }
    }
  } catch (e) {}
}
function applyPlayingRows() {
  var section = document.getElementById('psfav-collection');
  if (!section) return;
  var rows = section.querySelectorAll('[data-psfav-row="1"]');
  for (var i = 0; i < rows.length; i++) {
    applyPlayingRow(rows[i], rows[i].getAttribute('data-pulsesync-track-id'));
  }
}
function setPlayingState(value) {
  var next = value === true;
  if (state.isPlaying !== next) state.isPlaying = next;
  applyPlayingRows();
}
function refreshPlayingState(force) {
  if (!active) return;
  var now = Date.now();
  if (!force && now - state.lastPlayProbe < 1200) return;
  state.lastPlayProbe = now;
  var c = api && api.client;
  if (!c || typeof c.isPlaying !== 'function') return;
  try {
    var res = c.isPlaying();
    if (res && typeof res.then === 'function') {
      res.then(function (v) { if (active) setPlayingState(v); }).catch(function () {});
    } else {
      setPlayingState(res);
    }
  } catch (e) {}
}
function pickTemplateRow(likes) {
  var rows = likes ? likes.querySelectorAll('[data-test-id="TRACK_PLAYLIST"]') : [];
  var fallback = rows[0] || null;
  for (var i = 0; i < rows.length; i++) {
    var id = rows[i].getAttribute('data-pulsesync-track-id');
    if (!id) continue;
    if (state.currentId && String(id) === String(state.currentId)) continue;
    return rows[i];
  }
  return fallback;
}
function cleanRowTemplate(row) {
  if (!row) return row;
  stripPlayingState(row);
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
  btn.removeAttribute('data-psfav-heart');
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
  else if (document.getElementById('psfav-placeholder')) updatePlaceholderHeight();
  try {
    applyFavPageParity();
    ensureDesktopBarStar();
    ensureVibeBarStar();
    ensureRowStars();
    ensureCollectionBlock();
    if (isCollectionPage()) { refreshPlayingState(); applyPlayingRows(); }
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
      var own = n.id === 'psfav-collection' || n.id === 'psfav-placeholder' || n.id === 'psfav-toast' ||
        (n.hasAttribute && n.hasAttribute('data-psstar')) ||
        (n.classList && n.classList.contains('psfav-menu'));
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
    state.downloadedIconTpl = null;
    cleanOldKeys();
    readCreds();
    loadMetaCache();
    try { await resolveKind(); } catch (e) {}
    try { await reloadPlaylist(); } catch (e) {}
    try { await loadLikes(true); } catch (e) {}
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
    var reloadId = window.setInterval(function () {
      if (!active || document.hidden) return;
      reloadPlaylist();
      loadLikes(true);
    }, REFRESH_MS);
    var onResize = function () { sizeGen++; state.rowStarSize = null; state.rowStarRight = null; scheduleScan(); };
    var onVisible = function () {
      if (document.visibilityState !== 'visible') return;
      if (Date.now() - state.lastReload > REFRESH_MS) reloadPlaylist();
      loadLikes(true);
      refreshPlayingState(true);
      scheduleScan();
    };
    var onScroll = function () { scheduleScan(120); };
    window.addEventListener('resize', onResize);
    window.addEventListener('scroll', onScroll, true);
    document.addEventListener('visibilitychange', onVisible);
    var offTrack = null;
    var offPlay = null;
    var applyTrack = function (track) {
      if (track && track.id) {
        var nextId = String(track.id);
        if (state.currentId !== nextId) {
          state.currentId = nextId;
          applyPlayingRows();
        }
      }
      refreshPlayingState(true);
    };
    try {
      var seed = api.client.getCurrentTrack();
      if (seed && typeof seed.then === 'function') seed.then(applyTrack).catch(function () {});
      else applyTrack(seed);
    } catch (e) {}
    try {
      offTrack = api.client.onCurrentTrackChange(function (track) { applyTrack(track); scheduleScan(); });
    } catch (e) {}
    /* Плеер сообщает о старте/паузе и смене трека — сразу красим строки блока,
       не дожидаясь двухсекундного скана. */
    try {
      if (typeof api.client.onPlayerSnapshotChange === 'function') {
        offPlay = api.client.onPlayerSnapshotChange(function (snap) {
          if (!active) return;
          if (snap && typeof snap === 'object') {
            if (snap.track && snap.track.id) applyTrack(snap.track);
            if (typeof snap.isPlaying === 'boolean') setPlayingState(snap.isPlaying);
            else refreshPlayingState(true);
            applyPlayingRows();
          } else {
            refreshPlayingState(true);
          }
        });
      }
    } catch (e) {}
    refreshPlayingState(true);
    /* Клик по нативному сердечку (в блоке «Мне нравится», на странице плейлиста,
       в панели плеера) меняет лайк. Сразу ставим оптимистичное значение и
       перекрашиваем все сердечки, затем сверяемся с сервером. */
    var onHeartClick = function (ev) {
      var t = ev.target;
      if (!t || !t.closest) return;
      var heart = t.closest('[data-test-id="LIKE_BUTTON"]');
      if (!heart) return;
      if (heart.closest('#psfav-collection') || heart.getAttribute('data-psfav-heart') === '1') return;
      if (isPlaylistLikeHeart(heart)) return;
      var id = heartTrackId(heart);
      if (!id) return;
      var cur = isLikedId(id);
      if (cur === null) cur = heart.getAttribute('aria-pressed') === 'true';
      var want = !cur;
      likeOverrides[id] = want;
      paintRowHearts();
      window.setTimeout(function () {
        if (active) reconcileLike(id, want, 4);
      }, 1500);
    };
    document.addEventListener('click', onHeartClick, true);
    var offRoute = null;
    try {
      if (api.router && typeof api.router.onChange === 'function') {
        offRoute = api.router.onChange(function () {
          psfavCloseMenu();
          loadLikes(true);
          scheduleScan(0);
        });
      }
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
      psfavCloseMenu();
      dropPlaceholder();
      var ownBlock = document.getElementById('psfav-collection');
      if (ownBlock && ownBlock.parentNode) ownBlock.parentNode.removeChild(ownBlock);
      var ownToast = document.getElementById('psfav-toast');
      if (ownToast && ownToast.parentNode) ownToast.parentNode.removeChild(ownToast);
      window.clearInterval(scanId);
      window.clearInterval(reloadId);
      window.removeEventListener('resize', onResize);
      window.removeEventListener('scroll', onScroll, true);
      document.removeEventListener('visibilitychange', onVisible);
      if (offTrack) offTrack();
      if (offPlay) { try { offPlay(); } catch (e) {} }
      if (offRoute) { try { offRoute(); } catch (e) {} }
      document.removeEventListener('click', onHeartClick, true);
      Array.prototype.forEach.call(document.querySelectorAll('[data-psstar="1"]'), function (b) { b.remove(); });
      Array.prototype.forEach.call(document.querySelectorAll('[data-test-id="TRACK_PLAYLIST"]'), function (row) { try { delete row.__psstarStar; } catch (e) { row.__psstarStar = null; } });
      Array.prototype.forEach.call(document.querySelectorAll('[data-test-id="VIBE_PLAYERBAR"] button[aria-label="Выбор устройства"]'), function (c) { c.style.display = ''; });
      try { delete window.__psstar; } catch (e) { window.__psstar = null; }
      state.lockId = null;
      state.busy = {};
    };
  }
});
/* Регистрация через очередь нужна только web-аддону в изолированном мире.
   Здесь скрипт исполняется в main world, поэтому активируем его напрямую
   (см. psfavBoot в конце файла). */
/* ---------------- collection block: «Избранное» ---------------- */
function favHref() {
  return state.uuid ? '/playlists?playlistUuid=' + state.uuid : '/collection';
}
function isCollectionPage() {
  return location.pathname === '/collection' || location.pathname.indexOf('/collection/') === 0;
}
/* Страница плейлиста «Избранное» должна выглядеть как «Мне нравится»:
   у любимого плейлиста приложение скрывает шестерёнки обычного плейлиста
   (лайк плейлиста, закреп, трейлер, загрузку трека, правку обложки/названия/
   описания), а строку «обновил плейлист» заменяет на имя владельца. */
function isFavPlaylistPage() {
  if (!state.uuid) return false;
  if (location.pathname === '/playlists/' + state.uuid) return true;
  if (location.pathname === '/playlists' && location.search.indexOf('playlistUuid=' + state.uuid) >= 0) return true;
  return false;
}
function syncFavPageClass() {
  var on = isFavPlaylistPage();
  try {
    var root = document.documentElement;
    if (on) root.classList.add('psfav-mirror-likes');
    else root.classList.remove('psfav-mirror-likes');
  } catch (e) {}
  return on;
}
/* На странице «Избранного» оставляем в строке только имя владельца:
   убираем «/ создано …», «обновил плейлист …» и счётчик с длительностью. */
function mirrorLikesMeta() {
  if (!isFavPlaylistPage()) return;
  try {
    var el = document.querySelector('[data-test-id="PLAYLIST_HEADER_UPDATED_TEXT"]');
    if (!el) return;
    var txt = String(el.textContent || '').replace(/\s+/g, ' ').trim();
    if (!txt) return;
    var owner = txt.split(/\s+(?:обновил(?:а|и)?\s+плейлист|\/\s*создано|•)/i)[0].trim();
    if (!owner) return;
    if (txt !== owner) el.textContent = owner;
  } catch (e) {}
}
function applyFavPageParity() {
  if (!syncFavPageClass()) return;
  mirrorLikesMeta();
}
function pluralRu(n, one, few, many) {
  var m10 = n % 10, m100 = n % 100;
  if (m10 === 1 && m100 !== 11) return one;
  if (m10 >= 2 && m10 <= 4 && (m100 < 10 || m100 >= 20)) return few;
  return many;
}
function pluralTracks(n) {
  return pluralRu(n, 'трек', 'трека', 'треков');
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
  if (!state.uuid) {
    resolveKind().then(function () { if (active && state.uuid) openPlaylistPage(); });
    return;
  }
  var href = favHref();
  try {
    if (api && api.router && typeof api.router.navigate === 'function') { api.router.navigate(href); return; }
  } catch (e) { warn('openPlaylistPage router', e); }
  try {
    var r = window.next && window.next.router;
    if (r && typeof r.push === 'function') { r.push(href); return; }
  } catch (e1) { warn('openPlaylistPage next', e1); }
  try {
    var links = document.querySelectorAll('a[href]');
    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      if (a.closest && a.closest('#psfav-collection')) continue;
      var linkHref = a.getAttribute('href') || '';
      if (linkHref.indexOf(state.uuid) < 0) continue;
      a.click();
      return;
    }
  } catch (e2) { warn('openPlaylistPage link', e2); }
  try { window.location.href = href; } catch (e3) {}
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
    /* API отдаёт contentWarning: 'explicit' только у треков 18+. */
    explicit: t.explicit === true || t.contentWarning === 'explicit',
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
    var id = String(ids[i]);
    var m = state.meta[id];
    if (force || !m || !m.title || !m.coverUri || !m.artists || !m.artists.length || typeof m.explicit !== 'boolean') missing.push(id);
  }
  if (!missing.length) return;
  fetchTracksMeta(missing).then(function (metas) {
    if (!active) return;
    (metas || []).forEach(function (t) {
      if (t && t.id) { state.meta[String(t.id)] = metaSlim(t) || t; warmCover(t.coverUri); }
    });
    saveMetaCache();
    var section = document.getElementById('psfav-collection');
    if (section) {
      /* Перестраиваем не только сердечки: после догрузки метаданных
         обновляются отметки 18+ и ссылки на исполнителей. */
      fillCollectionSection(section, ids);
      applyBlockLikes(section, ids);
    } else if (isCollectionPage()) ensureCollectionBlock();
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
/* ---- действия строки: то же, что делает нативная строка ---- */
function psApi() {
  try { return window.pulsesyncApi || null; } catch (e) { return null; }
}
function queueMeta(item) {
  return (item && item.entity && item.entity.entityData && item.entity.entityData.meta) || null;
}
function queueIds(q) {
  var ids = [];
  for (var i = 0; i < (q || []).length; i++) {
    var m = queueMeta(q[i]);
    if (m && m.id != null) ids.push(String(m.id));
  }
  return ids;
}
/* Очередь «Избранного» повторяет порядок плейлиста. Сверяем начало очереди
   с первыми треками плейлиста: так отличаем контекст «Избранного» от альбома
   или случайной подборки. */
function queueIsFavorites(q) {
  var ids = queueIds(q);
  if (ids.length < 5 || !state.order.length) return false;
  var n = Math.min(ids.length, state.order.length, 12);
  for (var i = 0; i < n; i++) if (ids[i] !== state.order[i]) return false;
  return true;
}
function queueHasTrack(q, trackId) {
  var target = String(trackId);
  var ids = queueIds(q);
  for (var i = 0; i < ids.length; i++) if (ids[i] === target) return true;
  return false;
}
function psDelay(ms) {
  return new Promise(function (resolve) { window.setTimeout(resolve, ms); });
}
/* После смены контекста (чужой плейлист → «Избранное») приложение иногда
   оставляет выбранный трек на паузе: playTrackById() меняет текущий трек,
   но воспроизведение не стартует. Проверяем и дожимаем play(). */
async function psCurrentIs(c, trackId) {
  var cur = null;
  try { cur = c.getCurrentTrack(); } catch (e) { cur = null; }
  if (cur && typeof cur.then === 'function') {
    try { cur = await cur; } catch (e) { cur = null; }
  }
  return !!(cur && cur.id != null && String(cur.id) === String(trackId));
}
async function psEnsurePlaying(c, trackId, token) {
  for (var i = 0; i < 10 && token === state.playToken; i++) {
    if (!(await psCurrentIs(c, trackId))) { await psDelay(150); continue; }
    var playing = null;
    try { playing = c.isPlaying(); } catch (e) { playing = null; }
    if (playing && typeof playing.then === 'function') {
      try { playing = await playing; } catch (e) { playing = null; }
    }
    if (playing) { setPlayingState(true); return true; }
    try { await c.play(); } catch (e) { warn('playAfterSwitch', e); }
    await psDelay(180);
  }
  return false;
}
/* Запуск из блока «Избранное» должен идти в контексте плейлиста, иначе
   следующий трек выбирается приложением из чужой очереди. Контекст
   создаём один раз, затем просто переключаем трек внутри него. */
async function psPlayInFavorites(trackId, albumId) {
  var c = (api && api.client) || null;
  if (!c || typeof c.playTrackById !== 'function') return;
  var token = ++state.playToken;
  var q = null;
  var switched = false;
  try { q = await c.getQueue(); } catch (e) { q = null; }
  if (token !== state.playToken) return;
  if (!state.kind || !state.uuid) { try { await resolveKind(); } catch (e) {} }
  if (token !== state.playToken) return;
  if (!queueIsFavorites(q) && state.kind && state.uid) {
    switched = true;
    try {
      if (typeof c.playPlaylistById === 'function') {
        await c.playPlaylistById(state.uid + ':' + state.kind, state.uuid ? { uuid: state.uuid } : undefined);
      }
    } catch (e) { warn('playPlaylistById', e); }
    for (var i = 0; i < 24 && token === state.playToken; i++) {
      await psDelay(120);
      try { q = await c.getQueue(); } catch (e) { q = null; }
      if (queueIsFavorites(q) && queueHasTrack(q, trackId)) break;
    }
  }
  if (token !== state.playToken) return;
  try {
    if (queueHasTrack(q, trackId)) await c.playTrackById(String(trackId));
    else if (albumId) await c.playTrackById(String(trackId), { albumId: String(albumId) });
    else await c.playTrackById(String(trackId));
    if (switched) await psEnsurePlaying(c, trackId, token);
    if (typeof c.refreshPlayerBar === 'function') { try { c.refreshPlayerBar(); } catch (e) {} }
  } catch (e) { warn('playTrackById', e); }
}
function psPlayTrack(trackId, albumId) {
  if (!api || !api.client) return false;
  state.currentId = String(trackId);
  setPlayingState(true);
  psPlayInFavorites(trackId, albumId);
  return true;
}
/* Пауза текущего трека. Приложение останавливает воспроизведение не сразу,
   поэтому повторяем вызов, пока isPlaying не станет false. */
function psPauseCurrent() {
  var c = (api && api.client) || null;
  if (!c || typeof c.pause !== 'function') return false;
  setPlayingState(false);
  var token = ++state.playToken;
  var attempt = 0;
  var tick = function () {
    if (token !== state.playToken) return;
    try { c.pause(); } catch (e) { warn('pause', e); }
    attempt++;
    if (attempt >= 8) { refreshPlayingState(true); return; }
    window.setTimeout(function () {
      if (token !== state.playToken) return;
      try {
        var res = c.isPlaying();
        if (res && typeof res.then === 'function') {
          res.then(function (v) { if (v) tick(); else setPlayingState(false); }).catch(function () {});
        } else if (res) {
          tick();
        } else {
          setPlayingState(false);
        }
      } catch (e) {}
    }, 280);
  };
  tick();
  return true;
}
function psResumeCurrent() {
  var c = (api && api.client) || null;
  if (!c || typeof c.play !== 'function') return false;
  setPlayingState(true);
  try { c.play(); } catch (e) { warn('play', e); }
  window.setTimeout(function () { refreshPlayingState(true); }, 450);
  return true;
}
/* likes через публичный API Яндекса: не зависит от контекста плеера */
async function apiSetLiked(trackId, want) {
  if (!readCreds() || !state.uid) return false;
  var action = want ? 'add-multiple' : 'remove';
  var path = '/users/' + state.uid + '/likes/tracks/' + action;
  try {
    var res = await apiFetch(path, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ 'track-ids': String(trackId) })
    });
    if (res && res.ok) return true;
    warn('apiSetLiked status', res && res.status);
  } catch (e) { warn('apiSetLiked', e); }
  return false;
}
async function apiTrackLiked(trackId) {
  try {
    var metas = await fetchTracksMeta([String(trackId)]);
    var t = metas && metas[0];
    if (t && typeof t.liked === 'boolean') return t.liked;
  } catch (e) { warn('apiTrackLiked', e); }
  return null;
}
function paintHeart(heart, liked) {
  if (!heart) return;
  var want = !!liked;
  var href = '/icons/sprite.svg#' + (want ? 'liked_xxs' : 'like_xxs');
  var use = heart.querySelector('use');
  var pressed = heart.getAttribute('aria-pressed') === (want ? 'true' : 'false');
  var iconOk = !use || use.getAttribute('xlink:href') === href || use.getAttribute('href') === href;
  if (pressed && iconOk) return;
  heart.setAttribute('aria-pressed', want ? 'true' : 'false');
  heart.setAttribute('aria-label', want ? 'Убрать из «Мне нравится»' : 'Добавить в «Мне нравится»');
  if (use) use.setAttribute('xlink:href', href);
}
function reconcileLike(id, want, attempts) {
  if (!active) { delete likeOverrides[id]; return; }
  var finish = function () { delete likeOverrides[id]; paintRowHearts(); };
  loadLikes(true).then(function () {
    var v = !!state.likesIds[id];
    if (v === want || attempts <= 0) { finish(); return; }
    window.setTimeout(function () { reconcileLike(id, want, attempts - 1); }, 1500);
  }, function () { finish(); });
}
/* Лайк применяется не мгновенно: держим локальный override до тех пор, пока приложение
   само не подтвердит новое состояние через isTrackLiked. */
async function toggleHeart(heart, trackId) {
  var id = String(trackId);
  var cur = isLikedId(id);
  if (cur === null) cur = heart.getAttribute('aria-pressed') === 'true';
  var want = !cur;
  likeOverrides[id] = want;
  paintRowHearts();
  paintHeart(heart, want);
  bumpLikesHeader(want ? 1 : -1);
  var ok = await apiSetLiked(id, want);
  if (!ok) {
    delete likeOverrides[id];
    paintRowHearts();
    paintHeart(heart, !want);
    bumpLikesHeader(want ? -1 : 1);
    try { if (api && api.notifications && api.notifications.error) api.notifications.error('Не удалось изменить лайк'); } catch (e) {}
    return;
  }
  window.setTimeout(function () { reconcileLike(id, want, 5); }, 1500);
  try { var c = api && api.client; if (c && typeof c.refreshPlayerBar === 'function') c.refreshPlayerBar(); } catch (e) {}
}
function navTo(href) {
  if (!href) return;
  try { if (api && api.router && typeof api.router.navigate === 'function') { api.router.navigate(href); return; } } catch (e) {}
  try { window.location.href = href; } catch (e) {}
}
/* Панель «Трек» — внутреннее состояние приложения. Из main world доступен
   корневой store (находим его через React-fiber): track.open({trackId, albumId})
   открывает панель, не меняя маршрут. Позади остаётся текущая страница —
   ровно как при клике по нативной строке «Мне нравится». */
function psfavFindRootStore() {
  if (state.rootStore && state.rootStore.track && typeof state.rootStore.track.open === 'function') {
    return state.rootStore;
  }
  try {
    var el = document.querySelector('main') || document.body;
    if (!el) return null;
    var keys = Object.keys(el);
    var fiberKey = null;
    for (var i = 0; i < keys.length; i++) {
      if (keys[i].indexOf('__reactFiber$') === 0) { fiberKey = keys[i]; break; }
    }
    if (!fiberKey) return null;
    var top = el[fiberKey];
    var guard = 0;
    while (top && top.return && guard++ < 200) top = top.return;
    if (!top) return null;
    var found = null;
    var check = function (o) {
      if (found || !o || typeof o !== 'object') return;
      try {
        var names = Object.getOwnPropertyNames(o);
        if (names.indexOf('collection') >= 0 && names.indexOf('sonataState') >= 0 && names.indexOf('track') >= 0) found = o;
      } catch (e) {}
    };
    var visit = function (f, depth) {
      if (!f || found || depth > 220) return;
      check(f.memoizedProps);
      var s = f.memoizedState, h = 0;
      while (s && h < 25) { check(s.memoizedState); s = s.next; h++; }
      visit(f.child, depth + 1);
      visit(f.sibling, depth);
    };
    visit(top, 0);
    if (found) state.rootStore = found;
    return found;
  } catch (e) { warn('findRootStore', e); return null; }
}
function openTrackPanel(href) {
  if (!href) return false;
  var tm = /[?&]trackId=(\d+)/.exec(href) || /^\/track\/(\d+)/.exec(href);
  var am = /[?&]albumId=(\d+)/.exec(href);
  if (tm && am) {
    var store = psfavFindRootStore();
    if (store && store.track && typeof store.track.open === 'function') {
      try {
        store.track.open({ trackId: tm[1], albumId: Number(am[1]) });
        return true;
      } catch (e) { warn('track.open', e); }
    }
  }
  /* Без альбома store не умеет открыть панель: ведём на страницу трека,
     чтобы позади панели не оказывалась чужая страница альбома. */
  navTo(tm ? '/track/' + tm[1] : href);
  return false;
}
/* ---- собственное «…» меню строки (нативное из аддона недоступно) ---- */
var psfavMenu = null;
var psfavSubmenu = null;
var psfavSubmenuAnchor = null;
var psfavSubmenuTimer = null;
function psfavCloseSubmenu() {
  if (psfavSubmenuTimer) { window.clearTimeout(psfavSubmenuTimer); psfavSubmenuTimer = null; }
  if (psfavSubmenuAnchor) {
    try { psfavSubmenuAnchor.setAttribute('aria-expanded', 'false'); } catch (e) {}
  }
  if (psfavSubmenu && psfavSubmenu.parentNode) psfavSubmenu.parentNode.removeChild(psfavSubmenu);
  psfavSubmenu = null;
  psfavSubmenuAnchor = null;
}
function psfavCloseMenu() {
  psfavCloseSubmenu();
  if (psfavMenu && psfavMenu.parentNode) psfavMenu.parentNode.removeChild(psfavMenu);
  psfavMenu = null;
  document.removeEventListener('click', psfavDocClick, true);
  document.removeEventListener('keydown', psfavEsc, true);
  window.removeEventListener('scroll', psfavOnScroll, true);
}
/* Прокрутка страницы закрывает меню, но прокрутка самого меню или
   подменю (длинный список плейлистов) — нет. */
function psfavOnScroll(ev) {
  if (!psfavMenu) return;
  var t = ev.target;
  if (t && t.nodeType === 1 && (psfavMenu.contains(t) || (psfavSubmenu && psfavSubmenu.contains(t)))) return;
  psfavCloseMenu();
}
function psfavDocClick(ev) {
  if (!psfavMenu) return;
  if (psfavMenu.contains(ev.target)) return;
  if (psfavSubmenu && psfavSubmenu.contains(ev.target)) return;
  if (psfavMenu.__psfavAnchor && psfavMenu.__psfavAnchor.contains(ev.target)) return;
  psfavCloseMenu();
}
function psfavEsc(ev) {
  if (ev.key !== 'Escape') return;
  if (psfavSubmenu) { psfavCloseSubmenu(); return; }
  psfavCloseMenu();
}
function psfavMenuIcon(name, cls) {
  var svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', cls || 'psfav-menu-icon');
  svg.setAttribute('width', '20');
  svg.setAttribute('height', '20');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-hidden', 'true');
  if (name === 'star') {
    var p = document.createElementNS(SVG_NS, 'path');
    p.setAttribute('d', STAR_D);
    p.setAttribute('fill', 'currentColor');
    p.setAttribute('stroke', 'none');
    svg.appendChild(p);
  } else {
    var href = '/icons/sprite.svg#' + name;
    var use = document.createElementNS(SVG_NS, 'use');
    use.setAttribute('href', href);
    try { use.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', href); } catch (e) { use.setAttribute('xlink:href', href); }
    svg.appendChild(use);
  }
  return svg;
}
function psfavMenuItem(label, fn, icon, opts) {
  opts = opts || {};
  var b = document.createElement('button');
  b.type = 'button';
  b.className = 'psfav-menu-item';
  b.setAttribute('role', opts.role || 'menuitem');
  b.setAttribute('tabindex', '-1');
  b.setAttribute('aria-live', 'off');
  b.setAttribute('aria-busy', 'false');
  if (opts.testId) b.setAttribute('data-test-id', opts.testId);
  if (opts.checked != null) b.setAttribute('aria-checked', opts.checked ? 'true' : 'false');
  if (icon) b.appendChild(psfavMenuIcon(icon));
  var span = document.createElement('span');
  span.className = 'psfav-menu-label';
  span.textContent = label;
  b.appendChild(span);
  if (opts.arrow) b.appendChild(psfavMenuIcon('arrowRight_xxs', 'psfav-menu-arrow'));
  b.addEventListener('click', function (ev) {
    ev.preventDefault();
    ev.stopPropagation();
    if (opts.stayOpen) { try { fn(); } catch (e) { warn('fav-menu', e); } return; }
    psfavCloseMenu();
    try { fn(); } catch (e) { warn('fav-menu', e); }
  });
  return b;
}
function psfavOpenSubmenu(anchor, entries) {
  if (!entries || !entries.length) return;
  if (psfavSubmenu && psfavSubmenuAnchor === anchor) return;
  psfavCloseSubmenu();
  var menu = document.createElement('div');
  menu.className = 'psfav-menu psfav-submenu';
  menu.setAttribute('role', 'menu');
  menu.__psfavAnchor = anchor;
  entries.forEach(function (e) {
    if (!e) return;
    menu.appendChild(psfavMenuItem(e.label, e.action, e.icon, {
      role: e.role, checked: e.checked, testId: e.testId
    }));
  });
  document.body.appendChild(menu);
  var r = anchor.getBoundingClientRect();
  var w = menu.offsetWidth, h = menu.offsetHeight;
  var x = r.right + 3;
  if (x + w > window.innerWidth - 8) x = Math.max(8, r.left - w - 3);
  var y = Math.max(8, Math.min(r.top, window.innerHeight - h - 8));
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  psfavSubmenu = menu;
  psfavSubmenuAnchor = anchor;
  anchor.setAttribute('aria-expanded', 'true');
  menu.addEventListener('mouseenter', function () {
    menu.__hover = true;
    if (psfavSubmenuTimer) { window.clearTimeout(psfavSubmenuTimer); psfavSubmenuTimer = null; }
  });
  menu.addEventListener('mouseleave', function () {
    menu.__hover = false;
    psfavSubmenuTimer = window.setTimeout(function () {
      if (psfavSubmenu === menu && !menu.__hover) psfavCloseSubmenu();
    }, 220);
  });
}
function psfavMenuNested(label, icon, entriesFn, testId) {
  var b = psfavMenuItem(label, function () { psfavOpenSubmenu(b, entriesFn()); }, icon, {
    arrow: true, stayOpen: true, testId: testId
  });
  b.setAttribute('aria-haspopup', 'menu');
  b.setAttribute('aria-expanded', 'false');
  b.addEventListener('mouseenter', function () {
    if (psfavSubmenu && psfavSubmenuAnchor !== b) psfavCloseSubmenu();
    var entries = entriesFn();
    if (entries && entries.length) psfavOpenSubmenu(b, entries);
  });
  b.addEventListener('mouseleave', function () {
    if (!psfavSubmenu || psfavSubmenuAnchor !== b) return;
    if (psfavSubmenuTimer) window.clearTimeout(psfavSubmenuTimer);
    psfavSubmenuTimer = window.setTimeout(function () {
      if (psfavSubmenu && psfavSubmenuAnchor === b && !psfavSubmenu.__hover) psfavCloseSubmenu();
    }, 220);
  });
  return b;
}
function psfavCopyRaw(text) {
  var ok = false;
  try {
    var ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
    document.body.appendChild(ta);
    ta.select();
    ok = document.execCommand('copy');
    document.body.removeChild(ta);
  } catch (e) {}
  if (!ok) {
    try { if (navigator.clipboard && navigator.clipboard.writeText) { navigator.clipboard.writeText(text); ok = true; } } catch (e2) {}
  }
  return ok;
}
/* Тост приложения (api.toasts) выглядит иначе, чем тост Яндекс Музыки,
   поэтому для действий строки рисуем такой же зелёный тост в правом нижнем
   углу: метрики сняты с нативного «Скопировано: …». */
function psfavToast(text) {
  try {
    var prev = document.getElementById('psfav-toast');
    if (prev && prev.parentNode) prev.parentNode.removeChild(prev);
    var el = document.createElement('div');
    el.id = 'psfav-toast';
    el.textContent = text;
    el.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:10000;' +
      'background-color:rgb(76,175,80);color:#fff;font-size:14px;font-weight:400;' +
      'line-height:21px;font-family:"YS Text",sans-serif;border-radius:4px;' +
      'padding:12px 24px;box-shadow:0 2px 8px rgba(0,0,0,.3);' +
      'pointer-events:none;transition:opacity .2s';
    document.body.appendChild(el);
    setTimeout(function () {
      el.style.opacity = '0';
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
    }, 3200);
  } catch (e) {}
}
function psfavCopyText(text) {
  var ok = psfavCopyRaw(text);
  psfavToast(ok ? 'Ссылка скопирована' : 'Не удалось скопировать ссылку');
  return ok;
}
/* Нативная кнопка «Копировать название трека» кладёт в буфер
   «Артист - Название» и показывает зелёный тост с этим текстом. */
function psfavCopyTitle(text) {
  var ok = psfavCopyRaw(text);
  psfavToast(ok ? 'Скопировано: ' + text : 'Не удалось скопировать название');
  return ok;
}
/* Нативная кнопка «Скачать обложку» открывает системный диалог сохранения
   с именем «Артист - Название.jpg». Повторяем это через File System Access API. */
function psfavBlobToJpeg(blob) {
  return new Promise(function (resolve, reject) {
    var src = URL.createObjectURL(blob);
    var img = new Image();
    img.onload = function () {
      try {
        var canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 400;
        canvas.height = img.naturalHeight || 400;
        canvas.getContext('2d').drawImage(img, 0, 0);
        canvas.toBlob(function (out) {
          URL.revokeObjectURL(src);
          if (out) resolve(out); else reject(new Error('toBlob'));
        }, 'image/jpeg', 0.92);
      } catch (e) {
        URL.revokeObjectURL(src);
        reject(e);
      }
    };
    img.onerror = function () { URL.revokeObjectURL(src); reject(new Error('cover load')); };
    img.src = src;
  });
}
function psfavSaveCover(track, names) {
  var url = coverSrc(track && track.coverUri, '400x400');
  if (!url) { psfavToast('Не удалось сохранить обложку'); return false; }
  var base = ((names ? names + ' - ' : '') + ((track && track.title) || 'Обложка'))
    .replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim();
  var fileName = (base || 'Обложка') + '.jpg';
  function fail() { psfavToast('Не удалось сохранить обложку'); }
  function write(handle) {
    var getter = (api && api.net && typeof api.net.fetch === 'function') ? api.net.fetch.bind(api.net) : window.fetch.bind(window);
    getter(url).then(function (res) {
      if (!res || !res.ok) throw new Error('HTTP ' + (res && res.status));
      return res.blob();
    }).then(psfavBlobToJpeg).then(function (jpeg) {
      return handle.createWritable().then(function (w) {
        return w.write(jpeg).then(function () { return w.close(); });
      });
    }).then(function () { psfavToast('Обложка сохранена'); }).catch(fail);
  }
  try {
    if (typeof window.showSaveFilePicker === 'function') {
      window.showSaveFilePicker({
        suggestedName: fileName,
        types: [{ description: 'Изображения', accept: { 'image/jpeg': ['.jpg', '.jpeg'] } }]
      }).then(write).catch(function (err) {
        if (err && err.name === 'AbortError') return;
        fail();
      });
      return true;
    }
  } catch (e) { warn('showSaveFilePicker', e); }
  fail();
  return false;
}
function psPlayVibe(trackId) {
  var c = api && api.client;
  try {
    if (c && typeof c.playVibe === 'function') { c.playVibe({ seeds: [String(trackId)] }); return true; }
    var p = psApi();
    if (p && typeof p.playVibe === 'function') { p.playVibe({ seeds: [String(trackId)] }); return true; }
  } catch (e) { warn('playVibe', e); }
  return false;
}
function psQueueTrack(trackId, albumId, next) {
  var c = api && api.client;
  if (!c || typeof c.addTrackToQueueById !== 'function') return false;
  try {
    var opts = { albumId: albumId ? String(albumId) : undefined };
    if (next) opts.position = 'next';
    c.addTrackToQueueById(String(trackId), opts);
    return true;
  } catch (e) { warn('addTrackToQueueById', e); return false; }
}
function psDislikeTrack(trackId, albumId) {
  var c = api && api.client;
  if (!c || typeof c.dislikeTrack !== 'function') return false;
  try { c.dislikeTrack(String(trackId), { albumId: albumId ? String(albumId) : undefined }); return true; } catch (e) { warn('dislikeTrack', e); return false; }
}
function psDownloadTrack(trackId, fileMode) {
  try {
    if (!api || !api.downloads || typeof api.downloads.track !== 'function') return false;
    api.downloads.track(String(trackId), { mode: fileMode ? 'file' : 'offline' }).then(function () {
      try { if (api.toasts && api.toasts.show) api.toasts.show(fileMode ? 'Скачивание в файл начато' : 'Загрузка начата'); } catch (e) {}
    }).catch(function () {
      try { if (api.toasts && api.toasts.show) api.toasts.show('Не удалось начать скачивание'); } catch (e) {}
    });
    return true;
  } catch (e) { warn('downloads.track', e); return false; }
}
/* Список своих плейлистов для подменю «Добавить в плейлист». Кэшируем,
   чтобы меню открывалось без задержки. */
function psfavLoadPlaylists(force) {
  if (!readCreds()) return Promise.resolve([]);
  if (state.playlistsCache && !force) return Promise.resolve(state.playlistsCache);
  if (state.playlistsLoading) return state.playlistsLoading;
  state.playlistsLoading = apiFetch('/users/' + state.uid + '/playlists/list').then(function (res) {
    return res.json();
  }).then(function (json) {
    var list = (json && json.result) || [];
    var own = [];
    for (var i = 0; i < list.length; i++) {
      var p = list[i];
      if (!p || p.kind == null) continue;
      if (p.owner && p.owner.uid != null && String(p.owner.uid) !== String(state.uid)) continue;
      own.push(p);
    }
    state.playlistsCache = own;
    return own;
  }).catch(function (e) { warn('playlists.list', e); return []; }).then(function (v) {
    state.playlistsLoading = null;
    return v;
  });
  return state.playlistsLoading;
}
function psfavFetchFullTrack(id) {
  return fetchTracksMeta([String(id)]).then(function (list) {
    return (list && list[0]) || null;
  }).catch(function () { return null; });
}
/* Снимок трека для моделей приложения: у них строгий набор полей
   (isAvailable/isRemoved/trackSource), которого нет в slim-метаданных. */
function psfavTrackSnapshot(t) {
  if (!t) return null;
  var a0 = t.albums && t.albums[0];
  return {
    id: String(t.id), isAvailable: t.available !== false, isRemoved: false,
    title: t.title || '', trackSource: 'OWN', durationMs: t.durationMs || 0,
    coverUri: t.coverUri || '', albumId: a0 && a0.id,
    albums: a0 ? [{ id: a0.id, title: a0.title || '', isAvailable: true, coverUri: a0.coverUri || '', year: a0.year }] : [],
    artists: (t.artists || []).map(function (a) {
      return { id: String(a.id), name: a.name || '', isAvailable: true, various: false, isComposer: false };
    }),
    contentWarning: t.contentWarning, realId: t.realId, type: t.type || 'music', trackType: t.type || 'music',
    hasLyrics: !!(t.lyricsAvailable || t.hasLyrics), hasSyncLyrics: false,
    trailer: { available: true }, shouldRememberPosition: false, streamProgress: {},
    shortDescription: '', genre: t.genre || null, major: { id: 0, name: '-' }, disclaimers: []
  };
}
function psfavOpenTrailer(id) {
  var store = psfavFindRootStore();
  if (!store || !store.trailer || typeof store.trailer.openTrackTrailer !== 'function') return;
  try { store.trailer.openTrackTrailer(String(id)); } catch (e) { warn('trailer.open', e); }
}
function psfavOpenLyrics(id) {
  psfavFetchFullTrack(id).then(function (t) {
    var store = psfavFindRootStore();
    if (!store || !store.trackLyrics) return;
    var snap = psfavTrackSnapshot(t || state.meta[String(id)]);
    if (!snap) return;
    try {
      store.trackLyrics.setTrack(snap);
      store.trackLyrics.modal.open();
    } catch (e) { warn('trackLyrics', e); }
  });
}
function psfavOpenAbout(id) {
  psfavFetchFullTrack(id).then(function (t) {
    var store = psfavFindRootStore();
    if (!store || !store.currentTrackInfo) return;
    var data = t || state.meta[String(id)];
    if (!data) return;
    try {
      store.currentTrackInfo.setTrack(data);
      store.currentTrackInfo.modal.open();
    } catch (e) { warn('currentTrackInfo', e); }
  });
}
function psfavOpenComplaint(id) {
  var store = psfavFindRootStore();
  if (!store || !store.trackComplaint) return;
  try {
    store.trackComplaint.setTrackId(String(id));
    store.trackComplaint.modal.open();
  } catch (e) { warn('trackComplaint', e); }
}
async function psfavAddTrackToPlaylist(trackId, kind) {
  if (!readCreds() || !state.uid || kind == null) return false;
  try {
    var res = await apiFetch('/users/' + state.uid + '/playlists/' + kind);
    var json = await res.json();
    var p = json && json.result;
    if (!p) throw new Error('no playlist');
    var at = Number(p.trackCount) || 0;
    var post = await apiFetch('/users/' + state.uid + '/playlists/' + kind + '/change-relative', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        diff: JSON.stringify([{ op: 'insert', at: at, tracks: [{ id: String(trackId) }] }]),
        revision: String(p.revision || 0)
      })
    });
    if (post && post.ok) { psfavToast('Добавлено в плейлист'); return true; }
  } catch (e) { warn('addToPlaylist', e); }
  psfavToast('Не удалось добавить в плейлист');
  return false;
}
/* Нативное «Создать плейлист» сразу создаёт публичный плейлист
   «Новый плейлист», кладёт в него трек и открывает его страницу. */
async function psfavCreatePlaylist(ctx) {
  if (!readCreds() || !state.uid) return false;
  try {
    var title = 'Новый плейлист';
    var res = await apiFetch('/users/' + state.uid + '/playlists/create?visibility=public&title=' + encodeURIComponent(title), {
      method: 'POST'
    });
    var json = await res.json();
    var p = json && json.result;
    if (!p || p.kind == null) throw new Error('no playlist');
    await psfavAddTrackToPlaylist(ctx.id, p.kind);
    state.playlistsCache = null;
    if (p.playlistUuid) navTo('/playlists?playlistUuid=' + p.playlistUuid);
    return true;
  } catch (e) {
    warn('createPlaylist', e);
    psfavToast('Не удалось создать плейлист');
  }
  return false;
}
function psfavPlaylistEntries(ctx) {
  var entries = [];
  var liked = isLikedId(ctx.id);
  if (liked === null) {
    var meta = state.meta[String(ctx.id)];
    liked = meta && typeof meta.liked === 'boolean' ? meta.liked : false;
  }
  entries.push({
    label: 'Создать плейлист',
    icon: 'add_xxs',
    testId: 'TRACK_SUBMENU_ADD_PLAYLIST_BUTTON',
    action: function () { psfavCreatePlaylist(ctx); }
  });
  entries.push({
    label: 'Мне нравится',
    icon: liked ? 'check_xxs' : null,
    testId: 'TRACK_SUBMENU_LIKE_PLAYLIST_BUTTON',
    action: function () { if (ctx.heart) toggleHeart(ctx.heart, ctx.id); }
  });
  var list = state.playlistsCache || [];
  var seenFav = false;
  list.forEach(function (p) {
    if (String(p.kind) === '3') return;
    var isFav = String(p.kind) === String(state.kind);
    if (isFav) seenFav = true;
    var checked = isFav ? isSaved(ctx.id) : false;
    entries.push({
      label: p.title || 'Плейлист',
      icon: checked ? 'check_xxs' : null,
      testId: 'TRACK_SUBMENU_ITEM',
      action: function () {
        if (isFav) { toggle(ctx.id); return; }
        psfavAddTrackToPlaylist(ctx.id, p.kind);
      }
    });
  });
  if (!seenFav) {
    entries.push({
      label: state.title || 'Избранное',
      icon: isSaved(ctx.id) ? 'check_xxs' : null,
      testId: 'TRACK_SUBMENU_ITEM',
      action: function () { toggle(ctx.id); }
    });
  }
  return entries;
}
function psfavShareEntries(ctx) {
  var link = ctx.albumId ? 'https://music.yandex.ru/album/' + ctx.albumId + '/track/' + ctx.id : 'https://music.yandex.ru/track/' + ctx.id;
  return [
    { label: 'Скопировать ссылку', icon: 'chain_xxs', testId: 'CONTEXT_MENU_SHARE_COPY_LINK_BUTTON', action: function () { psfavCopyText(link); } },
    {
      label: 'HTML-код',
      icon: 'code_xxs',
      testId: 'CONTEXT_MENU_SHARE_IFRAME_BUTTON',
      action: function () {
        var src = 'https://music.yandex.ru/iframe/#track/' + ctx.id + '/' + (ctx.albumId || '');
        var code = '<iframe frameborder="0" style="border:none;width:100%;height:180px;" width="100%" height="180" src="' + src + '"></iframe>';
        var ok = psfavCopyRaw(code);
        psfavToast(ok ? 'HTML-код скопирован' : 'Не удалось скопировать HTML-код');
      }
    }
  ];
}
function psfavArtistEntries(ctx) {
  var list = ctx.artists || [];
  return list.map(function (a) {
    return {
      label: a.name || 'Исполнитель',
      testId: 'ARTISTS_MENU_ITEM',
      action: function () { if (a && a.id) navTo('/artist?artistId=' + a.id); }
    };
  });
}
function psfavOpenMenu(anchor, ctx) {
  psfavCloseMenu();
  var menu = document.createElement('div');
  menu.className = 'psfav-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-orientation', 'vertical');
  menu.__psfavAnchor = anchor;

  var meta = state.meta[String(ctx.id)] || null;
  var likedNow = isLikedId(ctx.id);
  if (likedNow === null && meta && typeof meta.liked === 'boolean') likedNow = meta.liked;
  likedNow = !!likedNow;

  var add = function (item) {
    if (!item) return;
    item.addEventListener('mouseenter', function () {
      if (psfavSubmenu && psfavSubmenuAnchor !== item) psfavCloseSubmenu();
    });
    menu.appendChild(item);
  };

  add(psfavMenuItem('Нравится', function () {
    if (ctx.heart) toggleHeart(ctx.heart, ctx.id);
  }, likedNow ? 'liked_xxs' : 'like_xxs', {
    role: 'menuitemcheckbox', checked: likedNow, testId: 'CONTEXT_MENU_LIKE_BUTTON'
  }));
  add(psfavMenuItem('Трейлер', function () { psfavOpenTrailer(ctx.id); }, 'trailer_xxs', {
    testId: 'CONTEXT_MENU_TRAILER_BUTTON'
  }));
  add(psfavMenuItem('Моя волна по треку', function () { psPlayVibe(ctx.id); }, 'vibe_xxs', {
    testId: 'CONTEXT_MENU_VIBE_BUTTON'
  }));
  add(psfavMenuItem('Скачать', function () { psDownloadTrack(ctx.id, false); }, 'download_xxs', {
    testId: 'CONTEXT_MENU_DOWNLOAD_BUTTON'
  }));
  add(psfavMenuItem('Скачать в файл', function () { psDownloadTrack(ctx.id, true); }, 'download_xxs', {
    testId: 'CONTEXT_MENU_DOWNLOAD_BUTTON'
  }));
  add(psfavMenuItem('Играть следующим', function () { psQueueTrack(ctx.id, ctx.albumId, true); }, 'playNext_xxs', {
    testId: 'TRACK_CONTEXT_MENU_PLAY_NEXT_BUTTON'
  }));
  add(psfavMenuItem('Добавить в конец очереди', function () { psQueueTrack(ctx.id, ctx.albumId, false); }, 'playLast_xxs', {
    testId: 'TRACK_CONTEXT_MENU_PLAY_LAST_BUTTON'
  }));
  add(psfavMenuItem('Не нравится', function () { psDislikeTrack(ctx.id, ctx.albumId); }, 'dislike_xxs', {
    role: 'menuitemcheckbox', checked: false, testId: 'CONTEXT_MENU_DISLIKE_BUTTON'
  }));
  add(psfavMenuNested('Добавить в плейлист', 'addToPlaylist_xxs', function () {
    return psfavPlaylistEntries(ctx);
  }, 'TRACK_CONTEXT_MENU_ADD_TO_PLAYLIST_BUTTON'));
  add(psfavMenuItem('Показать текст песни', function () { psfavOpenLyrics(ctx.id); }, 'lyrics_xxs', {
    testId: 'TRACK_CONTEXT_MENU_LYRICS_BUTTON'
  }));
  add(psfavMenuNested('Поделиться', 'share_xxs', function () {
    return psfavShareEntries(ctx);
  }, 'CONTEXT_MENU_SHARE_BUTTON'));
  if (ctx.albumId) {
    add(psfavMenuItem('Перейти к альбому', function () { navTo('/album?albumId=' + ctx.albumId); }, 'album_xxs', {
      testId: 'TRACK_CONTEXT_MENU_NAVIGATE_TO_ALBUM'
    }));
  }
  if (ctx.artists && ctx.artists.length) {
    add(psfavMenuNested(ctx.artists.length > 1 ? 'Перейти к исполнителям' : 'Перейти к исполнителю', 'artist_xxs', function () {
      return psfavArtistEntries(ctx);
    }, 'TRACK_CONTEXT_MENU_NAVIGATE_TO_ARTIST'));
  }
  add(psfavMenuItem('О треке', function () { psfavOpenAbout(ctx.id); }, 'info_xxs', {
    testId: 'TRACK_CONTEXT_MENU_ABOUT_TRACK_BUTTON'
  }));
  add(psfavMenuItem('Сообщить о проблеме', function () { psfavOpenComplaint(ctx.id); }, 'complain_xxs'));

  psfavLoadPlaylists(false);

  document.body.appendChild(menu);
  var r = anchor.getBoundingClientRect();
  var mw = menu.offsetWidth, mh = menu.offsetHeight;
  var x = Math.max(8, Math.min(r.right - mw, window.innerWidth - mw - 8));
  var y = r.bottom + 6;
  if (y + mh > window.innerHeight - 8) y = Math.max(8, r.top - mh - 6);
  menu.style.left = x + 'px';
  menu.style.top = y + 'px';
  psfavMenu = menu;
  window.setTimeout(function () {
    if (!psfavMenu) return;
    document.addEventListener('click', psfavDocClick, true);
    document.addEventListener('keydown', psfavEsc, true);
    /* Нативное меню закрывается при прокрутке списка — иначе оно «висит»
       на месте, пока строка-якорь уезжает. Собственная прокрутка меню
       и подменю его не закрывает. */
    window.addEventListener('scroll', psfavOnScroll, true);
  }, 0);
}
/* Значок 18+ из нативной строки: в шаблоне он может отсутствовать,
   если строка-образец была без contentWarning. */
function explicitIconTemplate() {
  if (state.explicitIconTpl) return state.explicitIconTpl;
  var icons = document.querySelectorAll('[data-test-id="TRACK_PLAYLIST"] [data-test-id="EXPLICIT_MARK_ICON"]');
  for (var i = 0; i < icons.length; i++) {
    /* Свои строки не годятся: в них значок мог быть вставлен из этого же шаблона. */
    if (icons[i].closest && icons[i].closest('#psfav-collection')) continue;
    state.explicitIconTpl = icons[i].cloneNode(true);
    break;
  }
  return state.explicitIconTpl;
}
/* Значок «трек скачан»: в шаблоне строки для него есть только пустой контейнер,
   а состояние скачивания хранится в store.slam нативного приложения. */
function downloadedIconTemplate() {
  if (state.downloadedIconTpl) return state.downloadedIconTpl;
  var icons = document.querySelectorAll('[data-test-id="DOWNLOADED_TRACK_ICON"]');
  for (var i = 0; i < icons.length; i++) {
    if (icons[i].closest && icons[i].closest('#psfav-collection')) continue;
    state.downloadedIconTpl = icons[i].cloneNode(true);
    break;
  }
  return state.downloadedIconTpl;
}
function makeDownloadedIcon() {
  var tpl = downloadedIconTemplate();
  if (tpl) return tpl.cloneNode(true);
  var svg = document.createElementNS(SVG_NS, 'svg');
  svg.setAttribute('class', 'psfav-downloaded-icon');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('aria-label', 'Трек скачан');
  svg.setAttribute('data-test-id', 'DOWNLOADED_TRACK_ICON');
  svg.setAttribute('aria-hidden', 'false');
  var use = document.createElementNS(SVG_NS, 'use');
  use.setAttribute('href', '/icons/sprite.svg#downloaded_xxs');
  use.setAttributeNS('http://www.w3.org/1999/xlink', 'xlink:href', '/icons/sprite.svg#downloaded_xxs');
  svg.appendChild(use);
  return svg;
}
function isDownloadedId(id) {
  var store = psfavFindRootStore();
  var slam = store && store.slam;
  if (!slam || typeof slam.isTrackDownloaded !== 'function') return null;
  try { return !!slam.isTrackDownloaded(String(id)); } catch (e) { return null; }
}
function applyDownloadedIcon(row, id) {
  if (!row || !id) return;
  var wrap = row.querySelector('[class*="CommonControlsBar_downloadIcon"]') || row.querySelector('[class*="downloadIcon"]');
  var existing = row.querySelector('[data-test-id="DOWNLOADED_TRACK_ICON"]');
  if (isDownloadedId(id) === true) {
    if (!existing && wrap) wrap.appendChild(makeDownloadedIcon());
  } else if (existing && existing.parentNode) {
    existing.parentNode.removeChild(existing);
  }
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
  var album = (t.albums && t.albums[0]) || null;
  var trackHref = album && album.id ? '/album/track?albumId=' + album.id + '&trackId=' + t.id : '/track/' + t.id;
  var titleLink = row.querySelector('[data-test-id="TRACK_TITLE"]');
  if (titleLink) {
    titleLink.setAttribute('aria-label', 'Трек ' + title + ' ');
    titleLink.setAttribute('href', trackHref);
    var titleSpan = titleLink.querySelector('span');
    if (titleSpan) titleSpan.textContent = title;
    titleLink.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      openTrackPanel(trackHref);
    }, true);
  }
  /* Отметку 18+ и ссылки на исполнителей клонируем из нативной строки:
     классы приложения меняются от версии к версии, и свои хэши быстро устаревают. */
  var explicitIcon = row.querySelector('[data-test-id="EXPLICIT_MARK_ICON"]');
  if (t.explicit === true) {
    if (!explicitIcon) {
      var iconTpl = explicitIconTemplate();
      if (iconTpl && titleLink && titleLink.parentNode) titleLink.parentNode.insertBefore(iconTpl.cloneNode(true), titleLink.nextSibling);
    }
  } else if (explicitIcon && explicitIcon.parentNode) {
    /* Пока метаданных нет (explicit === undefined), значок не показываем:
       иначе строки-без-18+ унаследуют его от строки-шаблона. */
    explicitIcon.parentNode.removeChild(explicitIcon);
  }
  var artistsBox = row.querySelector('[class*="SeparatedArtists_root"]');
  if (artistsBox) {
    var artistTpl = artistsBox.querySelector('[data-test-id="SEPARATED_ARTIST_TITLE"]');
    artistsBox.textContent = '';
    artists.forEach(function (a, i) {
      if (i) artistsBox.appendChild(document.createTextNode(', '));
      var link;
      var span;
      if (artistTpl) {
        link = artistTpl.cloneNode(true);
        span = link.querySelector('span');
        if (!span) { span = document.createElement('span'); link.appendChild(span); }
      } else {
        link = document.createElement('a');
        link.className = 'Meta_text__Y5uYH Meta_link__IFDBA';
        span = document.createElement('span');
        span.className = 'Meta_text__Y5uYH';
        link.appendChild(span);
      }
      link.setAttribute('target', '_self');
      link.setAttribute('rel', '');
      link.setAttribute('href', '/artist?artistId=' + a.id);
      link.setAttribute('aria-label', 'Артист ' + a.name);
      link.setAttribute('data-test-id', 'SEPARATED_ARTIST_TITLE');
      span.textContent = a.name;
      /* У клона нет React-обработчика ссылки — переход делаем сами. */
      link.addEventListener('click', function (ev) {
        ev.preventDefault();
        ev.stopPropagation();
        if (a && a.id) navTo('/artist?artistId=' + a.id);
      }, true);
      artistsBox.appendChild(link);
    });
  }
  var duration = row.querySelector('[data-test-id="TRACK_DURATION"]');
  if (duration) {
    var secs = Math.round((Number(t.durationMs) || 0) / 1000);
    var mins = Math.floor(secs / 60), rest = secs % 60;
    duration.setAttribute('aria-label', ' ' + mins + ' ' + pluralRu(mins, 'минута', 'минуты', 'минут') + ', ' +
      rest + ' ' + pluralRu(rest, 'секунда', 'секунды', 'секунд') + '.');
    var inner = duration.querySelector('span[aria-hidden="true"]');
    if (inner) inner.textContent = fmtDuration(t.durationMs);
  }
  applyDownloadedIcon(row, t.id);
  var heart = row.querySelector('[data-test-id="LIKE_BUTTON"]');
  if (heart) {
    heart.style.pointerEvents = '';
    heart.setAttribute('data-psfav-heart', '1');
    var likedNow = isLikedId(t.id);
    if (likedNow === null) {
      if (typeof t.liked === 'boolean') paintHeart(heart, t.liked);
    } else {
      paintHeart(heart, likedNow);
    }
    heart.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      toggleHeart(heart, t.id);
    }, true);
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
  var menuBtn = row.querySelector('[data-test-id="TRACK_CONTEXT_MENU_BUTTON"]');
  if (menuBtn) {
    menuBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      if (psfavMenu && psfavMenu.__psfavAnchor === menuBtn) { psfavCloseMenu(); return; }
      psfavOpenMenu(menuBtn, { id: String(t.id), albumId: album && album.id, artistId: artists[0] && artists[0].id, artists: artists, href: trackHref, heart: heart });
    }, true);
  }
  /* Кнопки, которые приложение показывает при наведении на строку. В клоне
     строки их обработчики не сохраняются, поэтому повторяем действия сами. */
  var copyTitleBtn = row.querySelector('button.copy-track-icon');
  if (copyTitleBtn) {
    copyTitleBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      psfavCopyTitle((names ? names + ' - ' : '') + title);
    }, true);
  }
  var coverDlBtn = row.querySelector('button.cd-inline-icon');
  if (coverDlBtn) {
    coverDlBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      psfavSaveCover(t, names);
    }, true);
  }
  /* Как в нативной строке: клик по обложке вне кнопки play открывает панель
     «Трек», а играет только сама кнопка play. */
  var playBtn = row.querySelector('[data-test-id="PLAY_BUTTON"], [data-test-id="PAUSE_BUTTON"]');
  if (playBtn) {
    playBtn.addEventListener('click', function (ev) {
      ev.preventDefault();
      ev.stopPropagation();
      var isCurrent = !!(state.currentId && String(state.currentId) === String(t.id));
      if (isCurrent && state.isPlaying) { psPauseCurrent(); return; }
      if (isCurrent) { psResumeCurrent(); return; }
      psPlayTrack(t.id, album && album.id);
    }, true);
  }
  /* Клик по свободному месту строки (обложка, фон, текст без ссылки) открывает
     нативную боковую панель «Трек». У нативной строки это делает CommonTrack. */
  row.addEventListener('click', function (ev) {
    if (ev.defaultPrevented) return;
    var target = ev.target;
    if (target && target.closest && target.closest('button, a, [role="button"], [data-psstar], [data-psfav-heart]')) return;
    ev.preventDefault();
    openTrackPanel(trackHref);
  }, false);
  return row;
}
/* Одни и те же треки встречаются и в «Мне нравится», и в нашем блоке:
   после любого изменения лайка красим сердечки во всех видимых строках. */
/* Счётчик в заголовке блока «Мне нравится» принадлежит приложению: сами мы его
   перерисовать не можем, поэтому правим число на дельту (+1/-1) после клика,
   а после ответа сервера выставляем точное значение. */
function setLikesHeaderCount(n) {
  if (typeof n !== 'number' || !isFinite(n)) return;
  try {
    var likes = document.querySelector('[data-test-id="COLLECTION_PLAYLIST_WITH_LIKES"]');
    if (!likes) return;
    var desc = likes.querySelector('[data-test-id="BLOCK_HEADER_DESCRIPTION"]');
    if (!desc) return;
    var text = String(Math.max(0, n)) + ' ' + pluralTracks(n);
    if (desc.textContent !== text) desc.textContent = text;
    desc.setAttribute('title', text);
  } catch (e) {}
}
function bumpLikesHeader(delta) {
  if (!delta) return;
  try {
    var likes = document.querySelector('[data-test-id="COLLECTION_PLAYLIST_WITH_LIKES"]');
    if (!likes) return;
    var desc = likes.querySelector('[data-test-id="BLOCK_HEADER_DESCRIPTION"]');
    if (!desc) return;
    var text = String(desc.textContent || '');
    var m = /(\d+)/.exec(text);
    if (!m) return;
    setLikesHeaderCount(parseInt(m[1], 10) + delta);
  } catch (e) {}
}
/* Идентификатор трека для любой сердечной кнопки: строка списка, наш блок,
   панель плеера, страница трека. Кнопка лайка самого плейлиста в шапке
   трек-идентификатора не имеет и остаётся нетронутой. */
function heartTrackId(heart) {
  if (!heart) return null;
  var row = heart.closest ? heart.closest('[data-test-id="TRACK_PLAYLIST"]') : null;
  if (row) {
    var id = row.getAttribute('data-pulsesync-track-id');
    if (id) return String(id);
  }
  var holder = heart.closest ? heart.closest('[data-pulsesync-track-id]') : null;
  if (holder) {
    var hid = holder.getAttribute('data-pulsesync-track-id');
    if (hid) return String(hid);
  }
  if (heart.closest && heart.closest('[data-test-id="PLAYERBAR_DESKTOP"], [data-test-id="VIBE_PLAYERBAR"]')) {
    return state.currentId ? String(state.currentId) : null;
  }
  var m = /[?&]trackId=(\d+)/.exec(location.search);
  if (m) return m[1];
  var m2 = /^\/track\/(\d+)/.exec(location.pathname);
  if (m2) return m2[1];
  return null;
}
/* Кнопка лайка в шапке плейлиста относится к самому плейлисту, а не к треку. */
function isPlaylistLikeHeart(heart) {
  return !!(heart && heart.closest && heart.closest('[class*="PageHeaderPlaylist_likeControl"]'));
}
/* Сердечки рисуем во всех видимых местах: строки всех плейлистов, блок
   «Мне нравится» в Коллекции, панель плеера и наш собственный блок. */
function paintRowHearts() {
  var hearts = document.querySelectorAll('[data-test-id="LIKE_BUTTON"]');
  for (var i = 0; i < hearts.length; i++) {
    var heart = hearts[i];
    if (isPlaylistLikeHeart(heart)) continue;
    var id = heartTrackId(heart);
    if (!id) continue;
    var liked = isLikedId(id);
    if (liked !== null) paintHeart(heart, liked);
  }
}
function applyBlockLikes(section, ids) {
  if (!section) return;
  var rows = section.querySelectorAll('[data-psfav-row="1"]');
  for (var i = 0; i < rows.length; i++) {
    var id = rows[i].getAttribute('data-pulsesync-track-id');
    if (!id) continue;
    var heart = rows[i].querySelector('[data-psfav-heart="1"]');
    if (!heart) continue;
    var likedNow = isLikedId(id);
    if (likedNow !== null) paintHeart(heart, likedNow);
    else { var meta = state.meta[String(id)]; if (meta && typeof meta.liked === 'boolean') paintHeart(heart, meta.liked); }
  }
}
function applyBlockDownloads(section) {
  if (!section) return;
  var rows = section.querySelectorAll('[data-psfav-row="1"]');
  for (var i = 0; i < rows.length; i++) {
    applyDownloadedIcon(rows[i], rows[i].getAttribute('data-pulsesync-track-id'));
  }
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
    titleLink.setAttribute('href', favHref());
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
  if (titleLink) titleLink.setAttribute('href', favHref());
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
  /* explicit входит в подпись: старый кэш метаданных мог не знать про 18+,
     а подпись без него не дала бы перестроить строки после догрузки. */
  var explicitSig = ids.slice(0, 8).map(function (id) {
    var m = state.meta[String(id)];
    return m && m.explicit === true ? '1' : (m && m.explicit === false ? '0' : '?');
  }).join('');
  var sig = ids.slice(0, 8).join(',') + '|' + count + '|' + (state.cover || '') + '|' + (state.title || '') + '|' + explicitSig;
  if (section.getAttribute('data-psfav-sig') === sig && section.querySelector('[data-psfav-row="1"]')) {
    applyBlockLikes(section, ids);
    applyBlockDownloads(section);
    applyPlayingRows();
    return;
  }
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
  applyBlockDownloads(section);
  applyPlayingRows();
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
  if (!h) {
    window.setTimeout(function () { if (el && el.parentNode) updatePlaceholderHeight(el); }, 50);
    window.setTimeout(function () { if (el && el.parentNode) updatePlaceholderHeight(el); }, 200);
  }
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
    var likeRow = pickTemplateRow(likes);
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
      applyBlockLikes(section, ids);
      var missing = [];
      ids.forEach(function (id) { if (!state.meta[String(id)]) missing.push(id); });
      if (missing.length) {
        var metas = await fetchTracksMeta(missing);
        (metas || []).forEach(function (t) {
          if (t && t.id) { state.meta[String(t.id)] = metaSlim(t) || t; warmCover(t.coverUri); }
        });
        saveMetaCache();
        fillCollectionSection(section, ids);
        applyBlockLikes(section, ids);
      }
      if (state.likesLoadedAt) paintRowHearts();
    } finally {
      state.favBlockBusy = false;
    }
    if (state.favBlockPending) {
      state.favBlockPending = false;
      window.setTimeout(function () { if (active) ensureCollectionBlock(); }, 80);
    }
  } catch (e) { warn('ensureCollectionBlock', e); }
}
/* ---------------- main-world bootstrap ---------------- */
/* Legacy-скрипт PulseSync получает не SDK-объект изолированного рантайма, а
   мост window.pulsesyncApi. Собираем из него тот же набор, которым пользуется
   аддон: client, router, notifications, logger, downloads и toasts. */
function psfavShim(p) {
  return {
    client: p.client,
    router: {
      navigate: function (href) {
        try { return p.navigate(String(href)); } catch (e) { try { window.location.href = href; } catch (e2) {} }
      },
      onChange: function (cb) {
        try { return p.onRouteChange(cb); } catch (e) { return function () {}; }
      }
    },
    notifications: {
      error: function (msg) {
        try {
          if (typeof p.showNotification === 'function') p.showNotification(String(msg), 'error', undefined, 'pulsesync-favorites');
          else if (typeof p.showToast === 'function') p.showToast(String(msg), {}, 'pulsesync-favorites');
        } catch (e) {}
      }
    },
    logger: {
      warn: function () {
        try { (console.warn || console.log).apply(console, arguments); } catch (e) {}
      }
    },
    net: null,
    downloads: {
      track: function (trackId, opts) {
        try {
          return p.startTrackDownloads([String(trackId)], { mode: (opts && opts.mode) || 'file' }, 'pulsesync-favorites');
        } catch (e) { return Promise.reject(e); }
      }
    },
    toasts: {
      show: function (text) {
        try { p.showToast(String(text), {}, 'pulsesync-favorites'); } catch (e) {}
      }
    }
  };
}
function psfavStart(p) {
  if (window.__psfavMainStarted) return;
  window.__psfavMainStarted = true;
  Promise.resolve()
    .then(function () { return definition.activate(psfavShim(p)); })
    .catch(function (e) {
      try { console.error('[psfav] activate failed', e); } catch (e2) {}
    });
}
(function psfavBoot() {
  if (window.__psfavMainBoot) return;
  window.__psfavMainBoot = true;
  var tries = 0;
  (function wait() {
    var p = null;
    try { p = window.pulsesyncApi; } catch (e) {}
    if (p && p.client && document.body) { psfavStart(p); return; }
    if (tries++ > 1200) {
      try { console.warn('[psfav] pulsesyncApi is not ready'); } catch (e2) {}
      return;
    }
    window.setTimeout(wait, 50);
  })();
})();
})();

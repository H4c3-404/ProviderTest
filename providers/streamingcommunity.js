// StreamingCommunity - provider locale per NuvioTV / Nuvio Mobile.
// v4-search-diag (2026-12-30)
// Flow: TMDB -> /api/search SC -> pagina titolo (Inertia data-page) -> episodeId
//       -> /iframe/{episodeId} -> embed VixCloud -> masterPlaylist -> HLS firmato.
// Stile identico ai provider legacy (vixsrc.js / altadefinizione.js): ES5 + generator shim,
// fetch globale, nessuna dipendenza esterna.

var DOMAINS_URL = 'https://raw.githubusercontent.com/H4c3-404/ProviderTest/main/domains.json';
var DEFAULT_BASE = 'https://streamingcommunityz.services';
var TMDB_KEY_FALLBACK = '68e094699525b18a70bab2f86b1fa706';
var UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

function run(genFn) {
  return new Promise(function (resolve, reject) {
    var it = genFn();
    function step(method, value) {
      var r;
      try { r = it[method](value); } catch (e) { reject(e); return; }
      if (r.done) { resolve(r.value); return; }
      Promise.resolve(r.value).then(function (x) { step('next', x); }, function (e) { step('throw', e); });
    }
    step('next');
  });
}

function req(url, opts) {
  return fetch(url, opts || {}).then(function (r) {
    return r.text().then(function (t) {
      return {
        ok: r.ok, status: r.status, text: t || '',
        header: function (k) { try { return r.headers.get(k) || ''; } catch (e) { return ''; } }
      };
    });
  }).catch(function () { return { ok: false, status: 0, text: '', header: function () { return ''; } }; });
}

function getJson(url, headers) {
  return req(url, { headers: headers || {} }).then(function (r) {
    var data = null;
    try { data = JSON.parse(r.text); } catch (e) { }
    return { status: r.status, data: data };
  });
}

function log(msg) { try { console.log('[StreamingCommunity] ' + msg); } catch (e) { } }

// ---------- formato stream standard ----------

var FLAG_IT = '\uD83C\uDDEE\uD83C\uDDF9';
var ZW_PREFIX = ['\u200B', '\u200C', '\u200D', '\u2060', '\u2061', '\u2062', '\u2063', '\u2064'];

function sortPrefix(quality, syncLevel) {
  var q = Number(String(quality || '').replace(/[^0-9]/g, '')) || 0;
  var r = q >= 2160 ? 0 : q >= 1080 ? 1 : q >= 720 ? 2 : 3;
  return ZW_PREFIX[r] + ZW_PREFIX[syncLevel || 0];
}

function pad2(n) { return (n < 10 ? '0' : '') + n; }

function normTitle(s) {
  var t = String(s || '').toLowerCase();
  try { t = t.normalize('NFD').replace(/[\u0300-\u036f]/g, ''); } catch (e) { }
  return t.replace(/['\u2018\u2019\u201B\u02BC`]/g, '').replace(/&/g, ' e ').replace(/[^a-z0-9]+/g, ' ').trim();
}

function absUrl(url, base) {
  if (!url) return '';
  if (/^https?:\/\//i.test(url)) return url;
  var origin = (base.match(/^https?:\/\/[^\/]+/i) || [''])[0];
  if (url.charAt(0) === '/') return origin + url;
  return base.split('?')[0].replace(/[^\/]*$/, '') + url;
}

// ---------- config / TMDB ----------

function getBase() {
  return req(DOMAINS_URL + '?_=' + Date.now(), { headers: { 'Accept': 'application/json' } }).then(function (r) {
    var cfg = {};
    try { cfg = JSON.parse(r.text) || {}; } catch (e) { }
    var base = String((cfg && cfg.sc) || '').trim().replace(/\/+$/, '');
    return /^https?:\/\/[^\/]+$/i.test(base) ? base : DEFAULT_BASE;
  }).catch(function () { return DEFAULT_BASE; });
}

function tmdbKey() {
  try { if (typeof TMDB_API_KEY === 'string' && TMDB_API_KEY.length > 10) return TMDB_API_KEY; } catch (e) { }
  return TMDB_KEY_FALLBACK;
}

function getInfo(id, isTv) {
  return run(function* () {
    var key = tmdbKey();
    var tmdbId = String(id || '').trim().replace(/^tmdb:/i, '');
    var imdb = (tmdbId.match(/^tt\d+/) || [])[0];
    if (imdb) {
      var f = yield getJson('https://api.themoviedb.org/3/find/' + imdb + '?api_key=' + key + '&external_source=imdb_id');
      var hit = f.data && ((isTv ? f.data.tv_results : f.data.movie_results) || [])[0];
      if (!hit) return null;
      tmdbId = String(hit.id);
    }
    if (!/^\d+$/.test(tmdbId)) return null;
    var url = 'https://api.themoviedb.org/3/' + (isTv ? 'tv' : 'movie') + '/' + tmdbId +
              '?api_key=' + key + '&language=it-IT';
    var rJ = yield getJson(url);
    var j = rJ.data;
    if (!j || !(j.name || j.title)) return { tmdbId: tmdbId, title: '', originalTitle: '', year: '' };
    return {
      tmdbId: tmdbId,
      title: j.name || j.title,
      originalTitle: j.original_name || j.original_title || '',
      year: String(j.first_air_date || j.release_date || '').slice(0, 4)
    };
  });
}

// ---------- SC search + match ----------

function scHeaders(base, referer, kind) {
  var h = {
    'User-Agent': UA,
    'Accept-Language': 'it-IT,it;q=0.9',
    'Referer': referer || (base + '/')
  };
  if (kind === 'xhr') {
    h['Accept'] = 'application/json, text/plain, */*';
    h['X-Requested-With'] = 'XMLHttpRequest';
    h['X-Inertia'] = 'true';
  } else {
    h['Accept'] = 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8';
  }
  return h;
}

function parseInertia(html) {
  var m = String(html || '').match(/data-page="([^"]*)"/);
  if (!m) return null;
  var decoded = m[1]
    .replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
  try { return JSON.parse(decoded); } catch (e) { return null; }
}

function scSearch(base, query) {
  return req(base + '/api/search?q=' + encodeURIComponent(query),
             { headers: scHeaders(base, base + '/', 'xhr') }).then(function (r) {
    var j = null, parseErr = '';
    try { j = JSON.parse(r.text); } catch (e) { parseErr = (e && e.message) || 'parse'; }
    var list = [];
    if (j) list = Array.isArray(j.data) ? j.data : (Array.isArray(j) ? j : []);
    return {
      list: list,
      status: r.status,
      ctype: r.header('content-type') || '',
      preview: String(r.text || '').replace(/\s+/g, ' ').slice(0, 180),
      parseErr: parseErr
    };
  });
}

function pickMatch(results, info, isTv) {
  if (!results || !results.length) return null;
  var nTitle = normTitle(info.title);
  var nOrig = normTitle(info.originalTitle);
  var year = info.year;
  var want = isTv ? 'tv' : 'movie';
  var best = null, bestScore = -1;
  for (var i = 0; i < results.length; i++) {
    var it = results[i];
    var itTitle = normTitle(it.name || it.title || '');
    var itOrig = normTitle(it.original_name || it.original_title || '');
    var itYear = String(it.last_air_date || it.release_date || '').slice(0, 4);
    var itType = String(it.type || (it.episode_run_time ? 'tv' : 'movie'));
    var score = 0;
    if (itTitle === nTitle) score += 60;
    else if (itOrig === nOrig && nOrig) score += 55;
    else if (itTitle === nOrig && nOrig) score += 50;
    else if (nTitle && itTitle.indexOf(nTitle) >= 0) score += 25;
    else if (nOrig && itTitle.indexOf(nOrig) >= 0) score += 20;
    if (year && itYear === year) score += 30;
    else if (year && itYear && Math.abs(parseInt(itYear, 10) - parseInt(year, 10)) <= 1) score += 10;
    if (itType === want) score += 10;
    if (score > bestScore) { bestScore = score; best = it; }
  }
  return bestScore >= 25 ? best : null;
}

// ---------- episodeId lookup (film / serie) ----------

function resolveEpisode(base, picked, season, episode, isTv) {
  return run(function* () {
    var slug = picked.slug || String(picked.id);
    var pageUrl = base + '/it/titles/' + picked.id + '-' + slug;
    var r = yield req(pageUrl, { headers: scHeaders(base, base + '/') });
    if (!r.ok) { log('page HTTP ' + r.status); return null; }
    var data = parseInertia(r.text);
    var title = data && data.props && (data.props.title || data.props.movie || data.props.anime);
    if (!title) { log('inertia title mancante'); return null; }

    if (!isTv) {
      var movieEps = title.episodes || (title.main_season && title.main_season.episodes) || [];
      if (movieEps.length) return { episodeId: movieEps[0].id, episodeName: '' };
      return { episodeId: title.id, episodeName: '' };
    }

    var seasons = title.seasons || [];
    var sObj = null;
    for (var i = 0; i < seasons.length; i++) {
      if (Number(seasons[i].number) === Number(season)) { sObj = seasons[i]; break; }
    }
    if (!sObj) { log('stagione ' + season + ' non trovata'); return null; }
    var seasonUrl = pageUrl + '/stagione-' + season;
    var sr = yield req(seasonUrl, { headers: scHeaders(base, pageUrl) });
    if (!sr.ok) { log('season HTTP ' + sr.status); return null; }
    var sdata = parseInertia(sr.text);
    var loaded = sdata && sdata.props && (sdata.props.loadedSeason || (sdata.props.title && sdata.props.title.loadedSeason));
    var eps = (loaded && loaded.episodes) || sObj.episodes || [];
    for (var j = 0; j < eps.length; j++) {
      if (Number(eps[j].number) === Number(episode)) {
        return { episodeId: eps[j].id, episodeName: eps[j].name || '' };
      }
    }
    log('episodio S' + season + 'E' + episode + ' non trovato');
    return null;
  });
}

// ---------- iframe -> embed VixCloud ----------

function getEmbedUrl(base, episodeId) {
  return run(function* () {
    var iframeUrl = base + '/it/iframe/' + episodeId;
    var r = yield req(iframeUrl, { headers: scHeaders(base, base + '/', 'xhr') });
    if (!r.ok) { log('iframe HTTP ' + r.status); return null; }
    var j = null;
    try { j = JSON.parse(r.text); } catch (e) { }
    if (j && j.src) return absUrl(j.src, base);
    var m = String(r.text || '').match(/<iframe[^>]+src="([^"]+)"/i);
    if (m && m[1]) return absUrl(m[1], base);
    var m2 = String(r.text || '').match(/https?:\/\/[a-z0-9.-]*vix[a-z0-9.-]*\/embed\/[^"'\s]+/i);
    if (m2) return m2[0];
    log('embed URL non trovato');
    return null;
  });
}

// ---------- VixCloud masterPlaylist parser (stessa logica di vixsrc.js) ----------

function objectAt(source, start) {
  var depth = 0, quote = '';
  for (var i = start; i < source.length; i++) {
    var ch = source[i];
    if (quote) {
      if (ch === '\\') i++;
      else if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (source.slice(i, i + 2) === '//') {
      var endL = source.indexOf('\n', i + 2);
      if (endL === -1) break; i = endL;
    } else if (source.slice(i, i + 2) === '/*') {
      var endB = source.indexOf('*/', i + 2);
      if (endB === -1) break; i = endB + 1;
    } else if (ch === '{') {
      depth++;
    } else if (ch === '}' && --depth === 0) {
      return source.slice(start, i + 1);
    }
  }
  return null;
}

function decodeString(value) {
  return value.slice(1, -1).replace(/\\(?:u([\da-f]{4})|x([\da-f]{2})|([\s\S]))/gi, function (match, unicode, hex, char) {
    if (unicode || hex) return String.fromCharCode(parseInt(unicode || hex, 16));
    var esc = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };
    return Object.prototype.hasOwnProperty.call(esc, char) ? esc[char] : char;
  });
}

function readLiterals(source) {
  var values = {};
  var pattern = /(?:"(\w+)"|'(\w+)'|\b(\w+))\s*:\s*("(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\d+)/g;
  var m;
  while ((m = pattern.exec(source)) !== null) {
    var raw = m[4];
    values[m[1] || m[2] || m[3]] = /^['"]/.test(raw) ? decodeString(raw) : raw;
  }
  return values;
}

function extractPlaylist(html, base) {
  var assign = /\bwindow\.masterPlaylist\s*=\s*\{/.exec(html);
  if (!assign) return null;
  var master = objectAt(html, assign.index + assign[0].length - 1);
  if (!master) return null;
  var paramsMatch = /(?:\bparams|"params"|'params')\s*:\s*\{/.exec(master);
  if (!paramsMatch) return null;
  var paramsBlock = objectAt(master, paramsMatch.index + paramsMatch[0].length - 1);
  if (!paramsBlock) return null;
  var params = readLiterals(paramsBlock);
  var fields = readLiterals(master.replace(paramsBlock, '{}'));
  if (!fields.url || !params.token || !/^\d+$/.test(params.expires || '')) return null;
  var basePl = absUrl(fields.url, base).split('#')[0];
  var qStart = basePl.indexOf('?');
  var path = qStart === -1 ? basePl : basePl.slice(0, qStart);
  var query = qStart === -1 ? [] : basePl.slice(qStart + 1).split('&').filter(Boolean);
  if (!/\.m3u8$/i.test(path)) path = path.replace(/\/$/, '') + '.m3u8';
  if (/\bwindow\.canPlayFHD\s*=\s*true\b/.test(html) || /\bcanPlayFHD\s*=\s*true\b/.test(html)) params.h = '1';
  var keys = [];
  for (var k in params) { if (Object.prototype.hasOwnProperty.call(params, k) && params[k] !== '') keys.push(k); }
  var retained = query.filter(function (part) { return keys.indexOf(decodeURIComponent(part.split('=')[0])) === -1; });
  var signed = keys.map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]); });
  return { url: path + '?' + retained.concat(signed).join('&'), quality: fields.quality || null, canFhd: !!params.h };
}

function getPlaylist(embedUrl) {
  return run(function* () {
    var r = yield req(embedUrl, { headers: scHeaders(embedUrl, embedUrl.split('?')[0]) });
    if (!r.ok) { log('embed HTTP ' + r.status); return null; }
    return extractPlaylist(r.text, embedUrl);
  });
}

// ---------- diagnostic stream (visibile nella lista anche quando qualcosa fallisce) ----------

function diagStream(stepLabel, details) {
  // Stream fittizio visibile nella lista Nuvio: URL HTTPS "finto" (dominio
  // riservato .invalid, non risolve) accettato dall'UI che lo elenca col nome.
  // Tutto il messaggio e' concentrato NEL NAME, che compare sempre.
  var safeDet = String(details || '').replace(/\s+/g, ' ').slice(0, 220);
  return {
    name: '\uD83D\uDEA7 SC [' + stepLabel + '] ' + safeDet,
    title: '\uD83C\uDFAD StreamingCommunity - diagnostica\n' + stepLabel + '\n' + details,
    size: stepLabel,
    url: 'https://providertest-diag.invalid/sc/' + encodeURIComponent(stepLabel) + '.m3u8',
    quality: 'diag',
    provider: 'streamingcommunity',
    behaviorHints: { bingeGroup: 'streamingcommunity-diag' }
  };
}

function pingStream(msg) {
  // Ping sentinel: sempre ritornato come primo elemento quando il provider
  // riceve un invocazione di test. Se non compare in Nuvio, il JS non e'
  // stato caricato (cache plugin, errore di sintassi o manifest non aggiornato).
  return {
    name: '\u2705 SC v4 ALIVE \u2022 ' + msg,
    title: 'StreamingCommunity provider caricato correttamente\n' + msg,
    size: 'ping',
    url: 'https://providertest-diag.invalid/sc/ping.m3u8',
    quality: 'ping',
    provider: 'streamingcommunity',
    behaviorHints: { bingeGroup: 'streamingcommunity-ping' }
  };
}

// ---------- entry point ----------

function findStreams(tmdbId, mediaType, season, episode) {
  return run(function* () {
    var trace = [];
    try {
      var isTv = mediaType === 'tv' || mediaType === 'series';
      var s = parseInt(season, 10) || 1;
      var ep = parseInt(episode, 10) || 1;
      trace.push('id=' + tmdbId + ' type=' + mediaType + (isTv ? ' S' + s + 'E' + ep : ''));

      var info = yield getInfo(tmdbId, isTv);
      if (!info) {
        return [diagStream('TMDB lookup fallito', 'tmdbId non supportato: ' + tmdbId + '\n' + trace.join('\n'))];
      }
      trace.push('TMDB OK: ' + info.title + ' (' + info.year + ')');

      var base = yield getBase();
      trace.push('base: ' + base);

      var query = info.title || info.originalTitle || '';
      if (!query) return [diagStream('Query vuota', trace.join('\n'))];

      var searchRes = yield scSearch(base, query);
      var results = (searchRes && searchRes.list) || [];
      trace.push('search HTTP ' + (searchRes ? searchRes.status : '?') +
                 ' ctype=' + (searchRes ? searchRes.ctype : '?') +
                 ' results=' + results.length);
      if (!results.length) {
        var preview = searchRes ? searchRes.preview : '';
        var hint = '';
        if (searchRes && searchRes.status === 403) hint = ' -> Cloudflare/WAF block';
        else if (searchRes && searchRes.status === 404) hint = ' -> endpoint cambiato';
        else if (searchRes && searchRes.status >= 300 && searchRes.status < 400) hint = ' -> redirect';
        else if (searchRes && /text\/html/i.test(searchRes.ctype)) hint = ' -> HTML (challenge/parked)';
        else if (searchRes && searchRes.parseErr) hint = ' -> JSON parse: ' + searchRes.parseErr;
        return [diagStream('SC search vuoto' + hint, 'query="' + query + '"\n' + trace.join('\n') +
          '\nresp preview: ' + preview)];
      }

      var picked = pickMatch(results, info, isTv);
      if (!picked) {
        return [diagStream('Nessun match', 'query="' + query + '"\n' + trace.join('\n') +
          '\nprimi 3 risultati:\n' + results.slice(0, 3).map(function (r) {
            return '  - ' + (r.name || r.title || '?') + ' (' + (r.last_air_date || r.release_date || '?').slice(0, 4) + ')';
          }).join('\n'))];
      }
      trace.push('picked: ' + (picked.name || picked.title) + ' id=' + picked.id);

      var epObj = yield resolveEpisode(base, picked, s, ep, isTv);
      if (!epObj) {
        return [diagStream('Episode resolve fallito', trace.join('\n') +
          '\n(pagina titolo non caricata o Inertia data-page cambiato)')];
      }
      trace.push('episodeId: ' + epObj.episodeId);

      var embedUrl = yield getEmbedUrl(base, epObj.episodeId);
      if (!embedUrl) {
        return [diagStream('Embed URL non trovato', trace.join('\n') +
          '\n(endpoint /iframe cambiato o CSRF richiesto)')];
      }
      trace.push('embed: ' + embedUrl.slice(0, 80));

      var pl = yield getPlaylist(embedUrl);
      if (!pl) {
        return [diagStream('Playlist extraction fallita', trace.join('\n') +
          '\n(window.masterPlaylist mancante o cambiato formato)')];
      }
      trace.push('playlist OK quality=' + (pl.quality || '?') + ' fhd=' + pl.canFhd);

      var quality = pl.canFhd ? '1080p' : (pl.quality ? pl.quality + (/^[0-9]+$/.test(pl.quality) ? 'p' : '') : '720p');
      var title = info.title || (isTv ? 'Serie' : 'Film');
      var heading = '\uD83D\uDCC1 ' + title +
        (isTv ? ' S' + pad2(s) + 'E' + pad2(ep) : '') +
        (info.year ? ' (' + info.year + ')' : '') +
        (epObj.episodeName ? ' \u00B7 ' + epObj.episodeName : '');
      var details = [
        '\uD83C\uDF9E\uFE0F ' + quality + ' \u00B7 HLS',
        '\uD83D\uDD0A ' + FLAG_IT + ' Italiano',
        '\uD83C\uDFAC StreamingCommunity \u00B7 VixCloud \u00B7 ' + FLAG_IT
      ].join('\n');

      return [{
        name: sortPrefix(quality, 0) + '\uD83C\uDFAD StreamingCommunity ' + quality + ' ' + FLAG_IT,
        title: heading + '\n' + details,
        size: details,
        url: pl.url,
        quality: quality,
        provider: 'streamingcommunity',
        behaviorHints: {
          bingeGroup: 'streamingcommunity-vixcloud',
          filename: 'streamingcommunity-' + info.tmdbId +
                    (isTv ? '-s' + pad2(s) + 'e' + pad2(ep) : '') + '-' + quality + '.m3u8'
        }
      }];
    } catch (e) {
      log('errore: ' + (e && e.message ? e.message : e));
      return [diagStream('Eccezione JS', (e && e.message ? e.message : String(e)) + '\n' + trace.join('\n'))];
    }
  });
}

// Test di Nuvio (tmdb 603 -> Inception)
var PROBE = { id: 'tt1375666', type: 'movie', season: null, episode: null };

function getStreams(tmdbId, mediaType, season, episode) {
  var rawId = String(tmdbId || '').replace(/^tmdb:/i, '').trim();
  var isTest = rawId === '603' || rawId === '' || rawId === '0';
  // Ping sentinel: ritornato per PRIMO quando siamo in test. Se non compare
  // significa che Nuvio non ha caricato il JS (cache / sintassi / manifest).
  var ping = pingStream('id=' + (rawId || '<empty>') + ' type=' + mediaType +
                        (season ? ' S' + season + 'E' + episode : ''));
  if (!isTest) return findStreams(tmdbId, mediaType, season, episode);
  log('test Nuvio (' + rawId + ') -> ' + PROBE.id);
  return findStreams(PROBE.id, PROBE.type, PROBE.season, PROBE.episode).then(function (list) {
    var out = [ping];
    (list || []).forEach(function (st) {
      st.name = '\uD83E\uDDEA ' + st.name;
      st.title = '\uD83E\uDDEA Test Nuvio (' + rawId + ' -> ' + PROBE.id + ')\n' + st.title;
      out.push(st);
    });
    return out;
  }).catch(function (e) {
    return [ping, diagStream('Eccezione top-level', (e && e.message ? e.message : String(e)))];
  });
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { getStreams: getStreams };
} else {
  globalThis.getStreams = getStreams;
}

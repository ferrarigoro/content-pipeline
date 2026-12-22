const fs = require('node:fs');
const path = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');
const { gotoWithRetry, isRetryableHttpStatus } = require('../utils/browserHelper');

const SONGBOOK_INDEX_URL = 'https://wol.jw.org/es/wol/publication/r4/lp-s/sjj';
const MEDIATOR_CATEGORY_URL =
  'https://b.jw-cdn.org/apis/mediator/v1/categories/S/VODSJJMeetings?detailed=1&clientType=www';
const DEFAULT_SONGS_CATALOG_PATH = path.join(__dirname, '../../private_data/Songs/songs_catalog.json');

const ANCHORED_SONG_NUMBER_REGEX = /^(?:canci[oó]n\s+)?(\d+)\b/i;
const MEDIATOR_SONG_KEY_REGEX = /^pub-sjjm_(\d+)_VIDEO$/i;
const DURATION_MMSS_REGEX = /^(\d+):([0-5]\d)$/;

const MEDIATOR_TIMEOUT_MS = 15000;
const MEDIATOR_RETRY_DELAYS_MS = [1500, 4000];

// Cachés estrictamente en memoria por corrida (nunca persistidas entre días)
let songIndexCache = null;
let songIndexAttemptedFailed = false;
const songDataCache = new Map();
let songDurationsState = { loaded: false, failed: false, map: new Map() };
let songCatalogState = { loaded: false, exists: false, path: null, map: new Map() };
const catalogDriftMap = new Map();

function resetSongsCache() {
  songIndexCache = null;
  songIndexAttemptedFailed = false;
  songDataCache.clear();
  songDurationsState = { loaded: false, failed: false, map: new Map() };
  songCatalogState = { loaded: false, exists: false, path: null, map: new Map() };
  catalogDriftMap.clear();
}

function getSongCatalogDrift() {
  return Array.from(catalogDriftMap.values()).sort(
    (a, b) => parseInt(a.number, 10) - parseInt(b.number, 10)
  );
}

function buildMediatorItemUrl(songNumber) {
  return `https://b.jw-cdn.org/apis/mediator/v1/media-items/S/pub-sjjm_${songNumber}_VIDEO?clientType=www`;
}

/**
 * Formatea una cantidad total de segundos a `m:ss` (truncando decimales).
 */
function formatDurationFromSeconds(totalSeconds) {
  if (typeof totalSeconds !== 'number' || !Number.isFinite(totalSeconds) || totalSeconds < 0) {
    return null;
  }
  const wholeSeconds = Math.floor(totalSeconds);
  const minutes = Math.floor(wholeSeconds / 60);
  const seconds = wholeSeconds % 60;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/**
 * Deriva `{ duration, durationSeconds }` garantizando el invariante:
 * ambos nulos o ambos presentes y exactamente equivalentes (`duration === format(durationSeconds)`).
 */
function parseDurationInfo(rawFormatted, rawSeconds) {
  if (typeof rawFormatted === 'string') {
    const trimmed = rawFormatted.trim();
    const match = trimmed.match(DURATION_MMSS_REGEX);
    if (match) {
      const minutes = parseInt(match[1], 10);
      const seconds = parseInt(match[2], 10);
      const durationSeconds = minutes * 60 + seconds;
      return {
        duration: formatDurationFromSeconds(durationSeconds),
        durationSeconds,
      };
    }
  }

  if (typeof rawSeconds === 'number' && Number.isFinite(rawSeconds) && rawSeconds >= 0) {
    const durationSeconds = Math.floor(rawSeconds);
    return {
      duration: formatDurationFromSeconds(durationSeconds),
      durationSeconds,
    };
  }

  return {
    duration: null,
    durationSeconds: null,
  };
}

/**
 * Extrae el mapa { "1": { duration: "2:20", durationSeconds: 140 } } desde una respuesta JSON
 * de la API Mediator de JW.org (categoría `VODSJJMeetings` o ítem individual `pub-sjjm_<N>_VIDEO`).
 */
function extractSongDurationsFromMediator(payload) {
  const durationsMap = new Map();
  const items = Array.isArray(payload?.category?.media)
    ? payload.category.media
    : Array.isArray(payload?.media)
      ? payload.media
      : [];

  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const key = String(item.languageAgnosticNaturalKey || '').trim();
    const match = key.match(MEDIATOR_SONG_KEY_REGEX);
    if (!match) continue;

    const num = String(parseInt(match[1], 10));
    if (num === 'NaN' || durationsMap.has(num)) continue;

    const durationInfo = parseDurationInfo(item.durationFormattedHHMM, item.duration);
    if (durationInfo.duration !== null && durationInfo.durationSeconds !== null) {
      durationsMap.set(num, durationInfo);
    }
  }

  return durationsMap;
}

/**
 * Normaliza entradas de canciones a números limpios sin valores nulos ni duplicados,
 * preservando el orden original.
 */
function normalizeSongNumbers(rawSongs) {
  if (!Array.isArray(rawSongs)) return [];

  const result = [];
  const seen = new Set();

  for (const raw of rawSongs) {
    if (raw === null || raw === undefined) continue;
    const digits = String(raw).replace(/\D/g, '').trim();
    if (digits && !seen.has(digits)) {
      seen.add(digits);
      result.push(digits);
    }
  }

  return result;
}

/**
 * Construye el mapa { "14": "https://..." } desde los enlaces del índice del cancionero `sjj`,
 * usando regex anclada para evitar capturar años, rangos o notas al pie.
 */
function extractSongLinksFromEntries(entries) {
  const linkMap = new Map();
  if (!Array.isArray(entries)) return linkMap;

  for (const entry of entries) {
    if (!entry || typeof entry.href !== 'string' || !entry.href.includes('/wol/d/')) continue;
    const text = String(entry.text || '').replace(/[\s\u00A0]+/g, ' ').trim();
    const match = text.match(ANCHORED_SONG_NUMBER_REGEX);
    if (!match) continue;

    const num = String(parseInt(match[1], 10));
    if (num !== 'NaN' && !linkMap.has(num)) {
      linkMap.set(num, entry.href);
    }
  }

  return linkMap;
}

/**
 * Normaliza una entrada de canción proveniente de `songs_catalog.json`.
 */
function normalizeCatalogEntry(rawNumber, rawEntry) {
  if (!rawEntry || typeof rawEntry !== 'object') return null;
  const digits = String(rawEntry.number ?? rawNumber ?? '').replace(/\D/g, '').trim();
  const num = digits ? String(parseInt(digits, 10)) : '';
  if (!num || num === 'NaN') return null;

  const title = typeof rawEntry.title === 'string' ? rawEntry.title.trim() : '';
  const lyrics = typeof rawEntry.lyrics === 'string' ? rawEntry.lyrics.replace(/\r\n/g, '\n').trim() : '';
  const durationInfo = parseDurationInfo(rawEntry.duration, rawEntry.durationSeconds);

  return {
    number: num,
    title: title || `Canción ${num}`,
    lyrics,
    duration: durationInfo.duration,
    durationSeconds: durationInfo.durationSeconds,
  };
}

/**
 * Carga el catálogo de respaldo desde disco de manera tolerante (nunca aborta si falta).
 */
function loadSongsCatalog(catalogPath) {
  const resolvedPath =
    catalogPath !== undefined
      ? catalogPath
      : process.env.SONGS_CATALOG_PATH || DEFAULT_SONGS_CATALOG_PATH;

  if (!resolvedPath || !fs.existsSync(resolvedPath)) {
    return { exists: false, path: resolvedPath || null, map: new Map() };
  }

  try {
    const raw = fs.readFileSync(resolvedPath, 'utf-8').replace(/^\uFEFF/, '');
    const parsed = JSON.parse(raw);
    const map = new Map();
    const source = parsed && typeof parsed === 'object' ? parsed.songs : null;

    if (Array.isArray(source)) {
      for (const entry of source) {
        const normalized = normalizeCatalogEntry(entry?.number, entry);
        if (normalized) map.set(normalized.number, normalized);
      }
    } else if (source && typeof source === 'object') {
      for (const [key, entry] of Object.entries(source)) {
        const normalized = normalizeCatalogEntry(key, entry);
        if (normalized) map.set(normalized.number, normalized);
      }
    }

    return { exists: true, path: resolvedPath, map };
  } catch (err) {
    console.warn(`⚠️ No se pudo leer el catálogo local de canciones (${resolvedPath}): ${err.message}`);
    return { exists: false, path: resolvedPath, map: new Map() };
  }
}

function normalizeComparableText(value) {
  return String(value || '').replace(/\r\n/g, '\n').trim();
}

/**
 * Compara los campos obtenidos online contra la entrada del catálogo de respaldo
 * para detectar canciones nuevas o modificadas.
 */
function detectCatalogDrift(freshSong, catalogSong, availability = {}) {
  const { hasOnlineText = false, hasOnlineDuration = false } = availability;
  if (!freshSong || (!hasOnlineText && !hasOnlineDuration)) return null;

  if (!catalogSong) {
    return {
      number: freshSong.number,
      status: 'missing_in_catalog',
      changedFields: ['new_song'],
    };
  }

  const changedFields = [];

  if (hasOnlineText) {
    if (normalizeComparableText(freshSong.title) !== normalizeComparableText(catalogSong.title)) {
      changedFields.push('title');
    }
    if (normalizeComparableText(freshSong.lyrics) !== normalizeComparableText(catalogSong.lyrics)) {
      changedFields.push('lyrics');
    }
  }

  if (hasOnlineDuration) {
    if (freshSong.duration !== catalogSong.duration) {
      changedFields.push('duration');
    }
    if (freshSong.durationSeconds !== catalogSong.durationSeconds) {
      changedFields.push('durationSeconds');
    }
  }

  if (changedFields.length === 0) return null;

  return {
    number: freshSong.number,
    status: 'changed',
    changedFields,
  };
}

/**
 * Resuelve la lista ordenada de canciones de una reunión a partir de un Map cacheado,
 * preservando el orden exacto (apertura / intermedia / conclusión).
 */
function resolveOrderedSongs(rawSongs, songsMap) {
  if (!songsMap || songsMap.size === 0) return null;
  const numbers = normalizeSongNumbers(rawSongs);
  const resolved = [];

  for (const num of numbers) {
    const song = songsMap.get(num);
    if (song) {
      resolved.push(song);
    }
  }

  return resolved.length > 0 ? resolved : null;
}

async function fetchJsonWithRetry(url, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch no está disponible en este entorno Node.js');
  }

  const timeoutMs = options.timeoutMs ?? MEDIATOR_TIMEOUT_MS;
  const retryDelaysMs = options.retryDelaysMs ?? MEDIATOR_RETRY_DELAYS_MS;
  const label = options.label || url;
  const maxAttempts = retryDelaysMs.length + 1;

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const fetchOptions = {
        headers: {
          Accept: 'application/json',
        },
      };
      if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
        fetchOptions.signal = AbortSignal.timeout(timeoutMs);
      }

      const response = await fetchImpl(url, fetchOptions);
      if (!response) {
        throw new Error(`Sin respuesta HTTP desde ${url}`);
      }

      if (!response.ok) {
        const status = response.status;
        const err = new Error(`HTTP ${status} en ${url}`);
        err.status = status;
        err.retryable = isRetryableHttpStatus(status);
        throw err;
      }

      return await response.json();
    } catch (err) {
      lastError = err;
      if (err && err.retryable === false) {
        throw err;
      }

      if (attempt < maxAttempts) {
        const delayMs = retryDelaysMs[attempt - 1];
        console.warn(
          `⚠️ Falló consulta (${label}, intento ${attempt}/${maxAttempts}): ${err.message}. Reintentando en ${delayMs}ms...`
        );
        await sleep(delayMs);
      }
    }
  }

  throw lastError;
}

async function ensureSongDurationsMap(options = {}) {
  if (options.durationsMap instanceof Map) {
    return { loaded: true, failed: false, map: options.durationsMap };
  }

  if (options.skipMediatorFetch) {
    return { loaded: false, failed: false, map: new Map() };
  }

  if (songDurationsState.loaded || songDurationsState.failed) {
    return songDurationsState;
  }

  const durationsUrl = options.durationsUrl || MEDIATOR_CATEGORY_URL;

  try {
    console.log(`Cargando duraciones de canciones desde Mediator API: ${durationsUrl}`);
    const payload = await fetchJsonWithRetry(durationsUrl, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.mediatorTimeoutMs,
      retryDelaysMs: options.mediatorRetryDelaysMs,
      label: 'duraciones VODSJJMeetings',
    });

    const map = extractSongDurationsFromMediator(payload);
    if (map.size === 0) {
      throw new Error('La respuesta de Mediator API no incluyó duraciones válidas de canciones');
    }

    songDurationsState = { loaded: true, failed: false, map };
    console.log(`✅ Duraciones de canciones cargadas desde Mediator API (${map.size} canciones).`);
    return songDurationsState;
  } catch (err) {
    console.warn(`⚠️ No se pudieron cargar duraciones desde Mediator API: ${err.message}`);
    songDurationsState = { loaded: false, failed: true, map: new Map() };
    return songDurationsState;
  }
}

async function fetchSingleSongDuration(songNumber, options = {}) {
  if (options.skipMediatorFetch) return null;

  const url = buildMediatorItemUrl(songNumber);
  try {
    const payload = await fetchJsonWithRetry(url, {
      fetchImpl: options.fetchImpl,
      timeoutMs: options.mediatorTimeoutMs,
      retryDelaysMs: options.mediatorRetryDelaysMs ?? [1000],
      label: `duración canción ${songNumber}`,
    });
    const map = extractSongDurationsFromMediator(payload);
    const info = map.get(songNumber) || null;
    if (info && songDurationsState.loaded) {
      songDurationsState.map.set(songNumber, info);
    }
    return info;
  } catch (err) {
    console.warn(`⚠️ Fallback individual de duración falló para canción ${songNumber}: ${err.message}`);
    return null;
  }
}

function ensureSongsCatalog(options = {}) {
  if (options.catalog instanceof Map) {
    return { exists: true, path: null, map: options.catalog };
  }

  if (options.catalogPath !== undefined) {
    return loadSongsCatalog(options.catalogPath);
  }

  if (!songCatalogState.loaded) {
    const loaded = loadSongsCatalog();
    songCatalogState = { loaded: true, ...loaded };
    if (loaded.exists) {
      console.log(`📚 Catálogo de respaldo de canciones cargado (${loaded.map.size} canciones).`);
    }
  }

  return songCatalogState;
}

async function ensureSongIndex(page) {
  if (songIndexCache) {
    return songIndexCache;
  }

  console.log(`Cargando índice del cancionero (sjj) una sola vez: ${SONGBOOK_INDEX_URL}`);
  await gotoWithRetry(page, SONGBOOK_INDEX_URL, { label: 'índice de canciones sjj' });

  const entries = await page.evaluate(() => {
    const root =
      document.querySelector('#article') ||
      document.querySelector('.article') ||
      document.querySelector('main') ||
      document.body;
    if (!root) return [];

    const links = root.querySelectorAll('a[href*="/wol/d/"]');
    const items = [];
    for (let i = 0; i < links.length; i++) {
      items.push({
        href: links[i].href,
        text: (links[i].innerText || links[i].textContent || '').trim(),
      });
    }
    return items;
  });

  const linkMap = extractSongLinksFromEntries(entries);
  if (linkMap.size > 0) {
    songIndexCache = linkMap;
  }
  return linkMap;
}

async function scrapeSongTextFromUrl(page, url, num) {
  await gotoWithRetry(page, url, { label: `canción ${num}` });

  return page.evaluate(() => {
    const titleEl = document.querySelector('h1');
    const title = titleEl
      ? (titleEl.innerText || titleEl.textContent || '').replace(/[\s\u00A0]+/g, ' ').trim()
      : '';

    const lyricsBlocks = [];
    const targetList = document.querySelector('ol.source');
    if (targetList) {
      const lis = targetList.querySelectorAll(':scope > li');
      for (let i = 0; i < lis.length; i++) {
        const stanzaLines = [];
        const children = lis[i].children;
        for (let j = 0; j < children.length; j++) {
          const child = children[j];
          const tag = child.tagName.toLowerCase();
          // Conservamos innerText para preservar <br> internos de cada estrofa
          const text = (child.innerText || child.textContent || '').trim();
          if (text) {
            if (tag === 'p') stanzaLines.push(text);
            else if (tag === 'div') stanzaLines.push('\n' + text);
          }
        }
        if (stanzaLines.length > 0) lyricsBlocks.push(stanzaLines.join('\n').trim());
      }
    }
    return { title, lyrics: lyricsBlocks.join('\n\n').trim() };
  });
}

/**
 * Extrae las canciones solicitadas reutilizando la caché en memoria del índice, letras y duraciones.
 * Usa fuentes online primero y aplica respaldo granular desde `songs_catalog.json` si alguna fuente falla.
 * Devuelve un Map<string, { number, title, lyrics, duration, durationSeconds }>.
 */
async function scrapeSongsMap(page, rawSongs, options = {}) {
  const songNumbers = normalizeSongNumbers(rawSongs);
  const resultMap = new Map();

  if (songNumbers.length === 0) return resultMap;

  const missingNumbers = [];
  for (const num of songNumbers) {
    if (songDataCache.has(num)) {
      resultMap.set(num, songDataCache.get(num));
    } else {
      missingNumbers.push(num);
    }
  }

  if (missingNumbers.length === 0) {
    console.log(`♻️ Canciones obtenidas desde caché en memoria: ${songNumbers.join(', ')}`);
    return resultMap;
  }

  console.log(`Buscando canciones pendientes: ${missingNumbers.join(', ')}`);

  const catalogInfo = ensureSongsCatalog(options);
  const catalogMap = catalogInfo.map;
  const durationsState = await ensureSongDurationsMap(options);

  let linkMap = new Map();
  if (page && !songIndexAttemptedFailed) {
    try {
      linkMap = await ensureSongIndex(page);
    } catch (err) {
      songIndexAttemptedFailed = true;
      if (catalogMap.size > 0) {
        console.warn(
          `⚠️ Error cargando índice sjj (${err.message}); se usará el catálogo de respaldo local para letras.`
        );
      } else {
        throw err;
      }
    }
  }

  for (const num of missingNumbers) {
    const catalogSong = catalogMap.get(num) || null;
    const url = linkMap.get(num);

    let title = '';
    let lyrics = '';
    let hasOnlineText = false;

    if (url && page) {
      try {
        console.log(`Extrayendo letra de la canción ${num}...`);
        const songData = await scrapeSongTextFromUrl(page, url, num);
        title = songData.title || `Canción ${num}`;
        lyrics = songData.lyrics || '';
        hasOnlineText = lyrics.length > 0;
      } catch (err) {
        console.warn(`⚠️ Error extrayendo canción ${num}: ${err.message}`);
      }
    } else if (!catalogSong) {
      console.warn(`⚠️ No se encontró URL para la canción ${num}`);
    }

    if (!hasOnlineText && catalogSong && catalogSong.lyrics) {
      console.warn(`🛟 Usando letra de respaldo local para la canción ${num}.`);
      title = catalogSong.title || title || `Canción ${num}`;
      lyrics = catalogSong.lyrics;
    }

    if (!title && !lyrics && !catalogSong) {
      continue;
    }

    // Resolución de duración: categoría Mediator -> fallback individual Mediator -> catálogo local -> null
    let durationInfo = durationsState.map.get(num) || null;
    let hasOnlineDuration = Boolean(durationInfo);

    if (!durationInfo && durationsState.loaded && options.enableSingleDurationFallback !== false) {
      const singleDuration = await fetchSingleSongDuration(num, options);
      if (singleDuration) {
        durationInfo = singleDuration;
        hasOnlineDuration = true;
      }
    }

    if (!durationInfo && catalogSong && catalogSong.duration !== null && catalogSong.durationSeconds !== null) {
      console.warn(`🛟 Usando duración de respaldo local para la canción ${num} (${catalogSong.duration}).`);
      durationInfo = {
        duration: catalogSong.duration,
        durationSeconds: catalogSong.durationSeconds,
      };
    }

    const songRecord = {
      number: num,
      title: title || `Canción ${num}`,
      lyrics,
      duration: durationInfo ? durationInfo.duration : null,
      durationSeconds: durationInfo ? durationInfo.durationSeconds : null,
    };

    if (catalogInfo.exists) {
      const drift = detectCatalogDrift(songRecord, catalogSong, {
        hasOnlineText,
        hasOnlineDuration,
      });
      if (drift) {
        catalogDriftMap.set(num, drift);
        const detail =
          drift.status === 'missing_in_catalog'
            ? 'no existe en songs_catalog.json'
            : `cambió en [${drift.changedFields.join(', ')}]`;
        console.warn(`🔔 Catálogo de canciones desactualizado (canción ${num}): ${detail}.`);
      }
    }

    // Nunca cachear letras vacías para permitir reintentos si falló la extracción
    if (songRecord.lyrics.length > 0) {
      songDataCache.set(num, songRecord);
    }
    resultMap.set(num, songRecord);
  }

  return resultMap;
}

// Wrapper retrocompatible que retorna arreglo ordenado
async function scrapeSongs(page, rawSongs, options = {}) {
  const map = await scrapeSongsMap(page, rawSongs, options);
  return resolveOrderedSongs(rawSongs, map);
}

module.exports = {
  SONGBOOK_INDEX_URL,
  MEDIATOR_CATEGORY_URL,
  DEFAULT_SONGS_CATALOG_PATH,
  resetSongsCache,
  getSongCatalogDrift,
  buildMediatorItemUrl,
  formatDurationFromSeconds,
  parseDurationInfo,
  extractSongDurationsFromMediator,
  normalizeSongNumbers,
  extractSongLinksFromEntries,
  loadSongsCatalog,
  detectCatalogDrift,
  resolveOrderedSongs,
  ensureSongDurationsMap,
  ensureSongIndex,
  scrapeSongTextFromUrl,
  scrapeSongsMap,
  scrapeSongs,
};

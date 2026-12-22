const { gotoWithRetry } = require('../utils/browserHelper');

const SONGBOOK_INDEX_URL = 'https://wol.jw.org/es/wol/publication/r4/lp-s/sjj';
const ANCHORED_SONG_NUMBER_REGEX = /^(?:canci[oó]n\s+)?(\d+)\b/i;

// Cachés estrictamente en memoria por corrida (nunca persistidas entre días)
let songIndexCache = null;
const songDataCache = new Map();

function resetSongsCache() {
  songIndexCache = null;
  songDataCache.clear();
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

/**
 * Extrae las canciones solicitadas reutilizando la caché en memoria del índice y de letras.
 * Devuelve un Map<string, { number, title, lyrics }>.
 */
async function scrapeSongsMap(page, rawSongs) {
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
  const linkMap = await ensureSongIndex(page);

  for (const num of missingNumbers) {
    const url = linkMap.get(num);
    if (!url) {
      console.warn(`⚠️ No se encontró URL para la canción ${num}`);
      continue;
    }

    try {
      console.log(`Extrayendo letra de la canción ${num}...`);
      await gotoWithRetry(page, url, { label: `canción ${num}` });

      const songData = await page.evaluate(() => {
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

      const songRecord = {
        number: num,
        title: songData.title || `Canción ${num}`,
        lyrics: songData.lyrics,
      };

      // Nunca cachear letras vacías para permitir reintentos si falló la extracción
      if (songRecord.lyrics.length > 0) {
        songDataCache.set(num, songRecord);
      }
      resultMap.set(num, songRecord);
    } catch (err) {
      console.warn(`⚠️ Error extrayendo canción ${num}: ${err.message}`);
    }
  }

  return resultMap;
}

// Wrapper retrocompatible que retorna arreglo ordenado
async function scrapeSongs(page, rawSongs) {
  const map = await scrapeSongsMap(page, rawSongs);
  return resolveOrderedSongs(rawSongs, map);
}

module.exports = {
  SONGBOOK_INDEX_URL,
  resetSongsCache,
  normalizeSongNumbers,
  extractSongLinksFromEntries,
  resolveOrderedSongs,
  scrapeSongsMap,
  scrapeSongs,
};

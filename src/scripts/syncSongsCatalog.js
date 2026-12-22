const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { setTimeout: sleep } = require('node:timers/promises');
const { launchBrowser } = require('../config/puppeteer.config');
const { configureLightweightPage } = require('../utils/browserHelper');
const {
  SONGBOOK_INDEX_URL,
  MEDIATOR_CATEGORY_URL,
  DEFAULT_SONGS_CATALOG_PATH,
  resetSongsCache,
  normalizeSongNumbers,
  loadSongsCatalog,
  ensureSongDurationsMap,
  ensureSongIndex,
  scrapeSongTextFromUrl,
  buildMediatorItemUrl,
  extractSongDurationsFromMediator,
} = require('../scrapers/songsScraper');

const CATALOG_SCHEMA_VERSION = 1;
const DEFAULT_DELAY_MS = 350;

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      out: { type: 'string' },
      'only-missing': { type: 'boolean', default: false },
      'durations-only': { type: 'boolean', default: false },
      songs: { type: 'string' },
      'delay-ms': { type: 'string' },
    },
  });

  const outPath = path.resolve(
    values.out || process.env.SONGS_CATALOG_PATH || DEFAULT_SONGS_CATALOG_PATH
  );
  const onlyMissing = Boolean(values['only-missing']);
  const durationsOnly = Boolean(values['durations-only']);
  const targetSongs = values.songs
    ? normalizeSongNumbers(values.songs.split(','))
    : null;

  let delayMs = DEFAULT_DELAY_MS;
  if (values['delay-ms'] !== undefined) {
    const parsedDelay = Number(values['delay-ms']);
    if (!Number.isFinite(parsedDelay) || parsedDelay < 0) {
      throw new Error(`Valor inválido para --delay-ms: "${values['delay-ms']}"`);
    }
    delayMs = Math.floor(parsedDelay);
  }

  return { outPath, onlyMissing, durationsOnly, targetSongs, delayMs };
}

async function fetchSingleDurationFallback(songNumber) {
  const url = buildMediatorItemUrl(songNumber);
  try {
    const res = await fetch(url, {
      headers: { Accept: 'application/json' },
      signal: AbortSignal.timeout(15000),
    });
    if (!res.ok) return null;
    const payload = await res.json();
    const map = extractSongDurationsFromMediator(payload);
    return map.get(songNumber) || null;
  } catch {
    return null;
  }
}

function buildCatalogDocument(songsMap, updatedAt = new Date().toISOString()) {
  const sortedNumbers = Array.from(songsMap.keys()).sort(
    (a, b) => parseInt(a, 10) - parseInt(b, 10)
  );
  const songsObj = {};

  for (const num of sortedNumbers) {
    const entry = songsMap.get(num);
    songsObj[num] = {
      number: num,
      title: entry.title,
      lyrics: entry.lyrics,
      duration: entry.duration ?? null,
      durationSeconds: entry.durationSeconds ?? null,
    };
  }

  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    updatedAt,
    songCount: sortedNumbers.length,
    sources: {
      lyrics: SONGBOOK_INDEX_URL,
      durations: MEDIATOR_CATEGORY_URL,
    },
    songs: songsObj,
  };
}

async function syncSongsCatalog(options) {
  resetSongsCache();

  const existing = loadSongsCatalog(options.outPath);
  const mergedMap = new Map(existing.map);
  if (existing.exists) {
    console.log(`📚 Catálogo existente cargado desde ${options.outPath} (${mergedMap.size} canciones).`);
  }

  // 1. Obtener duraciones desde Mediator API (1 sola consulta)
  const durationsState = await ensureSongDurationsMap();
  const durationsMap = durationsState.map;

  if (options.durationsOnly) {
    if (mergedMap.size === 0) {
      throw new Error(
        `No existe un catálogo previo en ${options.outPath} para ejecutar --durations-only.`
      );
    }

    const targets = options.targetSongs || Array.from(mergedMap.keys());
    let updatedCount = 0;

    for (const num of targets) {
      const current = mergedMap.get(num);
      if (!current) continue;
      const freshDur = durationsMap.get(num) || (await fetchSingleDurationFallback(num));
      if (freshDur) {
        mergedMap.set(num, {
          ...current,
          duration: freshDur.duration,
          durationSeconds: freshDur.durationSeconds,
        });
        updatedCount++;
      }
    }

    const doc = buildCatalogDocument(mergedMap);
    await fs.mkdir(path.dirname(options.outPath), { recursive: true });
    await fs.writeFile(options.outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf-8');
    console.log(
      `✅ Duraciones actualizadas para ${updatedCount}/${targets.length} canciones en ${options.outPath}.`
    );
    return doc;
  }

  // 2. Extraer índice y letras desde wol.jw.org
  let browser = null;
  const failures = [];

  try {
    browser = await launchBrowser();
    const page = await browser.newPage();
    await configureLightweightPage(page);

    const linkMap = await ensureSongIndex(page);
    if (linkMap.size === 0) {
      throw new Error('No se pudieron obtener enlaces de canciones desde el índice sjj.');
    }

    const allIndexNumbers = Array.from(linkMap.keys()).sort(
      (a, b) => parseInt(a, 10) - parseInt(b, 10)
    );
    const requestedNumbers = options.targetSongs || allIndexNumbers;
    const numbersToFetch = requestedNumbers.filter((num) => {
      if (!options.onlyMissing) return true;
      const prev = mergedMap.get(num);
      return !(prev && prev.lyrics && prev.lyrics.length > 0);
    });

    console.log(
      `🎵 Sincronizando ${numbersToFetch.length} canción(es) de ${allIndexNumbers.length} disponibles en el índice sjj...`
    );

    // En modo --only-missing, igual refrescamos duraciones de las canciones existentes
    if (options.onlyMissing) {
      for (const [num, entry] of mergedMap.entries()) {
        const freshDur = durationsMap.get(num);
        if (freshDur) {
          mergedMap.set(num, {
            ...entry,
            duration: freshDur.duration,
            durationSeconds: freshDur.durationSeconds,
          });
        }
      }
    }

    for (let i = 0; i < numbersToFetch.length; i++) {
      const num = numbersToFetch[i];
      const url = linkMap.get(num);
      const prev = mergedMap.get(num) || null;

      if (!url) {
        console.warn(`⚠️ Canción ${num} no encontrada en el índice sjj.`);
        failures.push({ number: num, reason: 'Sin URL en índice sjj' });
        continue;
      }

      try {
        const songData = await scrapeSongTextFromUrl(page, url, num);
        let durationInfo = durationsMap.get(num) || null;
        if (!durationInfo && durationsState.loaded) {
          durationInfo = await fetchSingleDurationFallback(num);
        }
        if (!durationInfo && prev && prev.duration !== null && prev.durationSeconds !== null) {
          durationInfo = { duration: prev.duration, durationSeconds: prev.durationSeconds };
        }

        const lyrics = songData.lyrics || prev?.lyrics || '';
        const title = songData.title || prev?.title || `Canción ${num}`;

        if (!lyrics) {
          failures.push({ number: num, reason: 'Letra vacía' });
        }

        mergedMap.set(num, {
          number: num,
          title,
          lyrics,
          duration: durationInfo ? durationInfo.duration : null,
          durationSeconds: durationInfo ? durationInfo.durationSeconds : null,
        });

        if ((i + 1) % 20 === 0 || i + 1 === numbersToFetch.length) {
          console.log(`   Progreso: ${i + 1}/${numbersToFetch.length} (última: #${num})`);
        }
      } catch (err) {
        console.warn(`⚠️ Error sincronizando canción ${num}: ${err.message}`);
        failures.push({ number: num, reason: err.message });
      }

      if (options.delayMs > 0 && i + 1 < numbersToFetch.length) {
        await sleep(options.delayMs);
      }
    }
  } finally {
    if (browser) {
      await browser.close().catch(() => {});
    }
  }

  const doc = buildCatalogDocument(mergedMap);
  await fs.mkdir(path.dirname(options.outPath), { recursive: true });
  await fs.writeFile(options.outPath, `${JSON.stringify(doc, null, 2)}\n`, 'utf-8');

  const songsList = Object.values(doc.songs);
  const withLyrics = songsList.filter((s) => s.lyrics && s.lyrics.length > 0).length;
  const withDuration = songsList.filter(
    (s) => s.duration !== null && Number.isInteger(s.durationSeconds)
  ).length;

  console.log(`\n✅ Catálogo guardado en ${options.outPath}`);
  console.log(
    `   Total: ${doc.songCount} | Con letra: ${withLyrics} | Con duración: ${withDuration} | Fallos: ${failures.length}`
  );

  if (failures.length > 0) {
    console.warn(
      `⚠️ Canciones con problemas: ${failures.map((f) => `#${f.number} (${f.reason})`).join(', ')}`
    );
    process.exitCode = 1;
  }

  return doc;
}

async function run() {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    await syncSongsCatalog(options);
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  }
}

if (require.main === module) {
  run();
}

module.exports = {
  parseCliArgs,
  buildCatalogDocument,
  syncSongsCatalog,
};

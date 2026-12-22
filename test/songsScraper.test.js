const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {
  SONGBOOK_INDEX_URL,
  MEDIATOR_CATEGORY_URL,
  buildMediatorItemUrl,
  resetSongsCache,
  getSongCatalogDrift,
  formatDurationFromSeconds,
  parseDurationInfo,
  extractSongDurationsFromMediator,
  normalizeSongNumbers,
  extractSongLinksFromEntries,
  loadSongsCatalog,
  detectCatalogDrift,
  resolveOrderedSongs,
  scrapeSongsMap,
} = require('../src/scrapers/songsScraper');

function createJsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    async json() {
      return payload;
    },
  };
}

describe('songsScraper', () => {
  beforeEach(() => {
    resetSongsCache();
  });

  it('normaliza números de canciones tolerando nulos y preservando orden sin duplicados', () => {
    assert.deepEqual(
      normalizeSongNumbers([null, undefined, 'Canción 55', '14', 'CANCIÓN 55', '', '  102  ']),
      ['55', '14', '102']
    );
  });

  it('ancla la regex del índice sjj para ignorar rangos, años y notas', () => {
    const map = extractSongLinksFromEntries([
      { href: 'https://wol.jw.org/es/wol/d/r4/lp-s/999', text: 'Canciones 1-50' },
      { href: 'https://wol.jw.org/es/wol/d/r4/lp-s/998', text: 'Introducción 2027' },
      { href: 'https://wol.jw.org/es/wol/d/r4/lp-s/1102016814', text: '14. Alabemos al nuevo Rey de la Tierra' },
      { href: 'https://wol.jw.org/es/wol/d/r4/lp-s/1102016855', text: 'Canción 55 No les tengamos miedo' },
    ]);

    assert.equal(map.has('1'), false);
    assert.equal(map.has('2027'), false);
    assert.equal(map.get('14'), 'https://wol.jw.org/es/wol/d/r4/lp-s/1102016814');
    assert.equal(map.get('55'), 'https://wol.jw.org/es/wol/d/r4/lp-s/1102016855');
  });

  it('formatea y parsea duraciones garantizando consistencia entre m:ss y segundos enteros', () => {
    assert.equal(formatDurationFromSeconds(140.864), '2:20');
    assert.equal(formatDurationFromSeconds(125.9), '2:05');
    assert.equal(formatDurationFromSeconds(0), '0:00');
    assert.equal(formatDurationFromSeconds(-5), null);

    // Prioriza durationFormattedHHMM y normaliza ceros a la izquierda en minutos
    assert.deepEqual(parseDurationInfo('02:05', 125.8), {
      duration: '2:05',
      durationSeconds: 125,
    });
    // Fallback numérico con truncado (coincide con convención de Mediator)
    assert.deepEqual(parseDurationInfo(null, 174.847), {
      duration: '2:54',
      durationSeconds: 174,
    });
    // Entradas inválidas mantienen ambos campos en null
    assert.deepEqual(parseDurationInfo('invalid', null), {
      duration: null,
      durationSeconds: null,
    });
  });

  it('extrae duraciones de Mediator API filtrando claves ajenas y normalizando ceros', () => {
    const map = extractSongDurationsFromMediator({
      category: {
        media: [
          {
            languageAgnosticNaturalKey: 'pub-sjjm_001_VIDEO',
            duration: 140.864,
            durationFormattedHHMM: '2:20',
          },
          {
            languageAgnosticNaturalKey: 'pub-sjjm_138_VIDEO',
            duration: 174.847,
            durationFormattedHHMM: '2:54',
          },
          {
            languageAgnosticNaturalKey: 'pub-sjjc_1_VIDEO',
            duration: 190.2,
            durationFormattedHHMM: '3:10',
          },
          {
            languageAgnosticNaturalKey: 'pub-sjjm_intro_VIDEO',
            duration: 45,
            durationFormattedHHMM: '0:45',
          },
        ],
      },
    });

    assert.equal(map.size, 2);
    assert.deepEqual(map.get('1'), { duration: '2:20', durationSeconds: 140 });
    assert.deepEqual(map.get('138'), { duration: '2:54', durationSeconds: 174 });
    assert.equal(map.has('intro'), false);
  });

  it('preserva el orden exacto de canciones por reunión incluso con canciones compartidas o sin Atalaya', () => {
    const map = new Map([
      ['55', { number: '55', title: 'Canción 55', lyrics: 'Letra 55', duration: '2:30', durationSeconds: 150 }],
      ['14', { number: '14', title: 'Canción 14', lyrics: 'Letra 14', duration: '3:05', durationSeconds: 185 }],
      ['88', { number: '88', title: 'Canción 88', lyrics: 'Letra 88', duration: '2:12', durationSeconds: 132 }],
    ]);

    assert.equal(resolveOrderedSongs([], map), null);
    assert.deepEqual(
      resolveOrderedSongs(['14', '55', '88'], map).map((s) => s.number),
      ['14', '55', '88']
    );
    assert.deepEqual(
      resolveOrderedSongs(['88', '14'], map).map((s) => s.number),
      ['88', '14']
    );
  });

  it('cachea en memoria el índice sjj, duraciones Mediator (1 sola petición) y letras entre semanas', async () => {
    const visitedUrls = [];
    const fetchedUrls = [];
    let currentUrl = '';

    const mockPage = {
      async goto(url) {
        visitedUrls.push(url);
        currentUrl = url;
        return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
      },
      async evaluate() {
        if (currentUrl === SONGBOOK_INDEX_URL) {
          return [
            { href: 'https://wol.jw.org/es/wol/d/r4/lp-s/s14', text: '14. Canción 14' },
            { href: 'https://wol.jw.org/es/wol/d/r4/lp-s/s55', text: '55. Canción 55' },
          ];
        }
        if (currentUrl.endsWith('/s14')) {
          return { title: '14. Alabemos', lyrics: 'Estrofa 14' };
        }
        return { title: '55. Valor', lyrics: 'Estrofa 55' };
      },
    };

    const mockFetch = async (url) => {
      fetchedUrls.push(url);
      return createJsonResponse({
        category: {
          media: [
            { languageAgnosticNaturalKey: 'pub-sjjm_14_VIDEO', duration: 185.4, durationFormattedHHMM: '3:05' },
            { languageAgnosticNaturalKey: 'pub-sjjm_55_VIDEO', duration: 150.2, durationFormattedHHMM: '2:30' },
          ],
        },
      });
    };

    const opts = { fetchImpl: mockFetch, catalogPath: null };

    // Semana 1 pide 14 y 55 -> 3 navegaciones Puppeteer + 1 fetch Mediator
    const map1 = await scrapeSongsMap(mockPage, ['Canción 14', '55'], opts);
    assert.deepEqual(map1.get('14'), {
      number: '14',
      title: '14. Alabemos',
      lyrics: 'Estrofa 14',
      duration: '3:05',
      durationSeconds: 185,
    });
    assert.deepEqual(map1.get('55'), {
      number: '55',
      title: '55. Valor',
      lyrics: 'Estrofa 55',
      duration: '2:30',
      durationSeconds: 150,
    });
    assert.equal(visitedUrls.length, 3);
    assert.deepEqual(fetchedUrls, [MEDIATOR_CATEGORY_URL]);

    // Semana 2 vuelve a pedir 55 -> 0 navegaciones y 0 fetch adicionales
    const map2 = await scrapeSongsMap(mockPage, ['55'], opts);
    assert.equal(map2.get('55').duration, '2:30');
    assert.equal(visitedUrls.length, 3);
    assert.equal(fetchedUrls.length, 1);
  });

  it('usa el endpoint individual de Mediator como fallback si falta una canción en la categoría', async () => {
    const fetchedUrls = [];
    let currentUrl = '';

    const mockPage = {
      async goto(url) {
        currentUrl = url;
        return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
      },
      async evaluate() {
        if (currentUrl === SONGBOOK_INDEX_URL) {
          return [{ href: 'https://wol.jw.org/es/wol/d/r4/lp-s/s165', text: '165. Nueva canción' }];
        }
        return { title: '165. Nueva canción', lyrics: 'Letra nueva' };
      },
    };

    const mockFetch = async (url) => {
      fetchedUrls.push(url);
      if (url === MEDIATOR_CATEGORY_URL) {
        return createJsonResponse({
          category: {
            media: [
              { languageAgnosticNaturalKey: 'pub-sjjm_1_VIDEO', duration: 140.8, durationFormattedHHMM: '2:20' },
            ],
          },
        });
      }
      if (url === buildMediatorItemUrl('165')) {
        return createJsonResponse({
          media: [
            { languageAgnosticNaturalKey: 'pub-sjjm_165_VIDEO', duration: 192.3, durationFormattedHHMM: '3:12' },
          ],
        });
      }
      return createJsonResponse({}, 404);
    };

    const map = await scrapeSongsMap(mockPage, ['165'], {
      fetchImpl: mockFetch,
      catalogPath: null,
      mediatorRetryDelaysMs: [],
    });

    assert.deepEqual(fetchedUrls, [MEDIATOR_CATEGORY_URL, buildMediatorItemUrl('165')]);
    assert.equal(map.get('165').duration, '3:12');
    assert.equal(map.get('165').durationSeconds, 192);
  });

  it('aplica respaldo granular desde catálogo local cuando falla Mediator o wol.jw.org', async () => {
    const catalog = new Map([
      [
        '1',
        {
          number: '1',
          title: '1. Respaldo título',
          lyrics: 'Letra respaldo 1',
          duration: '2:20',
          durationSeconds: 140,
        },
      ],
      [
        '2',
        {
          number: '2',
          title: '2. Tu nombre es Jehová',
          lyrics: 'Letra respaldo 2',
          duration: '2:59',
          durationSeconds: 179,
        },
      ],
    ]);

    // Caso A: wol.jw.org funciona, Mediator falla -> letra fresca + duración de respaldo
    let currentUrl = '';
    const workingPage = {
      async goto(url) {
        currentUrl = url;
        return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
      },
      async evaluate() {
        if (currentUrl === SONGBOOK_INDEX_URL) {
          return [{ href: 'https://wol.jw.org/es/wol/d/r4/lp-s/s1', text: '1. Canción 1' }];
        }
        return { title: '1. Respaldo título', lyrics: 'Letra respaldo 1' };
      },
    };
    const failingFetch = async () => {
      throw new Error('network down');
    };

    const mapA = await scrapeSongsMap(workingPage, ['1'], {
      fetchImpl: failingFetch,
      catalog,
      mediatorRetryDelaysMs: [],
    });
    assert.deepEqual(mapA.get('1'), {
      number: '1',
      title: '1. Respaldo título',
      lyrics: 'Letra respaldo 1',
      duration: '2:20',
      durationSeconds: 140,
    });
    // No debe reportar drift porque el texto coincide y la duración vino del fallback
    assert.deepEqual(getSongCatalogDrift(), []);

    // Caso B: falla índice wol.jw.org por completo (HTTP 403), pero Mediator funciona -> letra respaldo + duración fresca
    resetSongsCache();
    const failingPage = {
      async goto(url) {
        return { ok: () => false, status: () => 403, statusText: () => 'Forbidden', url: () => url };
      },
    };
    const freshDurationFetch = async () =>
      createJsonResponse({
        category: {
          media: [
            { languageAgnosticNaturalKey: 'pub-sjjm_2_VIDEO', duration: 181.2, durationFormattedHHMM: '3:01' },
          ],
        },
      });

    const mapB = await scrapeSongsMap(failingPage, ['2'], {
      fetchImpl: freshDurationFetch,
      catalog,
      mediatorRetryDelaysMs: [],
    });
    assert.deepEqual(mapB.get('2'), {
      number: '2',
      title: '2. Tu nombre es Jehová',
      lyrics: 'Letra respaldo 2',
      duration: '3:01',
      durationSeconds: 181,
    });
    // Sí debe detectar drift en duration/durationSeconds porque la duración online cambió respecto al catálogo
    assert.deepEqual(getSongCatalogDrift(), [
      { number: '2', status: 'changed', changedFields: ['duration', 'durationSeconds'] },
    ]);
  });

  it('degrada de forma segura a duration null si falla Mediator y no hay catálogo', async () => {
    let currentUrl = '';
    const mockPage = {
      async goto(url) {
        currentUrl = url;
        return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
      },
      async evaluate() {
        if (currentUrl === SONGBOOK_INDEX_URL) {
          return [{ href: 'https://wol.jw.org/es/wol/d/r4/lp-s/s10', text: '10. Alabemos a Jehová' }];
        }
        return { title: '10. Alabemos a Jehová', lyrics: 'Estrofa 10' };
      },
    };

    const map = await scrapeSongsMap(mockPage, ['10'], {
      fetchImpl: async () => createJsonResponse({}, 503),
      catalogPath: null,
      mediatorRetryDelaysMs: [],
    });

    assert.deepEqual(map.get('10'), {
      number: '10',
      title: '10. Alabemos a Jehová',
      lyrics: 'Estrofa 10',
      duration: null,
      durationSeconds: null,
    });
  });

  it('detecta drift en canciones nuevas o editadas y carga catálogo desde disco', () => {
    const driftNew = detectCatalogDrift(
      { number: '165', title: '165. Nueva', lyrics: 'Letra', duration: '3:00', durationSeconds: 180 },
      null,
      { hasOnlineText: true, hasOnlineDuration: true }
    );
    assert.deepEqual(driftNew, {
      number: '165',
      status: 'missing_in_catalog',
      changedFields: ['new_song'],
    });

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'songs-cat-'));
    const catFile = path.join(tmpDir, 'songs_catalog.json');
    try {
      fs.writeFileSync(
        catFile,
        JSON.stringify({
          schemaVersion: 1,
          songs: {
            '1': {
              number: '1',
              title: '1. Las cualidades principales de Jehová',
              lyrics: 'Estrofa 1',
              duration: '2:20',
              durationSeconds: 140,
            },
          },
        }),
        'utf-8'
      );

      const loaded = loadSongsCatalog(catFile);
      assert.equal(loaded.exists, true);
      assert.equal(loaded.map.size, 1);
      assert.equal(loaded.map.get('1').duration, '2:20');
      assert.equal(loaded.map.get('1').durationSeconds, 140);

      const missing = loadSongsCatalog(path.join(tmpDir, 'inexistente.json'));
      assert.equal(missing.exists, false);
      assert.equal(missing.map.size, 0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});

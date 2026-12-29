const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const {
  DEFAULT_WHATS_NEW_URL,
  VIDEO_CATEGORY,
  DEFAULT_ARTICLE_CATEGORY,
  resolveWhatsNewUrl,
  formatCategory,
  parseWhatsNewDate,
  buildVideoFinderUrl,
  parseMediatorVideos,
  normalizeArticleItems,
  mergeAndSortWhatsNewItems,
  scrapeWhatsNew,
} = require('../src/scrapers/whatsNewScraper');
const {
  WHATS_NEW_FILE,
  SYSTEM_METADATA_FILE,
  validateCachedOutput,
  applyWhatsNewUpdate,
} = require('../src/scripts/updateWhatsNew');
const { computeContentHash } = require('../src/utils/fileSystem');

describe('whatsNewScraper - formatCategory', () => {
  it('formatea categorías reales de jw.org en estilo oración con nombres propios y publicaciones', () => {
    const cases = [
      ['COMUNICADOS', 'Comunicados'],
      ['OTROS TEMAS', 'Otros temas'],
      ['PAUTAS', 'Pautas'],
      ['GUÍA DE ACTIVIDADES', 'Guía de actividades'],
      ['LA ATALAYA', 'La Atalaya'],
      ['LA ATALAYA (EDICIÓN DE ESTUDIO)', 'La Atalaya (edición de estudio)'],
      ['¡DESPERTAD!', '¡Despertad!'],
      ['FE EN DIOS', 'Fe en Dios'],
      ['LA BIBLIA Y LA CIENCIA', 'La Biblia y la ciencia'],
      ['PREGUNTAS SOBRE LA BIBLIA', 'Preguntas sobre la Biblia'],
      ['TESTIGOS DE JEHOVÁ', 'Testigos de Jehová'],
      ['EXPERIENCIAS DE LOS TESTIGOS DE JEHOVÁ', 'Experiencias de los testigos de Jehová'],
      ['ESTADOS UNIDOS', 'Estados Unidos'],
      ['HAZTE AMIGO DE JEHOVÁ | ACTIVIDADES', 'Hazte amigo de Jehová | Actividades'],
      ['JW BROADCASTING', 'JW Broadcasting'],
      ['VISITAS A BETEL', 'Visitas a Betel'],
      ['EXAMINEMOS LAS ESCRITURAS TODOS LOS DÍAS', 'Examinemos las Escrituras todos los días'],
      ['CONMEMORACIÓN', 'Conmemoración'],
      ['TRADUCCIÓN DEL NUEVO MUNDO', 'Traducción del Nuevo Mundo'],
      ['LAS REVISTAS LA ATALAYA Y ¡DESPERTAD!', 'Las revistas La Atalaya y ¡Despertad!'],
    ];

    for (const [input, expected] of cases) {
      assert.equal(formatCategory(input), expected, `Fallo para entrada: "${input}"`);
    }
  });

  it('no corrompe subcadenas dentro de otras palabras ni falla con entradas vacías', () => {
    assert.equal(formatCategory('ESTUDIOS BÍBLICOS'), 'Estudios bíblicos');
    assert.equal(formatCategory('   '), DEFAULT_ARTICLE_CATEGORY);
    assert.equal(formatCategory(null), DEFAULT_ARTICLE_CATEGORY);
  });
});

describe('whatsNewScraper - fechas, URLs y ordenamiento', () => {
  it('normaliza fechas ISO, timestamps UTC y fechas en español, rechazando inválidas', () => {
    assert.equal(parseWhatsNewDate('2026-12-21'), '2026-12-21');
    // Timestamp cercano a medianoche UTC siempre queda en fecha UTC
    assert.equal(parseWhatsNewDate('2026-12-01T01:21:14.436Z'), '2026-12-01');
    assert.equal(parseWhatsNewDate('2026-12-01T02:00:00+03:00'), '2026-11-30');
    assert.equal(parseWhatsNewDate('21 de diciembre de 2026'), '2026-12-21');
    assert.equal(parseWhatsNewDate('2026-02-30'), null);
    assert.equal(parseWhatsNewDate('no es fecha'), null);
  });

  it('construye la URL oficial finder y parsea la respuesta de Mediator API', () => {
    assert.equal(
      buildVideoFinderUrl('docid-1112024073_1_VIDEO'),
      'https://www.jw.org/finder?locale=es&lank=docid-1112024073_1_VIDEO&docid=1011214&applanguage=S'
    );

    const parsed = parseMediatorVideos({
      category: {
        media: [
          {
            title: '2026 | Informe 8 del Cuerpo Gobernante',
            languageAgnosticNaturalKey: 'docid-1112024073_1_VIDEO',
            firstPublished: '2026-12-25T11:37:55.161Z',
          },
          {
            title: 'Video sin clave',
            languageAgnosticNaturalKey: '',
            firstPublished: '2026-12-25T11:00:00.000Z',
          },
        ],
      },
    });

    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].title, '2026 | Informe 8 del Cuerpo Gobernante');
    assert.equal(parsed[0].category, VIDEO_CATEGORY);
    assert.equal(parsed[0].date, '2026-12-25');
    assert.equal(
      parsed[0].url,
      'https://www.jw.org/finder?locale=es&lank=docid-1112024073_1_VIDEO&docid=1011214&applanguage=S'
    );
  });

  it('normaliza artículos, filtra protocolos inseguros, deduplica y ordena de forma determinística', () => {
    const videos = parseMediatorVideos({
      category: {
        media: [
          {
            title: 'Video temprano del 21',
            languageAgnosticNaturalKey: 'pub-v1_VIDEO',
            firstPublished: '2026-12-21T10:00:00.000Z',
          },
          {
            title: 'Video tarde del 21',
            languageAgnosticNaturalKey: 'pub-v2_VIDEO',
            firstPublished: '2026-12-21T16:00:00.000Z',
          },
          {
            title: '2026 | Informe 8 del Cuerpo Gobernante',
            languageAgnosticNaturalKey: 'docid-1112024073_1_VIDEO',
            firstPublished: '2026-12-25T11:37:55.161Z',
          },
        ],
      },
    });

    const articles = normalizeArticleItems([
      {
        title: 'Ecuador: Grandes inundaciones tras lluvias torrenciales',
        category: 'COMUNICADOS',
        url: '/es/noticias/region/ecuador/Ecuador-Grandes-inundaciones-tras-lluvias-torrenciales/',
        date: '2026-12-21',
      },
      {
        title: 'Duplicado exacto',
        category: 'COMUNICADOS',
        url: 'https://www.jw.org/es/noticias/region/ecuador/Ecuador-Grandes-inundaciones-tras-lluvias-torrenciales/',
        date: '2026-12-21',
      },
      {
        title: 'Enlace inseguro descartado',
        category: 'OTROS TEMAS',
        url: 'http://inseguro.example.com/x',
        date: '2026-12-29',
      },
    ]);

    const merged = mergeAndSortWhatsNewItems(videos, articles);

    assert.deepEqual(merged, [
      {
        title: '2026 | Informe 8 del Cuerpo Gobernante',
        category: 'Video',
        url: 'https://www.jw.org/finder?locale=es&lank=docid-1112024073_1_VIDEO&docid=1011214&applanguage=S',
        date: '2026-12-25',
      },
      {
        title: 'Video tarde del 21',
        category: 'Video',
        url: 'https://www.jw.org/finder?locale=es&lank=pub-v2_VIDEO&docid=1011214&applanguage=S',
        date: '2026-12-21',
      },
      {
        title: 'Video temprano del 21',
        category: 'Video',
        url: 'https://www.jw.org/finder?locale=es&lank=pub-v1_VIDEO&docid=1011214&applanguage=S',
        date: '2026-12-21',
      },
      {
        title: 'Ecuador: Grandes inundaciones tras lluvias torrenciales',
        category: 'Comunicados',
        url: 'https://www.jw.org/es/noticias/region/ecuador/Ecuador-Grandes-inundaciones-tras-lluvias-torrenciales/',
        date: '2026-12-21',
      },
    ]);
  });

  it('valida que la URL de Lo nuevo sea HTTPS válida', () => {
    assert.equal(resolveWhatsNewUrl(), DEFAULT_WHATS_NEW_URL);
    assert.throws(() => resolveWhatsNewUrl('http://www.jw.org/es/lo-nuevo/'), /HTTPS/);
    assert.throws(() => resolveWhatsNewUrl('url-rota'), /inválida/);
  });
});

describe('whatsNewScraper - Puppeteer con reintentos y fallbacks', () => {
  it('emula UTC, reintenta ante HTTP 503, intercepta Mediator y cierra pestañas en finally', async () => {
    let attempts = 0;
    let closedPages = 0;
    const emulatedTimezones = [];

    const mockBrowser = {
      async newPage() {
        attempts++;
        const currentAttempt = attempts;
        const listeners = {};
        return {
          async emulateTimezone(tz) {
            emulatedTimezones.push(tz);
          },
          async setRequestInterception() {},
          on(event, fn) {
            listeners[event] = listeners[event] || [];
            listeners[event].push(fn);
          },
          async goto(url) {
            if (currentAttempt === 1) {
              return { ok: () => false, status: () => 503, statusText: () => 'Service Unavailable', url: () => url };
            }
            for (const fn of listeners.response || []) {
              fn({
                url: () => 'https://b.jw-cdn.org/apis/mediator/v1/categories/S/LatestVideos?detailed=1',
                status: () => 200,
                json: async () => ({
                  category: {
                    media: [
                      {
                        title: '2026 | Informe 8 del Cuerpo Gobernante',
                        languageAgnosticNaturalKey: 'docid-1112024073_1_VIDEO',
                        firstPublished: '2026-12-25T11:37:55.161Z',
                      },
                    ],
                  },
                }),
              });
            }
            return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
          },
          async waitForSelector() {},
          async evaluate() {
            return {
              articles: [
                {
                  title: 'Ecuador: Grandes inundaciones tras lluvias torrenciales',
                  category: 'COMUNICADOS',
                  url: '/es/noticias/region/ecuador/Ecuador-Grandes-inundaciones-tras-lluvias-torrenciales/',
                  date: '2026-12-21',
                },
              ],
              domVideos: [],
            };
          },
          async close() {
            closedPages++;
          },
        };
      },
    };

    const result = await scrapeWhatsNew(mockBrowser, {
      retryDelaysMs: [1, 1],
      widgetTimeoutMs: 50,
      fetchFn: async () => {
        throw new Error('No debería invocar fetch directo si Mediator ya fue interceptado');
      },
    });

    assert.equal(attempts, 2);
    assert.equal(closedPages, 2);
    assert.deepEqual(emulatedTimezones, ['UTC', 'UTC']);
    assert.equal(result.stats.videoSource, 'mediator_intercepted');
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].category, 'Video');
    assert.equal(result.items[1].category, 'Comunicados');
  });

  it('usa fallback DOM si Mediator no fue interceptado ni responde por fetch directo', async () => {
    const mockBrowser = {
      async newPage() {
        return {
          async emulateTimezone() {},
          async setRequestInterception() {},
          on() {},
          async goto(url) {
            return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
          },
          async waitForSelector() {},
          async evaluate() {
            return {
              articles: [
                {
                  title: 'Marzo de 2027',
                  category: 'LA ATALAYA (EDICIÓN DE ESTUDIO)',
                  url: '/es/biblioteca/revistas/atalaya-estudio-marzo-2027/',
                  date: '2026-12-15',
                },
              ],
              domVideos: [
                {
                  title: 'Video desde DOM',
                  url: 'https://www.jw.org/finder?locale=es&lank=pub-dom_1_VIDEO&docid=1011214&applanguage=S',
                  date: '2026-12-28',
                },
              ],
            };
          },
          async close() {},
        };
      },
    };

    const result = await scrapeWhatsNew(mockBrowser, {
      retryDelaysMs: [],
      widgetTimeoutMs: 20,
      fetchFn: async () => ({ ok: false, status: 503 }),
    });

    assert.equal(result.stats.videoSource, 'dom_fallback');
    assert.equal(result.items.length, 2);
    assert.equal(result.items[0].title, 'Video desde DOM');
    assert.equal(result.items[1].category, 'La Atalaya (edición de estudio)');
  });

  it('rechaza resultados incompletos cuando falta la lista de videos o la de artículos', async () => {
    const mockBrowser = {
      async newPage() {
        return {
          async emulateTimezone() {},
          async setRequestInterception() {},
          on() {},
          async goto(url) {
            return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
          },
          async waitForSelector() {},
          async evaluate() {
            return {
              articles: [
                {
                  title: 'Solo un artículo',
                  category: 'COMUNICADOS',
                  url: '/es/noticias/solo-uno/',
                  date: '2026-12-21',
                },
              ],
              domVideos: [],
            };
          },
          async close() {},
        };
      },
    };

    await assert.rejects(
      () =>
        scrapeWhatsNew(mockBrowser, {
          retryDelaysMs: [],
          widgetTimeoutMs: 20,
          fetchFn: async () => ({ ok: false, status: 500 }),
        }),
      /No se encontraron videos válidos/
    );
  });
});

describe('updateWhatsNew - validación de caché y actualización parcial', () => {
  it('detecta caché inválido/vencido y aplica cambios solo cuando cambia el hash de whats_new.json', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'whats-new-test-'));
    const refDate = new Date('2026-12-29T15:00:00.000Z');

    try {
      // 1. Directorio vacío -> inválido
      const emptyCheck = await validateCachedOutput(tmpDir, refDate);
      assert.equal(emptyCheck.valid, false);

      // 2. Poblar output/ simulando la corrida completa de las 03:00 UTC
      const dailyFile = 'daily_text_20261229.json';
      const dailyModel = { dateId: 20261229, body: 'Texto de hoy' };
      const initialItems = [
        {
          title: '2026 | Informe 8 del Cuerpo Gobernante',
          category: 'Video',
          url: 'https://www.jw.org/finder?locale=es&lank=docid-1112024073_1_VIDEO&docid=1011214&applanguage=S',
          date: '2026-12-25',
        },
      ];
      const initialWhatsNewModel = { items: initialItems };
      const initialWhatsNewHash = computeContentHash(initialWhatsNewModel);

      await fs.writeFile(path.join(tmpDir, dailyFile), JSON.stringify(dailyModel));
      await fs.writeFile(path.join(tmpDir, WHATS_NEW_FILE), JSON.stringify(initialWhatsNewModel));
      await fs.mkdir(path.join(tmpDir, 'api', 'v1', 'quiz'), { recursive: true });
      await fs.writeFile(path.join(tmpDir, 'api', 'v1', 'quiz', 'manifest.json'), JSON.stringify({ version: 1 }));
      await fs.writeFile(
        path.join(tmpDir, SYSTEM_METADATA_FILE),
        JSON.stringify({
          memorialDateId: 20270322,
          memorial: { source: 'jw.org' },
          quiz: { manifestHash: 'abc' },
          contentHashes: {
            [dailyFile]: computeContentHash(dailyModel),
            [WHATS_NEW_FILE]: initialWhatsNewHash,
          },
        })
      );

      // Caché válido para el mismo día
      const validCheck = await validateCachedOutput(tmpDir, refDate);
      assert.equal(validCheck.valid, true);

      // Mismo contenido -> changed: false (no fuerza despliegue)
      const noChange = await applyWhatsNewUpdate(initialItems, {
        outputDir: tmpDir,
        referenceDate: refDate,
      });
      assert.equal(noChange.changed, false);
      assert.equal(noChange.hash, initialWhatsNewHash);

      // Nuevo ítem -> changed: true, actualiza whats_new.json y contentHashes preservando el resto
      const updatedItems = [
        {
          title: 'Nuevo comunicado del 29',
          category: 'Comunicados',
          url: 'https://www.jw.org/es/noticias/nuevo-29/',
          date: '2026-12-29',
        },
        ...initialItems,
      ];
      const changed = await applyWhatsNewUpdate(updatedItems, {
        outputDir: tmpDir,
        referenceDate: refDate,
      });
      assert.equal(changed.changed, true);
      assert.notEqual(changed.hash, initialWhatsNewHash);

      const savedMetadata = JSON.parse(
        await fs.readFile(path.join(tmpDir, SYSTEM_METADATA_FILE), 'utf-8')
      );
      assert.equal(savedMetadata.memorialDateId, 20270322);
      assert.equal(savedMetadata.contentHashes[dailyFile], computeContentHash(dailyModel));
      assert.equal(savedMetadata.contentHashes[WHATS_NEW_FILE], changed.hash);

      const savedWhatsNew = JSON.parse(
        await fs.readFile(path.join(tmpDir, WHATS_NEW_FILE), 'utf-8')
      );
      assert.equal(savedWhatsNew.items.length, 2);

      // Si falta el archivo del día siguiente -> caché vencido
      const staleCheck = await validateCachedOutput(tmpDir, new Date('2026-12-30T15:00:00.000Z'));
      assert.equal(staleCheck.valid, false);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});

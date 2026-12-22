const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  isValidCalendarDate,
  getUtcMinus12DateId,
  buildMemorialEntry,
} = require('../src/utils/dateUtils');
const {
  DEFAULT_MEMORIAL_URL,
  resolveMemorialUrl,
  parseMemorialDatesFromLines,
  extractMemorialFromDailyText,
  mergeMemorialDates,
  selectNextMemorialDate,
  buildMemorialMetadata,
  scrapeMemorialDates,
} = require('../src/scrapers/memorialScraper');

describe('dateUtils', () => {
  it('valida fechas reales del calendario y rechaza imposibles', () => {
    assert.equal(isValidCalendarDate(2027, 3, 22), true);
    assert.equal(isValidCalendarDate(2028, 2, 29), true); // bisiesto
    assert.equal(isValidCalendarDate(2027, 2, 29), false);
    assert.equal(isValidCalendarDate(2027, 4, 31), false);
  });

  it('calcula correctamente el corte UTC-12 para no expirar en la noche americana', () => {
    // 23 de marzo 03:00 UTC equivale a 22 de marzo 15:00 en UTC-12
    assert.equal(getUtcMinus12DateId(new Date('2027-03-23T03:00:00.000Z')), 20270322);
    // 24 de marzo 03:00 UTC equivale a 23 de marzo 15:00 en UTC-12
    assert.equal(getUtcMinus12DateId(new Date('2027-03-24T03:00:00.000Z')), 20270323);
  });
});

describe('memorialScraper - parseo y lógica pura', () => {
  it('parsea exactamente el bloque oficial de jw.org (2027, 2028, 2029)', () => {
    const lines = [
      '¿Cuándo se celebrarán las próximas Conmemoraciones?',
      '2027: lunes 22 de marzo.',
      '2028: domingo 9 de abril.',
      '2029: jueves 29 de marzo.',
    ];

    const { dates, warnings } = parseMemorialDatesFromLines(lines);

    assert.equal(warnings.length, 0);
    assert.deepEqual(dates, [
      {
        year: 2027,
        dateId: 20270322,
        isoDate: '2027-03-22',
        weekday: 'lunes',
        label: 'lunes 22 de marzo',
      },
      {
        year: 2028,
        dateId: 20280409,
        isoDate: '2028-04-09',
        weekday: 'domingo',
        label: 'domingo 9 de abril',
      },
      {
        year: 2029,
        dateId: 20290329,
        isoDate: '2029-03-29',
        weekday: 'jueves',
        label: 'jueves 29 de marzo',
      },
    ]);
  });

  it('soporta tildes, comas, notas al final, artículo "el" y formato de campaña', () => {
    const lines = [
      'Este año, la Conmemoración se celebrará el sábado, 12 de abril de 2025 (al ponerse el sol).',
      '2026: el 2 de abril*',
      '2027: miércoles 22 de marzo (nota adicional)',
      '2030: miercoles 17 de abril',
    ];

    const { dates, warnings } = parseMemorialDatesFromLines(lines);

    assert.equal(dates.length, 4);
    assert.equal(dates[0].isoDate, '2025-04-12');
    assert.equal(dates[0].weekday, 'sábado');
    // "el" no debe ser tomado como día de semana; se deriva "jueves"
    assert.equal(dates[1].isoDate, '2026-04-02');
    assert.equal(dates[1].weekday, 'jueves');
    // 2027-03-22 es lunes, no miércoles -> emite warning y conserva el día real
    assert.equal(dates[2].isoDate, '2027-03-22');
    assert.equal(dates[2].weekday, 'lunes');
    assert.equal(warnings.length, 1);
    assert.match(warnings[0], /no coincide con el calendario real/);
    // 2030-04-17 es miércoles (acepta sin tilde y normaliza con tilde)
    assert.equal(dates[3].isoDate, '2030-04-17');
    assert.equal(dates[3].weekday, 'miércoles');
  });

  it('descarta fechas fuera de marzo/abril y fechas inválidas del calendario', () => {
    const lines = [
      '2026: 15 de octubre.',
      '2027: lunes 31 de abril.',
      '2027: lunes 22 de marzo.',
    ];

    const { dates } = parseMemorialDatesFromLines(lines);
    assert.equal(dates.length, 1);
    assert.equal(dates[0].dateId, 20270322);
  });

  it('extrae correctamente la fecha desde el fallback del texto diario', () => {
    const fromPhrase = extractMemorialFromDailyText({
      dateId: 20270322,
      scrapedDate: 'Lunes 22 de marzo',
      scripture: 'Lucas 22:19',
      body: 'Texto del día.',
      additional: 'FECHA DE LA CONMEMORACIÓN: 22 de marzo',
    });
    assert.equal(fromPhrase.dateId, 20270322);
    assert.equal(fromPhrase.weekday, 'lunes');

    const fromHeading = extractMemorialFromDailyText({
      dateId: 20280409,
      scrapedDate: 'Domingo 9 de abril',
      scripture: '1 Corintios 11:24',
      body: 'Hoy es la fecha de la Conmemoración.',
      additional: '',
    });
    assert.equal(fromHeading.dateId, 20280409);
    assert.equal(fromHeading.weekday, 'domingo');

    const none = extractMemorialFromDailyText({
      dateId: 20261221,
      scrapedDate: 'Lunes 21 de diciembre',
      scripture: 'Salmo 23:1',
      body: 'Un texto diario normal.',
      additional: '',
    });
    assert.equal(none, null);

    // Mención en diciembre con año explícito siguiente -> usa 2027, no 2026
    const explicitNextYear = extractMemorialFromDailyText({
      dateId: 20261221,
      scrapedDate: 'Lunes 21 de diciembre',
      scripture: 'Lucas 22:19',
      body: 'Recuerde que la Conmemoración será el lunes 22 de marzo de 2027.',
      additional: '',
    });
    assert.equal(explicitNextYear.dateId, 20270322);

    // Referencia histórica pasada (< targetYear) se descarta
    const historical = extractMemorialFromDailyText({
      dateId: 20261221,
      scrapedDate: 'Lunes 21 de diciembre',
      scripture: 'Lucas 22:19',
      body: 'En la Conmemoración del 13 de abril de 1919 asistieron muchos.',
      additional: '',
    });
    assert.equal(historical, null);
  });

  it('fusiona jw.org con fallback y rescata el año en curso si faltara durante campaña', () => {
    const jwDates = [
      buildMemorialEntry(2028, 4, 9),
      buildMemorialEntry(2029, 3, 29),
    ];
    const fallbackDates = [
      buildMemorialEntry(2027, 3, 22),
      buildMemorialEntry(2028, 4, 9), // duplicado con jw.org -> no duplica
    ];

    const merged = mergeMemorialDates(jwDates, fallbackDates);
    assert.deepEqual(
      merged.map((d) => d.dateId),
      [20270322, 20280409, 20290329]
    );
  });

  it('selecciona nextDateId respetando el corte UTC-12', () => {
    const dates = [
      buildMemorialEntry(2027, 3, 22),
      buildMemorialEntry(2028, 4, 9),
    ];

    // Durante la noche americana del 22 de marzo (ya es 23 de marzo 03:00 UTC)
    const duringEvent = selectNextMemorialDate(dates, new Date('2027-03-23T03:00:00.000Z'));
    assert.equal(duringEvent.next.dateId, 20270322);
    assert.equal(duringEvent.upcomingDates.length, 2);

    // Al día siguiente ya completado en todos los husos horarios
    const afterEvent = selectNextMemorialDate(dates, new Date('2027-03-24T03:00:00.000Z'));
    assert.equal(afterEvent.next.dateId, 20280409);
    assert.equal(afterEvent.upcomingDates.length, 1);
  });

  it('construye los 3 estados del contrato de system_metadata.json', () => {
    const ref = new Date('2026-12-21T03:00:00.000Z');
    const updatedAt = '2026-12-21T03:00:00.000Z';

    // Estado 1: jw.org exitoso
    const primary = buildMemorialMetadata({
      primaryDates: [buildMemorialEntry(2027, 3, 22), buildMemorialEntry(2028, 4, 9)],
      fallbackDates: [],
      referenceDate: ref,
      updatedAt,
    });
    assert.equal(primary.memorialDateId, 20270322);
    assert.equal(primary.memorial.source, 'jw.org');
    assert.equal(primary.memorial.nextIsoDate, '2027-03-22');
    assert.equal(primary.memorial.upcomingDates.length, 2);
    assert.equal(primary.memorial.sourceUrl, DEFAULT_MEMORIAL_URL);

    // Estado 2: fallback secundario (texto diario)
    const fallback = buildMemorialMetadata({
      primaryDates: [],
      fallbackDates: [buildMemorialEntry(2027, 3, 22)],
      fallbackSourceUrl: 'https://wol.jw.org/es/wol/h/r4/lp-s/2027/3/22',
      referenceDate: ref,
      updatedAt,
    });
    assert.equal(fallback.memorialDateId, 20270322);
    assert.equal(fallback.memorial.source, 'daily_text_fallback');
    assert.equal(fallback.memorial.upcomingDates.length, 1);
    assert.equal(fallback.memorial.sourceUrl, 'https://wol.jw.org/es/wol/h/r4/lp-s/2027/3/22');

    // Estado 3: fallo total -> null explícito (sin array vacío engañoso)
    const empty = buildMemorialMetadata({
      primaryDates: [],
      fallbackDates: [],
      referenceDate: ref,
      updatedAt,
    });
    assert.equal(empty.memorialDateId, null);
    assert.equal(empty.memorial, null);
  });

  it('valida que la URL configurada sea HTTPS válida', () => {
    assert.equal(resolveMemorialUrl(), DEFAULT_MEMORIAL_URL);
    assert.throws(() => resolveMemorialUrl('http://jw.org/inseguro'), /HTTPS/);
    assert.throws(() => resolveMemorialUrl('no-es-url'), /inválida/);
  });
});

describe('memorialScraper - Puppeteer con reintentos y aislamiento', () => {
  it('reintenta ante HTTP 503, cierra cada pestaña en finally y extrae en el segundo intento', async () => {
    let attempts = 0;
    let closedPages = 0;

    const mockBrowser = {
      async newPage() {
        attempts++;
        const currentAttempt = attempts;
        return {
          async setRequestInterception() {},
          on() {},
          async goto(url) {
            if (currentAttempt === 1) {
              return { ok: () => false, status: () => 503, statusText: () => 'Service Unavailable', url: () => url };
            }
            return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
          },
          async waitForSelector() {},
          async evaluate() {
            return [
              '¿Cuándo se celebrarán las próximas Conmemoraciones?',
              '2027: lunes 22 de marzo.',
              '2028: domingo 9 de abril.',
              '2029: jueves 29 de marzo.',
            ];
          },
          async close() {
            closedPages++;
          },
        };
      },
    };

    const result = await scrapeMemorialDates(mockBrowser, {
      retryDelaysMs: [1, 1],
    });

    assert.equal(attempts, 2);
    assert.equal(closedPages, 2);
    assert.equal(result.dates.length, 3);
    assert.equal(result.dates[0].dateId, 20270322);
  });
});

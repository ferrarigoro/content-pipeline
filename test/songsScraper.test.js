const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const {
  SONGBOOK_INDEX_URL,
  resetSongsCache,
  normalizeSongNumbers,
  extractSongLinksFromEntries,
  resolveOrderedSongs,
  scrapeSongsMap,
} = require('../src/scrapers/songsScraper');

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

  it('preserva el orden exacto de canciones por reunión incluso con canciones compartidas o sin Atalaya', () => {
    const map = new Map([
      ['55', { number: '55', title: 'Canción 55', lyrics: 'Letra 55' }],
      ['14', { number: '14', title: 'Canción 14', lyrics: 'Letra 14' }],
      ['88', { number: '88', title: 'Canción 88', lyrics: 'Letra 88' }],
    ]);

    // La Atalaya no tiene artículo (semana de asamblea), Vida y Ministerio sí
    assert.equal(resolveOrderedSongs([], map), null);
    assert.deepEqual(
      resolveOrderedSongs(['14', '55', '88'], map).map((s) => s.number),
      ['14', '55', '88']
    );
    // Orden invertido respecto al Map
    assert.deepEqual(
      resolveOrderedSongs(['88', '14'], map).map((s) => s.number),
      ['88', '14']
    );
  });

  it('cachea en memoria el índice sjj (1 navegación) y las letras válidas entre semanas', async () => {
    const visitedUrls = [];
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

    // Semana 1 pide canción 14 y 55 -> carga sjj + s14 + s55 (3 navegaciones)
    const map1 = await scrapeSongsMap(mockPage, ['Canción 14', '55']);
    assert.equal(map1.get('14').lyrics, 'Estrofa 14');
    assert.equal(map1.get('55').lyrics, 'Estrofa 55');
    assert.equal(visitedUrls.length, 3);

    // Semana 2 vuelve a pedir 55 -> 0 navegaciones adicionales (todo desde caché)
    const map2 = await scrapeSongsMap(mockPage, ['55']);
    assert.equal(map2.get('55').lyrics, 'Estrofa 55');
    assert.equal(visitedUrls.length, 3);
  });
});

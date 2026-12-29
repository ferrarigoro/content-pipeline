const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveImageCaption,
  expandQuestionParagraphs,
  stripMidweekTitleFromFirstLine,
  isVideoLink,
} = require('../src/scrapers/meetingsScraper');

describe('meetingsScraper - helpers puros', () => {
  it('expande rangos de párrafos correctamente y rechaza rangos invertidos o excesivos', () => {
    assert.deepEqual(expandQuestionParagraphs('1-3. ¿Qué nos enseña este relato?'), [1, 2, 3]);
    assert.deepEqual(expandQuestionParagraphs('4, 5. ¿Cómo podemos aplicarlo?'), [4, 5]);
    assert.deepEqual(expandQuestionParagraphs('1–3, 5. Pregunta con guion en-dash'), [1, 2, 3, 5]);
    assert.deepEqual(expandQuestionParagraphs('5-2. Rango invertido'), []);
    assert.deepEqual(expandQuestionParagraphs('1-999999. Rango abusivo'), []);
    assert.deepEqual(expandQuestionParagraphs('Pregunta sin número inicial'), []);
  });

  it('conserva la duración (N mins.) en títulos de Vida y Ministerio con y sin dos puntos', () => {
    assert.equal(
      stripMidweekTitleFromFirstLine(
        '1. Jehová escucha tus oraciones (10 mins.)',
        'Jehová escucha tus oraciones'
      ),
      '(10 mins.)'
    );
    assert.equal(
      stripMidweekTitleFromFirstLine(
        '3. Lectura de la Biblia: (4 mins.) Ezeq. 9:1-11',
        'Lectura de la Biblia'
      ),
      '(4 mins.) Ezeq. 9:1-11'
    );
    assert.equal(
      stripMidweekTitleFromFirstLine(
        '4. Empiece conversaciones: De casa en casa (3 mins.)',
        'Empiece conversaciones: De casa en casa'
      ),
      '(3 mins.)'
    );
  });

  it('detecta enlaces de video tanto explícitos como de jw.org/finder multimedia', () => {
    assert.equal(isVideoLink('https://www.jw.org/es/biblioteca/videos/#es/mediaitems/1', 'Ver'), true);
    assert.equal(isVideoLink('https://wol.jw.org/es/wol/d/r4/lp-s/123', 'Video: Introducción'), true);
    assert.equal(
      isVideoLink('https://www.jw.org/finder?wtlocale=S&lank=pub-mwbv_202701_1_VIDEO', 'Introducción a Ezequiel'),
      true
    );
    assert.equal(
      isVideoLink('https://www.jw.org/finder?wtlocale=S&lank=pub-jwb-102_1_VIDEO', 'Título sin palabra clave'),
      true
    );
    assert.equal(isVideoLink('https://wol.jw.org/es/wol/b/r4/lp-s/nwtsty/26/9', 'Ezequiel 9:1-11'), false);
  });

  it('resuelve captions priorizando figcaption, usando alt como respaldo y limpiando NBSP', () => {
    assert.equal(
      resolveImageCaption(
        '  Pensar en lo que sucederá\u00A0antes del Armagedón.  ',
        'Texto alternativo secundario'
      ),
      'Pensar en lo que sucederá antes del Armagedón.'
    );
    assert.equal(
      resolveImageCaption(
        '',
        'Imágenes de siervos de Dios: 1.\u00A0El\u00A0envejecido Daniel.'
      ),
      'Imágenes de siervos de Dios: 1. El envejecido Daniel.'
    );
    assert.equal(resolveImageCaption(null, '   '), null);
    assert.equal(resolveImageCaption(undefined, undefined), null);
  });
});

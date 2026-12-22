const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { parseCsvContent } = require('../src/utils/csvParser');

describe('csvParser', () => {
  it('parsea BOM UTF-8, comas dentro de comillas, comillas escapadas y CRLF', () => {
    const csv =
      '\uFEFFid,prompt,explanation\r\n' +
      '"mc0-1","¿Qué dijo ""Jehová"", según Éxodo?","Explicación, con coma"\r\n' +
      '\r\n' +
      '"mc0-2","Segunda pregunta","Segunda explicación"\r\n';

    const { headers, rows } = parseCsvContent(csv, 'sample.csv');

    assert.deepEqual(headers, ['id', 'prompt', 'explanation']);
    assert.equal(rows.length, 2);
    assert.equal(rows[0].lineNumber, 2);
    assert.equal(rows[0].values.prompt, '¿Qué dijo "Jehová", según Éxodo?');
    assert.equal(rows[0].values.explanation, 'Explicación, con coma');
    assert.equal(rows[1].lineNumber, 4);
    assert.equal(rows[1].values.id, 'mc0-2');
  });

  it('lanza error indicando línea cuando la cantidad de columnas no coincide', () => {
    const csv = 'id,prompt,answer\n"tf0-1","Texto","true","extra"\n';
    assert.throws(
      () => parseCsvContent(csv, 'bad.csv'),
      /bad\.csv:2: cantidad de columnas inválida/
    );
  });

  it('lanza error si quedan comillas sin cerrar', () => {
    const csv = 'id,prompt\n"tf0-1","Texto sin cerrar\n';
    assert.throws(
      () => parseCsvContent(csv, 'unclosed.csv'),
      /unclosed\.csv:2: comillas sin cerrar/
    );
  });
});

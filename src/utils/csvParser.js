const fs = require('node:fs/promises');

/**
 * Parsea texto CSV compatible con RFC 4180 conservando el número de línea de cada registro.
 * Maneja BOM UTF-8, saltos CRLF/LF, campos entrecomillados, comillas escapadas ("")
 * y saltos de línea dentro de campos entrecomillados.
 *
 * @param {string} rawText
 * @param {string} [sourceName='csv']
 * @returns {{ headers: string[], rows: Array<{ lineNumber: number, values: Record<string, string> }> }}
 */
function parseCsvContent(rawText, sourceName = 'csv') {
  const text = rawText.replace(/^\uFEFF/, '');
  const records = [];

  let currentField = '';
  let currentFields = [];
  let inQuotes = false;
  let fieldStartedWithQuote = false;
  let justClosedQuote = false;
  let lineNumber = 1;
  let recordStartLine = 1;

  for (let i = 0; i < text.length; i++) {
    const char = text[i];

    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') {
          currentField += '"';
          i++;
        } else {
          inQuotes = false;
          justClosedQuote = true;
        }
      } else {
        if (char === '\n') {
          lineNumber++;
        } else if (char === '\r') {
          lineNumber++;
          if (text[i + 1] === '\n') {
            currentField += '\r\n';
            i++;
            continue;
          }
        }
        currentField += char;
      }
      continue;
    }

    if (justClosedQuote) {
      if (char === ',') {
        currentFields.push(currentField);
        currentField = '';
        fieldStartedWithQuote = false;
        justClosedQuote = false;
        continue;
      }
      if (char === '\r' || char === '\n') {
        currentFields.push(currentField);
        records.push({ lineNumber: recordStartLine, fields: currentFields });
        currentField = '';
        currentFields = [];
        fieldStartedWithQuote = false;
        justClosedQuote = false;
        if (char === '\r' && text[i + 1] === '\n') i++;
        lineNumber++;
        recordStartLine = lineNumber;
        continue;
      }
      if (char === ' ' || char === '\t') {
        continue;
      }
      throw new Error(`${sourceName}:${lineNumber}: carácter inesperado '${char}' después de cierre de comillas.`);
    }

    if (char === '"' && currentField.length === 0 && !fieldStartedWithQuote) {
      inQuotes = true;
      fieldStartedWithQuote = true;
      continue;
    }

    if (char === ',') {
      currentFields.push(currentField);
      currentField = '';
      fieldStartedWithQuote = false;
      continue;
    }

    if (char === '\r' || char === '\n') {
      if (currentFields.length > 0 || currentField.length > 0) {
        currentFields.push(currentField);
        records.push({ lineNumber: recordStartLine, fields: currentFields });
      }
      currentField = '';
      currentFields = [];
      fieldStartedWithQuote = false;
      if (char === '\r' && text[i + 1] === '\n') i++;
      lineNumber++;
      recordStartLine = lineNumber;
      continue;
    }

    currentField += char;
  }

  if (inQuotes) {
    throw new Error(`${sourceName}:${recordStartLine}: comillas sin cerrar al final del archivo.`);
  }

  if (currentFields.length > 0 || currentField.length > 0 || fieldStartedWithQuote) {
    currentFields.push(currentField);
    records.push({ lineNumber: recordStartLine, fields: currentFields });
  }

  // Filtrar líneas completamente en blanco
  const nonEmptyRecords = records.filter(
    (rec) => !(rec.fields.length === 1 && rec.fields[0].trim() === '')
  );

  if (nonEmptyRecords.length === 0) {
    return { headers: [], rows: [] };
  }

  const headerRecord = nonEmptyRecords[0];
  const headers = headerRecord.fields.map((h) => h.trim());

  const rows = [];
  for (let i = 1; i < nonEmptyRecords.length; i++) {
    const rec = nonEmptyRecords[i];
    if (rec.fields.length !== headers.length) {
      throw new Error(
        `${sourceName}:${rec.lineNumber}: cantidad de columnas inválida (esperadas ${headers.length}, encontradas ${rec.fields.length}).`
      );
    }

    const values = {};
    for (let c = 0; c < headers.length; c++) {
      values[headers[c]] = rec.fields[c];
    }
    rows.push({ lineNumber: rec.lineNumber, values });
  }

  return { headers, rows };
}

/**
 * Lee y parsea un archivo CSV UTF-8 desde disco.
 *
 * @param {string} filePath
 * @param {string} [sourceName]
 * @returns {Promise<{ headers: string[], rows: Array<{ lineNumber: number, values: Record<string, string> }> }>}
 */
async function readCsvFile(filePath, sourceName = filePath) {
  const rawText = await fs.readFile(filePath, 'utf-8');
  return parseCsvContent(rawText, sourceName);
}

module.exports = { parseCsvContent, readCsvFile };

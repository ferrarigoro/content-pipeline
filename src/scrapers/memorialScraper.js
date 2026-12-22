const { setTimeout: sleep } = require('node:timers/promises');
const {
  normalizeWhitespace,
  parseSpanishMonth,
  parseSpanishWeekday,
  getUtcMinus12DateId,
  buildMemorialEntry,
} = require('../utils/dateUtils');
const {
  configureLightweightPage,
  isAcceptedHttpResponse,
  isRetryableHttpStatus,
  HttpStatusError,
} = require('../utils/browserHelper');

const DEFAULT_MEMORIAL_URL = 'https://www.jw.org/es/testigos-de-jehov%C3%A1/conmemoracion/';
const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_RETRY_DELAYS_MS = [2000, 5000];

// Formato lista oficial: "2027: lunes 22 de marzo." / "2028: domingo, 9 de abril (al ponerse el sol)"
const LIST_DATE_REGEX =
  /\b(20\d{2})\s*:\s*(?:([a-záéíóúüñ]+),?\s+)?(\d{1,2})\s+de\s+([a-záéíóúüñ]+)\b/gi;

// Formato narrativo de campaña: "lunes 22 de marzo de 2027" / "22 de marzo de 2027"
const NARRATIVE_DATE_REGEX =
  /(?:\b([a-záéíóúüñ]+),?\s+)?\b(\d{1,2})\s+de\s+(marzo|abril)\s+de\s+(20\d{2})\b/gi;

// Fallback en texto diario: "FECHA DE LA CONMEMORACIÓN ... 22 de marzo"
const DAILY_TEXT_MEMORIAL_PHRASE_REGEX =
  /fecha\s+de\s+la\s+conmemoraci[oó]n[^.\n]{0,120}?(\d{1,2})\s+de\s+([a-záéíóúüñ]+)/i;

const DAY_MONTH_REGEX = /\b(\d{1,2})\s+de\s+(marzo|abril)\b/i;

function resolveMemorialUrl(customUrl) {
  const candidate = (customUrl || process.env.MEMORIAL_DATES_URL || DEFAULT_MEMORIAL_URL).trim();
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`URL de Conmemoración inválida: "${candidate}"`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`La URL de Conmemoración debe usar HTTPS: "${candidate}"`);
  }
  return parsed.toString();
}

/**
 * Extrae todas las fechas de Conmemoración válidas (marzo/abril) desde un arreglo de líneas de texto.
 * Deduplica por año preservando el orden de prioridad de las líneas recibidas.
 */
function parseMemorialDatesFromLines(lines) {
  const byYear = new Map();
  const warnings = [];

  if (!Array.isArray(lines)) {
    return { dates: [], warnings };
  }

  const onWarning = (msg) => warnings.push(msg);

  const registerEntry = (year, month, day, rawWeekdayCandidate) => {
    if (byYear.has(year)) return;
    const declaredWeekday = rawWeekdayCandidate ? parseSpanishWeekday(rawWeekdayCandidate) : null;
    const entry = buildMemorialEntry(year, month, day, {
      declaredWeekday,
      restrictToMemorialWindow: true,
      onWarning,
    });
    if (entry) {
      byYear.set(entry.year, entry);
    }
  };

  for (const rawLine of lines) {
    const line = normalizeWhitespace(rawLine);
    if (!line) continue;

    // 1. Intentar formato de lista ("2027: lunes 22 de marzo.")
    LIST_DATE_REGEX.lastIndex = 0;
    let match;
    while ((match = LIST_DATE_REGEX.exec(line)) !== null) {
      const year = parseInt(match[1], 10);
      const weekdayCandidate = match[2] || null;
      const day = parseInt(match[3], 10);
      const month = parseSpanishMonth(match[4]);
      if (month) {
        registerEntry(year, month, day, weekdayCandidate);
      }
    }

    // 2. Intentar formato narrativo/campaña ("lunes 22 de marzo de 2027")
    NARRATIVE_DATE_REGEX.lastIndex = 0;
    while ((match = NARRATIVE_DATE_REGEX.exec(line)) !== null) {
      const weekdayCandidate = match[1] || null;
      const day = parseInt(match[2], 10);
      const month = parseSpanishMonth(match[3]);
      const year = parseInt(match[4], 10);
      if (month) {
        registerEntry(year, month, day, weekdayCandidate);
      }
    }
  }

  const dates = Array.from(byYear.values()).sort((a, b) => a.dateId - b.dateId);
  return { dates, warnings };
}

/**
 * Fallback secundario: intenta detectar una fecha de Conmemoración desde un texto diario ya scrapeado.
 */
function extractMemorialFromDailyText({ dateId, scrapedDate, scripture, body, additional }) {
  if (!Number.isInteger(dateId)) return null;
  const targetYear = Math.floor(dateId / 10000);

  const fullText = normalizeWhitespace(
    `${scrapedDate || ''} ${scripture || ''} ${body || ''} ${additional || ''}`
  );
  if (!fullText) return null;

  // Si menciona "conmemoración" junto con un año explícito (ej. diciembre citando el año siguiente),
  // preferimos ese año siempre que no sea una referencia histórica pasada (< targetYear)
  if (/conmemoraci[oó]n/i.test(fullText)) {
    const { dates: explicitDates } = parseMemorialDatesFromLines([fullText]);
    const validExplicit = explicitDates.find((d) => d.year >= targetYear);
    if (validExplicit) {
      return validExplicit;
    }
  }

  // Caso A: mención explícita seguida de fecha ("FECHA DE LA CONMEMORACIÓN: 22 de marzo")
  const explicitMatch = fullText.match(DAILY_TEXT_MEMORIAL_PHRASE_REGEX);
  if (explicitMatch) {
    const day = parseInt(explicitMatch[1], 10);
    const month = parseSpanishMonth(explicitMatch[2]);
    if (month) {
      return buildMemorialEntry(targetYear, month, day, { restrictToMemorialWindow: true });
    }
  }

  // Caso B: el texto del día marca "fecha de la conmemoración" y la fecha está en el encabezado scrapedDate
  if (/fecha\s+de\s+la\s+conmemoraci[oó]n/i.test(fullText) && scrapedDate) {
    const headingMatch = normalizeWhitespace(scrapedDate).match(DAY_MONTH_REGEX);
    if (headingMatch) {
      const day = parseInt(headingMatch[1], 10);
      const month = parseSpanishMonth(headingMatch[2]);
      if (month) {
        return buildMemorialEntry(targetYear, month, day, { restrictToMemorialWindow: true });
      }
    }
  }

  return null;
}

/**
 * Combina fechas de la fuente primaria (jw.org) con el fallback del texto diario.
 * Prioriza jw.org por año y conserva fechas del año en curso del fallback si faltaran en campaña.
 */
function mergeMemorialDates(primaryDates = [], fallbackDates = []) {
  const byYear = new Map();

  for (const entry of primaryDates) {
    if (entry && Number.isInteger(entry.year) && !byYear.has(entry.year)) {
      byYear.set(entry.year, entry);
    }
  }

  for (const entry of fallbackDates) {
    if (entry && Number.isInteger(entry.year) && !byYear.has(entry.year)) {
      byYear.set(entry.year, entry);
    }
  }

  return Array.from(byYear.values()).sort((a, b) => a.dateId - b.dateId);
}

/**
 * Selecciona la próxima Conmemoración vigente usando corte UTC-12 para no expirar
 * prematuramente mientras aún es el día de la Conmemoración en América.
 */
function selectNextMemorialDate(dates = [], referenceDate = new Date()) {
  const cutoffDateId = getUtcMinus12DateId(referenceDate);
  const sorted = [...dates].sort((a, b) => a.dateId - b.dateId);
  const upcomingDates = sorted.filter((d) => d.dateId >= cutoffDateId);
  return {
    next: upcomingDates[0] || null,
    upcomingDates,
  };
}

/**
 * Construye el bloque de metadatos de Conmemoración para `system_metadata.json`
 * respetando el contrato de 3 estados (jw.org, daily_text_fallback, o null).
 */
function buildMemorialMetadata({
  primaryDates = [],
  fallbackDates = [],
  sourceUrl = DEFAULT_MEMORIAL_URL,
  fallbackSourceUrl = null,
  referenceDate = new Date(),
  updatedAt = new Date().toISOString(),
}) {
  const merged = mergeMemorialDates(primaryDates, fallbackDates);
  const { next, upcomingDates } = selectNextMemorialDate(merged, referenceDate);

  if (!next || upcomingDates.length === 0) {
    return {
      memorialDateId: null,
      memorial: null,
    };
  }

  const usedPrimary = primaryDates.length > 0;
  const source = usedPrimary ? 'jw.org' : 'daily_text_fallback';
  const effectiveSourceUrl = usedPrimary ? sourceUrl : fallbackSourceUrl || null;

  return {
    memorialDateId: next.dateId,
    memorial: {
      source,
      nextDateId: next.dateId,
      nextIsoDate: next.isoDate,
      upcomingDates,
      sourceUrl: effectiveSourceUrl,
      updatedAt,
    },
  };
}

/**
 * Extrae las próximas fechas de Conmemoración desde jw.org usando una pestaña
 * aislada de Puppeteer, verificación HTTP estricta, textContent y reintentos con backoff.
 */
async function scrapeMemorialDates(browser, options = {}) {
  const url = resolveMemorialUrl(options.url);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const maxAttempts = retryDelaysMs.length + 1;

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const page = await browser.newPage();
    try {
      await configureLightweightPage(page);

      console.log(`Extrayendo fechas de Conmemoración (intento ${attempt}/${maxAttempts}): ${url}`);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

      if (!response) {
        throw new Error(`Sin respuesta HTTP al navegar a ${url}`);
      }
      if (!isAcceptedHttpResponse(response)) {
        const status = response.status();
        throw new HttpStatusError(
          status,
          response.statusText(),
          response.url(),
          isRetryableHttpStatus(status)
        );
      }

      // Esperamos brevemente el contenedor principal por si hay renderizado diferido
      await page.waitForSelector('main, article, [data-pid]', { timeout: 10000 }).catch(() => {});

      const extractedLines = await page.evaluate(() => {
        const clean = (el) => (el && el.textContent ? el.textContent.replace(/[\s\u00A0]+/g, ' ').trim() : '');
        const norm = (str) => str.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();

        const root = document.querySelector('main') || document.querySelector('article') || document.body;
        if (!root) return [];

        const anchoredLines = [];
        const campaignLines = [];
        const fallbackLines = [];

        const blocks = Array.from(root.querySelectorAll('p, li, h1, h2, h3, h4'));

        // Nivel 1: Ancla semántica "¿Cuándo se celebrarán las próximas Conmemoraciones?"
        for (const el of blocks) {
          const text = clean(el);
          if (!text) continue;
          const normalized = norm(text);

          if (normalized.includes('proximas conmemoraciones')) {
            const parent = el.parentElement;
            if (parent) {
              const containerItems = parent.querySelectorAll('p, li');
              for (const item of containerItems) {
                const itemText = clean(item);
                if (itemText) anchoredLines.push(itemText);
              }
            }

            // También inspeccionamos hermanos siguientes por si el encabezado no comparte wrapper con la lista
            let sibling = el.nextElementSibling;
            let scanned = 0;
            while (sibling && scanned < 10) {
              const tag = sibling.tagName.toUpperCase();
              if (tag === 'H1' || tag === 'H2' || tag === 'H3') break;
              const sibText = clean(sibling);
              if (sibText) anchoredLines.push(sibText);
              const nested = sibling.querySelectorAll('p, li');
              for (const n of nested) {
                const nt = clean(n);
                if (nt) anchoredLines.push(nt);
              }
              sibling = sibling.nextElementSibling;
              scanned++;
            }
          }

          // Nivel 2: Bloques narrativos de campaña que mencionen "conmemoración" + marzo/abril
          if (normalized.includes('conmemoracion') && /(marzo|abril)/i.test(normalized)) {
            campaignLines.push(text);
          }

          // Nivel 3: Escaneo general de párrafos/listas con año + marzo/abril
          if (/\b20\d{2}\b/.test(text) && /(marzo|abril)/i.test(normalized)) {
            fallbackLines.push(text);
          }
        }

        // Orden de prioridad: ancla oficial -> campaña -> escaneo general del artículo
        return [...anchoredLines, ...campaignLines, ...fallbackLines];
      });

      const { dates, warnings } = parseMemorialDatesFromLines(extractedLines);

      for (const w of warnings) {
        console.warn(`⚠️ [Conmemoración] ${w}`);
      }

      if (dates.length === 0) {
        throw new Error(`No se encontraron fechas válidas de Conmemoración en el DOM de ${response.url()}`);
      }

      console.log(
        `✅ Fechas de Conmemoración extraídas de jw.org (${dates.length}): ${dates.map((d) => d.isoDate).join(', ')}`
      );

      return {
        dates,
        warnings,
        sourceUrl: url,
      };
    } catch (err) {
      lastError = err;
      if (err instanceof HttpStatusError && !err.retryable) {
        throw err;
      }
      console.warn(
        `⚠️ Falló extracción de Conmemoración (intento ${attempt}/${maxAttempts}): ${err.message}`
      );
      if (attempt < maxAttempts) {
        await sleep(retryDelaysMs[attempt - 1]);
      }
    } finally {
      await page.close().catch(() => {});
    }
  }

  throw lastError;
}

module.exports = {
  DEFAULT_MEMORIAL_URL,
  resolveMemorialUrl,
  parseMemorialDatesFromLines,
  extractMemorialFromDailyText,
  mergeMemorialDates,
  selectNextMemorialDate,
  buildMemorialMetadata,
  scrapeMemorialDates,
};

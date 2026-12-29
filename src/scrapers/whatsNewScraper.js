const { setTimeout: sleep } = require('node:timers/promises');
const {
  normalizeWhitespace,
  parseSpanishMonth,
  isValidCalendarDate,
  formatIsoDate,
} = require('../utils/dateUtils');
const {
  configureLightweightPage,
  isAcceptedHttpResponse,
  isRetryableHttpStatus,
  HttpStatusError,
} = require('../utils/browserHelper');

const DEFAULT_WHATS_NEW_URL = 'https://www.jw.org/es/lo-nuevo/';
const DEFAULT_MEDIATOR_LATEST_VIDEOS_URL =
  'https://b.jw-cdn.org/apis/mediator/v1/categories/S/LatestVideos?detailed=1&mediaLimit=0&clientType=www';
const JW_ORG_ORIGIN = 'https://www.jw.org';
const VIDEO_FINDER_DOC_ID = '1011214';
const VIDEO_CATEGORY = 'Video';
const DEFAULT_ARTICLE_CATEGORY = 'Artículo';
const DEFAULT_TIMEOUT_MS = 25000;
const DEFAULT_WIDGET_TIMEOUT_MS = 12000;
const DEFAULT_RETRY_DELAYS_MS = [2000, 5000];

const ISO_DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_TIMESTAMP_REGEX =
  /^(\d{4})-(\d{2})-(\d{2})T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const SPANISH_FULL_DATE_REGEX = /\b(\d{1,2})\s+de\s+([a-záéíóúüñ]+)\s+de\s+(20\d{2})\b/i;

// Frases compuestas oficiales y nombres propios frecuentes en categorías de jw.org (español).
// Se aplican primero las frases compuestas y luego términos individuales con límites Unicode.
const CATEGORY_CAPITALIZATION_ENTRIES = Object.freeze([
  // Publicaciones, marcas y expresiones compuestas oficiales de jw.org
  ['la atalaya', 'La Atalaya'],
  ['jw broadcasting', 'JW Broadcasting'],
  ['jw library', 'JW Library'],
  ['jw hub', 'JW Hub'],
  ['jw.org', 'JW.ORG'],
  ['watchtower library', 'Watchtower Library'],
  ['cuerpo gobernante', 'Cuerpo Gobernante'],
  ['nuevo mundo', 'Nuevo Mundo'],
  ['ministerio del reino', 'Ministerio del Reino'],
  ['reino de dios', 'Reino de Dios'],
  ['escuela de galaad', 'Escuela de Galaad'],

  // Países y regiones compuestos que aparecen en categorías de noticias
  ['estados unidos', 'Estados Unidos'],
  ['reino unido', 'Reino Unido'],
  ['corea del sur', 'Corea del Sur'],
  ['corea del norte', 'Corea del Norte'],
  ['países bajos', 'Países Bajos'],
  ['nueva zelanda', 'Nueva Zelanda'],
  ['costa rica', 'Costa Rica'],
  ['puerto rico', 'Puerto Rico'],
  ['el salvador', 'El Salvador'],
  ['república dominicana', 'República Dominicana'],
  ['república checa', 'República Checa'],
  ['américa latina', 'América Latina'],

  // Nombres propios, siglas y términos bíblicos/teocráticos
  ['despertad', 'Despertad'],
  ['jehová', 'Jehová'],
  ['dios', 'Dios'],
  ['biblia', 'Biblia'],
  ['escrituras', 'Escrituras'],
  ['jesús', 'Jesús'],
  ['jesucristo', 'Jesucristo'],
  ['cristo', 'Cristo'],
  ['satán', 'Satán'],
  ['satanás', 'Satanás'],
  ['diablo', 'Diablo'],
  ['conmemoración', 'Conmemoración'],
  ['betel', 'Betel'],
  ['galaad', 'Galaad'],
  ['israel', 'Israel'],
  ['jerusalén', 'Jerusalén'],
  ['watchtower', 'Watchtower'],
  ['jw', 'JW'],
]);

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const CATEGORY_CAPITALIZATION_RULES = CATEGORY_CAPITALIZATION_ENTRIES.map(
  ([needle, replacement]) => ({
    regex: new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(needle)}(?![\\p{L}\\p{N}])`, 'giu'),
    replacement,
  })
);

function resolveWhatsNewUrl(customUrl) {
  const candidate = (customUrl || process.env.WHATS_NEW_URL || DEFAULT_WHATS_NEW_URL).trim();
  let parsed;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new Error(`URL de Lo nuevo inválida: "${candidate}"`);
  }
  if (parsed.protocol !== 'https:') {
    throw new Error(`La URL de Lo nuevo debe usar HTTPS: "${candidate}"`);
  }
  return parsed.toString();
}

function resolveItemUrl(rawHref, baseUrl = JW_ORG_ORIGIN) {
  const cleaned = normalizeWhitespace(rawHref);
  if (!cleaned) return null;
  try {
    const parsed = new URL(cleaned, baseUrl);
    if (parsed.protocol !== 'https:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

/**
 * Formatea una categoría de artículo de jw.org en estilo oración en español,
 * respetando signos iniciales (¡, ¿), separadores (|) y mayúsculas propias
 * de publicaciones y nombres propios (p. ej. "La Atalaya", "Otros temas",
 * "Fe en Dios", "¡Despertad!", "La Atalaya (edición de estudio)").
 */
function formatCategory(rawCategory, fallback = DEFAULT_ARTICLE_CATEGORY) {
  const cleaned = normalizeWhitespace(rawCategory);
  if (!cleaned) return fallback;

  const lowered = cleaned.toLocaleLowerCase('es');

  // Capitalizamos la primera letra real de cada segmento separado por "|"
  let formatted = lowered
    .split('|')
    .map((segment) => {
      const trimmed = segment.trim();
      if (!trimmed) return '';
      return trimmed.replace(/\p{L}/u, (ch) => ch.toLocaleUpperCase('es'));
    })
    .filter(Boolean)
    .join(' | ');

  for (const { regex, replacement } of CATEGORY_CAPITALIZATION_RULES) {
    formatted = formatted.replace(regex, replacement);
  }

  return formatted || fallback;
}

/**
 * Normaliza una fecha de Lo nuevo a formato ISO UTC "YYYY-MM-DD".
 * Soporta "YYYY-MM-DD", timestamps ISO-8601 (convertidos a fecha UTC)
 * y formato textual en español ("21 de diciembre de 2026") como respaldo.
 */
function parseWhatsNewDate(rawDate) {
  const cleaned = normalizeWhitespace(rawDate);
  if (!cleaned) return null;

  const isoOnly = cleaned.match(ISO_DATE_ONLY_REGEX);
  if (isoOnly) {
    const year = parseInt(isoOnly[1], 10);
    const month = parseInt(isoOnly[2], 10);
    const day = parseInt(isoOnly[3], 10);
    if (!isValidCalendarDate(year, month, day)) return null;
    return formatIsoDate(year, month, day);
  }

  if (ISO_TIMESTAMP_REGEX.test(cleaned)) {
    const parsed = new Date(cleaned);
    if (Number.isNaN(parsed.getTime())) return null;
    const year = parsed.getUTCFullYear();
    const month = parsed.getUTCMonth() + 1;
    const day = parsed.getUTCDate();
    if (!isValidCalendarDate(year, month, day)) return null;
    return formatIsoDate(year, month, day);
  }

  const spanishMatch = cleaned.match(SPANISH_FULL_DATE_REGEX);
  if (spanishMatch) {
    const day = parseInt(spanishMatch[1], 10);
    const month = parseSpanishMonth(spanishMatch[2]);
    const year = parseInt(spanishMatch[3], 10);
    if (month && isValidCalendarDate(year, month, day)) {
      return formatIsoDate(year, month, day);
    }
  }

  return null;
}

function buildVideoFinderUrl(languageAgnosticNaturalKey) {
  const lank = normalizeWhitespace(languageAgnosticNaturalKey);
  if (!lank) return null;
  return `${JW_ORG_ORIGIN}/finder?locale=es&lank=${encodeURIComponent(lank)}&docid=${VIDEO_FINDER_DOC_ID}&applanguage=S`;
}

/**
 * Parsea la respuesta JSON de la API Mediator (categories/S/LatestVideos)
 * en entradas internas normalizadas con fecha UTC determinística.
 */
function parseMediatorVideos(mediatorPayload) {
  const mediaList = mediatorPayload?.category?.media;
  if (!Array.isArray(mediaList)) return [];

  const items = [];
  for (let i = 0; i < mediaList.length; i++) {
    const media = mediaList[i];
    if (!media || typeof media !== 'object') continue;

    const title = normalizeWhitespace(media.title);
    const url = buildVideoFinderUrl(media.languageAgnosticNaturalKey);
    const date = parseWhatsNewDate(media.firstPublished);

    if (!title || !url || !date) continue;

    const timestampMs =
      typeof media.firstPublished === 'string' && ISO_TIMESTAMP_REGEX.test(media.firstPublished.trim())
        ? Date.parse(media.firstPublished)
        : null;

    items.push({
      title,
      category: VIDEO_CATEGORY,
      url,
      date,
      _sortTimestampMs: Number.isFinite(timestampMs) ? timestampMs : null,
      _sourceRank: 0,
      _sourceIndex: i,
    });
  }

  return items;
}

function normalizeDomVideoItems(rawVideos, baseUrl = JW_ORG_ORIGIN) {
  if (!Array.isArray(rawVideos)) return [];

  const items = [];
  for (let i = 0; i < rawVideos.length; i++) {
    const raw = rawVideos[i];
    if (!raw || typeof raw !== 'object') continue;

    const title = normalizeWhitespace(raw.title);
    const url = resolveItemUrl(raw.url || raw.href, baseUrl);
    const date = parseWhatsNewDate(raw.date);

    if (!title || !url || !date) continue;

    items.push({
      title,
      category: VIDEO_CATEGORY,
      url,
      date,
      _sortTimestampMs: null,
      _sourceRank: 0,
      _sourceIndex: i,
    });
  }

  return items;
}

function normalizeArticleItems(rawArticles, baseUrl = JW_ORG_ORIGIN) {
  if (!Array.isArray(rawArticles)) return [];

  const items = [];
  for (let i = 0; i < rawArticles.length; i++) {
    const raw = rawArticles[i];
    if (!raw || typeof raw !== 'object') continue;

    const title = normalizeWhitespace(raw.title);
    const url = resolveItemUrl(raw.url || raw.href, baseUrl);
    const date = parseWhatsNewDate(raw.date);
    const category = formatCategory(raw.category);

    if (!title || !url || !date) continue;

    items.push({
      title,
      category,
      url,
      date,
      _sortTimestampMs: null,
      _sourceRank: 1,
      _sourceIndex: i,
    });
  }

  return items;
}

/**
 * Combina videos y artículos, deduplica por URL y ordena de forma determinística
 * desde la fecha más reciente a la más antigua.
 */
function mergeAndSortWhatsNewItems(videoItems = [], articleItems = []) {
  const seenUrls = new Set();
  const merged = [];

  for (const item of [...videoItems, ...articleItems]) {
    if (!item || !item.url || seenUrls.has(item.url)) continue;
    seenUrls.add(item.url);
    merged.push(item);
  }

  merged.sort((a, b) => {
    if (a.date !== b.date) {
      return b.date.localeCompare(a.date, 'en');
    }
    const rankA = a._sourceRank ?? 1;
    const rankB = b._sourceRank ?? 1;
    if (rankA !== rankB) {
      return rankA - rankB;
    }
    if (Number.isFinite(a._sortTimestampMs) && Number.isFinite(b._sortTimestampMs)) {
      if (a._sortTimestampMs !== b._sortTimestampMs) {
        return b._sortTimestampMs - a._sortTimestampMs;
      }
    }
    const idxA = a._sourceIndex ?? 0;
    const idxB = b._sourceIndex ?? 0;
    if (idxA !== idxB) {
      return idxA - idxB;
    }
    return a.url.localeCompare(b.url, 'en');
  });

  return merged.map(({ title, category, url, date }) => ({
    title,
    category,
    url,
    date,
  }));
}

async function fetchMediatorVideosDirectly(mediatorUrl, fetchFn = globalThis.fetch, timeoutMs = 15000) {
  if (typeof fetchFn !== 'function') return [];

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchFn(mediatorUrl, {
      signal: controller.signal,
      headers: {
        Accept: 'application/json',
        'User-Agent':
          'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      },
    });
    if (!response || !response.ok) {
      return [];
    }
    const json = await response.json();
    return parseMediatorVideos(json);
  } catch (err) {
    console.warn(`⚠️ [Lo nuevo] Falló respaldo directo a Mediator API: ${err.message}`);
    return [];
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Extrae las listas de videos y artículos de "Lo nuevo" desde jw.org usando
 * una pestaña aislada de Puppeteer en UTC, interceptación de la API Mediator
 * (con respaldo directo y DOM) y reintentos con backoff.
 */
async function scrapeWhatsNew(browser, options = {}) {
  const url = resolveWhatsNewUrl(options.url);
  const mediatorUrl = options.mediatorUrl || DEFAULT_MEDIATOR_LATEST_VIDEOS_URL;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const widgetTimeoutMs = options.widgetTimeoutMs ?? DEFAULT_WIDGET_TIMEOUT_MS;
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const fetchFn = options.fetchFn ?? globalThis.fetch;
  const maxAttempts = retryDelaysMs.length + 1;

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const page = await browser.newPage();
    try {
      if (typeof page.emulateTimezone === 'function') {
        await page.emulateTimezone('UTC');
      }
      await configureLightweightPage(page);

      let capturedMediatorPayload = null;
      let resolveMediatorCaptured;
      const mediatorCapturedPromise = new Promise((resolve) => {
        resolveMediatorCaptured = resolve;
      });

      if (typeof page.on === 'function') {
        page.on('response', async (res) => {
          try {
            const resUrl = typeof res.url === 'function' ? res.url() : '';
            const resStatus = typeof res.status === 'function' ? res.status() : 0;
            if (
              !capturedMediatorPayload &&
              resStatus === 200 &&
              resUrl.includes('/categories/S/LatestVideos')
            ) {
              const json = await res.json();
              if (json?.category?.media) {
                capturedMediatorPayload = json;
                resolveMediatorCaptured(true);
              }
            }
          } catch {
            // Si la respuesta no es JSON válido (p. ej. preflight), se ignora y sigue el flujo
          }
        });
      }

      console.log(`Extrayendo "Lo nuevo" (intento ${attempt}/${maxAttempts}): ${url}`);
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: timeoutMs });

      if (!response) {
        throw new Error(`Sin respuesta HTTP al navegar a ${url}`);
      }
      if (!isAcceptedHttpResponse(response)) {
        const status = response.status();
        const statusText = typeof response.statusText === 'function' ? response.statusText() : '';
        const finalUrl = typeof response.url === 'function' ? response.url() : url;
        throw new HttpStatusError(status, statusText, finalUrl, isRetryableHttpStatus(status));
      }

      // Esperar artículos SSR y dar margen a que cargue el widget/API de videos
      await page.waitForSelector('.whatsNewItems .synopsis', { timeout: 10000 }).catch(() => {});

      const domVideoSelector =
        '.cmm-widget-categorySectionSyn[data-source-cat="LatestVideos"] .synopsis h3 a';
      const widgetTimerAbort = new AbortController();
      try {
        await Promise.race([
          mediatorCapturedPromise,
          page.waitForSelector(domVideoSelector, { timeout: widgetTimeoutMs }).catch(() => {}),
          sleep(widgetTimeoutMs, undefined, { signal: widgetTimerAbort.signal }).catch(() => {}),
        ]);
      } finally {
        widgetTimerAbort.abort();
      }

      if (!capturedMediatorPayload) {
        const settleAbort = new AbortController();
        try {
          await Promise.race([
            mediatorCapturedPromise,
            sleep(150, undefined, { signal: settleAbort.signal }).catch(() => {}),
          ]);
        } finally {
          settleAbort.abort();
        }
      }

      const domData = await page.evaluate(() => {
        const clean = (el) =>
          el && el.textContent ? el.textContent.replace(/[\s\u00A0]+/g, ' ').trim() : '';

        const articleNodes = Array.from(document.querySelectorAll('.whatsNewItems .synopsis'));
        const articles = articleNodes.map((el) => {
          const linkEl = el.querySelector('.syn-body h3 a') || el.querySelector('h3 a');
          const catEl = el.querySelector('.syn-body .contextTitle, .contextTitle');
          const dateEl = el.querySelector('.syn-body .pubDate, .meta.pubDate');
          return {
            title: clean(linkEl),
            category: clean(catEl),
            url: linkEl ? linkEl.href || linkEl.getAttribute('href') : '',
            date: clean(dateEl),
          };
        });

        const videoWidget = document.querySelector(
          '.cmm-widget-categorySectionSyn[data-source-cat="LatestVideos"]'
        );
        const videoNodes = videoWidget
          ? Array.from(videoWidget.querySelectorAll('.synopsis')).filter(
              (el) => !el.closest('.slick-cloned')
            )
          : [];
        const domVideos = videoNodes.map((el) => {
          const linkEl = el.querySelector('.syn-body h3 a') || el.querySelector('h3 a');
          const dateEl = el.querySelector('.syn-body .contextTtl, .contextTtl');
          return {
            title: clean(linkEl),
            url: linkEl ? linkEl.href || linkEl.getAttribute('href') : '',
            date: clean(dateEl),
          };
        });

        return { articles, domVideos };
      });

      const articles = normalizeArticleItems(domData?.articles, url);

      let videos = [];
      let videoSource = 'none';

      if (capturedMediatorPayload) {
        videos = parseMediatorVideos(capturedMediatorPayload);
        if (videos.length > 0) videoSource = 'mediator_intercepted';
      }

      if (videos.length === 0) {
        const fetchedVideos = await fetchMediatorVideosDirectly(mediatorUrl, fetchFn);
        if (fetchedVideos.length > 0) {
          videos = fetchedVideos;
          videoSource = 'mediator_fetch';
        }
      }

      if (videos.length === 0) {
        const fallbackDomVideos = normalizeDomVideoItems(domData?.domVideos, url);
        if (fallbackDomVideos.length > 0) {
          videos = fallbackDomVideos;
          videoSource = 'dom_fallback';
        }
      }

      if (articles.length === 0) {
        throw new Error(`No se encontraron artículos válidos en .whatsNewItems de ${url}`);
      }
      if (videos.length === 0) {
        throw new Error(`No se encontraron videos válidos de LatestVideos para ${url}`);
      }

      const items = mergeAndSortWhatsNewItems(videos, articles);

      console.log(
        `✅ "Lo nuevo" extraído (${items.length} ítems: ${videos.length} videos [${videoSource}], ${articles.length} artículos)`
      );

      return {
        items,
        stats: {
          videosCount: videos.length,
          articlesCount: articles.length,
          totalCount: items.length,
          videoSource,
        },
        sourceUrl: url,
      };
    } catch (err) {
      lastError = err;
      if (err instanceof HttpStatusError && !err.retryable) {
        throw err;
      }
      console.warn(
        `⚠️ Falló extracción de "Lo nuevo" (intento ${attempt}/${maxAttempts}): ${err.message}`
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
  DEFAULT_WHATS_NEW_URL,
  DEFAULT_MEDIATOR_LATEST_VIDEOS_URL,
  VIDEO_CATEGORY,
  DEFAULT_ARTICLE_CATEGORY,
  resolveWhatsNewUrl,
  resolveItemUrl,
  formatCategory,
  parseWhatsNewDate,
  buildVideoFinderUrl,
  parseMediatorVideos,
  normalizeDomVideoItems,
  normalizeArticleItems,
  mergeAndSortWhatsNewItems,
  fetchMediatorVideosDirectly,
  scrapeWhatsNew,
};

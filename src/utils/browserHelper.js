const { setTimeout: sleep } = require('node:timers/promises');

const BLOCKED_RESOURCE_TYPES = new Set(['image', 'stylesheet', 'font', 'media']);
const DEFAULT_TIMEOUT_MS = 20000;
const DEFAULT_RETRY_DELAYS_MS = [2000, 5000];

class HttpStatusError extends Error {
  constructor(status, statusText, url, retryable) {
    super(`HTTP ${status}${statusText ? ` ${statusText}` : ''} en ${url}`);
    this.name = 'HttpStatusError';
    this.status = status;
    this.url = url;
    this.retryable = retryable;
  }
}

function isAcceptedHttpResponse(response) {
  return Boolean(response && (response.ok() || response.status() === 304));
}

function isRetryableHttpStatus(status) {
  return status === 408 || status === 429 || (status >= 500 && status <= 599);
}

/**
 * Configura una pestaña de Puppeteer bloqueando recursos pesados (imágenes, CSS, fuentes, media)
 * para acelerar la carga del DOM sin alterar el User-Agent stylesheet.
 */
async function configureLightweightPage(page) {
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (BLOCKED_RESOURCE_TYPES.has(req.resourceType())) {
      req.abort();
    } else {
      req.continue();
    }
  });
}

/**
 * Navega a una URL con verificación estricta de estado HTTP (aceptando 2xx y 304)
 * y reintentos con backoff solo para fallos transitorios (red, timeouts, 408, 429, 5xx).
 */
async function gotoWithRetry(page, url, options = {}) {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const waitUntil = options.waitUntil || 'domcontentloaded';
  const retryDelaysMs = options.retryDelaysMs ?? DEFAULT_RETRY_DELAYS_MS;
  const label = options.label || url;
  const maxAttempts = retryDelaysMs.length + 1;

  let lastError = null;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await page.goto(url, { waitUntil, timeout: timeoutMs });

      if (!response) {
        throw new Error(`Sin respuesta HTTP al navegar a ${url}`);
      }

      if (!isAcceptedHttpResponse(response)) {
        const status = response.status();
        const statusText = typeof response.statusText === 'function' ? response.statusText() : '';
        const finalUrl = typeof response.url === 'function' ? response.url() : url;
        throw new HttpStatusError(status, statusText, finalUrl, isRetryableHttpStatus(status));
      }

      return response;
    } catch (err) {
      lastError = err;

      if (err instanceof HttpStatusError && !err.retryable) {
        throw err;
      }

      if (attempt < maxAttempts) {
        const delayMs = retryDelaysMs[attempt - 1];
        console.warn(
          `⚠️ Falló navegación (${label}, intento ${attempt}/${maxAttempts}): ${err.message}. Reintentando en ${delayMs}ms...`
        );
        await sleep(delayMs);
      }
    }
  }

  throw lastError;
}

module.exports = {
  BLOCKED_RESOURCE_TYPES,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_RETRY_DELAYS_MS,
  HttpStatusError,
  isAcceptedHttpResponse,
  isRetryableHttpStatus,
  configureLightweightPage,
  gotoWithRetry,
};

const IMAGE_WIDTH = 800;
const IMAGE_MAX_HEIGHT = 16000; // WebP soporta un máximo estricto de 16.383 px por lado
const IMAGE_QUALITY = 75;
const IMAGE_WEBP_EFFORT = 4; // Default oficial de Sharp: balance óptimo CPU/tamaño
const IMAGE_FETCH_TIMEOUT_MS = 15000;
const IMAGE_CONCURRENCY = 3;

// Caché estrictamente en memoria por corrida (nunca cachea null ni fallos)
const imageCache = new Map();
let sharpInstance = null;

function getSharp() {
  if (!sharpInstance) {
    sharpInstance = require('sharp');
    // En procesamiento por lotes de Buffers únicos, deshabilitar caché libvips evita retención innecesaria de RAM
    sharpInstance.cache(false);
  }
  return sharpInstance;
}

function resetImageCache() {
  imageCache.clear();
}

function resolveImageUrl(urlStr) {
  if (!urlStr || typeof urlStr !== 'string') return null;
  const cleanUrlStr = urlStr.trim().replace(/[:\s]+$/, '');
  if (!cleanUrlStr) return null;
  return cleanUrlStr.startsWith('http')
    ? cleanUrlStr
    : `https://wol.jw.org${cleanUrlStr}`;
}

/**
 * Ejecuta una función asíncrona sobre una lista con concurrencia máxima acotada.
 */
async function runWithConcurrency(items, concurrency, worker) {
  if (!Array.isArray(items) || items.length === 0) return;

  const limit = Math.max(1, Math.min(concurrency, items.length));
  let currentIndex = 0;

  async function next() {
    while (currentIndex < items.length) {
      const idx = currentIndex++;
      await worker(items[idx], idx);
    }
  }

  await Promise.all(Array.from({ length: limit }, () => next()));
}

async function processImageToBase64(page, urlStr) {
  const fullUrl = resolveImageUrl(urlStr);
  if (!fullUrl) return null;

  if (imageCache.has(fullUrl)) {
    return imageCache.get(fullUrl);
  }

  try {
    // Descargamos la imagen desde el navegador Puppeteer (hereda cookies y sesión) con timeout explícito
    const downloadResult = await page.evaluate(
      async ({ url, timeoutMs }) => {
        try {
          const fetchOptions = { credentials: 'include' };
          if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
            fetchOptions.signal = AbortSignal.timeout(timeoutMs);
          }

          const res = await fetch(url, fetchOptions);
          if (!res.ok) {
            return { error: `HTTP ${res.status} ${res.statusText}` };
          }

          const contentType = res.headers.get('content-type') || '';
          const blob = await res.blob();

          if (blob.size === 0) {
            return { error: `El servidor devolvió 0 bytes (Content-Type: ${contentType})` };
          }

          if (!contentType.startsWith('image/')) {
            return { error: `La respuesta no es una imagen (Content-Type: ${contentType})` };
          }

          const base64Data = await new Promise((resolve, reject) => {
            const reader = new FileReader();
            reader.onloadend = () => {
              const result = typeof reader.result === 'string' ? reader.result : '';
              const commaIdx = result.indexOf(',');
              if (commaIdx === -1) {
                reject(new Error('DataURL inválida al leer la imagen'));
                return;
              }
              resolve(result.slice(commaIdx + 1));
            };
            reader.onerror = () => reject(new Error('Error leyendo el archivo en el navegador'));
            reader.readAsDataURL(blob);
          });

          return { base64Data };
        } catch (err) {
          return { error: err.message };
        }
      },
      { url: fullUrl, timeoutMs: IMAGE_FETCH_TIMEOUT_MS }
    );

    if (downloadResult.error) {
      throw new Error(downloadResult.error);
    }

    const inputBuffer = Buffer.from(downloadResult.base64Data, 'base64');
    const sharp = getSharp();

    const outputBuffer = await sharp(inputBuffer)
      .resize({
        width: IMAGE_WIDTH,
        height: IMAGE_MAX_HEIGHT,
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: IMAGE_QUALITY, effort: IMAGE_WEBP_EFFORT })
      .toBuffer();

    const dataUri = `data:image/webp;base64,${outputBuffer.toString('base64')}`;
    imageCache.set(fullUrl, dataUri);
    return dataUri;
  } catch (error) {
    console.error(`Error procesando imagen ${fullUrl}:`, error.message);
    return null;
  }
}

/**
 * Recorre los bloques de La Atalaya y procesa sus imágenes con concurrencia acotada.
 */
async function processMediaInBlocks(page, blocks, options = {}) {
  if (!blocks || !Array.isArray(blocks)) return;

  const concurrency = options.concurrency ?? IMAGE_CONCURRENCY;
  const imageBlocks = blocks.filter((b) => b && b.type === 'image' && b.url);

  await runWithConcurrency(imageBlocks, concurrency, async (block) => {
    block.base64 = await processImageToBase64(page, block.url);
  });
}

/**
 * Procesa las imágenes anidadas en los ítems de Vida y Ministerio aplanándolas
 * para aprovechar realmente la concurrencia acotada.
 */
async function processMeetingItemsMedia(page, items, options = {}) {
  if (!items || !Array.isArray(items)) return;

  const allImages = [];
  for (const item of items) {
    if (item && Array.isArray(item.images)) {
      for (const img of item.images) {
        if (img && img.type === 'image' && img.url) {
          allImages.push(img);
        }
      }
    }
  }

  const concurrency = options.concurrency ?? IMAGE_CONCURRENCY;
  await runWithConcurrency(allImages, concurrency, async (img) => {
    img.base64 = await processImageToBase64(page, img.url);
  });
}

module.exports = {
  IMAGE_WIDTH,
  IMAGE_MAX_HEIGHT,
  IMAGE_QUALITY,
  IMAGE_WEBP_EFFORT,
  IMAGE_CONCURRENCY,
  resetImageCache,
  resolveImageUrl,
  runWithConcurrency,
  processImageToBase64,
  processMediaInBlocks,
  processMeetingItemsMedia,
};

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_OUTPUT_DIR = path.join(__dirname, '../../output');
const CONTENT_HASH_LENGTH = 16;

function isProductionBuild() {
  return process.env.CI === 'true' || process.env.NODE_ENV === 'production';
}

/**
 * Calcula un hash SHA-256 corto y determinístico para detectar cambios menores
 * en archivos JSON estáticos (reuniones, textos diarios, etc.).
 */
function computeContentHash(data) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(data))
    .digest('hex')
    .slice(0, CONTENT_HASH_LENGTH);
}

/**
 * Limpia el directorio de salida al iniciar un batch completo para evitar
 * archivos obsoletos en ejecuciones locales.
 */
async function cleanOutputDir(outputDir = DEFAULT_OUTPUT_DIR) {
  await fs.rm(outputDir, { recursive: true, force: true });
  await fs.mkdir(outputDir, { recursive: true });
}

async function saveJson(filename, data, options = {}) {
  const outputDir = options.outputDir || DEFAULT_OUTPUT_DIR;
  const filePath = path.join(outputDir, filename);
  const pretty = options.pretty ?? !isProductionBuild();

  try {
    await fs.mkdir(path.dirname(filePath), { recursive: true });
    const serialized = pretty ? JSON.stringify(data, null, 2) : JSON.stringify(data);
    await fs.writeFile(filePath, serialized, 'utf-8');
    if (!options.silent) {
      const label = options.outputDir ? filePath : `output/${filename}`;
      console.log(`✅ Archivo guardado con éxito: ${label}`);
    }
    return filePath;
  } catch (error) {
    console.error(`❌ Error guardando ${filename}:`, error);
    throw error;
  }
}

module.exports = {
  DEFAULT_OUTPUT_DIR,
  CONTENT_HASH_LENGTH,
  computeContentHash,
  cleanOutputDir,
  saveJson,
};

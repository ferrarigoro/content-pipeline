const fs = require('node:fs/promises');
const path = require('node:path');
const { parseArgs } = require('node:util');
const { getUtcDateWithOffset } = require('../utils/dateUtils');
const {
  DEFAULT_OUTPUT_DIR,
  computeContentHash,
  saveJson,
} = require('../utils/fileSystem');

const WHATS_NEW_FILE = 'whats_new.json';
const SYSTEM_METADATA_FILE = 'system_metadata.json';

async function fileExists(filePath) {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile();
  } catch {
    return false;
  }
}

async function appendGithubOutput(key, value, githubOutputPath = process.env.GITHUB_OUTPUT) {
  if (!githubOutputPath) return;
  await fs.appendFile(githubOutputPath, `${key}=${value}\n`, 'utf-8');
}

/**
 * Valida que un directorio `output/` restaurado desde caché esté íntegro y vigente
 * para la fecha UTC actual antes de permitir una actualización parcial de "Lo nuevo".
 */
async function validateCachedOutput(outputDir = DEFAULT_OUTPUT_DIR, referenceDate = new Date()) {
  const metadataPath = path.join(outputDir, SYSTEM_METADATA_FILE);
  if (!(await fileExists(metadataPath))) {
    return { valid: false, reason: `No existe ${SYSTEM_METADATA_FILE} en ${outputDir}` };
  }

  let metadata;
  try {
    const raw = await fs.readFile(metadataPath, 'utf-8');
    metadata = JSON.parse(raw);
  } catch (err) {
    return { valid: false, reason: `No se pudo leer/parsear ${SYSTEM_METADATA_FILE}: ${err.message}` };
  }

  if (!metadata || typeof metadata !== 'object' || !metadata.contentHashes || typeof metadata.contentHashes !== 'object') {
    return { valid: false, reason: `${SYSTEM_METADATA_FILE} no contiene un objeto contentHashes válido` };
  }

  const { dateId: todayDateId } = getUtcDateWithOffset(0, referenceDate);
  const expectedTodayDailyText = `daily_text_${todayDateId}.json`;
  if (!Object.prototype.hasOwnProperty.call(metadata.contentHashes, expectedTodayDailyText)) {
    return {
      valid: false,
      reason: `El caché no contiene ${expectedTodayDailyText} (probable corrida vencida de otro día)`,
    };
  }

  const resolvedOutputDir = path.resolve(outputDir);
  const trackedFiles = Object.keys(metadata.contentHashes);
  if (trackedFiles.length === 0) {
    return { valid: false, reason: 'contentHashes está vacío' };
  }

  for (const relativeFile of trackedFiles) {
    const candidatePath = path.resolve(resolvedOutputDir, relativeFile);
    if (!candidatePath.startsWith(`${resolvedOutputDir}${path.sep}`)) {
      return { valid: false, reason: `Ruta fuera de output/ detectada en contentHashes: ${relativeFile}` };
    }
    if (!(await fileExists(candidatePath))) {
      return { valid: false, reason: `Falta archivo referenciado en contentHashes: ${relativeFile}` };
    }
  }

  if (metadata.quiz) {
    const quizManifestPath = path.join(resolvedOutputDir, 'api', 'v1', 'quiz', 'manifest.json');
    if (!(await fileExists(quizManifestPath))) {
      return { valid: false, reason: 'Falta api/v1/quiz/manifest.json declarado en system_metadata.json' };
    }
  }

  return { valid: true, metadata, reason: null };
}

/**
 * Compara el nuevo resultado de "Lo nuevo" contra el estado existente en `output/`
 * y solo reescribe `whats_new.json` y `system_metadata.json` si el hash cambió.
 */
async function applyWhatsNewUpdate(items, options = {}) {
  const outputDir = options.outputDir || DEFAULT_OUTPUT_DIR;
  const referenceDate = options.referenceDate || new Date();

  const validation = await validateCachedOutput(outputDir, referenceDate);
  if (!validation.valid) {
    throw new Error(`El directorio output/ no es válido para actualización parcial: ${validation.reason}`);
  }

  const metadata = validation.metadata;
  const whatsNewModel = { items };
  const newHash = computeContentHash(whatsNewModel);
  const previousHash = metadata.contentHashes[WHATS_NEW_FILE] || null;
  const whatsNewPath = path.join(outputDir, WHATS_NEW_FILE);
  const whatsNewExists = await fileExists(whatsNewPath);

  if (previousHash === newHash && whatsNewExists) {
    return {
      changed: false,
      hash: newHash,
      previousHash,
      itemsCount: items.length,
    };
  }

  await saveJson(WHATS_NEW_FILE, whatsNewModel, { outputDir });

  const updatedHashes = Object.fromEntries(
    Object.entries({
      ...metadata.contentHashes,
      [WHATS_NEW_FILE]: newHash,
    }).sort(([a], [b]) => a.localeCompare(b, 'en'))
  );

  const updatedMetadata = {
    ...metadata,
    contentHashes: updatedHashes,
  };

  await saveJson(SYSTEM_METADATA_FILE, updatedMetadata, { outputDir });

  return {
    changed: true,
    hash: newHash,
    previousHash,
    itemsCount: items.length,
  };
}

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      'output-dir': { type: 'string' },
      'check-cache': { type: 'boolean', default: false },
    },
  });

  return {
    outputDir: values['output-dir'] ? path.resolve(values['output-dir']) : DEFAULT_OUTPUT_DIR,
    checkCache: values['check-cache'],
  };
}

async function runCli(argv = process.argv.slice(2)) {
  const options = parseCliArgs(argv);

  if (options.checkCache) {
    const validation = await validateCachedOutput(options.outputDir);
    if (validation.valid) {
      console.log(`✅ Caché de output/ válido y vigente (${Object.keys(validation.metadata.contentHashes).length} archivos verificados).`);
      await appendGithubOutput('needs_full_run', 'false');
    } else {
      console.warn(`⚠️ Caché de output/ no utilizable (${validation.reason}). Se requerirá corrida completa.`);
      await appendGithubOutput('needs_full_run', 'true');
    }
    return;
  }

  // Verificación previa rápida antes de abrir Chromium
  const preCheck = await validateCachedOutput(options.outputDir);
  if (!preCheck.valid) {
    throw new Error(`No se puede ejecutar actualización parcial: ${preCheck.reason}`);
  }

  // Carga diferida para que --check-cache funcione solo con módulos nativos de Node.js
  const { launchBrowser } = require('../config/puppeteer.config');
  const { scrapeWhatsNew } = require('../scrapers/whatsNewScraper');

  let browser = null;
  try {
    browser = await launchBrowser();
    const scrapeResult = await scrapeWhatsNew(browser);
    const updateResult = await applyWhatsNewUpdate(scrapeResult.items, {
      outputDir: options.outputDir,
    });

    if (updateResult.changed) {
      console.log(
        `✅ "Lo nuevo" actualizado (${updateResult.itemsCount} ítems, hash: ${updateResult.previousHash || 'nuevo'} -> ${updateResult.hash}).`
      );
      await appendGithubOutput('should_deploy', 'true');
    } else {
      console.log(
        `ℹ️ "Lo nuevo" sin cambios (${updateResult.itemsCount} ítems, hash: ${updateResult.hash}). Se omite despliegue.`
      );
      await appendGithubOutput('should_deploy', 'false');
    }
  } finally {
    if (browser) {
      await browser.close().catch((err) => {
        console.warn('⚠️ Error cerrando navegador:', err.message);
      });
    }
  }
}

if (require.main === module) {
  runCli().catch((err) => {
    console.error(`❌ Error en actualización de "Lo nuevo": ${err.message}`);
    process.exitCode = 1;
  });
}

module.exports = {
  WHATS_NEW_FILE,
  SYSTEM_METADATA_FILE,
  validateCachedOutput,
  applyWhatsNewUpdate,
  parseCliArgs,
  runCli,
};

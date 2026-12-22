const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { readCsvFile } = require('../../utils/csvParser');
const { saveJson } = require('../../utils/fileSystem');
const {
  QUIZ_SCHEMA_VERSION,
  QUIZ_API_BASE_PATH,
  SOURCE_SPECS,
} = require('./constants');
const {
  validateCategoriesDocument,
  validatePackMetadata,
  validateCsvHeaders,
  validateRow,
  evaluatePackQualityWarnings,
} = require('./validator');
const {
  normalizeItem,
  buildPackArtifact,
  buildManifestArtifact,
} = require('./normalizer');

const DEFAULT_QUIZ_DIR = path.join(__dirname, '../../../private_data/Quiz');

class QuizValidationError extends Error {
  constructor(errors, warnings = []) {
    const preview = errors.slice(0, 20).map((e) => `  - ${e}`).join('\n');
    const extra = errors.length > 20 ? `\n  ... y ${errors.length - 20} errores más.` : '';
    super(`La validación del Quiz falló con ${errors.length} error(es):\n${preview}${extra}`);
    this.name = 'QuizValidationError';
    this.errors = errors;
    this.warnings = warnings;
  }
}

async function readJsonFile(filePath, label) {
  try {
    const content = await fsp.readFile(filePath, 'utf-8');
    return JSON.parse(content.replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`${label}: no se pudo leer o parsear JSON (${err.message}).`);
  }
}

/**
 * Compila y valida la base de datos del Quiz desde `private_data/Quiz`
 * y genera los artefactos estáticos en `output/api/v1/quiz/`.
 *
 * @param {object} [options]
 * @param {string} [options.quizDir] Ruta a la carpeta Quiz de jwwatch-database.
 * @param {string} [options.outputDir] Directorio base de salida (por defecto `output/`).
 * @param {boolean} [options.required] Si es true, falla si no existe `quizDir`.
 * @param {boolean} [options.includeUnpublished] Incluye packs con `published: false` (útil para QA local).
 * @param {boolean} [options.dryRun] Valida y compila en memoria sin escribir archivos.
 * @param {string} [options.generatedAt] Timestamp ISO opcional (útil en tests).
 * @param {boolean} [options.silent] Suprime logs informativos.
 */
async function compileQuizBank(options = {}) {
  const quizDir = options.quizDir || process.env.QUIZ_DATA_DIR || DEFAULT_QUIZ_DIR;
  const required =
    options.required ??
    (process.env.CI === 'true' || process.env.REQUIRE_QUIZ_DATA === 'true');
  const includeUnpublished = Boolean(options.includeUnpublished);
  const dryRun = Boolean(options.dryRun);
  const silent = Boolean(options.silent);
  const generatedAt = options.generatedAt || new Date().toISOString();

  const log = (...args) => {
    if (!silent) console.log(...args);
  };
  const warn = (...args) => {
    if (!silent) console.warn(...args);
  };

  if (!fs.existsSync(quizDir)) {
    const msg = `No se encontró el directorio del Quiz en "${quizDir}".`;
    if (required) {
      throw new QuizValidationError([msg]);
    }
    warn(`⚠️ ${msg} Saltando compilación del Quiz.`);
    return { skipped: true, manifest: null, packs: [], warnings: [msg] };
  }

  const errors = [];
  const warnings = [];

  // 1. Leer y validar categories.json
  const categoriesPath = path.join(quizDir, 'categories.json');
  let categories = [];
  let categoryIds = new Set();

  if (!fs.existsSync(categoriesPath)) {
    errors.push('Falta el archivo obligatorio "categories.json".');
  } else {
    try {
      const rawCategories = await readJsonFile(categoriesPath, 'categories.json');
      const catValidation = validateCategoriesDocument(rawCategories);
      errors.push(...catValidation.errors);
      categories = catValidation.categories;
      categoryIds = catValidation.categoryIds;
    } catch (err) {
      errors.push(err.message);
    }
  }

  // 2. Descubrir paquetes en packs/
  const packsRootDir = path.join(quizDir, 'packs');
  if (!fs.existsSync(packsRootDir)) {
    errors.push('Falta el directorio obligatorio "packs/".');
  }

  if (errors.length > 0) {
    throw new QuizValidationError(errors, warnings);
  }

  const entries = await fsp.readdir(packsRootDir, { withFileTypes: true });
  const packFolders = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort((a, b) => a.localeCompare(b, 'en'));

  const seenPackIds = new Set();
  const seenItemIds = new Map();
  const compiledPacks = [];
  const skippedUnpublished = [];

  for (const folderName of packFolders) {
    const packDir = path.join(packsRootDir, folderName);
    const packJsonPath = path.join(packDir, 'pack.json');

    if (!fs.existsSync(packJsonPath)) {
      errors.push(`packs/${folderName}: falta el archivo obligatorio "pack.json".`);
      continue;
    }

    let rawPackMeta;
    try {
      rawPackMeta = await readJsonFile(packJsonPath, `packs/${folderName}/pack.json`);
    } catch (err) {
      errors.push(err.message);
      continue;
    }

    const { errors: metaErrors, metadata: packMeta } = validatePackMetadata(rawPackMeta, folderName);
    if (metaErrors.length > 0) {
      errors.push(...metaErrors);
      continue;
    }

    if (seenPackIds.has(packMeta.id)) {
      errors.push(`packs/${folderName}/pack.json: id de paquete duplicado "${packMeta.id}".`);
      continue;
    }
    seenPackIds.add(packMeta.id);

    if (!packMeta.published && !includeUnpublished) {
      skippedUnpublished.push(packMeta.id);
      continue;
    }

    const activeItems = [];
    let foundAnySourceFile = false;

    for (const spec of SOURCE_SPECS) {
      const csvPath = path.join(packDir, spec.fileName);
      const sourceLabel = `packs/${folderName}/${spec.fileName}`;

      if (!fs.existsSync(csvPath)) {
        continue;
      }
      foundAnySourceFile = true;

      let parsed;
      try {
        parsed = await readCsvFile(csvPath, sourceLabel);
      } catch (err) {
        errors.push(err.message);
        continue;
      }

      if (parsed.headers.length === 0) {
        errors.push(`${sourceLabel}: el archivo CSV está vacío o no tiene encabezados.`);
        continue;
      }

      const headerErrors = validateCsvHeaders(parsed.headers, spec, sourceLabel);
      if (headerErrors.length > 0) {
        errors.push(...headerErrors);
        continue;
      }

      for (const row of parsed.rows) {
        const rowCheck = validateRow({
          values: row.values,
          lineNumber: row.lineNumber,
          spec,
          sourceLabel,
          categoryIds,
          seenIds: seenItemIds,
        });

        errors.push(...rowCheck.errors);
        warnings.push(...rowCheck.warnings);

        if (rowCheck.active && rowCheck.errors.length === 0) {
          activeItems.push(
            normalizeItem(row.values, {
              packId: packMeta.id,
              type: spec.type,
            })
          );
        }
      }
    }

    if (!foundAnySourceFile) {
      warnings.push(`pack "${packMeta.id}": no se encontraron archivos CSV de preguntas en packs/${folderName}/.`);
    }

    warnings.push(...evaluatePackQualityWarnings(packMeta.id, activeItems));

    const artifact = buildPackArtifact({
      packMeta,
      items: activeItems,
      generatedAt,
    });
    compiledPacks.push(artifact);
  }

  // Verificar que al menos un paquete publicado tenga default: true (warning si no)
  if (compiledPacks.length > 0 && !compiledPacks.some((p) => p.manifestPackEntry.default)) {
    warnings.push('Ninguno de los paquetes publicados tiene "default: true".');
  }

  if (errors.length > 0) {
    throw new QuizValidationError(errors, warnings);
  }

  const manifest = buildManifestArtifact({
    categories,
    manifestPacks: compiledPacks.map((p) => p.manifestPackEntry),
    generatedAt,
  });

  if (!dryRun) {
    const saveOpts = { outputDir: options.outputDir, silent };
    for (const pack of compiledPacks) {
      const relativePackPath = `${QUIZ_API_BASE_PATH}/${pack.manifestPackEntry.url}`;
      await saveJson(relativePackPath, pack.packFileContent, saveOpts);
    }

    const relativeManifestPath = `${QUIZ_API_BASE_PATH}/manifest.json`;
    await saveJson(relativeManifestPath, manifest, saveOpts);
  }

  const totalItems = manifest.packs.reduce((sum, p) => sum + p.itemCount, 0);

  if (warnings.length > 0) {
    warn(`\n⚠️ Advertencias de QA del Quiz (${warnings.length}):`);
    for (const w of warnings) {
      warn(`   - ${w}`);
    }
  }

  log(
    `✅ Quiz compilado exitosamente: ${manifest.packs.length} paquete(s) publicado(s), ${totalItems} preguntas activas` +
      (skippedUnpublished.length > 0
        ? ` (${skippedUnpublished.length} paquete(s) en borrador omitidos: ${skippedUnpublished.join(', ')})`
        : '') +
      `. [manifestHash=${manifest.hash}]`
  );

  return {
    skipped: false,
    manifest,
    packs: compiledPacks.map((p) => p.packFileContent),
    warnings,
    skippedUnpublished,
    metadataSummary: {
      schemaVersion: QUIZ_SCHEMA_VERSION,
      manifestUrl: `${QUIZ_API_BASE_PATH}/manifest.json`,
      manifestHash: manifest.hash,
    },
  };
}

module.exports = {
  compileQuizBank,
  QuizValidationError,
  DEFAULT_QUIZ_DIR,
};

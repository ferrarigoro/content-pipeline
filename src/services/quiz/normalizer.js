const crypto = require('node:crypto');
const {
  QUIZ_SCHEMA_VERSION,
  HASH_LENGTH,
  QUESTION_TYPES,
  VALID_DIFFICULTIES,
} = require('./constants');

/**
 * Divide un campo separado por ';' en una lista limpia y sin duplicados.
 */
function splitSemicolonList(raw, { lowercase = false } = {}) {
  if (!raw || typeof raw !== 'string') return [];

  const result = [];
  const seen = new Set();

  for (const part of raw.split(';')) {
    const cleaned = lowercase ? part.trim().toLocaleLowerCase('es') : part.trim();
    if (cleaned.length > 0 && !seen.has(cleaned)) {
      seen.add(cleaned);
      result.push(cleaned);
    }
  }

  return result;
}

/**
 * Calcula un hash SHA-256 corto y determinístico para un payload JSON.
 */
function computeShortHash(payload) {
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(payload))
    .digest('hex')
    .slice(0, HASH_LENGTH);
}

/**
 * Transforma una fila CSV validada en el contrato JSON canónico para Android.
 */
function normalizeItem(values, { packId, type }) {
  const pubRefRaw = (values.pub_ref || '').trim();

  const baseItem = {
    id: values.id.trim(),
    packId,
    type,
    category: values.category.trim(),
    difficulty: values.difficulty.trim(),
    topicKey: values.topic_key.trim(),
    prompt: values.prompt.trim(),
  };

  if (type === QUESTION_TYPES.TRUE_FALSE) {
    baseItem.answer = values.answer.trim() === 'true';
  } else if (type === QUESTION_TYPES.MULTIPLE_CHOICE) {
    baseItem.answer = values.answer.trim();
    baseItem.distractors = [
      values.distractor_1.trim(),
      values.distractor_2.trim(),
      values.distractor_3.trim(),
    ];
  }

  baseItem.scriptureRefs = splitSemicolonList(values.scripture_ref);
  baseItem.pubRef = pubRefRaw.length > 0 ? pubRefRaw : null;
  baseItem.explanation = values.explanation.trim();
  baseItem.tags = splitSemicolonList(values.tags, { lowercase: true });

  return baseItem;
}

/**
 * Construye el JSON compilado de un paquete y su entrada resumen para manifest.json.
 * El hash excluye `generatedAt` para mantenerse estable si los datos no cambiaron.
 */
function buildPackArtifact({ packMeta, items, generatedAt }) {
  const sortedItems = [...items].sort((a, b) => a.id.localeCompare(b.id, 'en'));

  const hashPayload = {
    schemaVersion: QUIZ_SCHEMA_VERSION,
    packId: packMeta.id,
    items: sortedItems,
  };
  const hash = computeShortHash(hashPayload);

  const countsByType = {
    [QUESTION_TYPES.TRUE_FALSE]: 0,
    [QUESTION_TYPES.MULTIPLE_CHOICE]: 0,
  };
  const countsByDifficulty = {};
  for (const diff of VALID_DIFFICULTIES) {
    countsByDifficulty[diff] = 0;
  }

  for (const item of sortedItems) {
    if (Object.prototype.hasOwnProperty.call(countsByType, item.type)) {
      countsByType[item.type]++;
    }
    if (Object.prototype.hasOwnProperty.call(countsByDifficulty, item.difficulty)) {
      countsByDifficulty[item.difficulty]++;
    }
  }

  const packFileContent = {
    schemaVersion: QUIZ_SCHEMA_VERSION,
    packId: packMeta.id,
    hash,
    generatedAt,
    items: sortedItems,
  };

  const manifestPackEntry = {
    id: packMeta.id,
    name: packMeta.name,
    description: packMeta.description,
    default: packMeta.default,
    order: packMeta.order,
    hash,
    itemCount: sortedItems.length,
    countsByType,
    countsByDifficulty,
    url: `packs/${packMeta.id}.json`,
  };

  return { packFileContent, manifestPackEntry };
}

/**
 * Construye manifest.json ordenado y con hash determinístico (sin depender de `generatedAt`).
 */
function buildManifestArtifact({ categories, manifestPacks, generatedAt }) {
  const sortedCategories = [...categories].sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id, 'en')
  );
  const sortedPacks = [...manifestPacks].sort(
    (a, b) => a.order - b.order || a.id.localeCompare(b.id, 'en')
  );

  const hash = computeShortHash({
    schemaVersion: QUIZ_SCHEMA_VERSION,
    categories: sortedCategories,
    packs: sortedPacks,
  });

  return {
    schemaVersion: QUIZ_SCHEMA_VERSION,
    hash,
    generatedAt,
    categories: sortedCategories,
    packs: sortedPacks,
  };
}

module.exports = {
  splitSemicolonList,
  computeShortHash,
  normalizeItem,
  buildPackArtifact,
  buildManifestArtifact,
};

const {
  QUESTION_TYPES,
  VALID_DIFFICULTY_SET,
  QA_THRESHOLDS,
  TOPIC_KEY_REGEX,
} = require('./constants');

function countChars(str) {
  return [...str].length;
}

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * Valida la estructura de Quiz/categories.json.
 */
function validateCategoriesDocument(raw) {
  const errors = [];
  const categories = [];
  const categoryIds = new Set();

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push('categories.json: el documento raíz debe ser un objeto JSON.');
    return { errors, categories, categoryIds };
  }

  if (!Array.isArray(raw.categories) || raw.categories.length === 0) {
    errors.push('categories.json: debe contener un array no vacío en "categories".');
    return { errors, categories, categoryIds };
  }

  raw.categories.forEach((cat, index) => {
    const prefix = `categories.json[${index}]`;
    if (!cat || typeof cat !== 'object' || Array.isArray(cat)) {
      errors.push(`${prefix}: cada categoría debe ser un objeto.`);
      return;
    }

    if (!isNonEmptyString(cat.id)) {
      errors.push(`${prefix}: falta el campo obligatorio "id".`);
    } else {
      const id = cat.id.trim();
      if (categoryIds.has(id)) {
        errors.push(`${prefix}: id de categoría duplicado "${id}".`);
      } else {
        categoryIds.add(id);
      }
    }

    if (!isNonEmptyString(cat.name)) {
      errors.push(`${prefix}: falta el campo obligatorio "name".`);
    }

    if (!isNonEmptyString(cat.description)) {
      errors.push(`${prefix}: falta el campo obligatorio "description".`);
    }

    if (typeof cat.order !== 'number' || !Number.isFinite(cat.order)) {
      errors.push(`${prefix}: el campo "order" debe ser un número finito.`);
    }

    if (isNonEmptyString(cat.id) && isNonEmptyString(cat.name) && isNonEmptyString(cat.description) && typeof cat.order === 'number') {
      categories.push({
        id: cat.id.trim(),
        name: cat.name.trim(),
        description: cat.description.trim(),
        order: cat.order,
      });
    }
  });

  return { errors, categories, categoryIds };
}

/**
 * Valida la estructura de packs/<pack_id>/pack.json.
 */
function validatePackMetadata(raw, folderName) {
  const errors = [];
  const prefix = `packs/${folderName}/pack.json`;

  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push(`${prefix}: el archivo debe ser un objeto JSON.`);
    return { errors, metadata: null };
  }

  if (!isNonEmptyString(raw.id)) {
    errors.push(`${prefix}: falta el campo obligatorio "id".`);
  } else if (raw.id.trim() !== folderName) {
    errors.push(`${prefix}: el campo "id" ("${raw.id.trim()}") debe coincidir con el nombre de la carpeta ("${folderName}").`);
  }

  if (!isNonEmptyString(raw.name)) {
    errors.push(`${prefix}: falta el campo obligatorio "name".`);
  }

  if (!isNonEmptyString(raw.description)) {
    errors.push(`${prefix}: falta el campo obligatorio "description".`);
  }

  if (typeof raw.default !== 'boolean') {
    errors.push(`${prefix}: el campo "default" debe ser booleano.`);
  }

  if (typeof raw.published !== 'boolean') {
    errors.push(`${prefix}: el campo "published" debe ser booleano.`);
  }

  if (typeof raw.order !== 'number' || !Number.isFinite(raw.order)) {
    errors.push(`${prefix}: el campo "order" debe ser un número finito.`);
  }

  if (errors.length > 0) {
    return { errors, metadata: null };
  }

  return {
    errors,
    metadata: {
      id: raw.id.trim(),
      name: raw.name.trim(),
      description: raw.description.trim(),
      default: raw.default,
      published: raw.published,
      order: raw.order,
    },
  };
}

/**
 * Valida que las columnas obligatorias estén presentes en el encabezado del CSV.
 */
function validateCsvHeaders(headers, spec, sourceLabel) {
  const errors = [];
  const headerSet = new Set(headers);
  const missing = spec.requiredColumns.filter((col) => !headerSet.has(col));

  if (missing.length > 0) {
    errors.push(`${sourceLabel}: faltan columnas obligatorias en el encabezado: ${missing.join(', ')}.`);
  }

  return errors;
}

/**
 * Valida una fila CSV según las reglas editoriales y técnicas del Quiz.
 * Registra todos los IDs (activos e inactivos) en `seenIds` para impedir duplicados o reciclaje.
 */
function validateRow({ values, lineNumber, spec, sourceLabel, categoryIds, seenIds }) {
  const errors = [];
  const warnings = [];
  const loc = `${sourceLabel}:${lineNumber}`;

  const id = (values.id || '').trim();
  if (!id) {
    errors.push(`${loc}: campo obligatorio "id" vacío.`);
  } else if (seenIds.has(id)) {
    errors.push(`${loc}: id duplicado "${id}" (ya definido en ${seenIds.get(id)}).`);
  } else {
    seenIds.set(id, loc);
  }

  const activeRaw = (values.active || '').trim();
  if (activeRaw !== 'true' && activeRaw !== 'false') {
    errors.push(`${loc} (${id || 'sin-id'}): campo "active" inválido ("${activeRaw}"). Debe ser estrictamente "true" o "false".`);
    return { active: false, errors, warnings };
  }

  if (activeRaw === 'false') {
    return { active: false, errors, warnings };
  }

  const itemLabel = `${loc} (${id || 'sin-id'})`;

  const category = (values.category || '').trim();
  if (!category) {
    errors.push(`${itemLabel}: campo obligatorio "category" vacío.`);
  } else if (!categoryIds.has(category)) {
    errors.push(`${itemLabel}: categoría desconocida "${category}".`);
  }

  const difficulty = (values.difficulty || '').trim();
  if (!difficulty) {
    errors.push(`${itemLabel}: campo obligatorio "difficulty" vacío.`);
  } else if (!VALID_DIFFICULTY_SET.has(difficulty)) {
    errors.push(`${itemLabel}: dificultad inválida "${difficulty}" (esperado: EASY, MEDIUM o HARD).`);
  }

  const topicKey = (values.topic_key || '').trim();
  if (!topicKey) {
    errors.push(`${itemLabel}: campo obligatorio "topic_key" vacío.`);
  } else if (!TOPIC_KEY_REGEX.test(topicKey)) {
    warnings.push(`${itemLabel}: "topic_key" ("${topicKey}") no sigue el formato snake_case sin tildes.`);
  }

  const prompt = (values.prompt || '').trim();
  if (!prompt) {
    errors.push(`${itemLabel}: campo obligatorio "prompt" vacío.`);
  } else {
    const promptLength = countChars(prompt);
    if (promptLength > spec.maxPromptLength) {
      errors.push(
        `${itemLabel}: "prompt" excede el máximo permitido (${promptLength}/${spec.maxPromptLength} caracteres).`
      );
    }
  }

  const explanation = (values.explanation || '').trim();
  if (!explanation) {
    errors.push(`${itemLabel}: campo obligatorio "explanation" vacío.`);
  }

  const answer = (values.answer || '').trim();
  if (!answer) {
    errors.push(`${itemLabel}: campo obligatorio "answer" vacío.`);
  } else if (spec.type === QUESTION_TYPES.TRUE_FALSE) {
    if (answer !== 'true' && answer !== 'false') {
      errors.push(`${itemLabel}: en Verdadero/Falso "answer" debe ser estrictamente "true" o "false" (encontrado: "${answer}").`);
    }
  } else if (spec.type === QUESTION_TYPES.MULTIPLE_CHOICE) {
    const distractors = [
      (values.distractor_1 || '').trim(),
      (values.distractor_2 || '').trim(),
      (values.distractor_3 || '').trim(),
    ];

    distractors.forEach((d, idx) => {
      if (!d) {
        errors.push(`${itemLabel}: falta el distractor obligatorio "distractor_${idx + 1}".`);
      }
    });

    if (distractors.every((d) => d.length > 0)) {
      const options = [answer, ...distractors];
      const normalizedOptions = new Set(options.map((opt) => opt.toLocaleLowerCase('es')));
      if (normalizedOptions.size !== options.length) {
        errors.push(`${itemLabel}: las 4 opciones (answer + distractores) deben ser únicas entre sí.`);
      }
    }
  }

  const scriptureRef = (values.scripture_ref || '').trim();
  const pubRef = (values.pub_ref || '').trim();
  if (!scriptureRef && !pubRef) {
    warnings.push(`${itemLabel}: la consigna no tiene ni "scripture_ref" ni "pub_ref".`);
  }

  return { active: true, errors, warnings };
}

/**
 * Evalúa métricas de calidad no bloqueantes por paquete compilado.
 */
function evaluatePackQualityWarnings(packId, items) {
  const warnings = [];

  if (items.length === 0) {
    warnings.push(`pack "${packId}": el paquete está publicado pero no tiene preguntas activas.`);
    return warnings;
  }

  const tfItems = items.filter((item) => item.type === QUESTION_TYPES.TRUE_FALSE);
  const mcItems = items.filter((item) => item.type === QUESTION_TYPES.MULTIPLE_CHOICE);

  if (tfItems.length > 0) {
    const trueCount = tfItems.filter((item) => item.answer === true).length;
    const trueRatio = trueCount / tfItems.length;
    if (trueRatio < QA_THRESHOLDS.TF_BALANCE_MIN || trueRatio > QA_THRESHOLDS.TF_BALANCE_MAX) {
      const pct = (trueRatio * 100).toFixed(1);
      warnings.push(
        `pack "${packId}": desbalance en Verdadero/Falso (${trueCount}/${tfItems.length} = ${pct}% true; rango recomendado 40%-60%).`
      );
    }
  }

  if (mcItems.length > 0) {
    const typeRatio = tfItems.length / mcItems.length;
    if (typeRatio < QA_THRESHOLDS.MIN_TF_TO_MC_RATIO) {
      warnings.push(
        `pack "${packId}": ratio V/F respecto a Opción Múltiple por debajo de 1:4 (${tfItems.length} V/F vs ${mcItems.length} MC).`
      );
    }
  }

  return warnings;
}

module.exports = {
  validateCategoriesDocument,
  validatePackMetadata,
  validateCsvHeaders,
  validateRow,
  evaluatePackQualityWarnings,
};

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { compileQuizBank, QuizValidationError } = require('../src/services/quiz/compiler');

const SAMPLE_CATEGORIES = {
  schemaVersion: 1,
  categories: [
    {
      id: 'CHARACTERS',
      name: 'Personajes',
      description: 'Personajes bíblicos.',
      order: 1,
    },
    {
      id: 'TEACHINGS_AND_PRINCIPLES',
      name: 'Enseñanzas y Principios',
      description: 'Doctrinas y principios.',
      order: 2,
    },
  ],
};

const TF_HEADER =
  'id,active,category,difficulty,topic_key,prompt,answer,scripture_ref,pub_ref,explanation,tags';
const MC_HEADER =
  'id,active,category,difficulty,topic_key,prompt,answer,distractor_1,distractor_2,distractor_3,scripture_ref,pub_ref,explanation,tags';

async function createTempQuizWorkspace(setupFn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'quiz-compiler-test-'));
  const quizDir = path.join(root, 'Quiz');
  const outputDir = path.join(root, 'output');
  await fs.mkdir(path.join(quizDir, 'packs'), { recursive: true });
  await fs.writeFile(
    path.join(quizDir, 'categories.json'),
    JSON.stringify(SAMPLE_CATEGORIES, null, 2),
    'utf-8'
  );
  await setupFn({ root, quizDir, outputDir });
  return { root, quizDir, outputDir };
}

async function writePack(quizDir, folderName, { packJson, tfRows = [], mcRows = [] }) {
  const packDir = path.join(quizDir, 'packs', folderName);
  await fs.mkdir(packDir, { recursive: true });
  await fs.writeFile(path.join(packDir, 'pack.json'), JSON.stringify(packJson, null, 2), 'utf-8');
  if (tfRows !== null) {
    await fs.writeFile(path.join(packDir, 'true_false.csv'), [TF_HEADER, ...tfRows].join('\n'), 'utf-8');
  }
  if (mcRows !== null) {
    await fs.writeFile(path.join(packDir, 'multiple_choice.csv'), [MC_HEADER, ...mcRows].join('\n'), 'utf-8');
  }
}

describe('quizCompiler', () => {
  it('compila packs publicados, omite borradores e inactivas, normaliza campos y genera hashes determinísticos', async () => {
    const { root, quizDir, outputDir } = await createTempQuizWorkspace(async ({ quizDir: qDir }) => {
      await writePack(qDir, 'base', {
        packJson: {
          id: 'base',
          name: 'Biblia General',
          description: 'Paquete base.',
          default: true,
          published: true,
          order: 1,
        },
        tfRows: [
          '"tf0-000001",true,"CHARACTERS","EASY","pablo_apostolado","Pablo fue uno de los doce apóstoles originales.",false,"Mateo 10:2-4; 1 Corintios 15:8, 9","it-2 \'Pablo\'","Jesús nombró apóstol a Pablo después de su resurrección.","Pablo;Apóstoles;pablo"',
          '"tf0-000002",true,"CHARACTERS","MEDIUM","lucas_oficio","Lucas ejercía la profesión de médico.",true,"Colosenses 4:14","","Pablo lo llamó el médico amado.","lucas;médico"',
          '"tf0-000003",false,"CHARACTERS","EASY","retirada","Pregunta inactiva que no debe exportarse.",true,"Génesis 1:1","","No se exporta.",""',
        ],
        mcRows: [
          '"mc0-000001",true,"TEACHINGS_AND_PRINCIPLES","EASY","dios_cualidades","¿Qué cualidad principal define a Dios?","Amor","Poder","Justicia","Sabiduría","1 Juan 4:8","it-1 \'Amor\'","La Biblia dice que Dios es amor.","jehová;amor"',
        ],
      });

      await writePack(qDir, 'draft_pack', {
        packJson: {
          id: 'draft_pack',
          name: 'Borrador',
          description: 'No publicado todavía.',
          default: false,
          published: false,
          order: 2,
        },
        // Incluso con un prompt largo inválido, al estar published:false no debe romper producción
        tfRows: [
          `"tf9-000001",true,"CHARACTERS","EASY","borrador","${'A'.repeat(90)}",true,"","","Explicación",""`,
        ],
        mcRows: [],
      });
    });

    try {
      const run1 = await compileQuizBank({
        quizDir,
        outputDir,
        required: true,
        generatedAt: '2026-12-21T03:00:00.000Z',
        silent: true,
      });

      const run2 = await compileQuizBank({
        quizDir,
        outputDir,
        required: true,
        generatedAt: '2026-12-22T03:00:00.000Z',
        silent: true,
      });

      assert.equal(run1.skipped, false);
      assert.equal(run1.manifest.packs.length, 1);
      assert.deepEqual(run1.skippedUnpublished, ['draft_pack']);

      // Hashes determinísticos independientes de generatedAt
      assert.equal(run1.manifest.hash, run2.manifest.hash);
      assert.equal(run1.manifest.packs[0].hash, run2.manifest.packs[0].hash);

      // Verificar archivos escritos en output/api/v1/quiz/
      const manifestOnDisk = JSON.parse(
        await fs.readFile(path.join(outputDir, 'api/v1/quiz/manifest.json'), 'utf-8')
      );
      const basePackOnDisk = JSON.parse(
        await fs.readFile(path.join(outputDir, 'api/v1/quiz/packs/base.json'), 'utf-8')
      );

      assert.equal(manifestOnDisk.schemaVersion, 1);
      assert.equal(manifestOnDisk.categories.length, 2);
      assert.equal(manifestOnDisk.packs[0].itemCount, 3);
      assert.deepEqual(manifestOnDisk.packs[0].countsByType, {
        TRUE_FALSE: 2,
        MULTIPLE_CHOICE: 1,
      });
      assert.deepEqual(manifestOnDisk.packs[0].countsByDifficulty, {
        EASY: 2,
        MEDIUM: 1,
        HARD: 0,
      });

      // Verificar normalización de ítems
      assert.equal(basePackOnDisk.items.length, 3);
      const mc = basePackOnDisk.items.find((i) => i.id === 'mc0-000001');
      assert.equal(mc.type, 'MULTIPLE_CHOICE');
      assert.equal(mc.answer, 'Amor');
      assert.deepEqual(mc.distractors, ['Poder', 'Justicia', 'Sabiduría']);
      assert.deepEqual(mc.scriptureRefs, ['1 Juan 4:8']);

      const tf1 = basePackOnDisk.items.find((i) => i.id === 'tf0-000001');
      assert.equal(tf1.type, 'TRUE_FALSE');
      assert.equal(tf1.answer, false);
      assert.deepEqual(tf1.scriptureRefs, ['Mateo 10:2-4', '1 Corintios 15:8, 9']);
      assert.deepEqual(tf1.tags, ['pablo', 'apóstoles']);

      const tf2 = basePackOnDisk.items.find((i) => i.id === 'tf0-000002');
      assert.equal(tf2.answer, true);
      assert.equal(tf2.pubRef, null);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('detecta errores bloqueantes de validación (ID duplicado, categoría, longitud, distractores)', async () => {
    const { root, quizDir, outputDir } = await createTempQuizWorkspace(async ({ quizDir: qDir }) => {
      await writePack(qDir, 'base', {
        packJson: {
          id: 'base',
          name: 'Base',
          description: 'Desc',
          default: true,
          published: true,
          order: 1,
        },
        tfRows: [
          '"tf0-000001",false,"CHARACTERS","EASY","retirada","Pregunta retirada.",true,"","","Exp",""',
          '"tf0-000001",true,"BAD_CAT","SUPER_HARD","t1","' + 'x'.repeat(66) + '","maybe","","","Exp",""',
        ],
        mcRows: [
          '"mc0-000001",true,"CHARACTERS","EASY","t2","¿Pregunta?","Amor","amor","Justicia","","1 Juan 4:8","","Exp",""',
        ],
      });
    });

    try {
      await assert.rejects(
        () => compileQuizBank({ quizDir, outputDir, required: true, silent: true }),
        (err) => {
          assert.ok(err instanceof QuizValidationError);
          const joined = err.errors.join('\n');
          assert.match(joined, /id duplicado "tf0-000001"/);
          assert.match(joined, /categoría desconocida "BAD_CAT"/);
          assert.match(joined, /dificultad inválida "SUPER_HARD"/);
          assert.match(joined, /excede el máximo permitido \(66\/65/);
          assert.match(joined, /en Verdadero\/Falso "answer" debe ser estrictamente/);
          assert.match(joined, /falta el distractor obligatorio "distractor_3"/);
          return true;
        }
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('detecta distractores duplicados sin distinguir mayúsculas/minúsculas', async () => {
    const { root, quizDir, outputDir } = await createTempQuizWorkspace(async ({ quizDir: qDir }) => {
      await writePack(qDir, 'base', {
        packJson: {
          id: 'base',
          name: 'Base',
          description: 'Desc',
          default: true,
          published: true,
          order: 1,
        },
        tfRows: [],
        mcRows: [
          '"mc0-000001",true,"CHARACTERS","EASY","t1","¿Pregunta?","Amor","amor","Justicia","Poder","1 Juan 4:8","","Exp",""',
        ],
      });
    });

    try {
      await assert.rejects(
        () => compileQuizBank({ quizDir, outputDir, required: true, silent: true }),
        (err) => {
          assert.ok(err instanceof QuizValidationError);
          assert.match(err.errors.join('\n'), /4 opciones .* deben ser únicas/);
          return true;
        }
      );
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('emite warnings no bloqueantes de balance V/F y ratio V/F vs MC', async () => {
    const { root, quizDir, outputDir } = await createTempQuizWorkspace(async ({ quizDir: qDir }) => {
      await writePack(qDir, 'base', {
        packJson: {
          id: 'base',
          name: 'Base',
          description: 'Desc',
          default: true,
          published: true,
          order: 1,
        },
        tfRows: [
          '"tf0-000001",true,"CHARACTERS","EASY","t1","Afirmación verdadera.",true,"Génesis 1:1","","Exp",""',
        ],
        mcRows: [
          '"mc0-000001",true,"CHARACTERS","EASY","m1","P1?","A","B","C","D","Génesis 1:1","","Exp",""',
          '"mc0-000002",true,"CHARACTERS","EASY","m2","P2?","A","B","C","D","Génesis 1:1","","Exp",""',
          '"mc0-000003",true,"CHARACTERS","EASY","m3","P3?","A","B","C","D","Génesis 1:1","","Exp",""',
          '"mc0-000004",true,"CHARACTERS","EASY","m4","P4?","A","B","C","D","Génesis 1:1","","Exp",""',
          '"mc0-000005",true,"CHARACTERS","EASY","m5","P5?","A","B","C","D","Génesis 1:1","","Exp",""',
        ],
      });
    });

    try {
      const result = await compileQuizBank({ quizDir, outputDir, required: true, silent: true });
      const warningsText = result.warnings.join('\n');
      assert.match(warningsText, /desbalance en Verdadero\/Falso/);
      assert.match(warningsText, /ratio V\/F respecto a Opción Múltiple por debajo de 1:4/);
    } finally {
      await fs.rm(root, { recursive: true, force: true });
    }
  });

  it('omite graciosamente si quizDir no existe y required=false, pero falla si required=true', async () => {
    const missingDir = path.join(os.tmpdir(), 'non-existent-quiz-dir-' + Date.now());
    const res = await compileQuizBank({ quizDir: missingDir, required: false, silent: true });
    assert.equal(res.skipped, true);

    await assert.rejects(
      () => compileQuizBank({ quizDir: missingDir, required: true, silent: true }),
      QuizValidationError
    );
  });
});

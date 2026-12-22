const path = require('node:path');
const { parseArgs } = require('node:util');
const { compileQuizBank } = require('../services/quiz/compiler');

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    strict: true,
    allowPositionals: false,
    options: {
      'include-unpublished': { type: 'boolean', default: false },
      'dry-run': { type: 'boolean', default: false },
      'quiz-dir': { type: 'string' },
      'output-dir': { type: 'string' },
    },
  });

  const options = {
    required: true,
    includeUnpublished: values['include-unpublished'],
    dryRun: values['dry-run'],
  };

  if (values['quiz-dir']) {
    options.quizDir = path.resolve(values['quiz-dir']);
  }
  if (values['output-dir']) {
    options.outputDir = path.resolve(values['output-dir']);
  }

  return options;
}

async function run() {
  try {
    const options = parseCliArgs(process.argv.slice(2));
    await compileQuizBank(options);
  } catch (error) {
    console.error(`❌ ${error.message}`);
    process.exitCode = 1;
  }
}

run();

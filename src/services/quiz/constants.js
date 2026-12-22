const QUIZ_SCHEMA_VERSION = 1;
const QUIZ_API_BASE_PATH = 'api/v1/quiz';
const HASH_LENGTH = 16;

const QUESTION_TYPES = Object.freeze({
  TRUE_FALSE: 'TRUE_FALSE',
  MULTIPLE_CHOICE: 'MULTIPLE_CHOICE',
});

const VALID_DIFFICULTIES = Object.freeze(['EASY', 'MEDIUM', 'HARD']);
const VALID_DIFFICULTY_SET = new Set(VALID_DIFFICULTIES);

const COMMON_REQUIRED_COLUMNS = Object.freeze([
  'id',
  'active',
  'category',
  'difficulty',
  'topic_key',
  'prompt',
  'answer',
  'scripture_ref',
  'pub_ref',
  'explanation',
  'tags',
]);

const SOURCE_SPECS = Object.freeze([
  Object.freeze({
    fileName: 'true_false.csv',
    type: QUESTION_TYPES.TRUE_FALSE,
    maxPromptLength: 65,
    requiredColumns: COMMON_REQUIRED_COLUMNS,
  }),
  Object.freeze({
    fileName: 'multiple_choice.csv',
    type: QUESTION_TYPES.MULTIPLE_CHOICE,
    maxPromptLength: 85,
    requiredColumns: Object.freeze([
      ...COMMON_REQUIRED_COLUMNS,
      'distractor_1',
      'distractor_2',
      'distractor_3',
    ]),
  }),
]);

const QA_THRESHOLDS = Object.freeze({
  TF_BALANCE_MIN: 0.4,
  TF_BALANCE_MAX: 0.6,
  MIN_TF_TO_MC_RATIO: 0.25,
});

const TOPIC_KEY_REGEX = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;

module.exports = {
  QUIZ_SCHEMA_VERSION,
  QUIZ_API_BASE_PATH,
  HASH_LENGTH,
  QUESTION_TYPES,
  VALID_DIFFICULTIES,
  VALID_DIFFICULTY_SET,
  SOURCE_SPECS,
  QA_THRESHOLDS,
  TOPIC_KEY_REGEX,
};

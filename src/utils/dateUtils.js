const SPANISH_MONTHS = Object.freeze({
  enero: 1,
  febrero: 2,
  marzo: 3,
  abril: 4,
  mayo: 5,
  junio: 6,
  julio: 7,
  agosto: 8,
  septiembre: 9,
  setiembre: 9,
  octubre: 10,
  noviembre: 11,
  diciembre: 12,
});

const SPANISH_MONTH_NAMES = Object.freeze([
  '',
  'enero',
  'febrero',
  'marzo',
  'abril',
  'mayo',
  'junio',
  'julio',
  'agosto',
  'septiembre',
  'octubre',
  'noviembre',
  'diciembre',
]);

const SPANISH_WEEKDAY_NAMES = Object.freeze([
  'domingo',
  'lunes',
  'martes',
  'miércoles',
  'jueves',
  'viernes',
  'sábado',
]);

const NORMALIZED_WEEKDAY_MAP = Object.freeze({
  domingo: 'domingo',
  lunes: 'lunes',
  martes: 'martes',
  miercoles: 'miércoles',
  jueves: 'jueves',
  viernes: 'viernes',
  sabado: 'sábado',
});

const MEMORIAL_ALLOWED_MONTHS = new Set([3, 4]); // 14 de nisán siempre cae en marzo o abril

function normalizeWhitespace(text) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\s\u00A0]+/g, ' ').trim();
}

function stripAccents(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFD').replace(/[\u0300-\u036f]/g, '');
}

function normalizeKey(text) {
  return stripAccents(normalizeWhitespace(text)).toLowerCase();
}

function parseSpanishMonth(monthStr) {
  const key = normalizeKey(monthStr);
  return SPANISH_MONTHS[key] || null;
}

function parseSpanishWeekday(weekdayStr) {
  const key = normalizeKey(weekdayStr);
  return NORMALIZED_WEEKDAY_MAP[key] || null;
}

function isValidCalendarDate(year, month, day) {
  if (
    !Number.isInteger(year) ||
    !Number.isInteger(month) ||
    !Number.isInteger(day) ||
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31
  ) {
    return false;
  }

  const utc = new Date(Date.UTC(year, month - 1, day));
  return (
    utc.getUTCFullYear() === year &&
    utc.getUTCMonth() === month - 1 &&
    utc.getUTCDate() === day
  );
}

function formatDateId(year, month, day) {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return parseInt(`${year}${mm}${dd}`, 10);
}

function formatIsoDate(year, month, day) {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${year}-${mm}-${dd}`;
}

function getSpanishWeekday(year, month, day) {
  const utc = new Date(Date.UTC(year, month - 1, day));
  return SPANISH_WEEKDAY_NAMES[utc.getUTCDay()];
}

/**
 * Retorna los componentes de fecha UTC para `referenceDate + dayOffset` días,
 * anclados a medianoche UTC para evitar saltos por zona horaria o DST.
 */
function getUtcDateWithOffset(dayOffset = 0, referenceDate = new Date()) {
  const target = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate() + dayOffset
    )
  );
  const year = target.getUTCFullYear();
  const month = target.getUTCMonth() + 1;
  const day = target.getUTCDate();

  return {
    year,
    month,
    day,
    dateId: formatDateId(year, month, day),
    isoDate: formatIsoDate(year, month, day),
  };
}

/**
 * Calcula los datos de semana ISO-8601 en UTC (lunes a domingo).
 * Separa explícitamente `isoYear` (año ISO para URLs de wol.jw.org) del año calendario
 * del lunes usado en `weekId` (YYYYMMDD), evitando errores en semanas frontera de fin de año.
 */
function getIsoWeekData(weekOffset = 0, referenceDate = new Date()) {
  const baseDayOfWeek = referenceDate.getUTCDay() || 7; // lunes=1 ... domingo=7
  const monday = new Date(
    Date.UTC(
      referenceDate.getUTCFullYear(),
      referenceDate.getUTCMonth(),
      referenceDate.getUTCDate() - (baseDayOfWeek - 1) + weekOffset * 7
    )
  );

  const mondayYear = monday.getUTCFullYear();
  const mondayMonth = monday.getUTCMonth() + 1;
  const mondayDay = monday.getUTCDate();
  const weekId = formatDateId(mondayYear, mondayMonth, mondayDay);

  // El año ISO-8601 de una semana lo determina su jueves (lunes + 3 días)
  const thursday = new Date(
    Date.UTC(mondayYear, mondayMonth - 1, mondayDay + 3)
  );
  const isoYear = thursday.getUTCFullYear();

  // El 4 de enero siempre pertenece a la semana ISO 1 del año `isoYear`
  const jan4 = new Date(Date.UTC(isoYear, 0, 4));
  const jan4DayOfWeek = jan4.getUTCDay() || 7;
  const week1MondayMs = Date.UTC(isoYear, 0, 4 - (jan4DayOfWeek - 1));
  const weekNumber = Math.round((monday.getTime() - week1MondayMs) / (7 * 86400000)) + 1;

  return {
    isoYear,
    weekNumber,
    weekId,
    mondayIsoDate: formatIsoDate(mondayYear, mondayMonth, mondayDay),
  };
}

/**
 * Calcula el dateId (YYYYMMDD) en UTC-12 (último huso horario habitado).
 * Evita que un evento del día expire prematuramente cuando la Action corre a las 03:00 UTC
 * mientras aún transcurre la noche del día anterior en América.
 */
function getUtcMinus12DateId(referenceDate = new Date()) {
  const shifted = new Date(referenceDate.getTime() - 12 * 60 * 60 * 1000);
  return formatDateId(
    shifted.getUTCFullYear(),
    shifted.getUTCMonth() + 1,
    shifted.getUTCDate()
  );
}

/**
 * Construye una entrada normalizada y validada para una fecha de Conmemoración.
 */
function buildMemorialEntry(year, month, day, options = {}) {
  const restrictToMemorialWindow = options.restrictToMemorialWindow !== false;

  if (!isValidCalendarDate(year, month, day)) {
    return null;
  }

  if (restrictToMemorialWindow && !MEMORIAL_ALLOWED_MONTHS.has(month)) {
    return null;
  }

  const weekday = getSpanishWeekday(year, month, day);

  if (options.declaredWeekday) {
    const parsedDeclared = parseSpanishWeekday(options.declaredWeekday);
    if (parsedDeclared && parsedDeclared !== weekday && typeof options.onWarning === 'function') {
      options.onWarning(
        `Día de la semana declarado ("${parsedDeclared}") no coincide con el calendario real ("${weekday}") para ${formatIsoDate(year, month, day)}.`
      );
    }
  }

  return {
    year,
    dateId: formatDateId(year, month, day),
    isoDate: formatIsoDate(year, month, day),
    weekday,
    label: `${weekday} ${day} de ${SPANISH_MONTH_NAMES[month]}`,
  };
}

module.exports = {
  SPANISH_MONTHS,
  SPANISH_MONTH_NAMES,
  SPANISH_WEEKDAY_NAMES,
  MEMORIAL_ALLOWED_MONTHS,
  normalizeWhitespace,
  stripAccents,
  normalizeKey,
  parseSpanishMonth,
  parseSpanishWeekday,
  isValidCalendarDate,
  formatDateId,
  formatIsoDate,
  getSpanishWeekday,
  getUtcDateWithOffset,
  getIsoWeekData,
  getUtcMinus12DateId,
  buildMemorialEntry,
};

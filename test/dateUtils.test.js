const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  getUtcDateWithOffset,
  getIsoWeekData,
} = require('../src/utils/dateUtils');

describe('dateUtils - ISO-8601 y fechas UTC', () => {
  it('calcula correctamente semanas ISO-8601 en años frontera (2025-2030) separando isoYear y weekId', () => {
    // Lunes 29 dic 2025 -> Semana ISO 1 de 2026, pero weekId del lunes es 20251229
    assert.deepEqual(getIsoWeekData(0, new Date('2025-12-29T03:00:00.000Z')), {
      isoYear: 2026,
      weekNumber: 1,
      weekId: 20251229,
      mondayIsoDate: '2025-12-29',
    });

    // Lunes 28 dic 2026 -> Semana ISO 53 de 2026
    assert.deepEqual(getIsoWeekData(0, new Date('2026-12-28T03:00:00.000Z')), {
      isoYear: 2026,
      weekNumber: 53,
      weekId: 20261228,
      mondayIsoDate: '2026-12-28',
    });

    // Lunes 4 ene 2027 -> Semana ISO 1 de 2027 (antes devolvía erróneamente semana 2)
    assert.deepEqual(getIsoWeekData(0, new Date('2027-01-04T03:00:00.000Z')), {
      isoYear: 2027,
      weekNumber: 1,
      weekId: 20270104,
      mondayIsoDate: '2027-01-04',
    });

    // Domingo 10 ene 2027 pertenece a la misma Semana ISO 1 (lunes 4 ene 2027)
    assert.deepEqual(getIsoWeekData(0, new Date('2027-01-10T23:59:59.000Z')), {
      isoYear: 2027,
      weekNumber: 1,
      weekId: 20270104,
      mondayIsoDate: '2027-01-04',
    });

    // Lunes 11 ene 2027 -> Semana ISO 2 de 2027
    assert.deepEqual(getIsoWeekData(0, new Date('2027-01-11T12:00:00.000Z')), {
      isoYear: 2027,
      weekNumber: 2,
      weekId: 20270111,
      mondayIsoDate: '2027-01-11',
    });

    // Lunes 3 ene 2028 -> Semana ISO 1 de 2028
    assert.deepEqual(getIsoWeekData(0, new Date('2028-01-03T03:00:00.000Z')), {
      isoYear: 2028,
      weekNumber: 1,
      weekId: 20280103,
      mondayIsoDate: '2028-01-03',
    });

    // Lunes 31 dic 2029 -> Semana ISO 1 de 2030, weekId 20291231
    assert.deepEqual(getIsoWeekData(0, new Date('2029-12-31T03:00:00.000Z')), {
      isoYear: 2030,
      weekNumber: 1,
      weekId: 20291231,
      mondayIsoDate: '2029-12-31',
    });
  });

  it('calcula correctamente offsets de semanas cruzando el cambio de año 2026 -> 2027', () => {
    const base = new Date('2026-12-21T03:00:00.000Z'); // Lunes 21 dic 2026 = semana 52
    assert.equal(getIsoWeekData(0, base).weekNumber, 52);
    assert.deepEqual(getIsoWeekData(1, base), {
      isoYear: 2026,
      weekNumber: 53,
      weekId: 20261228,
      mondayIsoDate: '2026-12-28',
    });
    assert.deepEqual(getIsoWeekData(2, base), {
      isoYear: 2027,
      weekNumber: 1,
      weekId: 20270104,
      mondayIsoDate: '2027-01-04',
    });
  });

  it('calcula offsets de días UTC sin desfase en bisiestos y fin de año', () => {
    assert.equal(getUtcDateWithOffset(1, new Date('2026-12-31T23:55:00.000Z')).dateId, 20270101);
    assert.equal(getUtcDateWithOffset(1, new Date('2028-02-28T03:00:00.000Z')).dateId, 20280229);
    assert.equal(getUtcDateWithOffset(-2, new Date('2027-01-01T03:00:00.000Z')).dateId, 20261230);
  });
});

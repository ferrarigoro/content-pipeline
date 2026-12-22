const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  resolveImageUrl,
  runWithConcurrency,
} = require('../src/utils/mediaProcessor');

describe('mediaProcessor - utilidades puras', () => {
  it('normaliza URLs absolutas y relativas de wol.jw.org', () => {
    assert.equal(resolveImageUrl('/assets/img.jpg: '), 'https://wol.jw.org/assets/img.jpg');
    assert.equal(resolveImageUrl('https://cms-imgp.jw-cdn.org/a.jpg'), 'https://cms-imgp.jw-cdn.org/a.jpg');
    assert.equal(resolveImageUrl('   '), null);
    assert.equal(resolveImageUrl(null), null);
  });

  it('respeta la concurrencia máxima acotada y procesa todos los elementos', async () => {
    const items = [1, 2, 3, 4, 5, 6, 7];
    let active = 0;
    let maxActive = 0;
    const processed = [];

    await runWithConcurrency(items, 3, async (item) => {
      active++;
      maxActive = Math.max(maxActive, active);
      await new Promise((r) => setTimeout(r, 5));
      processed.push(item);
      active--;
    });

    assert.equal(maxActive <= 3, true);
    assert.equal(maxActive >= 2, true);
    assert.deepEqual(processed.sort((a, b) => a - b), items);
  });
});

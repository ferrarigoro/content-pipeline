const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  HttpStatusError,
  isAcceptedHttpResponse,
  gotoWithRetry,
} = require('../src/utils/browserHelper');

describe('browserHelper', () => {
  it('acepta respuestas 2xx y 304 Not Modified, y rechaza 404/503', () => {
    assert.equal(isAcceptedHttpResponse({ ok: () => true, status: () => 200 }), true);
    assert.equal(isAcceptedHttpResponse({ ok: () => false, status: () => 304 }), true);
    assert.equal(isAcceptedHttpResponse({ ok: () => false, status: () => 404 }), false);
    assert.equal(isAcceptedHttpResponse({ ok: () => false, status: () => 503 }), false);
    assert.equal(isAcceptedHttpResponse(null), false);
  });

  it('reintenta ante 503 y tiene éxito en el segundo intento', async () => {
    let attempts = 0;
    const mockPage = {
      async goto(url) {
        attempts++;
        if (attempts === 1) {
          return { ok: () => false, status: () => 503, statusText: () => 'Unavailable', url: () => url };
        }
        return { ok: () => true, status: () => 200, statusText: () => 'OK', url: () => url };
      },
    };

    const res = await gotoWithRetry(mockPage, 'https://wol.jw.org/test', {
      retryDelaysMs: [1, 1],
      label: 'test-503',
    });

    assert.equal(attempts, 2);
    assert.equal(res.status(), 200);
  });

  it('no reintenta ante HTTP 404 (fallo no transitorio)', async () => {
    let attempts = 0;
    const mockPage = {
      async goto(url) {
        attempts++;
        return { ok: () => false, status: () => 404, statusText: () => 'Not Found', url: () => url };
      },
    };

    await assert.rejects(
      () =>
        gotoWithRetry(mockPage, 'https://wol.jw.org/missing', {
          retryDelaysMs: [1, 1],
          label: 'test-404',
        }),
      (err) => {
        assert.ok(err instanceof HttpStatusError);
        assert.equal(err.status, 404);
        assert.equal(err.retryable, false);
        return true;
      }
    );

    assert.equal(attempts, 1);
  });
});

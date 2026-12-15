import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createRecommendationsServer } from './server.js';

async function startServer(t, fetchImpl) {
  const server = createRecommendationsServer({
    productToken: 'test-token',
    fetchImpl,
    logger: { error() {} },
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve());
    server.closeAllConnections();
  }));
  return `http://127.0.0.1:${server.address().port}`;
}

test('GET posts the configured profile and returns only flat non-fallback identifiers', async (t) => {
  const payload = {
    content: [
      { contentType: 'FALLBACK_PRODUCTS', productId: 'excluded-before' },
      {
        contentType: 'PERSONALIZED_PRODUCTS',
        productId: '5037719',
        attributes: {
          id: '5037719', itemId: '5037719', Adobe_Id: '342351', Master_Id: '131698',
          title: 'Not returned',
        },
      },
      { contentType: 'FALLBACK_PRODUCTS', productId: 'excluded-between' },
      {
        contentType: 'PERSONALIZED_PRODUCTS',
        productId: '1433580010',
        attributes: {
          id: '1433580010', itemId: '1433580010',
          adobe_id: '358767', master_id: '143358',
        },
      },
    ],
    totalElements: 4,
  };
  const baseUrl = await startServer(t, async (url, options) => {
    assert.equal(url,
      'https://api.cm.com/inspire/bb-recommendations/v1/accounts/f2d0f24c-6716-415a-854b-50ed55c07651/bace-module-instances/3447?size=8');
    assert.equal(options.method, 'POST');
    assert.equal(options.headers['X-CM-PRODUCTTOKEN'], 'test-token');
    assert.equal(options.headers['Content-Type'], 'application/json');
    assert.deepEqual(JSON.parse(options.body), {
      profileKeyPropertyId: 'c065c176-96f5-49de-b279-d7b3875213e5',
      profileKeyPropertyValue: 'td-mtbysels-9d1yca748-mnslyvdbha',
    });
    assert.ok(options.signal instanceof AbortSignal);
    return Response.json(payload);
  });
  const response = await fetch(`${baseUrl}/user/recommendations`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(await response.json(), [
    { productId: '5037719', id: '5037719', itemId: '5037719', adobe_id: '342351', master_id: '131698' },
    { productId: '1433580010', id: '1433580010', itemId: '1433580010', adobe_id: '358767', master_id: '143358' },
  ]);
});

test('empty content and fallback-only content return empty lists', async (t) => {
  for (const content of [
    [],
    [{ contentType: 'FALLBACK_PRODUCTS', productId: 'fallback' }],
  ]) {
    const baseUrl = await startServer(t, async () => Response.json({ content }));
    const response = await fetch(`${baseUrl}/user/recommendations`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), []);
  }
});

test('missing attribute identifiers are represented as null', async (t) => {
  const baseUrl = await startServer(t, async () => Response.json({
    content: [{ contentType: 'PERSONALIZED_PRODUCTS', productId: 'product', attributes: {} }],
  }));
  const response = await fetch(`${baseUrl}/user/recommendations`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [
    { productId: 'product', id: null, itemId: null, adobe_id: null, master_id: null },
  ]);
});

test('query parameter overrides only the profile value and is URL-decoded', async (t) => {
  const profileValue = 'another+profile/user?key=value&more';
  const baseUrl = await startServer(t, async (url, options) => {
    assert.deepEqual(JSON.parse(options.body), {
      profileKeyPropertyId: 'c065c176-96f5-49de-b279-d7b3875213e5',
      profileKeyPropertyValue: profileValue,
    });
    return Response.json({ content: [] });
  });
  const query = new URLSearchParams({
    profileKeyPropertyValue: profileValue,
    profileKeyPropertyId: 'must-not-override',
  });
  const response = await fetch(`${baseUrl}/user/recommendations?${query}`);
  assert.equal(response.status, 200);
});

test('empty, whitespace-only and repeated profile values do not call CM', async (t) => {
  const baseUrl = await startServer(t, () => {
    assert.fail('CM must not be called');
  });
  for (const query of [
    'profileKeyPropertyValue=',
    'profileKeyPropertyValue=%20%20',
    'profileKeyPropertyValue=first&profileKeyPropertyValue=second',
  ]) {
    const response = await fetch(`${baseUrl}/user/recommendations?${query}`);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, 'INVALID_PROFILE_KEY_PROPERTY_VALUE');
  }
});

test('unknown routes and unsupported methods do not call CM', async (t) => {
  const baseUrl = await startServer(t, () => {
    assert.fail('CM must not be called');
  });
  assert.equal((await fetch(`${baseUrl}/missing`)).status, 404);
  const response = await fetch(`${baseUrl}/user/recommendations`, { method: 'POST' });
  assert.equal(response.status, 405);
  assert.equal(response.headers.get('allow'), 'GET');
});

test('upstream failures return explicit errors without upstream details', async (t) => {
  for (const [upstreamStatus, status, code] of [
    [401, 502, 'UPSTREAM_AUTHENTICATION_FAILED'],
    [403, 502, 'UPSTREAM_AUTHENTICATION_FAILED'],
    [429, 503, 'UPSTREAM_RATE_LIMITED'],
    [500, 502, 'UPSTREAM_ERROR'],
  ]) {
    await t.test(`HTTP ${upstreamStatus}`, async (t) => {
      const baseUrl = await startServer(t, async () =>
        Response.json({ secret: 'private upstream detail' }, { status: upstreamStatus }));
      const response = await fetch(`${baseUrl}/user/recommendations`);
      assert.equal(response.status, status);
      const body = await response.json();
      assert.equal(body.error.code, code);
      assert.ok(!JSON.stringify(body).includes('private upstream detail'));
    });
  }
});

test('invalid JSON, unexpected payloads, network errors and timeouts are surfaced', async (t) => {
  for (const [name, fetchImpl, status, code] of [
    ['invalid JSON', async () => new Response('not JSON'), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['null JSON', async () => Response.json(null), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['missing content', async () => Response.json({}), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['non-array content', async () => Response.json({ content: {} }), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['invalid item', async () => Response.json({ content: [null] }), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['missing content type', async () => Response.json({ content: [{}] }), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['missing attributes', async () => Response.json({
      content: [{ contentType: 'PERSONALIZED_PRODUCTS', productId: 'product' }],
    }), 502, 'INVALID_UPSTREAM_RESPONSE'],
    ['network', async () => { throw new TypeError('fetch failed'); }, 502, 'UPSTREAM_UNAVAILABLE'],
    ['timeout', async () => { throw new DOMException('Timed out', 'TimeoutError'); }, 504, 'UPSTREAM_TIMEOUT'],
  ]) {
    await t.test(name, async (t) => {
      const baseUrl = await startServer(t, fetchImpl);
      const response = await fetch(`${baseUrl}/user/recommendations`);
      assert.equal(response.status, status);
      assert.equal((await response.json()).error.code, code);
    });
  }
});

test('missing credentials prevent startup', () => {
  assert.throws(() => createRecommendationsServer({ productToken: '' }),
    /CM_PRODUCT_TOKEN must be configured/);
});

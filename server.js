import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';

const recommendationsUrl =
  'https://api.cm.com/inspire/bb-recommendations/v1/accounts/f2d0f24c-6716-415a-854b-50ed55c07651/bace-module-instances/3447?size=8';

const profile = {
  profileKeyPropertyId: 'c065c176-96f5-49de-b279-d7b3875213e5',
  profileKeyPropertyValue: 'td-mtbysels-9d1yca748-mnslyvdbha',
};

function sendJson(response, status, body, headers = {}) {
  response.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    ...headers,
  });
  response.end(JSON.stringify(body));
}

function sendError(response, status, code, message, headers) {
  sendJson(response, status, { error: { code, message } }, headers);
}

export function createRecommendationsServer({
  productToken,
  fetchImpl = fetch,
  timeoutMs = 15000,
  logger = console,
}) {
  if (typeof productToken !== 'string' || !productToken.trim()) {
    throw new Error('CM_PRODUCT_TOKEN must be configured.');
  }

  return createServer(async (request, response) => {
    const requestUrl = new URL(request.url ?? '/', 'http://localhost');
    if (requestUrl.pathname !== '/user/recommendations') {
      sendError(response, 404, 'NOT_FOUND', 'Route not found.');
      return;
    }
    if (request.method !== 'GET') {
      sendError(response, 405, 'METHOD_NOT_ALLOWED', 'Use GET for this endpoint.', {
        Allow: 'GET',
      });
      return;
    }

    const profileValues = requestUrl.searchParams.getAll('profileKeyPropertyValue');
    if (profileValues.length > 1 || (profileValues.length === 1 && !profileValues[0].trim())) {
      sendError(response, 400, 'INVALID_PROFILE_KEY_PROPERTY_VALUE',
        'Provide a single non-empty profileKeyPropertyValue.');
      return;
    }
    const profileKeyPropertyValue = profileValues[0] ?? profile.profileKeyPropertyValue;

    console.log('get recommendations for profileKeyPropertyValue:', profileKeyPropertyValue);

    try {
      const upstream = await fetchImpl(recommendationsUrl, {
        method: 'POST',
        headers: {
          'X-CM-PRODUCTTOKEN': productToken,
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify({ ...profile, profileKeyPropertyValue }),
        signal: AbortSignal.timeout(timeoutMs),
      });

      if (!upstream.ok) {
        logger.error(`CM recommendations failed with HTTP ${upstream.status}.`);
        await upstream.body?.cancel();
        if (upstream.status === 401 || upstream.status === 403) {
          sendError(response, 502, 'UPSTREAM_AUTHENTICATION_FAILED',
            'The recommendations provider rejected the server credentials.');
        } else if (upstream.status === 429) {
          sendError(response, 503, 'UPSTREAM_RATE_LIMITED',
            'The recommendations provider is temporarily rate limited.');
        } else {
          sendError(response, 502, 'UPSTREAM_ERROR',
            'The recommendations provider could not complete the request.');
        }
        return;
      }

      const data = await upstream.json();
      if (!Array.isArray(data?.content) || data.content.some((item) =>
        item === null || typeof item !== 'object' ||
        typeof item.contentType !== 'string' ||
        (item.contentType !== 'FALLBACK_PRODUCTS' &&
          (typeof item.productId !== 'string' ||
            item.attributes === null || typeof item.attributes !== 'object' ||
            Array.isArray(item.attributes))))) {
        logger.error('CM recommendations returned an unexpected JSON payload.');
        sendError(response, 502, 'INVALID_UPSTREAM_RESPONSE',
          'The recommendations provider returned an unexpected response.');
        return;
      }
      const recommendations = data.content
        .filter((item) => item.contentType !== 'FALLBACK_PRODUCTS')
        .map(({ productId, attributes }) => ({
          productId,
          id: attributes.id ?? null,
          itemId: attributes.itemId ?? null,
          adobe_id: attributes.adobe_id ?? attributes.Adobe_Id ?? null,
          master_id: attributes.master_id ?? attributes.Master_Id ?? null,
        }));
      sendJson(response, 200, recommendations);
    } catch (error) {
      const isTimeout = error?.name === 'TimeoutError';
      const isInvalidJson = error instanceof SyntaxError;
      logger.error(`CM recommendations request failed (${error?.name ?? 'Error'}).`);
      sendError(response, isTimeout ? 504 : 502,
        isTimeout ? 'UPSTREAM_TIMEOUT' :
          isInvalidJson ? 'INVALID_UPSTREAM_RESPONSE' : 'UPSTREAM_UNAVAILABLE',
        isTimeout ? 'The recommendations provider timed out.' :
          isInvalidJson ? 'The recommendations provider returned invalid JSON.' :
            'The recommendations provider is unavailable.');
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.PORT ?? 3000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('PORT must be an integer between 1 and 65535.');
  }
  const server = createRecommendationsServer({
    productToken: process.env.CM_PRODUCT_TOKEN,
  });
  server.on('error', (error) => {
    console.error(`Server failed to listen (${error.code ?? error.name}).`);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Recommendations API listening on http://127.0.0.1:${port}`);
  });
}

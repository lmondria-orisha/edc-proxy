# Recommendations proxy

Dependency-free Node.js API (Node 22.13 or newer).

## Run

Copy `.env.example` to `.env` and set `CM_PRODUCT_TOKEN` to a valid CM product
token. Never commit this file. Run:

```powershell
npm start
```

Request `GET http://127.0.0.1:3000/user/recommendations`.
`PORT` defaults to `3000`. The service binds to localhost only.
Run the tests with `npm test`; tests do not call CM.

The route uses Node's native `fetch` to POST to the supplied CM account and module
instance, with `size=8`, the `X-CM-PRODUCTTOKEN` header and the supplied profile
key. The pasted URL's trailing `%27` was treated as an accidental quote and removed.
Optionally override the profile value with a URL-encoded query parameter:

```text
GET http://127.0.0.1:3000/user/recommendations?profileKeyPropertyValue=another-profile
```

If omitted, the original profile value is used. Empty, whitespace-only or repeated
values return HTTP `400`. `profileKeyPropertyId` remains fixed in `server.js`.
There is no curl usage or third-party dependency.

## Supplied upstream responses

Both supplied responses contain a paginated `content` array of eight products.
Response A contains only `FALLBACK_PRODUCTS`, so the API returns `[]`.
Response B contains eight `PERSONALIZED_PRODUCTS`, so the API returns eight entries
in the original order. Both use `attributes.id`, `attributes.itemId`,
`attributes.Adobe_Id` and `attributes.Master_Id`; identifier values are strings.

## Current API contract

On success, the proxy returns HTTP `200` with a flat JSON array:

```json
[
  {
    "productId": "5037719",
    "id": "5037719",
    "itemId": "5037719",
    "adobe_id": "342351",
    "master_id": "131698"
  }
]
```

Only items from `content` are used. Items whose `contentType` is
`FALLBACK_PRODUCTS` are excluded. Each remaining item contributes `productId`
plus the four selected attribute identifiers, without pagination metadata or
other attributes. Lowercase `adobe_id` and `master_id` are supported, falling back
to the observed `Adobe_Id` and `Master_Id` spellings. Missing attribute identifiers
are returned as `null`; values are otherwise preserved without conversion.
Order and duplicates are preserved. Empty or fallback-only content returns `[]`.

Responses use `Cache-Control: no-store` because they are personalized.
The API does not fabricate recommendations when CM fails.

Errors have this structure:

```json
{
  "error": {
    "code": "UPSTREAM_AUTHENTICATION_FAILED",
    "message": "The recommendations provider rejected the server credentials."
  }
}
```

| Situation | HTTP status | Code |
| --- | --- | --- |
| Empty or repeated profile value | 400 | `INVALID_PROFILE_KEY_PROPERTY_VALUE` |
| CM rejects the server token (401/403) | 502 | `UPSTREAM_AUTHENTICATION_FAILED` |
| CM rate limit (429) | 503 | `UPSTREAM_RATE_LIMITED` |
| Other CM HTTP failure | 502 | `UPSTREAM_ERROR` |
| Invalid JSON, missing/non-array content, or malformed retained products | 502 | `INVALID_UPSTREAM_RESPONSE` |
| Network failure | 502 | `UPSTREAM_UNAVAILABLE` |
| 15-second upstream timeout | 504 | `UPSTREAM_TIMEOUT` |
| Unknown route | 404 | `NOT_FOUND` |
| Non-GET request to the route | 405 | `METHOD_NOT_ALLOWED` |

CM error bodies and credentials are not returned to clients or logged.

Before exposing this API beyond localhost, add caller authentication and resolve
the profile from the authenticated user. Do not allow arbitrary client-supplied
profile keys to access other users' personalized recommendations.

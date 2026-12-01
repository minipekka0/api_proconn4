/**
 * One HTTP attempt of a webhook: POST the raw body with a fresh signature.
 * Never throws — the result says what happened.
 */
import { createSignatureHeaders } from './signature.js';

/**
 * @returns {Promise<{ statusCode: number|null, error: string|null, durationMs: number }>}
 *          statusCode null = no answer (refused, DNS, timeout)
 */
export async function sendSignedWebhook({ url, rawBody, secret, timeoutMs, fetchImpl = fetch, now = Date.now }) {
  const startedAt = now();
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'User-Agent': 'connect-four-stats-api/1.0',
        ...createSignatureHeaders(secret, rawBody, now()),
      },
      body: rawBody,
      redirect: 'manual', // a redirect means a wrong URL; following it would turn the POST into a GET
      signal: AbortSignal.timeout(timeoutMs),
    });
    const responseText = await response.text().catch(() => '');
    const isSuccess = response.status >= 200 && response.status < 300;
    return {
      statusCode: response.status,
      error: isSuccess ? null : `HTTP ${response.status} ${responseText.slice(0, 200)}`.trim(),
      durationMs: now() - startedAt,
    };
  } catch (error) {
    const reason = error.name === 'TimeoutError' ? `timeout after ${timeoutMs} ms` : (error.cause?.code ?? error.cause?.message ?? error.message);
    return { statusCode: null, error: reason, durationMs: now() - startedAt };
  }
}

import { Readable } from 'node:stream';
import { createInterface } from 'node:readline';
import { t } from '../i18n/index.js';

export function responseText(response) {
  return (Array.isArray(response?.output) ? response.output : [])
    .flatMap((item) => item?.content ?? [])
    .filter(
      (part) => part?.type === 'output_text' && typeof part.text === 'string',
    )
    .map((part) => part.text)
    .join('');
}

export async function readResponsesStream(body, { full = false } = {}) {
  if (!body) throw Error(t('ai.stream.noBody'));
  const stream = Readable.fromWeb(body);
  const lines = createInterface({ input: stream, crlfDelay: Infinity });
  let data = [];
  let text = '';
  function readEvent() {
    if (!data.length) return;
    let event;
    try {
      event = JSON.parse(data.join('\n'));
    } catch {
      throw Error(t('ai.stream.badEvent'));
    }
    data = [];
    if (
      event.type === 'response.output_text.delta' &&
      typeof event.delta === 'string'
    )
      text += event.delta;
    if (event.type === 'response.completed')
      return {
        text: responseText(event.response) || text,
        response: event.response,
      };
    if (
      ['response.failed', 'response.incomplete', 'error'].includes(event.type)
    ) {
      const code = event.response?.error?.code ?? event.code;
      if (
        typeof code === 'string' &&
        code.startsWith('subscription_sharing_usage')
      )
        throw Error(t('ai.stream.quota'));
      if (code === 'model_not_found')
        throw Object.assign(
          Error(t('ai.stream.modelUnavailable')),
          { code: 'MODEL_UNAVAILABLE' },
        );
      throw Error(t('ai.stream.endedEarly'));
    }
  }
  try {
    for await (const line of lines) {
      if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
      if (!line) {
        const result = readEvent();
        if (result) return full ? result : result.text;
      }
    }
    const result = readEvent();
    if (result) return full ? result : result.text;
    throw Error(t('ai.stream.interrupted'));
  } catch (e) {
    if (e.name === 'AbortError' || e.name === 'TimeoutError')
      throw Object.assign(Error(t('ai.stream.timeout')), {
        code: 'SCAN_TIMEOUT',
      });
    throw e;
  } finally {
    lines.close();
    stream.destroy();
  }
}

import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

// Never let the SDK default either plane to the cloud. Only consume the CLI's local file,
// not inherited project keys or unrelated .env settings (e.g. SL_ENABLED).
export function parseLocal(text: string) {
  const env = parseEnv(text);
  const origin = (value: string | undefined, scheme: 'http' | 'ws') => {
    const invalid = new Error(
      `Expected a bare ${scheme} loopback URL with a port; run copilotkit local connect.`,
    );
    if (!value || !/^(http|ws):\/\/(localhost|127\.0\.0\.1):[1-9]\d{0,4}\/?$/.test(value)) throw invalid;
    const url = URL.parse(value);
    if (!url?.port || url.protocol !== `${scheme}:`) throw invalid;
    return url.origin;
  };
  const apiKey = env.CPK_INTELLIGENCE_API_KEY?.trim();
  if (!apiKey || /\s/.test(apiKey)) throw new Error('Missing or invalid local project credential.');
  const apiUrl = origin(env.INTELLIGENCE_API_URL, 'http');
  const wsUrl = origin(env.INTELLIGENCE_GATEWAY_WS_URL, 'ws');
  return { apiKey, apiUrl, wsUrl };
}
export type LocalConfig = ReturnType<typeof parseLocal>;
export function readLocal(): LocalConfig {
  let text: string;
  try {
    text = readFileSync('.env', 'utf8');
  } catch {
    throw new Error('No local .env. Follow prototype/INTELLIGENCE.md to connect the evaluation stack first.');
  }
  return parseLocal(text);
}

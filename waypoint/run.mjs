// Developer convenience only. Each process gets only its own configuration.
import { randomBytes, generateKeyPairSync } from 'node:crypto';
import { spawn } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
const live = process.argv.includes('--intelligence');
const model = process.argv.includes('--model');
const LOCAL_MODEL = model ? '1' : '0';
const secret = () => randomBytes(32).toString('hex');
const OIDC_KEY = secret(),
  HOST_KEY = secret(),
  AGENT_KEY = secret(),
  BUSINESS_KEY = secret(),
  MODEL_KEY = secret();
const { privateKey: SIGNING_KEY, publicKey: VERIFY_KEY } = generateKeyPairSync('rsa', {
  modulusLength: 2048,
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const children = [];
let closing = false;
function stop(code) {
  if (closing) return;
  closing = true;
  process.exitCode = code;
  for (const child of children) child.kill();
}
for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stop(0));
function start(command, args, env, cwd = import.meta.dirname) {
  const child = spawn(command, args, {
    cwd,
    stdio: ['ignore', 'inherit', 'inherit'],
    env: { PATH: process.env.PATH, HOME: homedir(), ...env },
  });
  children.push(child);
  child.on('error', (e) => {
    console.error(e.message);
    stop(1);
  });
  child.on('exit', () => {
    if (!closing) {
      console.error(command, 'stopped');
      stop(1);
    }
  });
}
if (model) {
  const base = join(homedir(), '.ollama/models');
  const manifest = JSON.parse(
    readFileSync(join(base, 'manifests/registry.ollama.ai/library/qwen2.5/3b'), 'utf8'),
  );
  const layer = manifest.layers.find((l) => l.mediaType.endsWith('.model'));
  if (!/^sha256:[a-f0-9]{64}$/.test(layer.digest)) throw Error('Expected a local Qwen GGUF');
  start(
    'llama-server',
    [
      '--model',
      join(base, 'blobs', layer.digest.replace(':', '-')),
      '--alias',
      'waypoint',
      '--host',
      '127.0.0.1',
      '--port',
      '4186',
      '--ctx-size',
      '2048',
      '--parallel',
      '1',
      '--no-webui',
      '--no-slots',
      '--log-disable',
    ],
    { LLAMA_API_KEY: MODEL_KEY },
  );
}
function python(name, port, env) {
  start(
    '.venv/bin/python',
    ['-m', 'uvicorn', name + ':app', '--host', '127.0.0.1', '--port', String(port), '--no-access-log'],
    env,
  );
}
start(process.execPath, ['issuer.mjs'], { OIDC_KEY });
python('business', 4183, { BUSINESS_KEY, VERIFY_KEY });
python('agent', 4182, { AGENT_KEY, BUSINESS_KEY, LOCAL_MODEL, MODEL_KEY });
start(
  process.execPath,
  ['--import', 'tsx', 'server/waypoint.ts', ...(live ? ['--intelligence'] : [])],
  { HOST_KEY, AGENT_KEY, SIGNING_KEY, LOCAL_MODEL },
  join(import.meta.dirname, '../prototype'),
);
python('portal', 4180, { HOST_KEY, OIDC_KEY });
console.log(
  'Waypoint http://waypoint.localhost:4180',
  live ? 'local Intelligence' : 'memory',
  model ? 'local Qwen' : 'fixture',
);

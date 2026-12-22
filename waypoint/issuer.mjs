// Real OIDC protocol, synthetic authentication. No passwords or real accounts.
import { Provider } from 'oidc-provider';
import { createServer } from 'node:http';
import { randomBytes, generateKeyPairSync } from 'node:crypto';
const issuer = 'http://127.0.0.1:4185';
const oidc = new Provider(issuer, {
  jwks: {
    keys: [
      {
        ...generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ format: 'jwk' }),
        use: 'sig',
        alg: 'RS256',
        kid: 'sandbox',
      },
    ],
  },
  clients: [
    {
      client_id: 'waypoint',
      client_secret: process.env.OIDC_KEY,
      redirect_uris: ['http://waypoint.localhost:4180/callback'],
      response_types: ['code'],
      grant_types: ['authorization_code'],
      token_endpoint_auth_method: 'client_secret_basic',
    },
  ],
  cookies: { keys: [randomBytes(32).toString('hex')] },
  features: { devInteractions: { enabled: false } },
  interactions: { url: (_ctx, interaction) => `/choose/${interaction.uid}` },
  pkce: { required: () => true },
  async findAccount(_ctx, sub) {
    return {
      accountId: sub,
      async claims() {
        return { sub };
      },
    };
  },
});
const provider = oidc.callback();
createServer(async (req, res) => {
  if (req.headers.host !== '127.0.0.1:4185') {
    res.writeHead(403).end();
    return;
  }
  if (!req.url.startsWith('/choose/')) return provider(req, res);
  res.setHeader('cache-control', 'no-store');
  res.setHeader(
    'content-security-policy',
    "default-src 'none'; frame-ancestors 'none'; form-action 'self' http://waypoint.localhost:4180",
  );
  try {
    const { uid, prompt, params, session, grantId } = await oidc.interactionDetails(req, res);
    if (req.url !== `/choose/${uid}` || params.client_id !== 'waypoint') throw Error();
    if (prompt.name === 'consent') {
      const grant = grantId
        ? await oidc.Grant.find(grantId)
        : new oidc.Grant({ accountId: session.accountId, clientId: 'waypoint' });
      grant.addOIDCScope('openid');
      return await oidc.interactionFinished(
        req,
        res,
        { consent: { grantId: await grant.save() } },
        { mergeWithLastSubmission: true },
      );
    }
    if (prompt.name !== 'login') throw Error();
    if (req.method === 'GET') {
      res.setHeader('content-type', 'text/html; charset=utf-8');
      return res.end(
        `<!doctype html><title>Waypoint sandbox identity</title><h1>Choose a demo employee</h1><p>Local identity provider · synthetic accounts only. No password required.</p><form method="post"><button name="employee" value="employee-101">Alex Morgan</button> <button name="employee" value="employee-202">Sam Rivera</button></form>`,
      );
    }
    if (req.method !== 'POST' || req.headers.origin !== issuer) throw Error();
    let body = '';
    for await (const chunk of req) {
      body += chunk;
      if (body.length > 100) throw Error();
    }
    const accountId = new URLSearchParams(body).get('employee');
    if (!['employee-101', 'employee-202'].includes(accountId)) throw Error();
    await oidc.interactionFinished(req, res, { login: { accountId } }, { mergeWithLastSubmission: false });
  } catch {
    res.writeHead(400).end('Restart sign in from Waypoint.');
  }
}).listen(4185, '127.0.0.1');

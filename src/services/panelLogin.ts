const key = 'ds_panel_authorization';
const callback = () => `${location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/oauth/callback`;
const base64url = (bytes: Uint8Array) =>
  btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export async function startPanelLogin(clientId: string) {
  const state = `panel.${crypto.randomUUID()}`;
  const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const challenge = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  sessionStorage.setItem(key, JSON.stringify({ state, verifier, at: Date.now() }));
  const query = new URLSearchParams({
    client_id: clientId, redirect_uri: callback(), response_type: 'code', scope: 'openid email profile',
    access_type: 'online', prompt: 'select_account', state,
    code_challenge: base64url(new Uint8Array(challenge)), code_challenge_method: 'S256',
  });
  location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${query}`);
}

export async function finishPanelLogin(query: URLSearchParams): Promise<string> {
  const pending = sessionStorage.getItem(key);
  sessionStorage.removeItem(key);
  const request = pending && JSON.parse(pending);
  if (!request?.verifier || !query.get('code') || request.state !== query.get('state') ||
      !(Date.now() - request.at < 600_000)) throw new Error('Autorização cancelada ou expirada.');
  const response = await fetch(`${import.meta.env.VITE_SUPABASE_URL}/functions/v1/exchange-code`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${import.meta.env.VITE_SUPABASE_ANON_KEY}` },
    body: JSON.stringify({ purpose: 'panel', code: query.get('code'), code_verifier: request.verifier, redirect_uri: callback() }),
    signal: AbortSignal.timeout(25000),
  });
  const data = await response.json();
  if (!response.ok || !data.access_token) throw new Error(response.status === 403 ? 'Conta não autorizada.' : 'Não foi possível confirmar o login.');
  return data.access_token;
}

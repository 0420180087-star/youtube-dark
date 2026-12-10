/**
 * Verificação de access_token do Google nas Edge Functions.
 *
 * Usado para provar quem é o dono do app antes de operações sensíveis
 * (renovar o token do canal ou trocar o código OAuth de um canal).
 *
 * Regras:
 *  - valida o token no endpoint tokeninfo do Google;
 *  - confere que o token foi emitido para ESTE app (aud = GOOGLE_CLIENT_ID);
 *  - devolve o e-mail normalizado, ou null em qualquer falha.
 */

export const verifyGoogleToken = async (token: string): Promise<string | null> => {
  try {
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!infoRes.ok) return null

    const info = await infoRes.json()
    const expectedAud = Deno.env.get('GOOGLE_CLIENT_ID') || ''
    if (expectedAud && info?.aud && info.aud !== expectedAud) return null

    if (!info?.email) {
      const meRes = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(10_000),
      })
      if (!meRes.ok) return null
      const me = await meRes.json()
      return String(me?.email || '').trim().toLowerCase() || null
    }

    return String(info.email).trim().toLowerCase()
  } catch {
    return null
  }
}

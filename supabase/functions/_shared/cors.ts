/**
 * CORS compartilhado das Edge Functions.
 *
 * SECURITY: ALLOWED_ORIGIN é uma LISTA separada por vírgulas. Sem a lista
 * configurada, nenhuma origem de navegador é liberada (falha fechada) — o
 * cabeçalho volta como "null" e o browser bloqueia a leitura da resposta.
 * Nunca aceitamos "*".
 */

const normalizeOrigin = (value: string): string | null => {
  try {
    return new URL(value).origin
  } catch {
    return null
  }
}

export function getAllowedOrigins(): string[] {
  return String(Deno.env.get('ALLOWED_ORIGIN') || '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0 && item !== '*')
}

export function isAllowedOrigin(origin: string): boolean {
  const target = normalizeOrigin(origin)
  if (!target) return false
  return getAllowedOrigins().some((allowed) => normalizeOrigin(allowed) === target)
}

export function getCorsHeaders(req: Request): Record<string, string> {
  const origin = req.headers.get('origin') ?? ''
  return {
    'Access-Control-Allow-Origin': isAllowedOrigin(origin) ? origin : 'null',
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  }
}

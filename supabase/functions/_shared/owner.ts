/**
 * Trava de dono único das Edge Functions.
 *
 * Falha fechada: se OWNER_EMAIL não estiver configurado, ninguém é aceito.
 * O e-mail comparado é SEMPRE o verificado no token do Google — nunca um
 * valor enviado pelo corpo da requisição.
 */

export const normalizeEmail = (value: unknown): string =>
  String(value ?? '').trim().toLowerCase()

export function getOwnerEmail(): string {
  return normalizeEmail(Deno.env.get('OWNER_EMAIL'))
}

export function isOwnerEmail(email: unknown): boolean {
  const owner = getOwnerEmail()
  const candidate = normalizeEmail(email)
  return Boolean(owner) && Boolean(candidate) && candidate === owner
}

export type OwnerGate =
  | { ok: true; owner: string }
  | { ok: false; status: number; error: string }

export function ownerGate(email: unknown): OwnerGate {
  const owner = getOwnerEmail()
  if (!owner) {
    return {
      ok: false,
      status: 503,
      error: 'Servidor sem OWNER_EMAIL configurado. O acesso está bloqueado.',
    }
  }
  if (!isOwnerEmail(email)) {
    return {
      ok: false,
      status: 403,
      error: 'Acesso restrito à conta dona do DarkStream.',
    }
  }
  return { ok: true, owner }
}

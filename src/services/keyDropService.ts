/**
 * keyDropService — envia as chaves Gemini/Pexels para a automação do GitHub
 * SEM depender da função de nuvem `user-data`.
 *
 * Como funciona:
 *  1. A automação (GitHub Actions) gera um par de chaves de criptografia e
 *     publica só a parte pública em `automation_heartbeat`.
 *  2. O navegador cifra { chaves, e-mail, token do login } com essa chave
 *     pública e grava o pacote cifrado em `autopilot_logs` via Edge
 *     Function project-data (autenticada; a tabela não aceita mais anon).
 *  3. Na próxima execução, a automação decifra, confere o e-mail com o Google
 *     e grava as chaves em `user_settings` (só ela tem acesso a essa tabela).
 *
 * Ninguém além da automação consegue ler as chaves: o pacote só abre com a
 * chave privada, que fica numa tabela inacessível ao navegador.
 */
import { getFreshLoginToken } from './userDataService';
import { isProjectDataConfigured, getCloudHeartbeat, insertCloudKeyDrop } from './projectDataService';

export const KEY_DROP_PROJECT_ID = '__keys__';
const PUBLIC_KEY_ROW = 'runner_public_key';

const toB64 = (buf: ArrayBuffer | Uint8Array) => {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let s = '';
  bytes.forEach(b => { s += String.fromCharCode(b); });
  return btoa(s);
};

export interface KeyDropResult {
  ok: boolean;
  message: string;
}

export async function sendKeysToAutomation(
  email: string,
  geminiApiKeys: string[],
  pexelsApiKey: string | null,
): Promise<KeyDropResult> {
  if (!isProjectDataConfigured()) return { ok: false, message: 'Sem conexão com a nuvem.' };
  const appEmail = email.trim().toLowerCase();

  const { data: pk, error: pkErr } = await getCloudHeartbeat(PUBLIC_KEY_ROW);
  if (pkErr) return { ok: false, message: `Não foi possível ler a chave pública da automação: ${pkErr.message}` };
  if (!pk?.detail) {
    return {
      ok: false,
      message: 'A automação do GitHub ainda não rodou com a versão nova. Rode "Auto Post Video" uma vez no GitHub e salve de novo.',
    };
  }

  // Prova de identidade: o token precisa estar VÁLIDO agora. Se saísse vencido
  // (era o que acontecia: o token do login nunca era renovado), a automação
  // recusava o pacote horas depois com "sessão do login expirou".
  const token = await getFreshLoginToken(appEmail);
  if (!token) {
    return {
      ok: false,
      message: 'Sua sessão do Google expirou e não foi possível renovar sozinho. Clique em "Entrar novamente e sincronizar" e salve as chaves de novo.',
    };
  }

  const subtle = crypto.subtle;
  const publicKey = await subtle.importKey('jwk', JSON.parse(pk.detail), { name: 'RSA-OAEP', hash: 'SHA-256' }, false, ['encrypt']);
  const aesKey = await subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const payload = JSON.stringify({
    email: appEmail,
    gemini_api_keys: geminiApiKeys.filter(Boolean),
    pexels_api_key: pexelsApiKey,
    token,
    at: new Date().toISOString(),
  });
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, aesKey, new TextEncoder().encode(payload));
  const wk = await subtle.encrypt({ name: 'RSA-OAEP' }, publicKey, await subtle.exportKey('raw', aesKey));

  const { error } = await insertCloudKeyDrop(
    JSON.stringify({ v: 1, wk: toB64(wk), iv: toB64(iv), ct: toB64(ct) }),
  );
  if (error) return { ok: false, message: `Falha ao enviar as chaves: ${error.message}` };

  return {
    ok: true,
    message: `Chaves enviadas com segurança para a automação (${appEmail}). Ela aplica na próxima execução — até ~15 min.`,
  };
}

/** Último resultado registrado pela automação para este e-mail. */
export async function getKeyDropStatus(email: string): Promise<{ detail: string; at: string } | null> {
  if (!isProjectDataConfigured()) return null;
  const { data } = await getCloudHeartbeat(`keys:${email.trim().toLowerCase()}`);
  return data?.detail ? { detail: data.detail, at: data.last_seen_at } : null;
}

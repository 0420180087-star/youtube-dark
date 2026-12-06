/**
 * user-data — acesso privilegiado (service_role) às tabelas sensíveis
 * `user_settings` e `project_auth`, que deixaram de ser legíveis pelo
 * navegador (anon/authenticated revogados no bootstrap.sql).
 *
 * AUTENTICAÇÃO: o navegador envia o `access_token` do Google (obtido no login
 * via GIS) no cabeçalho Authorization. Ele é validado contra o endpoint
 * `userinfo` do Google e o e-mail usado é SEMPRE o do token — nunca o do corpo
 * da requisição. Assim um usuário não consegue ler dados de outro.
 *
 * Ações:
 *   get_settings          -> { gemini_api_keys, pexels_api_key }
 *   save_settings         -> upsert das chaves do próprio usuário
 *   get_project_auth      -> status de token por projeto (NUNCA os tokens)
 *   delete_project_auth   -> remove a conexão de um projeto
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const getCorsHeaders = (req: Request) => {
  const origin = req.headers.get('origin') ?? ''
  const allowed = Deno.env.get('ALLOWED_ORIGIN') ?? ''
  const allowOrigin = !allowed || allowed === '*' ? '*'
    : origin === allowed ? origin
    : 'null'
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
}

const json = (body: unknown, status: number, CORS: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json' } })

/** Valida o access_token do Google e devolve o e-mail verificado. */
async function verifyGoogleToken(token: string): Promise<string | null> {
  try {
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const info = await res.json()
    const email = String(info?.email || '').trim().toLowerCase()
    return email || null
  } catch {
    return null
  }
}

serve(async (req) => {
  const CORS = getCorsHeaders(req)
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: CORS })

  try {
    const authHeader = req.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!token) return json({ error: 'Authorization ausente' }, 401, CORS)

    const email = await verifyGoogleToken(token)
    if (!email) return json({ error: 'Token do Google inválido ou expirado' }, 401, CORS)

    const { action, project_id, gemini_api_keys, pexels_api_key, expected_email, github_token, github_repo } = await req.json()

    // Trava de segurança: o app informa o e-mail do login. Se o token for de
    // outra conta Google (ex.: a do canal do YouTube), recusa — antes isso
    // gravava as chaves no e-mail errado e a automação via a linha vazia.
    const expected = String(expected_email || '').trim().toLowerCase()
    if (expected && expected !== email) {
      return json({
        error: `Sessão Google de ${email}, mas o login do app é ${expected}. Entre novamente com ${expected}.`,
        token_email: email,
        expected_email: expected,
      }, 403, CORS)
    }

    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2')
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    if (action === 'get_settings') {
      const { data, error } = await admin
        .from('user_settings')
        .select('gemini_api_keys, pexels_api_key, github_token, github_repo, updated_at')
        .eq('user_email', email)
        .maybeSingle()
      if (error) return json({ error: error.message }, 500, CORS)
      const keys = data?.gemini_api_keys ?? []
      const ghToken = String(data?.github_token || '')
      return json({
        email,
        count: keys.length,
        updated_at: data?.updated_at ?? null,
        gemini_api_keys: keys,
        pexels_api_key: data?.pexels_api_key ?? null,
        has_github_token: ghToken.length > 10,
        github_token_masked: ghToken ? `••••${ghToken.slice(-4)}` : null,
        github_repo: data?.github_repo ?? null,
      }, 200, CORS)
    }

    if (action === 'save_settings') {
      if (!Array.isArray(gemini_api_keys)) {
        return json({ error: 'gemini_api_keys deve ser uma lista' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        gemini_api_keys,
        pexels_api_key: pexels_api_key || null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      // Relê para devolver o que realmente ficou gravado (e para QUAL e-mail).
      const { data: saved, error: readErr } = await admin
        .from('user_settings')
        .select('gemini_api_keys, updated_at')
        .eq('user_email', email)
        .maybeSingle()
      if (readErr) return json({ error: readErr.message }, 500, CORS)
      return json({
        ok: true,
        email,
        count: saved?.gemini_api_keys?.length ?? 0,
        updated_at: saved?.updated_at ?? null,
      }, 200, CORS)
    }

    if (action === 'get_project_auth') {
      const { data, error } = await admin
        .from('project_auth')
        .select('project_id, youtube_refresh_token, token_status, token_error, youtube_channel_title')
        .eq('user_email', email)
      if (error) return json({ error: error.message }, 500, CORS)
      // NUNCA devolver tokens — só o suficiente para o painel de saúde.
      const rows = (data ?? []).map((r: any) => ({
        project_id: r.project_id,
        has_refresh_token: !!r.youtube_refresh_token,
        token_status: r.token_status ?? null,
        token_error: r.token_error ?? null,
        youtube_channel_title: r.youtube_channel_title ?? null,
      }))
      return json({ rows }, 200, CORS)
    }

    if (action === 'delete_project_auth') {
      if (!project_id) return json({ error: 'project_id é obrigatório' }, 400, CORS)
      const { error } = await admin
        .from('project_auth')
        .delete()
        .eq('project_id', project_id)
        .eq('user_email', email)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    // ── Vigia automático (pg_cron) ───────────────────────────────────────────
    // O token do GitHub é gravado aqui (service_role) para o pg_cron do
    // Supabase conseguir disparar o workflow. Nunca devolvemos o token inteiro.
    if (action === 'save_github_dispatch') {
      const token = String(github_token || '').trim()
      const repo = String(github_repo || '').trim() || '0420180087-star/youtube-dark'
      if (token.length < 10) return json({ error: 'Token do GitHub vazio ou inválido.' }, 400, CORS)
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        return json({ error: 'Repositório inválido — use o formato dono/repositorio.' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        github_token: token,
        github_repo: repo,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true, repo, has_token: true }, 200, CORS)
    }

    if (action === 'clear_github_dispatch') {
      const { error } = await admin
        .from('user_settings')
        .update({ github_token: null, github_repo: null })
        .eq('user_email', email)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    // Dispara o workflow agora, sem esperar o cron. Usado pelo botão
    // "Disparar execução agora" do painel.
    if (action === 'dispatch_now') {
      const { data, error } = await admin
        .from('user_settings')
        .select('github_token, github_repo')
        .eq('user_email', email)
        .maybeSingle()
      if (error) return json({ error: error.message }, 500, CORS)

      const token = String(data?.github_token || '').trim()
      if (token.length < 10) {
        return json({ ok: false, status: 0, message: 'Nenhum token do GitHub salvo. Cole o token em "Vigia automático" e salve primeiro.' }, 200, CORS)
      }
      const repo = String(data?.github_repo || '').trim() || '0420180087-star/youtube-dark'
      if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repo)) {
        return json({ ok: false, status: 0, message: 'Repositório inválido — use dono/repositorio.' }, 200, CORS)
      }

      const res = await fetch(
        `https://api.github.com/repos/${repo}/actions/workflows/auto-post.yml/dispatches`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            Accept: 'application/vnd.github+json',
            'Content-Type': 'application/json',
            'User-Agent': 'darkstream-panel',
          },
          body: JSON.stringify({ ref: 'main' }),
          signal: AbortSignal.timeout(15_000),
        },
      )
      if (res.status === 204) {
        return json({ ok: true, status: 204, message: `Execução solicitada para ${repo}.` }, 200, CORS)
      }
      const detail = await res.json().catch(() => ({}))
      return json({
        ok: false,
        status: res.status,
        message: detail?.message || `GitHub respondeu HTTP ${res.status}`,
      }, 200, CORS)
    }

    return json({ error: `Ação desconhecida: ${action}` }, 400, CORS)
  } catch (e) {
    return json({ error: (e as Error).message }, 500, CORS)
  }
})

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
 *   whoami                -> { email, is_owner } (a própria sessão)
 *   get_settings          -> { gemini_api_keys, pexels_api_key }
 *   save_settings         -> upsert das chaves do próprio usuário
 *   get_project_auth      -> status de token por projeto (NUNCA os tokens)
 *   delete_project_auth   -> remove a conexão de um projeto
 *   save_hermes_key / clear_hermes_key       -> chave do API server do Hermes
 *   save_opencode_key / clear_opencode_key   -> chave do OpenCode CLI
 *   save_agent_priority                      -> ordem de fallback dos agentes
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { getCorsHeaders } from '../_shared/cors.ts'
import { ownerGate } from '../_shared/owner.ts'

const json = (body: unknown, status: number, CORS: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/** Valida o access_token do Google e devolve o e-mail verificado. */
async function verifyGoogleToken(token: string): Promise<string | null> {
  try {
    // SECURITY (revisão 2026-12-08): conferir a audiência do token. O
    // userinfo aceita QUALQUER token Google com escopo de perfil — inclusive
    // um emitido para outro app. O tokeninfo devolve o `aud` (client_id
    // para o qual o token foi emitido); ele tem que ser o deste app.
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!infoRes.ok) return null
    const info = await infoRes.json()
    const expectedAud = Deno.env.get('GOOGLE_CLIENT_ID') || ''
    if (expectedAud && info?.aud && info.aud !== expectedAud) return null
    if (info?.email) return String(info.email).trim().toLowerCase()
    const res = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!res.ok) return null
    const me = await res.json()
    const email = String(me?.email || '').trim().toLowerCase()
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

    const { action, project_id, gemini_api_keys, pexels_api_key, expected_email, github_token, github_repo, hermes_api_url, hermes_api_key, opencode_api_key, agent_priority, hermes_model } = await req.json()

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

    // whoami responde só sobre a própria sessão (e-mail que o token já
    // carrega) e é o que o frontend usa para decidir se mostra o app.
    if (action === 'whoami') {
      const gate = ownerGate(email)
      return json({ email, is_owner: gate.ok }, 200, CORS)
    }

    // Falha fechada: TODA ação de dados é exclusiva da conta dona.
    const gate = ownerGate(email)
    if (!gate.ok) {
      return json({ error: gate.error }, gate.status, CORS)
    }

    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2')
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    if (action === 'get_settings') {
      // select('*') de proposito: colunas novas (hermes_model, catalogo) nao
      // podem quebrar o painel se o ALTER ainda nao rodou no projeto.
      const { data, error } = await admin
        .from('user_settings')
        .select('*')
        .eq('user_email', email)
        .maybeSingle()
      if (error) return json({ error: error.message }, 500, CORS)
      const keys = data?.gemini_api_keys ?? []
      const ghToken = String(data?.github_token || '')
      const hermesKey = String(data?.hermes_api_key || '')
      const opencodeKey = String(data?.opencode_api_key || '')
      return json({
        email,
        count: keys.length,
        updated_at: data?.updated_at ?? null,
        gemini_api_keys: keys,
        pexels_api_key: data?.pexels_api_key ?? null,
        has_github_token: ghToken.length > 10,
        github_token_masked: ghToken ? `••••${ghToken.slice(-4)}` : null,
        github_repo: data?.github_repo ?? null,
        has_hermes_key: hermesKey.length > 10,
        hermes_key_masked: hermesKey ? `••••${hermesKey.slice(-4)}` : null,
        hermes_api_url: data?.hermes_api_url ?? null,
        has_opencode_key: opencodeKey.length > 10,
        opencode_key_masked: opencodeKey ? `••••${opencodeKey.slice(-4)}` : null,
        agent_priority: Array.isArray(data?.agent_priority) && data.agent_priority.length
          ? data.agent_priority
          : ['opencode', 'hermes'],
        hermes_model: data?.hermes_model ?? null,
        hermes_models_updated_at: data?.hermes_model_catalog?.updated_at ?? null,
      }, 200, CORS)
    }

    if (action === 'save_settings') {
      if (!Array.isArray(gemini_api_keys)) {
        return json({ error: 'gemini_api_keys deve ser uma lista' }, 400, CORS)
      }
      // Validação mínima: chaves Gemini têm formato conhecido e há um teto
      // de quantidade/tamanho — evita gravar lixo (ou payloads enormes) no
      // banco a partir de uma chamada autenticada.
      if (gemini_api_keys.length > 20) {
        return json({ error: 'Máximo de 20 chaves Gemini.' }, 400, CORS)
      }
      const cleanKeys = gemini_api_keys.map((k: unknown) => String(k || '').trim()).filter(Boolean)
      if (cleanKeys.some((k: string) => k.length < 20 || k.length > 200)) {
        return json({ error: 'Chave Gemini com tamanho inválido.' }, 400, CORS)
      }
      if (pexels_api_key && String(pexels_api_key).length > 200) {
        return json({ error: 'Chave Pexels com tamanho inválido.' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        gemini_api_keys: cleanKeys,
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

    // ── Hermes (API local) ───────────────────────────────────────────────────
    // A chave do API server do Hermes fica em user_settings (service_role) e
    // nunca volta inteira para o navegador.
    if (action === 'save_hermes_key') {
      const url = String(hermes_api_url || '').trim().replace(/\/+$/, '')
      const key = String(hermes_api_key || '').trim()
      if (!/^https?:\/\/[^\s]+$/i.test(url) || url.length > 300) {
        return json({ error: 'URL do Hermes inválida — use http://host:porta.' }, 400, CORS)
      }
      if (key.length < 10 || key.length > 500) {
        return json({ error: 'Chave do Hermes vazia ou inválida.' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        hermes_api_url: url,
        hermes_api_key: key,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true, url, has_key: true, masked: `••••${key.slice(-4)}` }, 200, CORS)
    }

    if (action === 'clear_hermes_key') {
      const { error } = await admin
        .from('user_settings')
        .update({ hermes_api_url: null, hermes_api_key: null })
        .eq('user_email', email)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    // ── OpenCode (CLI local) ─────────────────────────────────────────────────
    if (action === 'save_opencode_key') {
      const key = String(opencode_api_key || '').trim()
      if (key.length < 10 || key.length > 500) {
        return json({ error: 'Chave do OpenCode vazia ou inválida.' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        opencode_api_key: key,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true, has_key: true, masked: `••••${key.slice(-4)}` }, 200, CORS)
    }

    if (action === 'clear_opencode_key') {
      const { error } = await admin
        .from('user_settings')
        .update({ opencode_api_key: null })
        .eq('user_email', email)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    // Ordem de uso dos agentes locais: o primeiro que existir na maquina
    // atende o job; se falhar, o worker cai para o proximo da lista.
    if (action === 'save_agent_priority') {
      const raw = Array.isArray(agent_priority) ? agent_priority : []
      const clean = raw.map((k: unknown) => String(k || '').trim()).filter((k: string) => k === 'opencode' || k === 'hermes')
      const unique = clean.filter((k: string, i: number) => clean.indexOf(k) === i)
      if (!unique.length) {
        return json({ error: 'Escolha pelo menos um agente (opencode ou hermes).' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        agent_priority: unique,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true, agent_priority: unique }, 200, CORS)
    }

    // ── Modelos do Hermes ────────────────────────────────────────────────────
    // A lista vem do worker (o Hermes roda no PC dele: o Supabase não alcança
    // http://100.x:8642). Aqui só devolvemos o que ele publicou.
    if (action === 'hermes_models') {
      const { data, error } = await admin
        .from('user_settings')
        .select('*')
        .eq('user_email', email)
        .maybeSingle()
      if (error) return json({ error: error.message }, 500, CORS)
      const catalog = data?.hermes_model_catalog || {}
      return json({
        sources: Array.isArray(catalog.sources) ? catalog.sources : [],
        updated_at: catalog.updated_at ?? null,
        default_model: data?.hermes_model ?? null,
      }, 200, CORS)
    }

    if (action === 'save_hermes_model') {
      const value = hermes_model == null ? '' : String(hermes_model).trim()
      if (value && !/^[A-Za-z0-9_.:@/#+~-]{1,140}\|[A-Za-z0-9_.:@/#+~-]{1,160}$/.test(value)) {
        return json({ error: 'Modelo inválido — use o formato provedor|modelo.' }, 400, CORS)
      }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        hermes_model: value || null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true, hermes_model: value || null }, 200, CORS)
    }

    if (action === 'save_hermes_skill') {
      const value = hermes_skill == null ? '' : String(hermes_skill).trim()
      if (value && !/^[A-Za-z0-9_.:@/#+~-]{1,120}$/.test(value)) {
        return json({ error: 'Skill inválida — use apenas letras, números, hífen, ponto ou underscore.' }, 400, CORS)
      }
      const { data: existing } = await admin
        .from('user_settings')
        .select('hermes_model_catalog')
        .eq('user_email', email)
        .maybeSingle()
      const catalog = (existing?.hermes_model_catalog && typeof existing.hermes_model_catalog === 'object')
        ? existing.hermes_model_catalog
        : {}
      const nextCatalog = { ...catalog, default_skill: value || null }
      const { error } = await admin.from('user_settings').upsert({
        user_email: email,
        hermes_model_catalog: nextCatalog,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'user_email' })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true, hermes_skill: value || null }, 200, CORS)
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

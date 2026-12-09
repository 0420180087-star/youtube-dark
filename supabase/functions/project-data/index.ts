/**
 * project-data — acesso privilegiado (service_role) a `projects`,
 * `user_profiles` e `autopilot_logs` (e às leituras de heartbeat/cota que o
 * painel usa), que deixaram de ser acessíveis pelo navegador com a chave
 * anon (migration 008: sem policy permissiva + REVOKE para anon/authenticated).
 *
 * AUTENTICAÇÃO: igual à user-data. O navegador envia o access_token do
 * Google do LOGIN do app; ele é validado via tokeninfo (audiência =
 * GOOGLE_CLIENT_ID quando configurado) + userinfo, e o e-mail usado é
 * SEMPRE o do token — nunca um e-mail vindo do corpo sem conferência.
 * Toda operação filtra por user_email = e-mail verificado; projeto de outro
 * dono é tratado como inexistente/403, nunca lido ou alterado.
 *
 * Ações:
 *   health               -> existência das tabelas/função de lock (sem lock real)
 *   list_projects        -> linhas completas dos projetos do dono
 *   list_project_metas   -> id + updated_at dos projetos do dono
 *   get_project_meta     -> id + updated_at de um projeto do dono
 *   get_project          -> linha completa de um projeto do dono
 *   get_projects_by_ids  -> linhas completas (só ids do dono)
 *   upsert_project       -> grava projeto do dono (não limpa o lock)
 *   delete_project       -> apaga projeto do dono + logs dele
 *   acquire_lock         -> lock distribuído (só projeto do dono)
 *   release_lock         -> libera lock (só projeto do dono)
 *   upsert_profile       -> perfil do próprio usuário (e-mail do token)
 *   list_autopilot_logs  -> logs dos projetos do dono (nunca __keys__)
 *   automation_status    -> últimos logs + lock + resumo do último vídeo
 *   insert_key_drop      -> pacote cifrado de chaves em autopilot_logs
 *   get_heartbeat        -> heartbeat permitido (github-actions, chave
 *                           pública do runner, status de chaves do dono)
 *   list_quota_events    -> eventos de cota do dono (últimas 24h por padrão)
 *   insert_quota_event   -> registra evento de cota do dono
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const MAX_BODY_BYTES = 12 * 1024 * 1024
// Teto generoso para projects.data: o frontend já remove blobs pesados
// (áudio/imagens viram marcadores) antes de gravar; projetos reais com
// muitos vídeos/roteiros ficam bem abaixo disto. Acima do teto, recusamos
// com 413 em vez de gravar um payload abusivo.
const MAX_PROJECT_DATA_BYTES = 10 * 1024 * 1024
const MAX_IDS = 200
const MAX_LOG_LIMIT = 100

const ACTIONS = new Set([
  'health', 'list_projects', 'list_project_metas', 'get_project_meta',
  'get_project', 'get_projects_by_ids', 'upsert_project', 'delete_project',
  'acquire_lock', 'release_lock', 'upsert_profile', 'list_autopilot_logs',
  'automation_status', 'insert_key_drop', 'get_heartbeat',
  'list_quota_events', 'insert_quota_event',
])

const getCorsHeaders = (req: Request) => {
  const origin = req.headers.get('origin') ?? ''
  const allowed = Deno.env.get('ALLOWED_ORIGIN') ?? ''
  // SECURITY: sem ALLOWED_ORIGIN configurado, NÃO liberar '*'.
  const allowOrigin = !allowed ? 'null'
    : allowed === '*' ? 'null'
    : origin === allowed ? origin
    : 'null'
  return {
    'Access-Control-Allow-Origin': allowOrigin,
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  }
}

const json = (body: unknown, status: number, CORS: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

/** Valida o access_token do Google e devolve o e-mail verificado. */
async function verifyGoogleToken(token: string): Promise<string | null> {
  try {
    const infoRes = await fetch('https://www.googleapis.com/oauth2/v3/tokeninfo', {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(10_000),
    })
    if (!infoRes.ok) return null
    const info = await infoRes.json()
    const expectedAud = Deno.env.get('GOOGLE_CLIENT_ID') || ''
    // Com GOOGLE_CLIENT_ID configurado, a audiência TEM que conferir —
    // token sem aud ou de outro app não serve (mais estrito que user-data,
    // onde aud ausente ainda passa; aqui o deploy sempre define o secret).
    if (expectedAud && info?.aud !== expectedAud) return null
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

const cleanId = (value: unknown): string | null => {
  const id = String(value ?? '').trim()
  if (!id || id.length > 200 || id === '__keys__' || id === '__health_probe__') return null
  return id
}

const cleanIds = (value: unknown): string[] | null => {
  if (!Array.isArray(value) || value.length > MAX_IDS) return null
  const ids: string[] = []
  for (const item of value) {
    const id = cleanId(item)
    if (!id) return null
    if (!ids.includes(id)) ids.push(id)
  }
  return ids
}

const clampLimit = (value: unknown, fallback: number): number => {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(MAX_LOG_LIMIT, Math.max(1, Math.floor(n)))
}

serve(async (req) => {
  const CORS = getCorsHeaders(req)
  if (req.method === 'OPTIONS') return new Response('ok', { status: 200, headers: CORS })
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405, CORS)

  try {
    const declaredLength = Number(req.headers.get('content-length') || 0)
    if (declaredLength > MAX_BODY_BYTES) return json({ error: 'Payload grande demais' }, 413, CORS)

    const authHeader = req.headers.get('authorization') || ''
    const token = authHeader.replace(/^Bearer\s+/i, '').trim()
    if (!token) return json({ error: 'Authorization ausente' }, 401, CORS)

    const email = await verifyGoogleToken(token)
    if (!email) return json({ error: 'Token do Google inválido ou expirado' }, 401, CORS)

    const raw = await req.text()
    if (raw.length > MAX_BODY_BYTES) return json({ error: 'Payload grande demais' }, 413, CORS)
    let body: any
    try { body = JSON.parse(raw || '{}') } catch { return json({ error: 'JSON inválido' }, 400, CORS) }

    const action = String(body?.action || '').trim()
    if (!ACTIONS.has(action)) return json({ error: 'Ação desconhecida' }, 400, CORS)

    // Mesma trava da user-data: token de outra conta Google não lê/grava
    // dados do login do app.
    const expected = String(body?.expected_email || '').trim().toLowerCase()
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

    // Dono do projeto (ou null se não existe). Nunca devolve dado de outro.
    const ownProject = async (projectId: string) => {
      const { data, error } = await admin
        .from('projects')
        .select('id, user_email, updated_at, autopilot_locked_until, autopilot_locked_by')
        .eq('id', projectId)
        .maybeSingle()
      if (error) throw error
      if (!data) return null
      return String(data.user_email || '').trim().toLowerCase() === email ? data : 'other' as const
    }

    if (action === 'health') {
      const tables: Record<string, boolean> = {}
      for (const table of ['projects', 'user_profiles', 'autopilot_logs', 'automation_heartbeat', 'automation_quota_events']) {
        const { error } = await admin.from(table).select('*', { head: true, count: 'exact' }).limit(1)
        tables[table] = !error
      }
      // Probe sem efeito: o id não existe, então nenhum lock é criado;
      // erro aqui significa função ausente/quebrada.
      const { error: lockError } = await admin.rpc('acquire_autopilot_lock', {
        p_project_id: '__health_probe__',
        p_locked_by: 'health-check',
        p_lock_minutes: 1,
      })
      return json({ ok: true, tables, lock_function: !lockError }, 200, CORS)
    }

    if (action === 'list_projects') {
      const { data, error } = await admin
        .from('projects')
        .select('id, data, updated_at, autopilot_locked_until, autopilot_locked_by')
        .eq('user_email', email)
        .limit(500)
      if (error) return json({ error: 'Falha ao listar projetos' }, 500, CORS)
      return json({ rows: data ?? [] }, 200, CORS)
    }

    if (action === 'list_project_metas') {
      const { data, error } = await admin
        .from('projects')
        .select('id, updated_at')
        .eq('user_email', email)
        .limit(500)
      if (error) return json({ error: 'Falha ao listar projetos' }, 500, CORS)
      return json({ rows: data ?? [] }, 200, CORS)
    }

    if (action === 'get_project_meta' || action === 'get_project') {
      const projectId = cleanId(body?.project_id)
      if (!projectId) return json({ error: 'project_id inválido' }, 400, CORS)
      const cols = action === 'get_project_meta'
        ? 'id, updated_at'
        : 'id, data, updated_at, autopilot_locked_until, autopilot_locked_by'
      const { data, error } = await admin
        .from('projects')
        .select(cols)
        .eq('id', projectId)
        .eq('user_email', email)
        .maybeSingle()
      if (error) return json({ error: 'Falha ao ler projeto' }, 500, CORS)
      return json({ row: data ?? null }, 200, CORS)
    }

    if (action === 'get_projects_by_ids') {
      const ids = cleanIds(body?.project_ids)
      if (!ids) return json({ error: 'project_ids inválido' }, 400, CORS)
      if (ids.length === 0) return json({ rows: [] }, 200, CORS)
      const { data, error } = await admin
        .from('projects')
        .select('id, data, updated_at, autopilot_locked_until, autopilot_locked_by')
        .eq('user_email', email)
        .in('id', ids)
      if (error) return json({ error: 'Falha ao ler projetos' }, 500, CORS)
      return json({ rows: data ?? [] }, 200, CORS)
    }

    if (action === 'upsert_project') {
      const projectId = cleanId(body?.project_id)
      const data = body?.data
      if (!projectId) return json({ error: 'project_id inválido' }, 400, CORS)
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return json({ error: 'data deve ser um objeto' }, 400, CORS)
      }
      if (data.id !== undefined && String(data.id) !== projectId) {
        return json({ error: 'data.id não confere com project_id' }, 400, CORS)
      }
      if (JSON.stringify(data).length > MAX_PROJECT_DATA_BYTES) {
        return json({ error: 'Projeto grande demais para sincronizar' }, 413, CORS)
      }
      const existing = await ownProject(projectId)
      if (existing === 'other') return json({ error: 'Projeto pertence a outra conta' }, 403, CORS)
      const { data: saved, error } = await admin
        .from('projects')
        .upsert({
          id: projectId,
          user_email: email,
          data,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'id' })
        .select('id, updated_at')
      if (error) return json({ error: 'Falha ao gravar projeto' }, 500, CORS)
      return json({ rows: saved ?? [] }, 200, CORS)
    }

    if (action === 'delete_project') {
      const projectId = cleanId(body?.project_id)
      if (!projectId) return json({ error: 'project_id inválido' }, 400, CORS)
      const existing = await ownProject(projectId)
      if (existing === 'other') return json({ error: 'Projeto pertence a outra conta' }, 403, CORS)
      if (existing) {
        // Logs do runner podem ter user_email nulo; como o projeto é do
        // dono verificado, apagar por project_id é seguro aqui.
        const { error: logError } = await admin.from('autopilot_logs').delete().eq('project_id', projectId)
        if (logError) return json({ error: 'Falha ao apagar logs do projeto' }, 500, CORS)
        const { error } = await admin.from('projects').delete().eq('id', projectId).eq('user_email', email)
        if (error) return json({ error: 'Falha ao apagar projeto' }, 500, CORS)
      } else {
        // Projeto já não existe na nuvem: só limpa logs marcados como do dono.
        await admin.from('autopilot_logs').delete().eq('project_id', projectId).eq('user_email', email)
      }
      return json({ ok: true }, 200, CORS)
    }

    if (action === 'acquire_lock') {
      const projectId = cleanId(body?.project_id)
      if (!projectId) return json({ error: 'project_id inválido' }, 400, CORS)
      const existing = await ownProject(projectId)
      if (!existing || existing === 'other') return json({ acquired: false }, 200, CORS)
      const lockedBy = String(body?.locked_by || 'browser').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 64) || 'browser'
      const minutesRaw = Number(body?.lock_minutes)
      const minutes = Number.isFinite(minutesRaw) ? Math.min(240, Math.max(1, Math.floor(minutesRaw))) : 90
      const { data, error } = await admin.rpc('acquire_autopilot_lock', {
        p_project_id: projectId,
        p_locked_by: lockedBy,
        p_lock_minutes: minutes,
      })
      if (error) return json({ error: 'Falha ao obter lock' }, 500, CORS)
      return json({ acquired: data === true }, 200, CORS)
    }

    if (action === 'release_lock') {
      const projectId = cleanId(body?.project_id)
      if (!projectId) return json({ error: 'project_id inválido' }, 400, CORS)
      const existing = await ownProject(projectId)
      if (existing === 'other') return json({ error: 'Projeto pertence a outra conta' }, 403, CORS)
      if (existing) {
        const { error } = await admin.rpc('release_autopilot_lock', { p_project_id: projectId })
        if (error) return json({ error: 'Falha ao liberar lock' }, 500, CORS)
      }
      return json({ ok: true }, 200, CORS)
    }

    if (action === 'upsert_profile') {
      const name = String(body?.name || '').slice(0, 300)
      const picture = String(body?.picture || '').slice(0, 2000)
      const { error } = await admin.from('user_profiles').upsert({
        email,
        name: name || null,
        picture: picture || null,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'email' })
      if (error) return json({ error: 'Falha ao gravar perfil' }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    if (action === 'list_autopilot_logs' || action === 'automation_status') {
      const limit = clampLimit(body?.limit, action === 'automation_status' ? 5 : 50)
      let ids: string[]
      if (body?.project_ids !== undefined) {
        const requested = cleanIds(body.project_ids)
        if (!requested) return json({ error: 'project_ids inválido' }, 400, CORS)
        ids = requested
      } else {
        const { data: own, error: ownError } = await admin
          .from('projects').select('id').eq('user_email', email).limit(500)
        if (ownError) return json({ error: 'Falha ao ler logs' }, 500, CORS)
        ids = (own ?? []).map((r: any) => String(r.id))
      }
      // Intersecta com projetos do dono: id de outro usuário não vaza log.
      let ownIds = ids
      if (ids.length > 0) {
        const { data: own, error: ownError } = await admin
          .from('projects').select('id').eq('user_email', email).in('id', ids)
        if (ownError) return json({ error: 'Falha ao ler logs' }, 500, CORS)
        ownIds = (own ?? []).map((r: any) => String(r.id))
      }
      let logs: any[] = []
      if (ownIds.length > 0) {
        const { data, error } = await admin
          .from('autopilot_logs')
          .select('project_id, status, message, step, video_title, elapsed_ms, runner, created_at')
          .in('project_id', ownIds)
          .neq('status', 'keys')
          .order('created_at', { ascending: false })
          .limit(limit)
        if (error) return json({ error: 'Falha ao ler logs' }, 500, CORS)
        logs = data ?? []
      }
      if (action === 'list_autopilot_logs') return json({ rows: logs }, 200, CORS)

      // automation_status: lock + resumo do vídeo mais recente do projeto
      // do dono atualizado por último (sem devolver o data inteiro).
      const { data: latest, error: latestError } = await admin
        .from('projects')
        .select('id, data, autopilot_locked_until')
        .eq('user_email', email)
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle()
      if (latestError) return json({ error: 'Falha ao ler status' }, 500, CORS)
      const videos = Array.isArray((latest as any)?.data?.videos) ? (latest as any).data.videos : []
      const first = videos[0]
      return json({
        logs,
        lock: (latest as any)?.autopilot_locked_until ?? null,
        video: first ? {
          id: String(first.id || ''),
          status: String(first.status || ''),
          retryCount: first.retryCount,
          lastError: first.lastError ? String(first.lastError).slice(0, 500) : '',
        } : null,
      }, 200, CORS)
    }

    if (action === 'insert_key_drop') {
      const message = String(body?.message || '')
      if (!message || message.length > 65_536) return json({ error: 'Pacote de chaves inválido' }, 400, CORS)
      try {
        const parsed = JSON.parse(message)
        if (parsed?.v !== 1 || typeof parsed.wk !== 'string' || typeof parsed.iv !== 'string' || typeof parsed.ct !== 'string') {
          return json({ error: 'Pacote de chaves inválido' }, 400, CORS)
        }
      } catch {
        return json({ error: 'Pacote de chaves inválido' }, 400, CORS)
      }
      const { error } = await admin.from('autopilot_logs').insert({
        project_id: '__keys__',
        user_email: email,
        status: 'keys',
        step: 'settings',
        runner: 'browser-keys',
        message,
      })
      if (error) return json({ error: 'Falha ao enviar as chaves' }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    if (action === 'get_heartbeat') {
      const runner = String(body?.runner || '').trim()
      const allowed = runner === 'github-actions'
        || runner === 'runner_public_key'
        || runner === `keys:${email}`
      if (!allowed) return json({ error: 'runner inválido' }, 400, CORS)
      const { data, error } = await admin
        .from('automation_heartbeat')
        .select('last_seen_at, detail')
        .eq('runner', runner)
        .maybeSingle()
      if (error) return json({ error: 'Falha ao ler heartbeat' }, 500, CORS)
      return json({ row: data ?? null }, 200, CORS)
    }

    if (action === 'list_quota_events') {
      const sinceRaw = String(body?.since || '')
      const since = sinceRaw && !Number.isNaN(Date.parse(sinceRaw))
        ? new Date(sinceRaw).toISOString()
        : new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString()
      const { data, error } = await admin
        .from('automation_quota_events')
        .select('runner, key_masked, reason, cooldown_ms, created_at')
        .eq('user_email', email)
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(clampLimit(body?.limit, 50))
      if (error) return json({ error: 'Falha ao ler eventos de cota' }, 500, CORS)
      return json({ rows: data ?? [] }, 200, CORS)
    }

    if (action === 'insert_quota_event') {
      const keyMasked = String(body?.key_masked || '').slice(0, 32)
      const reason = String(body?.reason || '').slice(0, 200)
      const cooldown = Number(body?.cooldown_ms)
      if (!keyMasked || !reason || !Number.isFinite(cooldown) || cooldown < 0 || cooldown > 7 * 24 * 60 * 60 * 1000) {
        return json({ error: 'Evento de cota inválido' }, 400, CORS)
      }
      const { error } = await admin.from('automation_quota_events').insert({
        user_email: email,
        runner: 'browser',
        key_masked: keyMasked,
        reason,
        cooldown_ms: Math.floor(cooldown),
      })
      if (error) return json({ error: 'Falha ao registrar evento de cota' }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    return json({ error: 'Ação desconhecida' }, 400, CORS)
  } catch {
    // Sem detalhe interno na resposta (pode conter nomes de tabela/coluna).
    return json({ error: 'Falha interna ao acessar os dados do projeto' }, 500, CORS)
  }
})

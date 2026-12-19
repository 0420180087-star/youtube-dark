/**
 * agent-gateway — porta de entrada dos agentes locais (OpenCode/Hermes) e do app.
 *
 * Autenticacao dupla:
 *  - navegador: Authorization: Bearer <access_token do Google> (igual user-data)
 *  - agente:    Authorization: Bearer dsk_...  (hash SHA-256 em agent_api_keys)
 *
 * Acoes do app:    create_key, list_keys, revoke_key, enqueue_job, list_jobs,
 *                  job_detail, cancel_job, signed_download, status
 * Acoes do agente: agent_whoami, agent_claim, agent_heartbeat, agent_progress,
 *                  agent_upload_url, agent_complete, agent_fail, agent_log
 */
import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { getCorsHeaders } from '../_shared/cors.ts'
import { ownerGate } from '../_shared/owner.ts'

const BUCKET = 'agent-renders'
const MAX_PAYLOAD_BYTES = 1024 * 1024
const ALLOWED_KINDS = ['opencode', 'hermes', 'custom']
const ALLOWED_STAGES = ['full', 'voice', 'images', 'render', 'thumbnail']

const json = (body: unknown, status: number, CORS: Record<string, string>) =>
  new Response(JSON.stringify(body), { status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } })

const sha256Hex = async (value: string) => {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value))
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, '0')).join('')
}

const newApiKey = () => {
  const bytes = new Uint8Array(32)
  crypto.getRandomValues(bytes)
  let binary = ''
  for (const b of bytes) binary += String.fromCharCode(b)
  const token = btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
  return 'dsk_' + token
}

const sanitizeName = (value: unknown) => {
  const clean = String(value || 'arquivo').replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
  return clean || 'arquivo'
}

async function verifyGoogleToken(token: string): Promise<string | null> {
  try {
    // SECURITY (revisão 2026-12-08): conferir a audiência do token — ver
    // user-data para o motivo (userinfo aceita token de qualquer app Google).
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
      headers: { Authorization: 'Bearer ' + token },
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
  if (req.method !== 'POST') return json({ error: 'Use POST' }, 405, CORS)

  try {
    const rawAuth = req.headers.get('authorization') || ''
    const bearer = rawAuth.replace(/^Bearer\s+/i, '').trim()
    if (!bearer) return json({ error: 'Authorization ausente' }, 401, CORS)

    const body = await req.json().catch(() => ({}))
    const action = String(body?.action || '').trim()
    if (!action) return json({ error: 'action obrigatorio' }, 400, CORS)

    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2')
    const admin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!,
    )

    // ── Agente local ──────────────────────────────────────────────────────
    if (bearer.startsWith('dsk_')) {
      const keyHash = await sha256Hex(bearer)
      const { data: keyRow } = await admin
        .from('agent_api_keys')
        .select('id,user_email,name,kind,scopes')
        .eq('key_hash', keyHash)
        .is('revoked_at', null)
        .maybeSingle()
      if (!keyRow) return json({ error: 'Chave de agente invalida ou revogada' }, 401, CORS)

      const userEmail = String(keyRow.user_email)
      const agentId = String(keyRow.id)
      const agentKind = String(keyRow.kind)

      // Falha fechada: chave de agente só vale para a conta dona. Chaves
      // antigas de outras contas deixam de funcionar mesmo que o hash exista.
      const agentGate = ownerGate(userEmail)
      if (!agentGate.ok) {
        return json({ error: 'Chave de agente sem permissao' }, agentGate.status, CORS)
      }

      await admin.from('agent_api_keys').update({ last_used_at: new Date().toISOString() }).eq('id', agentId)

      if (action === 'agent_whoami') {
        return json({ agent: { id: agentId, name: keyRow.name, kind: agentKind, user_email: userEmail } }, 200, CORS)
      }

      // Config que o agente precisa para trabalhar (chaves e ordem dos agentes
      // salvas no painel). Devolvida só para a chave do próprio dono.
      if (action === 'agent_config') {
        const { data } = await admin
          .from('user_settings')
          .select('*')
          .eq('user_email', userEmail)
          .maybeSingle()
        return json({
          hermes_api_url: data?.hermes_api_url || null,
          hermes_api_key: data?.hermes_api_key || null,
          opencode_api_key: data?.opencode_api_key || null,
          agent_priority: Array.isArray(data?.agent_priority) && data.agent_priority.length
            ? data.agent_priority
            : ['opencode', 'hermes'],
          hermes_model: data?.hermes_model || null,
          hermes_skill: data?.hermes_skill || data?.hermes_model_catalog?.default_skill || null,
          hermes_skills: Array.isArray(data?.hermes_model_catalog?.skills) ? data.hermes_model_catalog.skills : [],
          has_hermes_key: !!data?.hermes_api_key,
          has_opencode_key: !!data?.opencode_api_key,
          github_repo: data?.github_repo || null,
        }, 200, CORS)
      }

      // Lista de modelos/skills que o Hermes oferece nesta maquina. So o worker
      // alcanca a API local, entao ele publica e o painel consome.
      if (action === 'agent_report_models') {
        const raw = Array.isArray(body.sources) ? body.sources : []
        const clean = raw
          .slice(0, 20)
          .map((s: any) => ({
            provider: String(s?.provider || '').trim().slice(0, 60),
            models: Array.isArray(s?.models)
              ? s.models
                  .map((m: unknown) => String(m || '').trim().slice(0, 160))
                  .filter(Boolean)
                  .slice(0, 500)
              : [],
          }))
          .filter((s: { provider: string; models: string[] }) => s.provider && s.models.length)
        const skills = Array.isArray(body.skills)
          ? body.skills.map((s: unknown) => String(s || '').trim().slice(0, 120)).filter(Boolean).slice(0, 200)
          : []
        const { data: existing } = await admin
          .from('user_settings')
          .select('hermes_model_catalog')
          .eq('user_email', userEmail)
          .maybeSingle()
        const prev = (existing?.hermes_model_catalog && typeof existing.hermes_model_catalog === 'object')
          ? existing.hermes_model_catalog
          : {}
        const nextCatalog: Record<string, unknown> = {
          ...prev,
          sources: clean,
          updated_at: new Date().toISOString(),
          reported_by: agentId,
        }
        if (Array.isArray(body.skills)) nextCatalog.skills = skills
        const { error } = await admin.from('user_settings').upsert({
          user_email: userEmail,
          hermes_model_catalog: nextCatalog,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'user_email' })
        if (error) return json({ error: error.message }, 500, CORS)
        return json({ ok: true, providers: clean.length, models: clean.reduce((n: number, s: { models: string[] }) => n + s.models.length, 0), skills: Array.isArray(nextCatalog.skills) ? (nextCatalog.skills as string[]).length : 0 }, 200, CORS)
      }

      if (action === 'agent_claim') {
        await admin.rpc('reap_agent_jobs', { p_user_email: userEmail })
        const lease = Math.max(120, Math.min(3600, Number(body.lease_seconds) || 900))
        const { data, error } = await admin.rpc('claim_agent_job', {
          p_user_email: userEmail,
          p_agent_id: agentId,
          p_agent_kind: agentKind,
          p_lease_seconds: lease,
        })
        if (error) return json({ error: error.message }, 500, CORS)
        const job = Array.isArray(data) ? data[0] : data
        if (job) {
          await admin.from('agent_job_events').insert({
            job_id: job.id, agent_id: agentId, level: 'info',
            message: 'Job reservado por ' + String(keyRow.name || agentKind),
          })
        }
        return json({ job: job || null }, 200, CORS)
      }

      if (action.startsWith('agent_')) {
        const jobId = String(body.job_id || '').trim()
        if (!jobId) return json({ error: 'job_id obrigatorio' }, 400, CORS)
        const { data: job } = await admin.from('agent_jobs').select('*').eq('id', jobId).eq('user_email', userEmail).maybeSingle()
        if (!job) return json({ error: 'Job nao encontrado' }, 404, CORS)
        if (job.agent_id && String(job.agent_id) !== agentId) return json({ error: 'Job pertence a outro agente' }, 403, CORS)

        const now = new Date().toISOString()
        const leaseUntil = new Date(Date.now() + 15 * 60 * 1000).toISOString()

        if (action === 'agent_heartbeat') {
          // O filtro por status evita "ressuscitar" um job que o dono cancelou
          // enquanto o agente trabalhava. Sem linhas atualizadas = cancelado.
          const { data: updated } = await admin.from('agent_jobs').update({
            status: job.status === 'claimed' ? 'running' : job.status,
            lease_until: leaseUntil, updated_at: now,
          }).eq('id', jobId).in('status', ['claimed', 'running']).select('status')
          if (!updated || updated.length === 0) {
            return json({ ok: false, canceled: true }, 200, CORS)
          }
          return json({ ok: true, lease_until: leaseUntil }, 200, CORS)
        }

        if (action === 'agent_progress') {
          const progress = Math.max(0, Math.min(100, Math.round(Number(body.progress) || 0)))
          const message = String(body.message || '').slice(0, 500)
          const { data: updated } = await admin.from('agent_jobs').update({
            status: 'running', progress,
            progress_message: message || job.progress_message,
            lease_until: leaseUntil, updated_at: now,
          }).eq('id', jobId).in('status', ['claimed', 'running']).select('id')
          if (!updated || updated.length === 0) {
            return json({ ok: false, canceled: true }, 200, CORS)
          }
          if (message) {
            await admin.from('agent_job_events').insert({ job_id: jobId, agent_id: agentId, level: 'info', message })
          }
          return json({ ok: true, progress }, 200, CORS)
        }

        if (action === 'agent_log') {
          const message = String(body.message || '').slice(0, 2000)
          if (!message) return json({ error: 'message obrigatoria' }, 400, CORS)
          await admin.from('agent_job_events').insert({
            job_id: jobId, agent_id: agentId,
            level: String(body.level || 'info').slice(0, 20), message,
          })
          return json({ ok: true }, 200, CORS)
        }

        if (action === 'agent_upload_url') {
          const filename = sanitizeName(body.filename || 'video.mp4')
          const path = userEmail + '/' + jobId + '/' + filename
          const { data, error } = await admin.storage.from(BUCKET).createSignedUploadUrl(path)
          if (error) return json({ error: error.message }, 500, CORS)
          return json({ bucket: BUCKET, path, signed_url: data?.signedUrl, token: data?.token }, 200, CORS)
        }

        if (action === 'agent_complete') {
          const result = body.result && typeof body.result === 'object' ? body.result : {}
          const videoPath = String(result.video_path || '')
          const thumbPath = String(result.thumbnail_path || '')
          // Jobs de thumbnail entregam só a imagem; os demais exigem o vídeo.
          const primaryPath = videoPath || thumbPath
          if (!primaryPath) return json({ error: 'result.video_path (ou thumbnail_path) obrigatorio' }, 400, CORS)
          if (!primaryPath.startsWith(userEmail + '/')) return json({ error: 'path fora da pasta do usuario' }, 403, CORS)
          const { data: updated } = await admin.from('agent_jobs').update({
            status: 'succeeded', progress: 100, progress_message: 'Video pronto',
            result, error: null, finished_at: now, lease_until: null, updated_at: now,
          }).eq('id', jobId).in('status', ['claimed', 'running']).select('id')
          if (!updated || updated.length === 0) {
            return json({ error: 'Job cancelado pelo dono; video nao registrado' }, 409, CORS)
          }
          await admin.from('agent_job_events').insert({
            job_id: jobId, agent_id: agentId, level: 'success',
            message: 'Job concluido: ' + primaryPath,
          })
          return json({ ok: true, job_id: jobId }, 200, CORS)
        }

        if (action === 'agent_fail') {
          const message = String(body.error || 'Falha no agente').slice(0, 2000)
          const attempts = Number(job.attempts) || 0
          const maxAttempts = Number(job.max_attempts) || 3
          const retry = attempts < maxAttempts
          const { data: updated } = await admin.from('agent_jobs').update({
            status: retry ? 'queued' : 'failed',
            error: message, lease_until: null,
            finished_at: retry ? null : now,
            progress_message: message, updated_at: now,
          }).eq('id', jobId).in('status', ['claimed', 'running']).select('id')
          if (!updated || updated.length === 0) {
            return json({ ok: false, canceled: true }, 200, CORS)
          }
          await admin.from('agent_job_events').insert({
            job_id: jobId, agent_id: agentId, level: retry ? 'warn' : 'error',
            message: (retry ? 'Falha (nova tentativa agendada): ' : 'Falha definitiva: ') + message,
          })
          return json({ ok: true, retried: retry, attempts, max_attempts: maxAttempts }, 200, CORS)
        }
      }

      return json({ error: 'Acao de agente desconhecida: ' + action }, 400, CORS)
    }

    // ── Dono do app (token do Google) ─────────────────────────────────────
    const email = await verifyGoogleToken(bearer)
    if (!email) return json({ error: 'Token do Google invalido ou expirado' }, 401, CORS)
    const expected = String(body.expected_email || '').trim().toLowerCase()
    if (expected && expected !== email) {
      return json({ error: 'Sessao Google de ' + email + ', mas o login do app e ' + expected }, 403, CORS)
    }

    // Falha fechada: as ações do app (chaves/jobs) são exclusivas do dono.
    const gate = ownerGate(email)
    if (!gate.ok) {
      return json({ error: gate.error }, gate.status, CORS)
    }

    if (action === 'create_key') {
      const name = String(body.name || 'Agente local').trim().slice(0, 60) || 'Agente local'
      const kind = ALLOWED_KINDS.includes(String(body.kind)) ? String(body.kind) : 'opencode'
      const key = newApiKey()
      const keyHash = await sha256Hex(key)
      const { data, error } = await admin.from('agent_api_keys').insert({
        user_email: email, name, kind, key_prefix: key.slice(0, 12), key_hash: keyHash,
      }).select('id,name,kind,key_prefix,created_at').single()
      if (error) return json({ error: error.message }, 500, CORS)
      // A chave completa aparece so aqui, uma vez.
      return json({ key, agent: data }, 200, CORS)
    }

    if (action === 'list_keys') {
      const { data, error } = await admin.from('agent_api_keys')
        .select('id,name,kind,key_prefix,scopes,created_at,last_used_at,revoked_at')
        .eq('user_email', email).order('created_at', { ascending: false })
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ keys: data || [] }, 200, CORS)
    }

    if (action === 'revoke_key') {
      const keyId = String(body.key_id || '').trim()
      if (!keyId) return json({ error: 'key_id obrigatorio' }, 400, CORS)
      const { error } = await admin.from('agent_api_keys')
        .update({ revoked_at: new Date().toISOString() })
        .eq('id', keyId).eq('user_email', email)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    if (action === 'enqueue_job') {
      const projectId = String(body.project_id || '').trim()
      if (!projectId) return json({ error: 'project_id obrigatorio' }, 400, CORS)
      // SECURITY (revisão 2026-12-08): o projeto tem que ser do usuário
      // que está enfileirando. Sem isso, qualquer usuário autenticado
      // podia apontar um job para o projeto de outra pessoa e publicar
      // o próprio vídeo no canal dela (o agent-publish confia no job).
      const { data: owned } = await admin.from('projects').select('id').eq('id', projectId).eq('user_email', email).maybeSingle()
      if (!owned) return json({ error: 'Projeto nao encontrado ou nao pertence a voce' }, 403, CORS)
      const stage = ALLOWED_STAGES.includes(String(body.stage)) ? String(body.stage) : 'full'
      const preferred = body.preferred_kind == null ? 'opencode'
        : (ALLOWED_KINDS.includes(String(body.preferred_kind)) ? String(body.preferred_kind) : null)
      const payload = body.payload && typeof body.payload === 'object' ? body.payload : {}
      const payloadBytes = new TextEncoder().encode(JSON.stringify(payload)).length
      if (payloadBytes > MAX_PAYLOAD_BYTES) {
        return json({ error: 'payload grande demais (limite 1 MB)' }, 413, CORS)
      }
      const { data, error } = await admin.from('agent_jobs').insert({
        user_email: email,
        project_id: projectId,
        video_id: body.video_id ? String(body.video_id) : null,
        stage,
        preferred_kind: preferred,
        payload,
        max_attempts: Math.max(1, Math.min(5, Number(body.max_attempts) || 3)),
      }).select('id,project_id,video_id,stage,status,preferred_kind,created_at').single()
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ job: data }, 200, CORS)
    }

    if (action === 'list_jobs') {
      await admin.rpc('reap_agent_jobs', { p_user_email: email })
      const limit = Math.max(1, Math.min(50, Number(body.limit) || 20))
      const { data, error } = await admin.from('agent_jobs')
        .select('id,project_id,video_id,agent_id,stage,status,preferred_kind,progress,progress_message,error,attempts,max_attempts,created_at,updated_at,claimed_at,finished_at,published_at,youtube_url,result')
        .eq('user_email', email).order('created_at', { ascending: false }).limit(limit)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ jobs: data || [] }, 200, CORS)
    }

    if (action === 'job_detail') {
      const jobId = String(body.job_id || '').trim()
      if (!jobId) return json({ error: 'job_id obrigatorio' }, 400, CORS)
      const { data: job, error } = await admin.from('agent_jobs').select('*').eq('id', jobId).eq('user_email', email).maybeSingle()
      if (error) return json({ error: error.message }, 500, CORS)
      if (!job) return json({ error: 'Job nao encontrado' }, 404, CORS)
      const { data: events } = await admin.from('agent_job_events')
        .select('id,level,message,created_at').eq('job_id', jobId).order('created_at', { ascending: true }).limit(100)
      return json({ job, events: events || [] }, 200, CORS)
    }

    if (action === 'cancel_job') {
      const jobId = String(body.job_id || '').trim()
      if (!jobId) return json({ error: 'job_id obrigatorio' }, 400, CORS)
      const { error } = await admin.from('agent_jobs')
        .update({ status: 'canceled', finished_at: new Date().toISOString(), lease_until: null })
        .eq('id', jobId).eq('user_email', email).in('status', ['queued', 'claimed', 'running'])
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ ok: true }, 200, CORS)
    }

    if (action === 'signed_download') {
      const jobId = String(body.job_id || '').trim()
      if (!jobId) return json({ error: 'job_id obrigatorio' }, 400, CORS)
      const { data: job } = await admin.from('agent_jobs').select('result').eq('id', jobId).eq('user_email', email).maybeSingle()
      const path = String(job?.result?.video_path || '')
      if (!path) return json({ error: 'Job ainda nao tem video' }, 404, CORS)
      // SECURITY (revisão 2026-12-08): o video_path vem do `result` que o
      // agente local gravou. Sem checar o prefixo, um agente comprometido
      // podia apontar o path para o vídeo de OUTRO usuário e o dono
      // receberia uma URL assinada dele. O agent_complete já valida o
      // prefixo na gravação; aqui é a segunda barreira.
      if (!path.startsWith(email + '/') || path.includes('..')) {
        return json({ error: 'video fora da pasta do usuario' }, 403, CORS)
      }
      const { data: signed, error } = await admin.storage.from(BUCKET).createSignedUrl(path, 3600)
      if (error) return json({ error: error.message }, 500, CORS)
      return json({ url: signed?.signedUrl, path }, 200, CORS)
    }

    if (action === 'status') {
      const { data: keys } = await admin.from('agent_api_keys')
        .select('id,name,kind,key_prefix,last_used_at,revoked_at').eq('user_email', email)
      const { data: active } = await admin.from('agent_jobs')
        .select('status').eq('user_email', email).in('status', ['queued', 'claimed', 'running'])
      const counts: Record<string, number> = { queued: 0, claimed: 0, running: 0 }
      for (const row of active || []) counts[String(row.status)] = (counts[String(row.status)] || 0) + 1
      const agents = (keys || []).map((k: Record<string, unknown>) => ({
        ...k,
        online: !k.revoked_at && !!k.last_used_at && (Date.now() - new Date(String(k.last_used_at)).getTime()) < 120000,
        is_default: k.kind === 'opencode',
      }))
      return json({ agents, counts }, 200, CORS)
    }

    return json({ error: 'Acao desconhecida: ' + action }, 400, CORS)
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    return json({ error: message }, 500, getCorsHeaders(req))
  }
})

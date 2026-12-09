import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'

const getCorsHeaders = (req: Request) => {
  const origin = req.headers.get('origin') ?? ''
  const allowed = Deno.env.get('ALLOWED_ORIGIN') ?? ''
  // SECURITY (revisão 2026-12-08): sem ALLOWED_ORIGIN configurado, NÃO
  // liberar '*'. Ver exchange-code para o motivo.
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

// Valida um access_token do Google e devolve o e-mail dele, conferindo ainda
// que o token foi emitido para ESTE app (aud = GOOGLE_CLIENT_ID). Sem a
// checagem de aud, um token de qualquer outro app Google com escopo de
// perfil serviria para se passar pelo usuário.
async function verifyGoogleToken(token: string): Promise<string | null> {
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

serve(async (req) => {
  const CORS = getCorsHeaders(req)

  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: CORS })
  }

  try {
    const { project_id, user_email, client_id, google_token } = await req.json()

    if (!user_email) {
      return new Response(
        JSON.stringify({ error: 'user_email é obrigatório' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    // SECURITY (revisão 2026-12-08): esta função devolve um access_token do
    // YouTube com escopo de upload. Antes, bastava saber o e-mail da vítima
    // e o project_id para qualquer pessoa (só com a chave anon, que é
    // pública) renovar o token do canal dela e postar/apagar vídeos.
    // Agora o navegador tem que provar que é o dono da conta, enviando o
    // access_token do login do Google (google_token). O frontend renova
    // esse token em silêncio (GIS) antes de chamar esta função.
    const proofEmail = google_token ? await verifyGoogleToken(String(google_token)) : null
    if (!proofEmail || proofEmail !== String(user_email).trim().toLowerCase()) {
      return new Response(
        JSON.stringify({ error: 'Autenticação do Google necessária para renovar o token. Entre novamente no app.', needsLogin: true }),
        { status: 401, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    const activeClientId = Deno.env.get('GOOGLE_CLIENT_ID') || client_id
    const activeClientSecret = Deno.env.get('YOUTUBE_CLIENT_SECRET') || Deno.env.get('GOOGLE_CLIENT_SECRET')

    if (!activeClientId || !activeClientSecret) {
      return new Response(
        JSON.stringify({ error: 'client_id ou client_secret ausentes' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2')
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    let data: any = null

    const selectAuthRow = async (scopedProjectId?: string) => {
      const baseSelect = 'project_id, user_email, youtube_refresh_token, youtube_access_token, token_expires_at, youtube_channel_id, youtube_channel_title'
      let query = supabaseAdmin.from('project_auth').select(baseSelect).eq('user_email', user_email)
      if (scopedProjectId) query = query.eq('project_id', scopedProjectId)
      else query = query.not('youtube_refresh_token', 'is', null).order('updated_at', { ascending: false }).limit(1)
      let result = await query.maybeSingle()

      if (result.error && (result.error.message || '').includes('youtube_channel')) {
        let legacy = supabaseAdmin
          .from('project_auth')
          .select('project_id, user_email, youtube_refresh_token, youtube_access_token, token_expires_at')
          .eq('user_email', user_email)
        if (scopedProjectId) legacy = legacy.eq('project_id', scopedProjectId)
        else legacy = legacy.not('youtube_refresh_token', 'is', null).order('updated_at', { ascending: false }).limit(1)
        result = await legacy.maybeSingle()
      }

      if (result.error) throw result.error
      return result.data
    }

    if (project_id && project_id !== 'default') {
      data = await selectAuthRow(project_id)
    } else {
      data = await selectAuthRow()
    }

    if (!data?.youtube_refresh_token) {
      const scopedMsg = project_id && project_id !== 'default'
        ? 'Nenhum refresh_token encontrado para este projeto. Reconecte o YouTube na aba Settings do projeto.'
        : 'Nenhum refresh_token encontrado. Reconecte o YouTube no app.'
      return new Response(
        JSON.stringify({ error: scopedMsg }),
        { status: 404, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    // Sempre renova antes do upload/login automático.
    // Não retornamos token cacheado aqui porque ele pode ter sido revogado antes
    // de token_expires_at; o usuário pediu explicitamente refresh antes de postar.
    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        refresh_token: data.youtube_refresh_token,
        client_id: activeClientId,
        client_secret: activeClientSecret,
        grant_type: 'refresh_token',
      }),
    })

    const tokens = await tokenRes.json()

    if (!tokens.access_token) {
      console.error('Token refresh failed:', tokens)
      const needsReconnect = tokens.error === 'invalid_grant'
      return new Response(
        JSON.stringify({
          error: tokens.error_description || 'Falha ao renovar token',
          needsReconnect,
        }),
        { status: needsReconnect ? 401 : 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    const expiresAt = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString()

    await supabaseAdmin
      .from('project_auth')
      .update({
        youtube_access_token: tokens.access_token,
        token_expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      })
      .eq('project_id', data.project_id)
      .eq('user_email', data.user_email)

    return new Response(
      JSON.stringify({
        access_token: tokens.access_token,
        expires_at: expiresAt,
        project_id: data.project_id,
        youtube_channel_id: data.youtube_channel_id,
        youtube_channel_title: data.youtube_channel_title,
      }),
      { headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
    )

  } catch (err) {
    console.error('Refresh token error:', err)
    return new Response(
      JSON.stringify({ error: 'Erro interno do servidor' }),
      { status: 500, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
    )
  }
})

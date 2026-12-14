import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { getCorsHeaders } from '../_shared/cors.ts'
import { ownerGate } from '../_shared/owner.ts'
import { verifyGoogleToken } from '../_shared/google.ts'

serve(async (req) => {
  const CORS = getCorsHeaders(req)

  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: CORS })
  }

  try {
    const { project_id, channel_id, user_email, google_token } = await req.json()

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

    // Falha fechada: só a conta dona pode renovar o token do canal.
    const gate = ownerGate(proofEmail)
    if (!gate.ok) {
      return new Response(
        JSON.stringify({ error: gate.error }),
        { status: gate.status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
      )
    }
    const ownerEmail = gate.owner

    if (!project_id || project_id === 'default' || !channel_id) {
      return Response.json({ error: 'Projeto e canal obrigatórios.' }, { status: 400, headers: CORS })
    }
    const activeClientId = Deno.env.get('GOOGLE_CLIENT_ID')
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

    const { data, error } = await supabaseAdmin.from('project_auth')
      .select('project_id,user_email,youtube_refresh_token,updated_at')
      .eq('project_id', project_id).eq('user_email', ownerEmail).maybeSingle()
    if (error) throw error
    if (!data?.youtube_refresh_token) {
      return Response.json({ error: 'Reconecte o canal deste projeto.', needsReconnect: true }, { status: 404, headers: CORS })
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
      const needsReconnect = tokens.error === 'invalid_grant'
      return new Response(
        JSON.stringify({
          error: tokens.error_description || 'Falha ao renovar token',
          needsReconnect,
        }),
        { status: needsReconnect ? 401 : 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    const channels = await fetch('https://www.googleapis.com/youtube/v3/channels?part=id&mine=true', {
      headers: { Authorization: `Bearer ${tokens.access_token}` }, signal: AbortSignal.timeout(10000),
    })
    if (!channels.ok) return Response.json({ error: 'Falha ao verificar o canal.' }, { status: 502, headers: CORS })
    const items = (await channels.json()).items
    if (items?.length !== 1 || items[0].id !== channel_id) {
      return Response.json({ error: 'O canal autorizado não corresponde ao projeto.', needsReconnect: true }, { status: 409, headers: CORS })
    }
    const expiresAt = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString()

    const saved = await supabaseAdmin
      .from('project_auth')
      .update({
        youtube_access_token: tokens.access_token,
        token_expires_at: expiresAt,
        updated_at: new Date().toISOString(),
      })
      .eq('project_id', data.project_id)
      .eq('user_email', data.user_email)
      .eq('updated_at', data.updated_at)
      .select('project_id').single()
    if (saved.error || !saved.data) return Response.json({ error: 'Conexão alterada. Recarregue o projeto.' }, { status: 409, headers: CORS })
    return new Response(
      JSON.stringify({
        access_token: tokens.access_token,
        expires_at: expiresAt,
        project_id: data.project_id,
        youtube_channel_id: channel_id,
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

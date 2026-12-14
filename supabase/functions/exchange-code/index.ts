import { serve } from 'https://deno.land/std@0.168.0/http/server.ts'
import { getAllowedOrigins, getCorsHeaders } from '../_shared/cors.ts'
import { ownerGate } from '../_shared/owner.ts'
import { verifyGoogleToken } from '../_shared/google.ts'

// O redirect_uri tem que ser o callback do próprio app — nunca aceitar um
// redirect_uri arbitrário enviado pelo navegador, ou um código roubado
// poderia ser trocado com um redirect controlado pelo atacante.
const isValidRedirectUri = (redirectUri: string): boolean => {
  try {
    const url = new URL(redirectUri)
    if (url.pathname !== '/oauth/callback' && !url.pathname.endsWith('/oauth/callback')) return false
    const allowed = getAllowedOrigins()
    if (allowed.length > 0) {
      return allowed.some((entry) => {
        try { return new URL(entry).origin === url.origin } catch { return false }
      })
    }
    // Sem ALLOWED_ORIGIN (dev local): só localhost.
    return url.hostname === 'localhost' || url.hostname === '127.0.0.1'
  } catch {
    return false
  }
}

serve(async (req) => {
  const CORS = getCorsHeaders(req)

  if (req.method === 'OPTIONS') {
    return new Response('ok', { status: 200, headers: CORS })
  }

  try {
    const body = await req.json()
    const { code, redirect_uri, project_id, user_email, google_token } = body

    const panel = body.purpose === 'panel'
    if (!code || !redirect_uri || (panel
      ? !/^[\w-]{43,128}$/.test(body.code_verifier || '') || project_id || user_email
      : !project_id || project_id === 'default' || !user_email)) {
      return new Response(
        JSON.stringify({ error: 'Parâmetros obrigatórios ausentes' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    if (!isValidRedirectUri(String(redirect_uri))) {
      return new Response(
        JSON.stringify({ error: 'redirect_uri inválido para este app' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    // SECURITY: a função é chamada só com a chave anon (pública), então o
    // navegador precisa provar que é a conta DONA do app. O google_token é o
    // token do LOGIN (identidade do painel) e é conferido contra o OWNER_EMAIL.
    //
    // O canal em si pode ser de QUALQUER conta Google — inclusive de uma conta
    // diferente da usada para entrar no painel. O refresh_token continua sendo
    // gravado em nome do dono (user_email), que é como a automação encontra a
    // credencial do projeto; o e-mail da conta do canal não é armazenado.
    const proofEmail = !panel && google_token ? await verifyGoogleToken(String(google_token)) : null
    if (!panel && (!proofEmail || proofEmail !== String(user_email).trim().toLowerCase())) {
      return new Response(
        JSON.stringify({
          error: 'Sessão de login do app necessária para conectar o canal. Entre novamente no app e repita a conexão.',
          needsLogin: true,
        }),
        { status: 401, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
      )
    }

    // Falha fechada: só a conta dona pode gravar credenciais de canal.
    const gate = panel ? null : ownerGate(proofEmail)
    if (gate && !gate.ok) {
      return new Response(
        JSON.stringify({ error: gate.error }),
        { status: gate.status, headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
      )
    }
    const client_id = Deno.env.get('GOOGLE_CLIENT_ID')
    const client_secret = Deno.env.get('YOUTUBE_CLIENT_SECRET') || Deno.env.get('GOOGLE_CLIENT_SECRET')

    if (!client_id || !client_secret) {
      return new Response(
        JSON.stringify({ error: 'client_id ou client_secret ausentes. Configure GOOGLE_CLIENT_ID e YOUTUBE_CLIENT_SECRET nas secrets do Supabase.' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    const tokenRes = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        client_id,
        client_secret,
        redirect_uri,
        grant_type: 'authorization_code',
        ...(panel ? { code_verifier: body.code_verifier } : {}),
      }),
    })

    const tokens = await tokenRes.json()

    if (!tokens.access_token) {
      return new Response(
        JSON.stringify({ error: tokens.error_description || 'Falha na troca de tokens' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    if (panel) {
      const login = ownerGate(await verifyGoogleToken(tokens.access_token))
      if (!login.ok || /youtube/i.test(tokens.scope || '')) {
        return Response.json({ error: 'Conta ou escopos não autorizados.' }, { status: 403, headers: CORS })
      }
      return Response.json({ access_token: tokens.access_token }, { headers: { ...CORS, 'Cache-Control': 'no-store' } })
    }
    if (!gate?.ok) return new Response(null, { status: 403, headers: CORS })
    const ownerEmail = gate.owner
    const { createClient } = await import('https://esm.sh/@supabase/supabase-js@2')
    const supabaseAdmin = createClient(
      Deno.env.get('SUPABASE_URL')!,
      Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!
    )

    const expiresAt = new Date(Date.now() + (tokens.expires_in || 3600) * 1000).toISOString()

    // Uma troca de canal nunca herda a autorização anterior.
    const refreshTokenToStore = tokens.refresh_token
    if (!refreshTokenToStore) {
      return new Response(
        JSON.stringify({ error: 'Google não retornou refresh_token. Remova o acesso do app na conta Google e conecte novamente com consentimento offline.' }),
        { status: 400, headers: { ...CORS, 'Content-Type': 'application/json' } }
      )
    }

    let channel: any = null
    try {
      const chRes = await fetch('https://www.googleapis.com/youtube/v3/channels?part=snippet,statistics&mine=true', {
        headers: { Authorization: `Bearer ${tokens.access_token}` },
      })
      const chData = await chRes.json()
      const ch = chRes.ok && chData.items?.length === 1 ? chData.items[0] : null
      if (ch?.id) {
        channel = {
          id: ch.id,
          title: ch.snippet?.title || '',
          thumbnailUrl: ch.snippet?.thumbnails?.default?.url || '',
          subscriberCount: ch.statistics?.subscriberCount || '',
        }
      }
    } catch (e) {
      console.warn('Could not fetch YouTube channel metadata:', e)
    }

    if (!channel?.id) return Response.json({ error: 'Não foi possível identificar o canal. A conexão anterior foi mantida.' }, { status: 400, headers: CORS })
    const authPayload = {
      project_id,
      user_email: ownerEmail,
      youtube_channel_id: channel?.id || null,
      youtube_channel_title: channel?.title || null,
      youtube_access_token: tokens.access_token,
      youtube_refresh_token: refreshTokenToStore,
      oauth_client_id: client_id,
      token_expires_at: expiresAt,
      updated_at: new Date().toISOString(),
    }

    const upsertResult = await supabaseAdmin
      .from('project_auth')
      .upsert(authPayload, { onConflict: 'project_id,user_email' })

    if (upsertResult.error) {
      const msg = upsertResult.error.message || ''
      if (msg.includes('youtube_channel_id') || msg.includes('youtube_channel_title') || msg.includes('oauth_client_id')) {
        const legacy = await supabaseAdmin.from('project_auth').upsert({
          project_id,
          user_email: ownerEmail,
          youtube_access_token: tokens.access_token,
          youtube_refresh_token: refreshTokenToStore,
          token_expires_at: expiresAt,
          updated_at: new Date().toISOString(),
        }, { onConflict: 'project_id,user_email' })
        if (legacy.error) throw legacy.error
      } else {
        throw upsertResult.error
      }
    }

    return new Response(
      JSON.stringify({ expires_at: expiresAt, channel }),
      { headers: { ...CORS, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' } }
    )

  } catch (err) {
    console.error('Edge function error:', err)
    return new Response(
      JSON.stringify({ error: 'Erro interno do servidor' }),
      { status: 500, headers: { ...getCorsHeaders(req), 'Content-Type': 'application/json' } }
    )
  }
})

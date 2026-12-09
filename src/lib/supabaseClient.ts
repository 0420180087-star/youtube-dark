import { createClient, SupabaseClient } from '@supabase/supabase-js';

const supabaseUrl = import.meta.env.VITE_SUPABASE_URL;
const supabaseAnonKey = import.meta.env.VITE_SUPABASE_ANON_KEY;

if (!supabaseUrl || !supabaseAnonKey) {
  console.warn('[Supabase] Variáveis de ambiente não configuradas. Persistência em nuvem desativada.');
}

/**
 * Cliente anon mantido apenas como sinal de "nuvem configurada" para a UI
 * (Layout/Settings). SECURITY (2026-12-09): o navegador NÃO acessa mais
 * tabelas direto com a chave anon — projects/user_profiles/autopilot_logs
 * (e heartbeat/cota) passam pela Edge Function project-data, e
 * user_settings/project_auth pela user-data, sempre com o token do Google
 * do login conferido no servidor. A antiga RPC set_session_email foi
 * removida: ela não provava identidade nenhuma.
 */
export const supabase: SupabaseClient | null = (supabaseUrl && supabaseAnonKey)
  ? createClient(supabaseUrl, supabaseAnonKey)
  : null;

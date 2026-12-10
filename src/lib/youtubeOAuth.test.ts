import { describe, it, expect } from 'vitest';
import { buildYouTubeAuthUrl, YOUTUBE_OAUTH_SCOPES } from './youtubeOAuth';

const build = (overrides: Partial<Parameters<typeof buildYouTubeAuthUrl>[0]> = {}) =>
  new URL(
    buildYouTubeAuthUrl({
      clientId: 'client-123.apps.googleusercontent.com',
      redirectUri: 'https://example.github.io/youtube-dark/oauth/callback',
      state: 'state-abc',
      ...overrides,
    }),
  );

describe('buildYouTubeAuthUrl', () => {
  it('aponta para o endpoint de autorização do Google', () => {
    expect(build().origin).toBe('https://accounts.google.com');
    expect(build().pathname).toBe('/o/oauth2/v2/auth');
  });

  it('inclui client_id, redirect_uri, resposta por código e state', () => {
    const url = build();
    expect(url.searchParams.get('client_id')).toBe('client-123.apps.googleusercontent.com');
    expect(url.searchParams.get('redirect_uri')).toBe('https://example.github.io/youtube-dark/oauth/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('state')).toBe('state-abc');
  });

  it('pede consentimento offline para receber refresh_token', () => {
    const url = build();
    expect(url.searchParams.get('access_type')).toBe('offline');
    expect(url.searchParams.get('prompt')).toContain('consent');
  });

  it('sempre mostra o seletor de contas (select_account)', () => {
    expect(build().searchParams.get('prompt')).toContain('select_account');
    // Sem login_hint: o Google não deve pré-selecionar a conta de login.
    expect(build().searchParams.has('login_hint')).toBe(false);
  });

  it('pede os escopos de identidade, upload e leitura do YouTube', () => {
    const scopes = String(build().searchParams.get('scope')).split(' ');
    expect(scopes).toEqual([...YOUTUBE_OAUTH_SCOPES]);
    expect(scopes).toContain('https://www.googleapis.com/auth/youtube.upload');
    expect(scopes).toContain('https://www.googleapis.com/auth/youtube.readonly');
  });

  it('mantém o state intacto mesmo com caracteres especiais', () => {
    const state = 'a b+c/d=ç';
    expect(build({ state }).searchParams.get('state')).toBe(state);
  });
});

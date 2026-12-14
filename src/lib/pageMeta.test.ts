import { describe, it, expect } from 'vitest';
import { getDocumentTitle, getPageTitle } from './pageMeta';
import { strings } from './strings';

describe('getPageTitle', () => {
  it.each([
    ['/', strings.pages.home],
    ['/projects', strings.pages.projects],
    ['/automation', strings.pages.automation],
    ['/scheduler', strings.pages.scheduler],
    ['/settings', strings.pages.settings],
    ['/oauth/callback', strings.pages.oauth],
    ['/project/abc', strings.pages.project],
    ['/project/abc/video/xyz/editor', strings.pages.videoEditor],
    ['/rota-inexistente', strings.pages.notFound],
  ])('%s → %s', (path, expected) => {
    expect(getPageTitle(path)).toBe(expected);
  });

  it('reconhece o editor mesmo com query string na rota', () => {
    expect(getPageTitle('/project/abc/video/xyz/editor')).toBe(strings.pages.videoEditor);
  });
});

describe('getDocumentTitle', () => {
  it('junta a página e a marca', () => {
    expect(getDocumentTitle('/projects')).toBe(`${strings.pages.projects} · ${strings.appName}`);
  });
});

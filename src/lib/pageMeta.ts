import { strings } from './strings';

/**
 * pageMeta — título da página a partir da rota.
 *
 * Fonte única para o <title> da aba e para qualquer breadcrumb futuro.
 * Rotas desconhecidas caem em "Página não encontrada" (o Layout ainda
 * renderiza o NotFound dentro do shell).
 */
export const getPageTitle = (pathname: string): string => {
  if (pathname === '/') return strings.pages.home;
  if (pathname === '/projects') return strings.pages.projects;
  if (pathname === '/automation') return strings.pages.automation;
  if (pathname === '/scheduler') return strings.pages.scheduler;
  if (pathname === '/settings') return strings.pages.settings;
  if (pathname === '/oauth/callback') return strings.pages.oauth;
  if (/^\/project\/[^/]+\/video\/[^/]+\/editor/.test(pathname)) return strings.pages.videoEditor;
  if (pathname.startsWith('/project/')) return strings.pages.project;
  return strings.pages.notFound;
};

/** Título completo da aba: "Página · DarkStream AI". */
export const getDocumentTitle = (pathname: string): string =>
  `${getPageTitle(pathname)} · ${strings.appName}`;

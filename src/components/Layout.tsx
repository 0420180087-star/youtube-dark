import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, Film, Calendar, Settings, Youtube, Zap, Menu, X, Bot, AlertTriangle } from 'lucide-react';
import { YoutubeReconnectBanner } from './YoutubeReconnectBanner';
import { useProjects } from '../context/ProjectContext';
import { supabase } from '../lib/supabaseClient';
import { strings } from '../lib/strings';

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { autoPilotStatus } = useProjects(); // Get auto pilot status

  const navItems = [
    { label: strings.nav.home, path: '/', icon: LayoutDashboard },
    { label: strings.nav.projects, path: '/projects', icon: Film },
    { label: strings.nav.scheduler, path: '/scheduler', icon: Calendar },
  ];

  // Título da aba do navegador por rota (orientação ao trocar de aba/voltar).
  useEffect(() => {
    const path = location.pathname;
    const page =
      path === '/' ? strings.pages.home
      : path === '/projects' ? strings.pages.projects
      : path === '/scheduler' ? strings.pages.scheduler
      : path === '/settings' ? strings.pages.settings
      : path === '/oauth/callback' ? strings.pages.oauth
      : /^\/project\/[^/]+\/video\/[^/]+\/editor/.test(path) ? strings.pages.videoEditor
      : path.startsWith('/project/') ? strings.pages.project
      : strings.pages.notFound;
    document.title = `${page} · DarkStream`;
  }, [location.pathname]);

  const toggleMenu = () => setIsMobileMenuOpen(!isMobileMenuOpen);

  // Fecha o menu mobile com Escape (acessibilidade de teclado).
  useEffect(() => {
    if (!isMobileMenuOpen) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setIsMobileMenuOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isMobileMenuOpen]);
  const isAutoPilotIdle = autoPilotStatus === 'Idle';
  const isAutoPilotDone = autoPilotStatus === 'Auto-Pilot Completo!';
  const isAutoPilotStandby = autoPilotStatus.startsWith('STANDBY');
  const isAutoPilotActive = !isAutoPilotIdle && !isAutoPilotDone && !isAutoPilotStandby;
  // Rótulo em português, sem o jargão cru do status interno.
  const autoPilotLabel = isAutoPilotIdle
    ? strings.nav.autopilotIdle
    : isAutoPilotDone
      ? strings.nav.autopilotDone
      : autoPilotStatus
          .replace(/^STANDBY:\s*/, `${strings.nav.autopilotError}: `)
          .replace(/^Auto-Pilot:\s*/, '')
          .replace(/^Iniciando Auto-Pilot:\s*/, `${strings.nav.autopilotStarting}: `);

  return (
    <div className="flex h-screen overflow-hidden bg-background font-sans text-foreground selection:bg-brand/30 selection:text-strong">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:fixed focus:left-3 focus:top-3 focus:z-[120] focus:rounded-lg focus:bg-brand-strong focus:px-4 focus:py-2 focus:font-bold focus:text-brand-foreground">
        {strings.common.skipToContent}
      </a>
      {/* Glow de fundo leve (radial gradients, sem blur pesado no mobile). */}
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 z-0 bg-page-glow"></div>

      {/* MOBILE HEADER */}
      <div className="fixed left-0 right-0 top-0 z-40 flex items-center justify-between border-b border-border bg-surface/90 p-4 backdrop-blur-md md:hidden">
        <div className="flex items-center gap-3">
          <div className="relative flex h-8 w-8 items-center justify-center rounded-lg bg-brand-gradient shadow-lg shadow-brand/20">
            <Youtube className="h-5 w-5 text-brand-foreground" />
          </div>
          <span className="font-display font-bold tracking-tight text-strong">{strings.brand.name}</span>
        </div>
        <button
          type="button"
          onClick={toggleMenu}
          aria-expanded={isMobileMenuOpen}
          aria-controls="menu-principal"
          aria-label={isMobileMenuOpen ? strings.nav.closeMenu : strings.nav.openMenu}
          className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-lg bg-secondary/50 p-2 text-muted-foreground transition-transform hover:text-foreground active:scale-95"
        >
          {isMobileMenuOpen ? <X aria-hidden="true" className="h-6 w-6" /> : <Menu aria-hidden="true" className="h-6 w-6" />}
        </button>
      </div>

      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-30 bg-background/80 backdrop-blur-sm md:hidden" onClick={() => setIsMobileMenuOpen(false)}></div>
      )}

      {/* SIDEBAR */}
      <aside id="menu-principal" aria-label={strings.nav.mainMenu} className={`
        fixed inset-y-0 left-0 z-40 w-72 bg-surface/95 backdrop-blur-xl md:static md:flex md:visible md:translate-x-0 md:pointer-events-auto md:flex-shrink-0 md:flex-col md:bg-surface/40 border-r border-border/60
        transform transition-[transform,visibility] duration-300 ease-in-out
        ${isMobileMenuOpen ? 'translate-x-0 visible' : '-translate-x-full invisible pointer-events-none'}
      `}>
        <div className="hidden items-center gap-3 p-8 md:flex">
          <div className="relative flex h-10 w-10 items-center justify-center rounded-xl bg-brand-gradient shadow-lg shadow-brand/20">
            <Youtube className="h-6 w-6 text-brand-foreground" />
          </div>
          <div>
            <p className="font-display text-xl font-bold leading-none tracking-tight text-strong">{strings.brand.name}</p>
            <span className="text-xs font-semibold uppercase tracking-widest text-brand">{strings.brand.tagline}</span>
          </div>
        </div>

        <div className="h-20 md:hidden"></div>

        <div className="mb-6 px-4">
            <div role="status" aria-live="polite" aria-label={`${strings.nav.autopilot}: ${autoPilotLabel}`} title={autoPilotLabel} className={`flex items-center justify-between gap-2 rounded-lg border p-3 transition-colors ${isAutoPilotActive ? 'border-brand/30 bg-brand/10' : isAutoPilotStandby ? 'border-warning/30 bg-warning/10' : 'border-border/70 bg-secondary/50'}`}>
                <div className="flex items-center gap-2 overflow-hidden">
                    <div aria-hidden="true" className={`h-2.5 w-2.5 flex-shrink-0 rounded-full ${isAutoPilotActive ? 'animate-pulse bg-brand' : isAutoPilotStandby ? 'bg-warning' : 'bg-subtle'}`}></div>
                    <span className="truncate text-sm text-muted-foreground"><span className="font-semibold text-foreground">{strings.nav.autopilot}:</span> {autoPilotLabel}</span>
                </div>
                {isAutoPilotActive ? <Bot aria-hidden="true" className="h-4 w-4 flex-shrink-0 animate-bounce text-brand" /> : <Zap aria-hidden="true" className={`h-4 w-4 flex-shrink-0 ${isAutoPilotStandby ? 'text-warning' : 'text-subtle'}`} />}
            </div>
        </div>

        <nav aria-label={strings.nav.navigation} className="flex-1 space-y-1.5 px-4">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path || (item.path === '/projects' && location.pathname.includes('/project/'));
            return (
              <Link
                key={item.path}
                to={item.path}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setIsMobileMenuOpen(false)}
                className={`group relative flex min-h-[48px] items-center space-x-3 overflow-hidden rounded-xl px-4 py-3.5 transition-all duration-200 ${
                  isActive
                    ? 'border border-brand/20 bg-brand/10 text-foreground shadow-inner shadow-brand/10'
                    : 'border border-transparent text-muted-foreground hover:bg-secondary/50 hover:text-strong'
                }`}
              >
                {isActive && <div className="absolute bottom-0 left-0 top-0 w-1 rounded-r-full bg-brand"></div>}
                <item.icon className={`h-5 w-5 transition-colors ${isActive ? 'text-brand' : 'text-subtle group-hover:text-muted-foreground'}`} />
                <span className="font-medium tracking-wide">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="border-t border-border/60 p-4">
          <Link
            to="/settings"
            aria-current={location.pathname === '/settings' ? 'page' : undefined}
            onClick={() => setIsMobileMenuOpen(false)}
            className={`group flex min-h-[48px] w-full items-center space-x-3 rounded-xl px-4 py-3 transition-all ${location.pathname === '/settings' ? 'border border-brand/20 bg-secondary text-foreground' : 'border border-transparent text-muted-foreground hover:bg-secondary/50 hover:text-foreground'}`}
          >
            <Settings className={`h-5 w-5 transition-transform duration-500 ${location.pathname === '/settings' ? 'rotate-90 text-brand' : 'group-hover:rotate-90'}`} />
            <span className="font-medium">{strings.nav.settings}</span>
          </Link>
        </div>
      </aside>

      <main id="conteudo" tabIndex={-1} className="relative flex-1 overflow-y-auto scroll-smooth pt-16 outline-none md:pt-0">
        {!supabase && (
          <div className="flex items-center gap-2 border-b border-warning/30 bg-warning/10 px-4 py-2.5 text-sm text-warning md:px-8">
            <AlertTriangle className="h-4 w-4 flex-shrink-0" />
            <span>{strings.layout.cloudOffline}</span>
          </div>
        )}
        <YoutubeReconnectBanner />
        <div className="max-w-7xl mx-auto p-4 md:p-8 lg:p-10 pb-24 md:pb-8">
            {children}
        </div>
      </main>
    </div>
  );
};

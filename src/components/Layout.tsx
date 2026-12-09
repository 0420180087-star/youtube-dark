import React, { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { LayoutDashboard, Film, Calendar, Settings, Youtube, Zap, Menu, X, Bot, AlertTriangle } from 'lucide-react';
import { YoutubeReconnectBanner } from './YoutubeReconnectBanner';
import { useProjects } from '../context/ProjectContext';
import { supabase } from '../lib/supabaseClient';

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const location = useLocation();
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const { autoPilotStatus } = useProjects(); // Get auto pilot status

  const navItems = [
    { label: 'Início', path: '/', icon: LayoutDashboard },
    { label: 'Projetos', path: '/projects', icon: Film },
    { label: 'Agendador', path: '/scheduler', icon: Calendar },
  ];

  // Título da aba do navegador por rota (orientação ao trocar de aba/voltar).
  useEffect(() => {
    const path = location.pathname;
    const page =
      path === '/' ? 'Início'
      : path === '/projects' ? 'Projetos'
      : path === '/scheduler' ? 'Agendador'
      : path === '/settings' ? 'Configurações'
      : path === '/oauth/callback' ? 'Conectando ao YouTube'
      : /^\/project\/[^/]+\/video\/[^/]+\/editor/.test(path) ? 'Editor de vídeo'
      : path.startsWith('/project/') ? 'Projeto'
      : 'Página não encontrada';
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
    ? 'Parado'
    : isAutoPilotDone
      ? 'Concluído'
      : autoPilotStatus
          .replace(/^STANDBY:\s*/, 'Pausado por erro: ')
          .replace(/^Auto-Pilot:\s*/, '')
          .replace(/^Iniciando Auto-Pilot:\s*/, 'Iniciando: ');

  return (
    <div className="flex h-screen bg-[#020617] text-slate-200 overflow-hidden font-sans selection:bg-orange-500/30 selection:text-orange-200">
      <a href="#conteudo" className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[120] focus:bg-orange-600 focus:text-white focus:px-4 focus:py-2 focus:rounded-lg focus:font-bold">
        Pular para o conteúdo
      </a>
      {/* Optimized Background: Using Radial Gradients instead of heavy Blur filters for Mobile Performance */}
      <div 
        className="fixed inset-0 pointer-events-none z-0" 
        style={{
            background: `
                radial-gradient(circle at 0% 0%, rgba(124, 45, 18, 0.08) 0%, transparent 40%),
                radial-gradient(circle at 100% 100%, rgba(120, 53, 15, 0.08) 0%, transparent 40%)
            `
        }}
      ></div>

      {/* MOBILE HEADER */}
      <div className="md:hidden fixed top-0 left-0 right-0 z-40 bg-slate-900/90 backdrop-blur-md border-b border-slate-800 p-4 flex items-center justify-between">
        <div className="flex items-center gap-3">
          <div className="relative flex items-center justify-center w-8 h-8 bg-gradient-to-br from-orange-600 to-amber-600 rounded-lg shadow-lg shadow-orange-500/20">
            <Youtube className="w-5 h-5 text-white" />
          </div>
          <span className="font-bold tracking-tight text-white">DarkStream</span>
        </div>
        <button
          type="button"
          onClick={toggleMenu}
          aria-expanded={isMobileMenuOpen}
          aria-controls="menu-principal"
          aria-label={isMobileMenuOpen ? 'Fechar menu' : 'Abrir menu'}
          className="min-h-[44px] min-w-[44px] flex items-center justify-center p-2 text-slate-300 hover:text-white bg-slate-800/50 rounded-lg active:scale-95 transition-transform"
        >
          {isMobileMenuOpen ? <X aria-hidden="true" className="w-6 h-6" /> : <Menu aria-hidden="true" className="w-6 h-6" />}
        </button>
      </div>

      {isMobileMenuOpen && (
        <div className="fixed inset-0 z-30 bg-black/60 backdrop-blur-sm md:hidden" onClick={() => setIsMobileMenuOpen(false)}></div>
      )}

      {/* SIDEBAR */}
      <aside id="menu-principal" aria-label="Menu principal" className={`
        fixed inset-y-0 left-0 z-40 w-72 bg-slate-900/95 md:bg-slate-900/40 backdrop-blur-xl border-r border-slate-800/60 
        transform transition-[transform,visibility] duration-300 ease-in-out md:translate-x-0 md:visible md:pointer-events-auto md:static md:flex flex-col flex-shrink-0
        ${isMobileMenuOpen ? 'translate-x-0 visible' : '-translate-x-full invisible pointer-events-none'}
      `}>
        <div className="p-8 flex items-center gap-3 hidden md:flex">
          <div className="relative flex items-center justify-center w-10 h-10 bg-gradient-to-br from-orange-600 to-amber-600 rounded-xl shadow-lg shadow-orange-500/20">
            <Youtube className="w-6 h-6 text-white" />
          </div>
          <div>
            <p className="text-xl font-bold tracking-tight text-white leading-none">DarkStream</p>
            <span className="text-xs uppercase tracking-widest text-orange-400 font-semibold">Automação com IA</span>
          </div>
        </div>

        <div className="h-20 md:hidden"></div>

        <div className="px-4 mb-6">
            <div role="status" aria-live="polite" aria-label={`Status do piloto automático: ${autoPilotLabel}`} title={autoPilotLabel} className={`border rounded-lg p-3 flex items-center justify-between gap-2 transition-colors ${isAutoPilotActive ? 'bg-orange-500/10 border-orange-500/30' : isAutoPilotStandby ? 'bg-amber-500/10 border-amber-500/30' : 'bg-slate-800/50 border-slate-700/50'}`}>
                <div className="flex items-center gap-2 overflow-hidden">
                    <div aria-hidden="true" className={`w-2.5 h-2.5 rounded-full flex-shrink-0 ${isAutoPilotActive ? 'bg-orange-500 animate-pulse' : isAutoPilotStandby ? 'bg-amber-500' : 'bg-slate-500'}`}></div>
                    <span className="text-sm text-slate-300 truncate"><span className="font-semibold text-slate-200">Piloto automático:</span> {autoPilotLabel}</span>
                </div>
                {isAutoPilotActive ? <Bot aria-hidden="true" className="w-4 h-4 flex-shrink-0 text-orange-500 animate-bounce" /> : <Zap aria-hidden="true" className={`w-4 h-4 flex-shrink-0 ${isAutoPilotStandby ? 'text-amber-500' : 'text-slate-500'}`} />}
            </div>
        </div>

        <nav aria-label="Navegação principal" className="flex-1 px-4 space-y-1.5">
          {navItems.map((item) => {
            const isActive = location.pathname === item.path || (item.path === '/projects' && location.pathname.includes('/project/'));
            return (
              <Link
                key={item.path}
                to={item.path}
                aria-current={isActive ? 'page' : undefined}
                onClick={() => setIsMobileMenuOpen(false)}
                className={`group flex min-h-[48px] items-center space-x-3 px-4 py-3.5 rounded-xl transition-all duration-200 relative overflow-hidden ${
                  isActive 
                    ? 'bg-orange-600/10 text-white shadow-inner shadow-orange-500/10 border border-orange-500/20' 
                    : 'text-slate-400 hover:text-slate-100 hover:bg-slate-800/50 border border-transparent'
                }`}
              >
                {isActive && <div className="absolute left-0 top-0 bottom-0 w-1 bg-orange-500 rounded-r-full"></div>}
                <item.icon className={`w-5 h-5 transition-colors ${isActive ? 'text-orange-400' : 'text-slate-500 group-hover:text-slate-300'}`} />
                <span className="font-medium tracking-wide">{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800/60">
          <Link
            to="/settings"
            aria-current={location.pathname === '/settings' ? 'page' : undefined}
            onClick={() => setIsMobileMenuOpen(false)}
            className={`flex min-h-[48px] items-center space-x-3 px-4 py-3 w-full rounded-xl group transition-all ${location.pathname === '/settings' ? 'bg-slate-800 text-white border border-orange-500/20' : 'text-slate-400 hover:text-white hover:bg-slate-800/50 border border-transparent'}`}
          >
            <Settings className={`w-5 h-5 transition-transform duration-500 ${location.pathname === '/settings' ? 'rotate-90 text-orange-400' : 'group-hover:rotate-90'}`} />
            <span className="font-medium">Configurações</span>
          </Link>
        </div>
      </aside>

      <main id="conteudo" tabIndex={-1} className="flex-1 overflow-y-auto relative scroll-smooth pt-16 md:pt-0 outline-none">
        {!supabase && (
          <div className="bg-amber-500/10 border-b border-amber-500/30 text-amber-200 text-sm px-4 md:px-8 py-2.5 flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 flex-shrink-0" />
            <span>
              A nuvem não está conectada neste ambiente: seus projetos ficam salvos só neste navegador e a conexão com o YouTube está desativada. Para ativar, é preciso configurar a conexão nas configurações de publicação do site.
            </span>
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

import React, { useEffect, useRef } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CalendarDays, PanelsTopLeft, Settings, Workflow, AudioLines } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { getDocumentTitle } from '../lib/pageMeta';
import { strings } from '../lib/strings';
import { supabase } from '../lib/supabaseClient';
import { YoutubeReconnectBanner } from './YoutubeReconnectBanner';

const links = [
  { path: '/projects', label: strings.nav.projects, icon: PanelsTopLeft },
  { path: '/scheduler', label: strings.nav.scheduler, icon: CalendarDays },
  { path: '/automation', label: strings.nav.automation, icon: Workflow },
  { path: '/settings', label: strings.nav.settings, icon: Settings },
];

export function Layout({ children }: { children: React.ReactNode }) {
  const { pathname } = useLocation();
  const { user } = useAuth();
  const main = useRef<HTMLElement>(null);
  useEffect(() => {
    document.title = getDocumentTitle(pathname);
    main.current?.scrollTo?.(0, 0);
  }, [pathname]);
  const active = pathname === '/' || pathname.startsWith('/project/') ? '/projects' : pathname;
  return <div className="ds-shell">
    <a href="#conteudo" className="sr-only focus:not-sr-only focus:fixed focus:z-[120] focus:bg-background focus:p-4">{strings.common.skipToContent}</a>
    <aside aria-label={strings.nav.mainMenu} className="ds-sidebar">
      <Link to="/projects" className="ds-logo">
        <span><AudioLines aria-hidden="true" /></span>{strings.brand.name}
      </Link>
      <nav aria-label={strings.nav.navigation} className="ds-nav">
        {links.map(({ path, label, icon: Icon }) =>
          <Link key={path} to={path} aria-current={active === path ? 'page' : undefined}>
            <Icon size={19} aria-hidden="true" />{label}
          </Link>)}
      </nav>
      <Link to="/settings?tab=account" className="ds-profile" aria-label={strings.settings.account}>
        {user?.picture ? <img alt="" referrerPolicy="no-referrer" src={user.picture} /> : <span>{user?.name?.[0]}</span>}
        <b className="truncate">{user?.name || strings.settings.account}</b>
      </Link>
    </aside>
    <main ref={main} id="conteudo" tabIndex={-1} className="min-w-0 flex-1 overflow-y-auto outline-none">
      {!supabase && <p role="alert" className="bg-warning/10 p-3 text-sm text-warning">{strings.layout.cloudOffline}</p>}
      <YoutubeReconnectBanner />
      <div className="ds-content">{children}</div>
    </main>
  </div>;
}

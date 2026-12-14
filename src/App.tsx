import React, { Suspense } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { ProjectProvider } from './context/ProjectContext';
import { AuthProvider } from './context/AuthContext';
import { Layout } from './components/Layout';
import { RequireOwner } from './components/RequireOwner';
import { ErrorBoundary } from './components/ErrorBoundary';
import { Loader2 } from 'lucide-react';
import { strings } from './lib/strings';

const Login = React.lazy(() => import('./pages/Login').then(module => ({ default: module.Login })));
const ProjectEditor = React.lazy(() => import('./pages/ProjectEditor').then(module => ({ default: module.ProjectEditor })));
const ProjectHub = React.lazy(() => import('./pages/ProjectHub').then(module => ({ default: module.ProjectHub })));
const Automation = React.lazy(() => import('./pages/Scheduler').then(module => ({ default: module.Automation })));
const Scheduler = React.lazy(() => import('./pages/Scheduler').then(module => ({ default: module.Scheduler })));
const ProjectsList = React.lazy(() => import('./pages/ProjectsList').then(module => ({ default: module.ProjectsList })));
const Settings = React.lazy(() => import('./pages/Settings').then(module => ({ default: module.Settings })));
const OAuthCallback = React.lazy(() => import('./pages/OAuthCallback').then(module => ({ default: module.OAuthCallback })));
const NotFound = React.lazy(() => import('./pages/NotFound'));
const Toaster = React.lazy(() =>
  import('./components/ui/toaster').then(module => ({ default: module.Toaster })),
);

const PageLoader = () => (
  <div role="status" aria-live="polite" className="flex h-full w-full flex-col items-center justify-center gap-3 py-16 text-muted-foreground">
    <Loader2 aria-hidden="true" className="h-8 w-8 animate-spin text-brand" />
    <span className="text-sm">{strings.common.loading}</span>
  </div>
);

const App: React.FC = () => {
  return (
    <AuthProvider>
      <ProjectProvider>
        <BrowserRouter basename={import.meta.env.VITE_BASE_URL || '/'}>
          <ErrorBoundary>
            <Suspense fallback={<PageLoader />}>
              <Routes>
                <Route path="/entrar" element={<Login />} />

                {/* Callback do OAuth do YouTube: tela cheia, mas só para o dono. */}
                <Route
                  path="/oauth/callback"
                  element={
                    new URLSearchParams(window.location.search).get('state')?.startsWith('panel.') ? <Login /> : <RequireOwner>
                      <OAuthCallback />
                    </RequireOwner>
                  }
                />

                {/* Todo o app fica atrás do dono; sem sessão cai em /entrar. */}
                <Route
                  path="*"
                  element={
                    <RequireOwner>
                      <Layout>
                        <Suspense fallback={<PageLoader />}>
                          <Routes>
                            <Route path="/" element={<ProjectsList />} />
                            <Route path="/project/:id" element={<ProjectHub />} />
                            <Route path="/project/:projectId/video/:videoId/editor" element={<ProjectEditor />} />
                            <Route path="/projects" element={<ProjectsList />} />
                            <Route path="/automation" element={<Automation />} />
                            <Route path="/scheduler" element={<Scheduler />} />
                            <Route path="/settings" element={<Settings />} />
                            <Route path="*" element={<NotFound />} />
                          </Routes>
                        </Suspense>
                      </Layout>
                    </RequireOwner>
                  }
                />
              </Routes>
            </Suspense>
          </ErrorBoundary>
          <Suspense fallback={null}>
            <Toaster />
          </Suspense>
        </BrowserRouter>
      </ProjectProvider>
    </AuthProvider>
  );
};

export default App;

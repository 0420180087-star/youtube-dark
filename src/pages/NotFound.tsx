import { useEffect } from "react";
import { Link, useLocation } from "react-router-dom";
import { Compass } from "lucide-react";
import { strings } from "../lib/strings";

/**
 * NotFound — dentro do shell do app (Layout), em pt-BR e com tokens do design
 * system. Usa <Link> (e não <a href="/">) para respeitar o basename do GitHub
 * Pages e voltar ao painel sem sair do app.
 */
const NotFound = () => {
  const location = useLocation();

  useEffect(() => {
    console.error("404 Error: rota inexistente:", location.pathname);
  }, [location.pathname]);

  return (
    <div className="flex min-h-[60vh] items-center justify-center px-2 py-10">
      <div className="surface-card w-full max-w-md p-8 text-center">
        <span className="mx-auto mb-5 flex h-12 w-12 items-center justify-center rounded-xl bg-brand/10 text-brand">
          <Compass aria-hidden="true" className="h-6 w-6" />
        </span>
        <p className="font-display text-sm font-bold uppercase tracking-[0.3em] text-brand">
          {strings.notFound.code}
        </p>
        <h1 className="mt-2 text-2xl font-bold text-strong">{strings.notFound.title}</h1>
        <p className="mt-2 text-sm text-muted-foreground">{strings.notFound.body}</p>
        <Link
          to="/"
          className="mt-6 inline-flex min-h-[44px] items-center justify-center rounded-lg bg-brand px-5 py-2.5 text-sm font-semibold text-brand-foreground transition-colors hover:bg-brand-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-brand"
        >
          {strings.notFound.back}
        </Link>
      </div>
    </div>
  );
};

export default NotFound;

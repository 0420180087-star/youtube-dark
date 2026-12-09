import { Link } from "react-router-dom";
import { Compass, FolderOpen, Home } from "lucide-react";

const NotFound = () => {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-4">
      <div className="w-full max-w-md rounded-3xl border border-slate-800 bg-slate-900/50 p-8 text-center shadow-2xl shadow-black/40">
        <div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full border border-orange-500/20 bg-orange-500/10">
          <Compass aria-hidden="true" className="h-8 w-8 text-orange-400" />
        </div>
        <p className="text-sm font-bold uppercase tracking-widest text-orange-400">Erro 404</p>
        <h1 className="mt-2 text-3xl font-bold text-white">Página não encontrada</h1>
        <p className="mt-3 text-slate-300">
          O endereço pode ter mudado ou o link está incompleto. Volte para o início ou abra seus projetos.
        </p>
        <div className="mt-7 flex flex-col gap-3 sm:flex-row">
          <Link
            to="/"
            className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl bg-orange-600 px-5 py-3 font-bold text-white transition-colors hover:bg-orange-500"
          >
            <Home aria-hidden="true" className="h-5 w-5" /> Ir para o início
          </Link>
          <Link
            to="/projects"
            className="flex min-h-[48px] flex-1 items-center justify-center gap-2 rounded-xl border border-slate-700 px-5 py-3 font-bold text-slate-200 transition-colors hover:bg-slate-800"
          >
            <FolderOpen aria-hidden="true" className="h-5 w-5" /> Ver projetos
          </Link>
        </div>
      </div>
    </div>
  );
};

export default NotFound;

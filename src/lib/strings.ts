/**
 * strings.ts — textos da interface em pt-BR.
 *
 * Regra do projeto: a UI não escreve texto solto nos componentes; tudo que é
 * copy fica aqui para manter o português consistente e facilitar revisão.
 */
export const strings = {
  appName: 'DarkStream AI',

  brand: {
    name: 'DarkStream',
    fullName: 'DarkStream AI',
    tagline: 'Automação com IA',
  },

  common: {
    loading: 'Carregando…',
    skipToContent: 'Pular para o conteúdo',
    retry: 'Tentar novamente',
    reload: 'Recarregar',
    cancel: 'Cancelar',
    save: 'Salvar',
    close: 'Fechar',
    clearSearch: 'Limpar busca',
  },

  errorBoundary: {
    title: 'Algo deu errado nesta tela',
    body: 'A página encontrou um erro inesperado. Seus dados continuam salvos; recarregue para continuar.',
    home: 'Voltar ao início',
  },

  feedback: {
    projectDeleted: (title: string) => `Projeto “${title}” excluído.`,
  },

  nav: {
    mainMenu: 'Menu principal',
    navigation: 'Navegação principal',
    home: 'Início',
    projects: 'Projetos',
    scheduler: 'Agendador',
    settings: 'Configurações',
    openMenu: 'Abrir menu',
    closeMenu: 'Fechar menu',
    autopilot: 'Piloto automático',
    autopilotIdle: 'Parado',
    autopilotDone: 'Concluído',
    autopilotError: 'Pausado por erro',
    autopilotStarting: 'Iniciando',
  },

  pages: {
    home: 'Início',
    projects: 'Projetos',
    scheduler: 'Agendador',
    settings: 'Configurações',
    oauth: 'Conectando ao YouTube',
    videoEditor: 'Editor de vídeo',
    project: 'Projeto',
    notFound: 'Página não encontrada',
  },

  notFound: {
    code: '404',
    title: 'Página não encontrada',
    body: 'O endereço que você abriu não existe neste app.',
    back: 'Voltar ao início',
  },

  layout: {
    cloudOffline:
      'A nuvem não está conectada neste ambiente: seus projetos ficam salvos só neste navegador e a conexão com o YouTube está desativada. Para ativar, é preciso configurar a conexão nas configurações de publicação do site.',
  },

  projects: {
    title: 'Projetos',
    description: 'Seus canais e temas de conteúdo, um projeto para cada um.',
    newProject: 'Novo projeto',
    searchLabel: 'Buscar projetos',
    searchPlaceholder: 'Buscar projeto pelo nome ou descrição...',
    sortLabel: 'Ordenar por',
    sortRecent: 'Atividade recente',
    sortName: 'Nome (A–Z)',
    sortVideos: 'Mais vídeos',
    count: (total: number) => `${total} projeto(s)`,
    countFiltered: (shown: number, total: number, query: string) =>
      `${shown} de ${total} projeto(s) para “${query}”`,
    emptyTitle: 'Nenhum projeto ainda',
    emptyBody: 'Crie seu primeiro projeto (tema do canal) para começar a organizar e gerar vídeos.',
    emptySearchTitle: (query: string) => `Nada encontrado para “${query}”`,
    emptySearchBody: 'Confira a escrita ou limpe a busca para ver todos os projetos.',
    deleteTitle: 'Excluir projeto?',
    deleteBody: (title: string) =>
      `Tem certeza que deseja excluir o projeto “${title}”? Esta ação é irreversível e excluirá permanentemente todos os vídeos e dados associados.`,
    deleteConfirm: 'Excluir projeto',
    loading: 'Carregando projetos…',
  },

  dashboard: {
    title: 'Painel do',
    titleAccent: 'Criador',
    subtitle: 'Gerencie seus canais do YouTube: crie projetos por tema e gere vídeos para cada um deles.',
    newProject: 'Novo projeto',
    loading: 'Carregando seus projetos…',
    emptyTitle: 'Nenhum projeto ainda',
    emptyBody: 'Crie um projeto (tema do canal) para começar a gerar vídeos.',
    emptyAction: 'Criar primeiro projeto',
    recentTitle: 'Projetos com atividade recente',
    seeAll: 'Ver todos',
  },

  scheduler: {
    title: 'Calendário & Automação',
    description: 'Veja os uploads agendados e acompanhe a geração automática dos seus projetos.',
    legend: 'Agendado (é o que a grade mostra)',
  },

  editor: {
    scheduleLabel: 'Agendar (opcional)',
    scheduleHint: 'Horário de Brasília (GMT-3).',
  },

  settings: {
    description:
      'Gerencie conta, chaves e agentes. Algumas coisas salvam na hora (está escrito em cada seção); o resto grava no botão Salvar, fixo no fim da tela.',
  },

  login: {
    title: 'Entrar no DarkStream',
    subtitle: 'Automação de vídeos com IA — acesso restrito ao dono da conta.',
    googleButton: 'Entrar com Google',
    checking: 'Verificando acesso…',
    sessionChecking: 'Carregando sessão…',
    deniedTitle: 'Conta não autorizada',
    deniedBody: 'Esta conta Google não é a dona do DarkStream. Saia e entre com a conta autorizada.',
    errorTitle: 'Não foi possível verificar o acesso',
    errorBody: 'Confira a conexão e tente novamente.',
    retry: 'Tentar novamente',
    logout: 'Sair e entrar com outra conta',
    clientIdLabel: 'Google Client ID',
    clientIdSave: 'Salvar Client ID',
    clientIdHelp: 'Só é necessário configurar uma vez neste navegador.',
    footer: 'Somente a conta autorizada consegue acessar o painel.',
  },

  ownerGate: {
    checkingSession: 'Carregando sessão…',
    checkingAccess: 'Verificando acesso…',
    deniedTitle: 'Acesso restrito',
    deniedBody: 'A conta logada não é a dona deste DarkStream.',
    errorTitle: 'Falha ao verificar o acesso',
    errorBody: 'Nada foi liberado. Confira a conexão e tente novamente.',
    retry: 'Tentar novamente',
    logout: 'Sair',
  },
} as const;

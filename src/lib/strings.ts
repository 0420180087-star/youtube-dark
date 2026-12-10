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
    cancel: 'Cancelar',
    save: 'Salvar',
    close: 'Fechar',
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

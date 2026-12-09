import React, { useState, useEffect } from 'react';
import { Link } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { encryptData, decryptData } from '../services/securityService';
import { supabase } from '../lib/supabaseClient';
import { Settings as SettingsIcon, User, Key, Shield, LogOut, Save, CheckCircle, RefreshCw, AlertTriangle, Trash2, Youtube, LogIn, Copy, ExternalLink, Plus, X, Link2, Activity, Cloud, CloudOff } from 'lucide-react';
import { getKeyStatus, clearExhaustedKeys } from '../services/geminiService';
import { getUserSettings, saveUserSettings, renewGoogleToken } from '../services/userDataService';
import { sendKeysToAutomation, getKeyDropStatus } from '../services/keyDropService';
import { LocalAgentsPanel } from '../components/LocalAgentsPanel';
import { AutomationTestPanel } from '../components/AutomationTestPanel';

type CloudSyncState = 'unknown' | 'checking' | 'synced' | 'pending' | 'local_only' | 'error';

export const Settings: React.FC = () => {
    const { user, login, logout, googleClientId, setGoogleClientId, isLoading: isAuthLoading, youtubeChannel, disconnectYoutube } = useAuth();
    
    // Storage keys
    const singleKeyStorageKey = user?.email ? `ds_api_key_${user.email}` : 'ds_api_key';
    const multiKeyStorageKey = user?.email ? `ds_api_keys_list_${user.email}` : 'ds_api_keys_list';

    // State
    const [apiKeys, setApiKeys] = useState<string[]>([]);
    const [pexelsKey, setPexelsKey] = useState('');
    const [newKeyInput, setNewKeyInput] = useState('');
    const [clientIdInput, setClientIdInput] = useState('');
    const [isSaving, setIsSaving] = useState(false);
    const [saveSuccess, setSaveSuccess] = useState(false);
    const [hasEnvKey, setHasEnvKey] = useState(false);
    const [cloudSync, setCloudSync] = useState<CloudSyncState>('unknown');
    const cloudMessageRef = React.useRef('');
    const [cloudMessage, setCloudMessageState] = useState('');
    const setCloudMessage = (m: string) => { cloudMessageRef.current = m; setCloudMessageState(m); };
    const [isSyncing, setIsSyncing] = useState(false);
    // Feedback inline (substitui alert): cada mensagem mora perto da ação.
    const [keyFeedback, setKeyFeedback] = useState<{ ok: boolean; text: string } | null>(null);
    const [saveFeedback, setSaveFeedback] = useState<{ ok: boolean; text: string } | null>(null);
    const [copyFeedback, setCopyFeedback] = useState('');
    const [confirmRemoveKeyIdx, setConfirmRemoveKeyIdx] = useState<number | null>(null);
    const [confirmDisconnect, setConfirmDisconnect] = useState(false);
    const [confirmClientIdSave, setConfirmClientIdSave] = useState(false);
    // Linha de base da chave Pexels já salva, para o "alterações não salvas"
    // da barra fixa dizer a verdade (Gemini adiciona/remove na hora; Pexels e
    // Client ID só gravam no botão Salvar).
    const [savedPexelsKey, setSavedPexelsKey] = useState('');

    const currentOrigin = typeof window !== 'undefined' ? window.location.origin : '';

    /**
     * Envia as chaves para a nuvem (tabela user_settings via edge function
     * user-data) e LÊ DE VOLTA para confirmar. Só marca "synced" quando a
     * leitura confirma que a automação vai encontrar a chave.
     */
    const [cloudInfo, setCloudInfo] = useState<{ email: string; count: number; updatedAt: string | null } | null>(null);
    const [isTesting, setIsTesting] = useState(false);

    /** Mesma leitura que o runner do GitHub faz: quantas chaves existem na nuvem e para qual e-mail. */
    const testWhatAutomationSees = async () => {
        if (!user?.email) return;
        setIsTesting(true);
        try {
            const data = await getUserSettings();
            const count = Array.isArray(data.gemini_api_keys) ? data.gemini_api_keys.length : 0;
            const appEmail = user.email.trim().toLowerCase();
            const cloudEmail = (data.email || appEmail).toLowerCase();
            setCloudInfo({ email: cloudEmail, count, updatedAt: data.updated_at || null });
            if (cloudEmail !== appEmail) {
                setCloudSync('error');
                setCloudMessage(`A nuvem respondeu pela conta ${cloudEmail}; a automação procura em ${appEmail}.`);
            } else if (count === 0) {
                setCloudSync('local_only');
                setCloudMessage(`A automação procura em ${appEmail} e encontra 0 chaves. Clique em "Entrar novamente e sincronizar".`);
            } else {
                setCloudSync('synced');
                setCloudMessage('');
            }
        } catch (e: any) {
            setCloudSync('error');
            setCloudMessage(`Não foi possível consultar a nuvem: ${e?.message || e}. Se aparecer "Failed to fetch" ou HTTP 404, a função de salvar chaves (user-data) não está publicada.`);
        } finally {
            setIsTesting(false);
        }
    };

    const [dropStatus, setDropStatus] = useState<{ detail: string; at: string } | null>(null);
    useEffect(() => {
        if (user?.email) getKeyDropStatus(user.email).then(setDropStatus).catch(() => {});
    }, [user?.email]);

    /**
     * Caminho 1: função de nuvem user-data (instantâneo, quando publicada).
     * Caminho 2 (sempre que o 1 falhar): pacote cifrado que a própria
     * automação do GitHub abre e aplica — não depende de nenhuma função.
     */
    const syncToCloud = async (keys: string[], pexels: string | null, interactive = false): Promise<boolean> => {
        const viaFunction = await syncViaFunction(keys, pexels, interactive);
        if (viaFunction || !user?.email || keys.length === 0) return viaFunction;
        const previousMsg = cloudMessageRef.current;
        setIsSyncing(true);
        try {
            const drop = await sendKeysToAutomation(user.email, keys, pexels && pexels.trim() ? pexels.trim() : null);
            if (drop.ok) {
                setCloudSync('pending');
                setCloudMessage(drop.message);
                return true;
            }
            setCloudSync('error');
            setCloudMessage(`${drop.message}${previousMsg ? ` (função de nuvem: ${previousMsg})` : ''}`);
            return false;
        } catch (e: any) {
            setCloudSync('error');
            setCloudMessage(`Falha ao enviar as chaves para a automação: ${e?.message || e}`);
            return false;
        } finally {
            setIsSyncing(false);
        }
    };

    const syncViaFunction = async (keys: string[], pexels: string | null, interactive = false): Promise<boolean> => {
        if (!supabase || !user?.email) {
            setCloudSync('local_only');
            setCloudMessage('Sem conexão com a nuvem — a automação não verá estas chaves.');
            return false;
        }
        setIsSyncing(true);
        setCloudSync('checking');
        setCloudMessage('');
        try {
            const appEmail = user.email.trim().toLowerCase();
            if (interactive) await renewGoogleToken(true, appEmail);
            await saveUserSettings(keys, pexels && pexels.trim() ? pexels.trim() : null);
            const check = await getUserSettings();
            const savedKeys = Array.isArray(check.gemini_api_keys) ? check.gemini_api_keys : [];
            const cloudEmail = (check.email || '').toLowerCase();
            setCloudInfo({ email: cloudEmail || appEmail, count: savedKeys.length, updatedAt: check.updated_at || null });
            if (cloudEmail && cloudEmail !== appEmail) {
                setCloudSync('error');
                setCloudMessage(`As chaves foram gravadas na conta Google ${cloudEmail}, mas seus projetos pertencem a ${appEmail} — é lá que a automação procura. Clique em "Entrar novamente e sincronizar" e escolha ${appEmail}.`);
                return false;
            }
            if (keys.length > 0 && savedKeys.length === 0) {
                setCloudSync('error');
                setCloudMessage('O banco respondeu, mas voltou sem chaves. Rode supabase/bootstrap.sql e tente de novo.');
                return false;
            }
            setCloudSync('synced');
            setCloudMessage('');
            return true;
        } catch (e: any) {
            const msg = String(e?.message || e);
            setCloudSync(/sessão do google|HTTP 401/i.test(msg) ? 'local_only' : 'error');
            setCloudMessage(msg);
            return false;
        } finally {
            setIsSyncing(false);
        }
    };
    
    useEffect(() => {
        // Check for environment keys
        // Direct access allows Vite's 'define' to replace these strings during build
        const k1 = import.meta.env.VITE_GEMINI_API_KEY;
        const k2 = import.meta.env.VITE_API_KEY;
        const envKey = (k1 && k1.length > 20) || (k2 && k2.length > 20);
        setHasEnvKey(!!envKey);

        // 1. Load Keys (Async Decryption)
        const loadKeys = async () => {
            // Try loading new list format
            const storedListEnc = localStorage.getItem(multiKeyStorageKey);
            if (storedListEnc) {
                try {
                    const decrypted = await decryptData(storedListEnc);
                    const parsed = JSON.parse(decrypted);
                    if (Array.isArray(parsed)) {
                        setApiKeys(parsed);
                        return;
                    }
                } catch (e) {}
            }

            // Fallback: Check for old single key format and migrate
            const singleKeyEnc = localStorage.getItem(singleKeyStorageKey) || localStorage.getItem('ds_api_key');
            if (singleKeyEnc) {
                try {
                    const decrypted = await decryptData(singleKeyEnc);
                    setApiKeys([decrypted]);
                } catch(e) {}
            }
        };

        loadKeys();
        
        // Load Pexels Key
        const loadPexels = async () => {
            const stored = localStorage.getItem('ds_pexels_api_key');
            if (stored) {
                try {
                    const decrypted = await decryptData(stored);
                    setPexelsKey(decrypted);
                    setSavedPexelsKey(decrypted.trim());
                } catch (e) {}
            }
        };
        loadPexels();

        // Pull cloud copy (overrides local if found) so chaves seguem o usuário entre dispositivos
        // e ficam disponíveis para o runner do GitHub Actions. O resultado desta
        // leitura é a ÚNICA fonte de verdade do selo "salva na nuvem".
        const loadFromCloud = async () => {
            if (!supabase || !user?.email) {
                setCloudSync('local_only');
                return;
            }
            setCloudSync('checking');
            try {
                const data = await getUserSettings();
                const cloudKeys = Array.isArray(data.gemini_api_keys) ? data.gemini_api_keys : [];
                const appEmail = user.email.trim().toLowerCase();
                const cloudEmail = (data.email || '').toLowerCase();
                setCloudInfo({ email: cloudEmail || appEmail, count: cloudKeys.length, updatedAt: data.updated_at || null });
                if (cloudEmail && cloudEmail !== appEmail) {
                    setCloudSync('error');
                    setCloudMessage(`A sessão Google deste navegador é de ${cloudEmail}, mas seus projetos pertencem a ${appEmail}. A automação não verá estas chaves. Clique em "Entrar novamente e sincronizar" e escolha ${appEmail}.`);
                    return;
                }
                if (cloudKeys.length) setApiKeys(cloudKeys);
                if (data.pexels_api_key) { setPexelsKey(data.pexels_api_key); setSavedPexelsKey(String(data.pexels_api_key).trim()); }
                if (cloudKeys.length) {
                    setCloudSync('synced');
                    setCloudMessage('');
                } else {
                    setCloudSync('local_only');
                    setCloudMessage('Nenhuma chave salva na nuvem — a automação não encontrará chave. Clique em Salvar/Sincronizar.');
                }
            } catch (e: any) {
                console.warn('[Settings] cloud load failed:', e);
                setCloudSync('error');
                setCloudMessage(String(e?.message || e));
            }
        };
        loadFromCloud();

        setClientIdInput(googleClientId);
    }, [googleClientId, user, singleKeyStorageKey, multiKeyStorageKey]);

    const addKey = async (raw: string) => {
        const cleanKey = raw.trim();
        if (!cleanKey) return;

        if (apiKeys.includes(cleanKey)) {
            return;
        }

        const next = [...apiKeys, cleanKey];
        setApiKeys(next);
        try {
            const encList = await encryptData(JSON.stringify(next));
            localStorage.setItem(multiKeyStorageKey, encList);
        } catch { /* falha local não impede sync */ }
        await syncToCloud(next, pexelsKey);
    };

    const handleAddKey = async () => {
        const cleanKey = newKeyInput.trim();
        if (!cleanKey) return;
        if (apiKeys.includes(cleanKey)) {
            setKeyFeedback({ ok: false, text: 'Esta chave já está na lista acima — não foi adicionada de novo.' });
            return;
        }
        setKeyFeedback(null);
        await addKey(cleanKey);
        setNewKeyInput('');
        setKeyFeedback({ ok: true, text: 'Chave adicionada à lista e enviada para sincronizar. Veja o selo da nuvem acima para confirmar se a automação já enxerga.' });
    };

    const handleRemoveKey = async (index: number) => {
        setConfirmRemoveKeyIdx(null);
        const newList = [...apiKeys];
        newList.splice(index, 1);
        setApiKeys(newList);
        try {
            if (newList.length) {
                localStorage.setItem(multiKeyStorageKey, await encryptData(JSON.stringify(newList)));
            } else {
                localStorage.removeItem(multiKeyStorageKey);
            }
        } catch { /* idem */ }
        await syncToCloud(newList, pexelsKey);
        setKeyFeedback({ ok: true, text: 'Chave removida da lista. A automação deixa de usá-la; confira o selo da nuvem acima.' });
    };

    const handleSave = async () => {
        // Validar o Client ID ANTES de gravar qualquer coisa: cancelar aqui
        // não deixa salvamento parcial silencioso (antes as chaves já tinham
        // sido gravadas quando o confirm aparecia).
        const cleanClientIdEarly = clientIdInput.trim();
        if (cleanClientIdEarly && !cleanClientIdEarly.endsWith('.apps.googleusercontent.com') && !confirmClientIdSave) {
            setConfirmClientIdSave(true);
            setSaveFeedback({ ok: false, text: 'Nada foi salvo ainda: o Client ID não parece ser um ID padrão do Google (deve terminar em .apps.googleusercontent.com). Corrija na seção Conta Google ou clique em "Salvar mesmo assim" para gravar do jeito que está.' });
            return;
        }
        setConfirmClientIdSave(false);
        setIsSaving(true);
        setSaveSuccess(false);
        setSaveFeedback(null);

        try {
            // 1. Encrypt and Save API Keys (As Array). If the user typed a key
            // but forgot to click "Adicionar", save it too.
            const cleanPendingKey = newKeyInput.trim();
            const keysToSave = [...apiKeys, ...(cleanPendingKey && !apiKeys.includes(cleanPendingKey) ? [cleanPendingKey] : [])];
            setApiKeys(keysToSave);
            if (cleanPendingKey) setNewKeyInput('');

            if (keysToSave.length > 0) {
                const encList = await encryptData(JSON.stringify(keysToSave));
                localStorage.setItem(multiKeyStorageKey, encList);
                
                // CRITICAL: Clean up legacy slots to prevent "ghost" key usage
                localStorage.removeItem(singleKeyStorageKey);
                localStorage.removeItem('ds_api_key');
            } else {
                localStorage.removeItem(multiKeyStorageKey);
                localStorage.removeItem(singleKeyStorageKey);
                if (!user) localStorage.removeItem('ds_api_key');
            }

            // 2. Save Pexels Key
            if (pexelsKey.trim()) {
                const encPexels = await encryptData(pexelsKey.trim());
                localStorage.setItem('ds_pexels_api_key', encPexels);
            } else {
                localStorage.removeItem('ds_pexels_api_key');
            }

            // 3. Save Client ID (Via Context which handles encryption).
            // A validação já aconteceu no início, antes de qualquer gravação.
            const cleanClientId = cleanClientIdEarly;
            setGoogleClientId(cleanClientId);
            setSavedPexelsKey(pexelsKey.trim());

            // 4. Sync to Supabase (via Edge Function user-data) so the GitHub
            //    Actions runner can read these keys per user. O selo na tela
            //    reflete a leitura de volta, não o que foi digitado.
            const cloudOk = await syncToCloud(keysToSave, pexelsKey);
            if (!cloudOk && keysToSave.length > 0) {
                setIsSaving(false);
                setSaveFeedback({ ok: false, text: 'Salvo só neste navegador — a automação NÃO vai enxergar as chaves ainda. Veja o aviso na seção de chaves Gemini e clique em "Entrar novamente e sincronizar".' });
                return;
            }

            setTimeout(() => {
                setIsSaving(false);
                setSaveSuccess(true);
                setTimeout(() => setSaveSuccess(false), 3000);
            }, 800);
        } catch (e) {
            console.error("Save Error", e);
            setSaveFeedback({ ok: false, text: 'Não foi possível salvar as configurações neste navegador. Tente de novo; se repetir, recarregue a página.' });
            setIsSaving(false);
        }
    };
    
    const copyOrigin = async () => {
        try {
            await navigator.clipboard.writeText(currentOrigin);
            setCopyFeedback(`Copiado: ${currentOrigin} — cole no Google Cloud Console, em "Origens JavaScript autorizadas".`);
        } catch {
            setCopyFeedback('Não foi possível copiar automaticamente — selecione o endereço no campo acima e copie manualmente.');
        }
    };

    // O que a barra fixa tem de verdade para salvar (o resto salva na hora,
    // nas próprias seções: adicionar/remover chave Gemini e agentes).
    const dirtyItems: string[] = [];
    if (newKeyInput.trim()) dirtyItems.push('chave Gemini digitada e ainda não adicionada');
    if (pexelsKey.trim() !== savedPexelsKey) dirtyItems.push('chave Pexels');
    if (clientIdInput.trim() !== googleClientId.trim()) dirtyItems.push('Client ID do Google');

    return (
        <div className="max-w-4xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
            
            <div className="flex items-center gap-4 mb-8">
                <div className="p-3 bg-orange-500/10 rounded-2xl border border-orange-500/20">
                    <SettingsIcon className="w-8 h-8 text-orange-400" />
                </div>
                <div>
                    <h1 className="text-3xl font-bold text-white">Configurações</h1>
                    <p className="text-slate-300">Gerencie conta, chaves e agentes. Algumas coisas salvam na hora (está escrito em cada seção); o resto grava no botão Salvar, fixo no fim da tela.</p>
                </div>
            </div>

            <nav aria-label="Primeiros passos" className="bg-slate-900/40 border border-slate-800 rounded-2xl p-6">
                <h2 className="text-lg font-bold text-white">Primeiros passos, nesta ordem</h2>
                <p className="text-sm text-slate-300 mt-1">Toque em um passo para ir direto à seção. O selo mostra o que já está feito de verdade.</p>
                <ol className="mt-4 space-y-2">
                    {[
                        { href: '#settings-conta', label: '1. Conta Google — Client ID e login', done: !!user, hint: user ? `logado como ${user.email}` : 'ainda sem login' },
                        { href: '#settings-gemini', label: '2. Chaves Gemini — gerar roteiros, vozes e visuais', done: apiKeys.length > 0 || hasEnvKey, hint: apiKeys.length > 0 ? `${apiKeys.length} chave(s) na lista` : hasEnvKey ? 'chave do sistema detectada' : 'nenhuma chave ainda' },
                        { href: '#settings-pexels', label: '3. Chave Pexels — vídeos e imagens de estoque (opcional)', done: !!savedPexelsKey, hint: savedPexelsKey ? 'chave salva' : 'opcional, ainda sem chave' },
                        { href: '#settings-automacao', label: '4. Testar a chave e ver a automação', done: cloudSync === 'synced', hint: cloudSync === 'synced' ? 'automação enxerga as chaves' : 'confira se a automação enxerga as chaves' },
                        { href: '#settings-agentes', label: '5. Agentes locais (Hermes/OpenCode)', done: null, hint: 'só se você usa os agentes no seu computador' },
                    ].map((step) => (
                        <li key={step.href}>
                            <a href={step.href} className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[44px] px-3 py-2 rounded-lg border border-slate-800 bg-slate-950/50 hover:border-orange-500/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                                <span className="text-sm font-medium text-slate-100">{step.label}</span>
                                <span className={`text-xs px-2 py-0.5 rounded border ${step.done ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' : 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                                    {step.done === null ? 'Opcional' : step.done ? 'Feito' : 'Pendente'}
                                </span>
                                <span className="text-xs text-slate-400">{step.hint}</span>
                            </a>
                        </li>
                    ))}
                    <li>
                        <Link to="/projects" className="flex flex-wrap items-center gap-x-3 gap-y-1 min-h-[44px] px-3 py-2 rounded-lg border border-slate-800 bg-slate-950/50 hover:border-orange-500/40 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                            <span className="text-sm font-medium text-slate-100">6. Canal do YouTube — conectar dentro de cada projeto</span>
                            <span className={`text-xs px-2 py-0.5 rounded border ${youtubeChannel ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/20' : 'bg-slate-800 text-slate-300 border-slate-700'}`}>
                                {youtubeChannel ? 'Feito' : 'Pendente'}
                            </span>
                            <span className="text-xs text-slate-400">{youtubeChannel ? youtubeChannel.title : 'cada projeto conecta o seu canal'}</span>
                        </Link>
                    </li>
                </ol>
            </nav>

            <div className="grid grid-cols-1 gap-8">
                
                {/* API CONFIGURATION */}
                <section id="settings-gemini" className="scroll-mt-24 bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Key aria-hidden="true" className="w-5 h-5 text-orange-400" />
                            Configuração Gemini API (Criptografado)
                        </h2>
                        <p className="text-sm text-slate-300 mt-1">Chaves usadas para gerar roteiros, vozes e visuais. <strong className="text-slate-100">Adicionar ou remover salva e sincroniza na hora</strong> — não precisa do botão Salvar. O selo abaixo mostra se a automação enxerga as chaves na nuvem.</p>
                    </div>
                    
                    <div className="p-6 space-y-6">
                         <div>
                            <div className="flex justify-between items-center mb-2">
                                <label htmlFor="settings-new-gemini-key" className="block text-sm font-medium text-slate-300">
                                    Chaves de API {user ? `(Para ${user.name})` : '(Convidado)'}
                                </label>
                                {apiKeys.length > 0 ? (
                                    <span className="text-xs bg-green-500/10 text-green-400 border border-green-500/20 px-2 py-0.5 rounded flex items-center gap-1">
                                        <CheckCircle className="w-3 h-3" /> {apiKeys.length} Chave(s)
                                    </span>
                                ) : hasEnvKey ? (
                                   <span className="text-xs bg-blue-500/10 text-blue-400 border border-blue-500/20 px-2 py-0.5 rounded flex items-center gap-1">
                                       <Shield className="w-3 h-3" /> Chave do sistema detectada
                                   </span>
                                ) : null}
                            </div>

                            {/* Selo de sincronização — reflete o que está no banco */}
                            <div className="mb-4 flex flex-wrap items-center gap-3">
                                {cloudSync === 'synced' ? (
                                    <span className="text-xs bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <Cloud className="w-3.5 h-3.5" /> Salva na nuvem (a automação enxerga)
                                    </span>
                                ) : cloudSync === 'pending' && !isSyncing ? (
                                    <span className="text-xs bg-sky-500/10 text-sky-300 border border-sky-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <Cloud className="w-3.5 h-3.5" /> Enviada para a automação — aplica na próxima execução
                                    </span>
                                ) : cloudSync === 'checking' || isSyncing ? (
                                    <span className="text-xs bg-slate-800 text-slate-300 border border-slate-700 px-2 py-1 rounded flex items-center gap-1.5">
                                        <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Verificando na nuvem...
                                    </span>
                                ) : cloudSync === 'error' ? (
                                    <span className="text-xs bg-red-500/10 text-red-400 border border-red-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <AlertTriangle className="w-3.5 h-3.5" /> Falha ao salvar na nuvem
                                    </span>
                                ) : (
                                    <span className="text-xs bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <CloudOff className="w-3.5 h-3.5" /> Somente neste navegador — a automação não vê
                                    </span>
                                )}

                                <button
                                    onClick={testWhatAutomationSees}
                                    disabled={isTesting || !user?.email}
                                    className="text-xs min-h-[40px] px-3 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 hover:bg-slate-700 disabled:opacity-50 flex items-center gap-1.5"
                                >
                                    <RefreshCw className={`w-3.5 h-3.5 ${isTesting ? 'animate-spin' : ''}`} /> Testar o que a automação vê
                                </button>

                                {/* Até "pending" (pacote na fila da automação) fica
                                    disponível: se a sessão Google tiver vencido,
                                    é este clique que renova e reenvia. */}
                                {cloudSync !== 'synced' && (
                                    <button
                                        onClick={() => syncToCloud(apiKeys, pexelsKey, true)}
                                        disabled={isSyncing}
                                        className="text-xs min-h-[40px] px-3 py-2 rounded-lg border border-orange-500/40 bg-orange-500/10 text-orange-200 hover:bg-orange-500/20 disabled:opacity-50 flex items-center gap-1.5"
                                    >
                                        <LogIn className="w-3.5 h-3.5" /> Entrar novamente e sincronizar
                                    </button>
                                )}
                            </div>

                            {dropStatus && (() => {
                                const ok = dropStatus.detail.startsWith('ok');
                                const dropAt = new Date(dropStatus.at).getTime();
                                const cloudAt = cloudInfo?.updatedAt ? new Date(cloudInfo.updatedAt).getTime() : 0;
                                const recent = Number.isFinite(dropAt) && Date.now() - dropAt < 24 * 60 * 60 * 1000;
                                // Este texto é o resultado do ÚLTIMO pacote cifrado que a
                                // automação abriu — um registro histórico, não o estado de
                                // agora. Se a nuvem já tem chaves mais novas (caminho
                                // instantâneo) ou o registro é antigo, pintar de vermelho
                                // faria parecer que a sessão quebrou neste momento.
                                const outdated = !recent || (cloudAt > 0 && dropAt > 0 && cloudAt > dropAt);
                                if (outdated && (ok || cloudSync === 'synced')) return null;
                                return (
                                    <p className={`mb-2 text-xs ${ok ? 'text-emerald-400' : outdated ? 'text-slate-400' : 'text-red-400'}`}>
                                        Último recebimento pela automação ({new Date(dropStatus.at).toLocaleString('pt-BR')}): {ok ? 'chaves aplicadas ✔' : dropStatus.detail}
                                        {outdated ? ' (registro antigo — não reflete a tentativa atual)' : ''}
                                    </p>
                                );
                            })()}

                            {cloudInfo && (
                                <p className="mb-2 text-xs text-slate-400">
                                    Na nuvem: <span className="text-slate-200 font-medium">{cloudInfo.count} chave(s)</span> salvas para <span className="text-slate-200 font-medium">{cloudInfo.email}</span>
                                    {cloudInfo.updatedAt ? ` · atualizado em ${new Date(cloudInfo.updatedAt).toLocaleString('pt-BR')}` : ''}
                                </p>
                            )}

                            {cloudMessage && (
                                <p className="mb-4 text-xs text-amber-300/90 bg-amber-500/5 border border-amber-500/20 rounded-lg p-3">
                                    {cloudMessage}
                                </p>
                            )}


                            {hasEnvKey && apiKeys.length === 0 && (
                               <div className="mb-4 p-3 bg-blue-500/10 border border-blue-500/20 rounded-lg flex items-center gap-3">
                                   <Shield className="w-5 h-5 text-blue-400" />
                                   <p className="text-xs text-blue-300">
                                       Uma chave de API do sistema foi detectada (não verificada aqui). O DarkStream AI usará esta chave automaticamente.
                                       Você pode adicionar chaves adicionais abaixo para aumentar sua cota.
                                   </p>
                               </div>
                            )}

                            {/* List of Active Keys */}
                            {apiKeys.length > 0 && (
                                <div className="space-y-2 mb-4">
                                    {apiKeys.map((k, idx) => (
                                        <div key={idx} className="flex items-center justify-between bg-slate-950 border border-slate-800 rounded-lg px-3 py-2">
                                            <div className="flex items-center gap-2 text-slate-400 font-mono text-xs">
                                                <Key className="w-3 h-3 text-slate-400" />
                                                <span>•••••••••••••••••••••{k.slice(-4)}</span>
                                                <span className="text-xs bg-slate-800 px-1 rounded text-slate-400">#{idx + 1}</span>
                                                <span title="A chave está salva na lista, mas não foi testada aqui. Use Testar no painel abaixo para verificar." className="text-xs bg-slate-800 text-slate-300 border border-slate-700 px-1.5 py-0.5 rounded flex items-center gap-1">
                                                    <Activity aria-hidden="true" className="w-3 h-3" /> Salva · não verificada
                                                </span>
                                            </div>
                                            {confirmRemoveKeyIdx === idx ? (
                                                <span className="flex flex-wrap items-center gap-2">
                                                    <span className="text-xs text-red-300">Remover? A automação para de usar esta chave.</span>
                                                    <button type="button" onClick={() => handleRemoveKey(idx)} className="min-h-[40px] px-3 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-xs font-bold focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">Remover</button>
                                                    <button type="button" onClick={() => setConfirmRemoveKeyIdx(null)} className="min-h-[40px] px-3 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 text-xs font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">Cancelar</button>
                                                </span>
                                            ) : (
                                                <button type="button" onClick={() => setConfirmRemoveKeyIdx(idx)} aria-label={`Remover chave ${idx + 1}`} title="Remover esta chave" className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-red-400 p-1 rounded-lg focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">
                                                    <X aria-hidden="true" className="w-4 h-4" />
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Add New Key Input */}
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                        <Shield className="h-4 w-4 text-slate-400" />
                                    </div>
                                    <input
                                        id="settings-new-gemini-key"
                                        type="password"
                                        autoComplete="off"
                                        spellCheck={false}
                                        value={newKeyInput}
                                        onChange={(e) => setNewKeyInput(e.target.value)}
                                        placeholder="Adicionar nova chave do AI Studio"
                                        className="block w-full pl-10 pr-3 py-2.5 border border-slate-700 rounded-lg leading-5 bg-slate-950 text-slate-300 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 sm:text-sm"
                                        onKeyDown={(e) => e.key === 'Enter' && handleAddKey()}
                                    />
                                </div>
                                <button
                                    type="button"
                                    onClick={handleAddKey}
                                    disabled={!newKeyInput}
                                    className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-white rounded-lg border border-slate-700 font-medium disabled:opacity-50 flex items-center gap-2"
                                >
                                    <Plus className="w-4 h-4" /> Adicionar
                                </button>
                            </div>
                            {keyFeedback && (
                                <p role={keyFeedback.ok ? 'status' : 'alert'} aria-live="polite" className={`mt-3 text-sm rounded-lg p-3 border ${keyFeedback.ok ? 'text-emerald-200 bg-emerald-500/10 border-emerald-500/30' : 'text-red-200 bg-red-500/10 border-red-500/30'}`}>
                                    {keyFeedback.text}
                                </p>
                            )}
                            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                                Este é o campo principal da lista de chaves. O painel de teste abaixo usa a <strong className="text-slate-200">mesma lista</strong> ({apiKeys.length} chave(s) agora) — colar lá adiciona aqui, e vice-versa.
                                <br />As chaves são ofuscadas com AES-GCM antes de serem salvas neste navegador — isso NÃO é segurança real: a chave de criptografia fica no mesmo localStorage, então qualquer script malicioso na página (XSS) ou extensão maliciosa pode lê-las. A proteção de verdade é a cópia na nuvem (via Edge Function, só o servidor lê). Não use este navegador em máquina compartilhada.
                                <br/>Obtenha em <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="text-orange-300 hover:underline">Google AI Studio</a>.
                            </p>
                        </div>
                    </div>
                </section>

                <div id="settings-automacao" className="scroll-mt-24">
                    <AutomationTestPanel onAddKey={addKey} savedKeys={apiKeys} />
                </div>

                {/* PEXELS CONFIGURATION */}
                <section id="settings-pexels" className="scroll-mt-24 bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Activity aria-hidden="true" className="w-5 h-5 text-emerald-400" />
                            Configuração Pexels API (Banco de Vídeos)
                        </h2>
                        <p className="text-sm text-slate-300 mt-1">Banco de vídeos e imagens de estoque para os visuais. <strong className="text-slate-100">Só grava no botão Salvar</strong> (barra fixa no fim da tela).</p>
                    </div>
                    
                    <div className="p-6 space-y-4">
                        <div>
                            <label htmlFor="settings-pexels-key" className="block text-sm font-medium text-slate-300 mb-2">
                                Chave de API Pexels
                            </label>
                            <div className="relative">
                                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                    <Key className="h-4 w-4 text-slate-400" />
                                </div>
                                <input
                                    id="settings-pexels-key"
                                    type="password"
                                    autoComplete="off"
                                    spellCheck={false}
                                    value={pexelsKey}
                                    onChange={(e) => setPexelsKey(e.target.value)}
                                    placeholder="Cole sua chave da Pexels aqui"
                                    className="block w-full pl-10 pr-3 py-2.5 border border-slate-700 rounded-lg leading-5 bg-slate-950 text-slate-300 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 sm:text-sm"
                                />
                            </div>
                            <p role="status" className="mt-2 text-xs text-slate-300">
                                {pexelsKey.trim() !== savedPexelsKey
                                    ? 'Alteração ainda não salva — clique em Salvar na barra fixa.'
                                    : savedPexelsKey
                                        ? 'Chave salva (não verificada — ainda não há teste automático para a Pexels).'
                                        : 'Nenhuma chave Pexels salva.'}
                            </p>
                            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                                Usada para buscar filmagens de estoque quando o Gemini não gera imagens.
                                <br/>Obtenha em <a href="https://www.pexels.com/api/new/" target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline">Pexels API</a>.
                            </p>
                        </div>
                    </div>
                </section>

                {/* ACCOUNT INTEGRATION */}
                <section id="settings-conta" className="scroll-mt-24 bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60 flex justify-between items-center">
                        <div>
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <User aria-hidden="true" className="w-5 h-5 text-orange-400" />
                            Integração Conta Google
                        </h2>
                        <p className="text-sm text-slate-300 mt-1">Login do app e vínculo com o canal do YouTube, nesta ordem. <strong className="text-slate-100">O Client ID só grava no botão Salvar</strong>; entrar, sair e desconectar agem na hora.</p>
                        </div>
                    </div>
                    
                    <div className="p-6 space-y-6">
                         <div className="p-5 bg-yellow-900/10 border border-yellow-700/30 rounded-xl mb-4 space-y-4">
                            <div>
                                <label htmlFor="settings-google-client-id" className="block text-xs font-bold text-yellow-400 uppercase tracking-wider mb-2">
                                    1. Google Client ID (Obrigatório)
                                </label>
                                <input
                                    id="settings-google-client-id"
                                    type="text"
                                    autoComplete="off"
                                    spellCheck={false}
                                    value={clientIdInput}
                                    onChange={(e) => { setClientIdInput(e.target.value); setConfirmClientIdSave(false); }}
                                    placeholder="ex: 12345...apps.googleusercontent.com"
                                    className="block w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-950 text-slate-300 text-sm focus:outline-none focus:border-orange-500 transition-colors"
                                />
                            </div>

                            <div className="bg-slate-950 p-4 rounded-lg border border-yellow-500/20">
                                <label htmlFor="settings-js-origin" className="block text-xs font-bold text-orange-300 uppercase tracking-wider mb-2 flex items-center gap-2">
                                    <AlertTriangle aria-hidden="true" className="w-4 h-4" /> 2. Origem Javascript (Correção Erro 400)
                                </label>
                                <div className="flex gap-2">
                                    <input
                                        id="settings-js-origin"
                                        type="text"
                                        readOnly
                                        value={currentOrigin}
                                        className="block w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-900 text-green-400 font-bold text-sm font-mono"
                                    />
                                    <button type="button" onClick={copyOrigin} className="min-h-[44px] px-4 bg-orange-600 hover:bg-orange-500 text-white rounded-lg font-bold flex items-center gap-2"><Copy aria-hidden="true" className="w-4 h-4" /> Copiar</button>
                                </div>
                                {copyFeedback && <p role="status" aria-live="polite" className="mt-3 text-sm text-slate-200">{copyFeedback}</p>}
                                <div className="mt-3 flex items-center gap-2">
                                    <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer" className="text-xs text-blue-300 hover:underline flex items-center gap-1 min-h-[44px]">Ir para Google Cloud Console <ExternalLink className="w-3 h-3" /></a>
                                </div>
                            </div>
                        </div>

                        {!clientIdInput.trim() && (
                            <p role="status" className="mb-4 text-sm text-amber-200 bg-amber-500/10 border border-amber-500/30 rounded-lg p-3">
                                Login e canal estão bloqueados porque o Client ID (passo 1, acima) está vazio. Preencha o Client ID para liberar esta parte — os botões abaixo ficam desativados até lá.
                            </p>
                        )}
                        <div aria-disabled={!clientIdInput.trim()} className={`transition-opacity duration-300 ${!clientIdInput.trim() ? 'opacity-50 pointer-events-none' : 'opacity-100'}`}>
                            <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 p-4 rounded-xl border border-slate-800 bg-slate-950/50 relative overflow-hidden mb-6">
                                {user ? (
                                    <>
                                        <div className="flex items-center gap-4 z-10">
                                            <div className="w-14 h-14 rounded-full border-2 border-orange-500/50 p-0.5">
                                                <img src={user.picture} alt={user.name} className="w-full h-full rounded-full object-cover" />
                                            </div>
                                            <div>
                                                <h3 className="font-bold text-white text-lg">{user.name}</h3>
                                                <p className="text-sm text-slate-400">{user.email}</p>
                                            </div>
                                        </div>
                                        <button type="button" onClick={logout} disabled={!clientIdInput.trim()} className="z-10 min-h-[44px] flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-red-500/10 text-red-300 border border-red-500/20 hover:bg-red-500/20 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"><LogOut className="w-4 h-4" /> Sair</button>
                                    </>
                                ) : (
                                    <>
                                        <div className="flex items-center gap-4 z-10">
                                            <div className="w-12 h-12 rounded-full bg-slate-800 flex items-center justify-center"><User className="w-6 h-6 text-slate-400" /></div>
                                            <div><h3 className="font-bold text-white text-lg">Modo Convidado</h3><p className="text-sm text-slate-400">Faça login para salvar.</p></div>
                                        </div>
                                        <button type="button" onClick={login} disabled={isAuthLoading || !clientIdInput.trim()} className="z-10 min-h-[44px] flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-bold bg-white text-slate-900 hover:bg-orange-50 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">{isAuthLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />} Entrar</button>
                                    </>
                                )}
                            </div>

                            {user && (
                                <div className="pt-6 border-t border-slate-800">
                                    <h3 className="text-sm font-bold text-slate-400 uppercase tracking-wider mb-4 flex items-center gap-2"><Youtube className="w-4 h-4" /> Passo 3: Canal YouTube</h3>
                                    <div className="flex flex-col md:flex-row md:items-center justify-between gap-6 p-4 rounded-xl border border-slate-800 bg-slate-950/50">
                                        {youtubeChannel ? (
                                            <>
                                                <div className="flex items-center gap-4">
                                                    <div className="w-12 h-12 bg-red-600 rounded-lg flex items-center justify-center shadow-lg"><Youtube className="w-6 h-6 text-white" /></div>
                                                    <div><h3 className="font-bold text-white text-lg">{youtubeChannel.title}</h3><div className="text-sm text-slate-400 text-green-400 flex items-center gap-1"><CheckCircle className="w-3 h-3" /> Conectado</div></div>
                                                </div>
                                                {confirmDisconnect ? (
                                                    <span className="flex flex-wrap items-center gap-2">
                                                        <span className="text-xs text-red-300">Desconectar o canal? Vídeos agendados podem não postar até reconectar.</span>
                                                        <button type="button" onClick={() => { setConfirmDisconnect(false); disconnectYoutube(); }} disabled={!clientIdInput.trim()} className="min-h-[44px] px-4 py-2 rounded-lg bg-red-600 hover:bg-red-500 text-white text-sm font-bold disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300">Desconectar</button>
                                                        <button type="button" onClick={() => setConfirmDisconnect(false)} className="min-h-[44px] px-4 py-2 rounded-lg border border-slate-600 bg-slate-800 text-slate-200 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">Cancelar</button>
                                                    </span>
                                                ) : (
                                                    <button type="button" onClick={() => setConfirmDisconnect(true)} disabled={!clientIdInput.trim()} className="min-h-[44px] px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded-lg text-sm border border-slate-700 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400">Desconectar</button>
                                                )}
                                            </>
                                        ) : (
                                            <>
                                                <div className="flex items-center gap-4"><div className="w-12 h-12 bg-slate-800 rounded-lg flex items-center justify-center border border-slate-700"><Link2 className="w-6 h-6 text-slate-400" /></div><div><h3 className="font-bold text-white text-lg">Sem Canal</h3><p className="text-sm text-slate-400">Vincule para upload automático.</p></div></div>
                                                <span className="flex flex-col gap-1">
                                                    <Link to="/projects" aria-disabled={!clientIdInput.trim()} tabIndex={clientIdInput.trim() ? undefined : -1} className="min-h-[44px] px-5 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-sm font-bold shadow-lg flex items-center gap-2 focus:outline-none focus-visible:ring-2 focus-visible:ring-red-300"><Youtube aria-hidden="true" className="w-4 h-4" /> Abrir projetos para conectar</Link>
                                                    <span className="text-xs text-slate-400">A conexão é feita na aba de configurações de cada projeto, para cada canal usar a autorização certa.</span>
                                                </span>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </section>

                <div id="settings-agentes" className="scroll-mt-24">
                    <LocalAgentsPanel />
                </div>

                <div className="sticky bottom-4 z-20 flex flex-col gap-3 pt-4 pb-4 bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-2xl px-4">
                    {saveFeedback && (
                        <p role={saveFeedback.ok ? 'status' : 'alert'} aria-live="polite" className={`text-sm rounded-lg p-3 border ${saveFeedback.ok ? 'text-emerald-200 bg-emerald-500/10 border-emerald-500/30' : 'text-red-200 bg-red-500/10 border-red-500/30'}`}>
                            {saveFeedback.text}{' '}
                            {!saveFeedback.ok && <a href="#settings-gemini" className="underline font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 rounded">Ir para a seção de chaves</a>}
                        </p>
                    )}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <p role="status" aria-live="polite" className="text-sm text-slate-200">
                        {isSaving
                            ? 'Salvando e sincronizando…'
                            : saveSuccess
                                ? 'Salvo.'
                                : dirtyItems.length > 0
                                    ? `Alterações não salvas: ${dirtyItems.join('; ')}. Clique em Salvar para gravar.`
                                    : 'Nada para salvar aqui — chave Gemini e agentes salvam na hora, nas próprias seções.'}
                    </p>
                    <button
                        type="button"
                        onClick={handleSave}
                        disabled={isSaving}
                        className={`min-h-[48px] justify-center flex items-center gap-2 text-white px-8 py-3 rounded-xl font-bold shadow-lg transition-all disabled:opacity-70 active:scale-95 ${saveSuccess ? 'bg-green-600 hover:bg-green-500' : 'bg-orange-600 hover:bg-orange-500'}`}
                    >
                        {isSaving ? <RefreshCw aria-hidden="true" className="w-5 h-5 animate-spin" /> : saveSuccess ? <CheckCircle aria-hidden="true" className="w-5 h-5" /> : <Save aria-hidden="true" className="w-5 h-5" />}
                        {isSaving ? 'Salvando...' : saveSuccess ? 'Salvo!' : confirmClientIdSave ? 'Salvar mesmo assim' : dirtyItems.length > 0 ? 'Salvar alterações' : 'Salvar'}
                    </button>
                    </div>
                </div>
            </div>
        </div>
    );
};

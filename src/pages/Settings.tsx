import React, { useState, useEffect } from 'react';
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
                if (data.pexels_api_key) setPexelsKey(data.pexels_api_key);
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
            alert("Esta chave já foi adicionada.");
            return;
        }
        await addKey(cleanKey);
        setNewKeyInput('');
    };

    const handleRemoveKey = async (index: number) => {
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
    };

    const handleSave = async () => {
        setIsSaving(true);
        setSaveSuccess(false);
        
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

            // 3. Save Client ID (Via Context which handles encryption)
            const cleanClientId = clientIdInput.trim();
            
            // Basic validation for Google Client ID
            if (cleanClientId && !cleanClientId.endsWith('.apps.googleusercontent.com')) {
                if (!confirm("O Client ID inserido não parece ser um ID padrão do Google (deve terminar em .apps.googleusercontent.com). Deseja salvar mesmo assim?")) {
                    setIsSaving(false);
                    return;
                }
            }

            setGoogleClientId(cleanClientId);

            // 4. Sync to Supabase (via Edge Function user-data) so the GitHub
            //    Actions runner can read these keys per user. O selo na tela
            //    reflete a leitura de volta, não o que foi digitado.
            const cloudOk = await syncToCloud(keysToSave, pexelsKey);
            if (!cloudOk && keysToSave.length > 0) {
                setIsSaving(false);
                alert('Salvo só neste navegador — a automação NÃO vai enxergar as chaves. Veja o aviso vermelho em Chaves e clique em "Entrar novamente e sincronizar".');
                return;
            }

            setTimeout(() => {
                setIsSaving(false);
                setSaveSuccess(true);
                setTimeout(() => setSaveSuccess(false), 3000);
            }, 800);
        } catch (e) {
            console.error("Save Error", e);
            alert("Error saving encrypted settings.");
            setIsSaving(false);
        }
    };
    
    const copyOrigin = () => {
        navigator.clipboard.writeText(currentOrigin);
        alert(`Copiado: ${currentOrigin}\n\nCole no Google Cloud Console.`);
    };

    return (
        <div className="max-w-4xl mx-auto space-y-8 animate-in fade-in slide-in-from-bottom-4 duration-500 pb-20">
            
            <div className="flex items-center gap-4 mb-8">
                <div className="p-3 bg-orange-500/10 rounded-2xl border border-orange-500/20">
                    <SettingsIcon className="w-8 h-8 text-orange-400" />
                </div>
                <div>
                    <h1 className="text-3xl font-bold text-white">Configurações</h1>
                    <p className="text-slate-300">Gerencie chaves, integrações e conta. Depois de alterar, use o botão Salvar no fim da página.</p>
                </div>
            </div>

            <div className="grid grid-cols-1 gap-8">
                
                {/* API CONFIGURATION */}
                <section className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Key aria-hidden="true" className="w-5 h-5 text-orange-400" />
                            Configuração Gemini API (Criptografado)
                        </h2>
                        <p className="text-sm text-slate-400 mt-1">Chaves usadas para gerar roteiros, vozes e visuais. O selo abaixo mostra se a automação enxerga as chaves na nuvem.</p>
                    </div>
                    
                    <div className="p-6 space-y-6">
                         <div>
                            <div className="flex justify-between items-center mb-2">
                                <label htmlFor="settings-new-gemini-key" className="block text-sm font-medium text-slate-300">
                                    Chaves de API {user ? `(Para ${user.name})` : '(Convidado)'}
                                </label>
                                {apiKeys.length > 0 ? (
                                    <span className="text-[10px] bg-green-500/10 text-green-400 border border-green-500/20 px-2 py-0.5 rounded flex items-center gap-1">
                                        <CheckCircle className="w-3 h-3" /> {apiKeys.length} Chave(s)
                                    </span>
                                ) : hasEnvKey ? (
                                   <span className="text-[10px] bg-blue-500/10 text-blue-400 border border-blue-500/20 px-2 py-0.5 rounded flex items-center gap-1">
                                       <Shield className="w-3 h-3" /> Chave do Sistema Ativa
                                   </span>
                                ) : null}
                            </div>

                            {/* Selo de sincronização — reflete o que está no banco */}
                            <div className="mb-4 flex flex-wrap items-center gap-3">
                                {cloudSync === 'synced' ? (
                                    <span className="text-[11px] bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <Cloud className="w-3.5 h-3.5" /> Salva na nuvem (a automação enxerga)
                                    </span>
                                ) : cloudSync === 'pending' && !isSyncing ? (
                                    <span className="text-[11px] bg-sky-500/10 text-sky-300 border border-sky-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <Cloud className="w-3.5 h-3.5" /> Enviada para a automação — aplica na próxima execução
                                    </span>
                                ) : cloudSync === 'checking' || isSyncing ? (
                                    <span className="text-[11px] bg-slate-800 text-slate-300 border border-slate-700 px-2 py-1 rounded flex items-center gap-1.5">
                                        <RefreshCw className="w-3.5 h-3.5 animate-spin" /> Verificando na nuvem...
                                    </span>
                                ) : cloudSync === 'error' ? (
                                    <span className="text-[11px] bg-red-500/10 text-red-400 border border-red-500/20 px-2 py-1 rounded flex items-center gap-1.5">
                                        <AlertTriangle className="w-3.5 h-3.5" /> Falha ao salvar na nuvem
                                    </span>
                                ) : (
                                    <span className="text-[11px] bg-amber-500/10 text-amber-400 border border-amber-500/20 px-2 py-1 rounded flex items-center gap-1.5">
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
                                    <p className={`mb-2 text-[11px] ${ok ? 'text-emerald-400' : outdated ? 'text-slate-400' : 'text-red-400'}`}>
                                        Último recebimento pela automação ({new Date(dropStatus.at).toLocaleString('pt-BR')}): {ok ? 'chaves aplicadas ✔' : dropStatus.detail}
                                        {outdated ? ' (registro antigo — não reflete a tentativa atual)' : ''}
                                    </p>
                                );
                            })()}

                            {cloudInfo && (
                                <p className="mb-2 text-[11px] text-slate-400">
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
                                       Uma chave de API do sistema foi detectada. O DarkStream AI usará esta chave automaticamente. 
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
                                                <Key className="w-3 h-3 text-slate-600" />
                                                <span>•••••••••••••••••••••{k.slice(-4)}</span>
                                                <span className="text-[9px] bg-slate-800 px-1 rounded text-slate-500">#{idx + 1}</span>
                                                <span className="text-[9px] bg-green-500/10 text-green-400 border border-green-500/20 px-1.5 py-0.5 rounded flex items-center gap-1">
                                                    <Activity className="w-2.5 h-2.5" /> Ativa
                                                </span>
                                            </div>
                                            <button type="button" onClick={() => handleRemoveKey(idx)} aria-label={`Remover chave ${idx + 1}`} title="Remover esta chave" className="min-h-[40px] min-w-[40px] flex items-center justify-center text-slate-400 hover:text-red-400 p-1 rounded-lg">
                                                <X aria-hidden="true" className="w-4 h-4" />
                                            </button>
                                        </div>
                                    ))}
                                </div>
                            )}

                            {/* Add New Key Input */}
                            <div className="flex gap-2">
                                <div className="relative flex-1">
                                    <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                        <Shield className="h-4 w-4 text-slate-500" />
                                    </div>
                                    <input
                                        id="settings-new-gemini-key"
                                        type="password"
                                        autoComplete="off"
                                        spellCheck={false}
                                        value={newKeyInput}
                                        onChange={(e) => setNewKeyInput(e.target.value)}
                                        placeholder="Adicionar nova chave do AI Studio"
                                        className="block w-full pl-10 pr-3 py-2.5 border border-slate-700 rounded-lg leading-5 bg-slate-950 text-slate-300 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-orange-500 focus:border-orange-500 sm:text-sm"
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
                            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                                As chaves são ofuscadas com AES-GCM antes de serem salvas neste navegador — isso NÃO é segurança real: a chave de criptografia fica no mesmo localStorage, então qualquer script malicioso na página (XSS) ou extensão maliciosa pode lê-las. A proteção de verdade é a cópia na nuvem (via Edge Function, só o servidor lê). Não use este navegador em máquina compartilhada.
                                <br/>Obtenha em <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="text-orange-300 hover:underline">Google AI Studio</a>.
                            </p>
                        </div>
                    </div>
                </section>

                <AutomationTestPanel onAddKey={addKey} savedKeys={apiKeys} />

                {/* PEXELS CONFIGURATION */}
                <section className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Activity aria-hidden="true" className="w-5 h-5 text-emerald-400" />
                            Configuração Pexels API (Banco de Vídeos)
                        </h2>
                        <p className="text-sm text-slate-400 mt-1">Banco de vídeos e imagens de estoque para os visuais.</p>
                    </div>
                    
                    <div className="p-6 space-y-4">
                        <div>
                            <label htmlFor="settings-pexels-key" className="block text-sm font-medium text-slate-300 mb-2">
                                Chave de API Pexels
                            </label>
                            <div className="relative">
                                <div className="absolute inset-y-0 left-0 pl-3 flex items-center pointer-events-none">
                                    <Key className="h-4 w-4 text-slate-500" />
                                </div>
                                <input
                                    id="settings-pexels-key"
                                    type="password"
                                    autoComplete="off"
                                    spellCheck={false}
                                    value={pexelsKey}
                                    onChange={(e) => setPexelsKey(e.target.value)}
                                    placeholder="Cole sua chave da Pexels aqui"
                                    className="block w-full pl-10 pr-3 py-2.5 border border-slate-700 rounded-lg leading-5 bg-slate-950 text-slate-300 placeholder-slate-600 focus:outline-none focus:ring-2 focus:ring-emerald-500 focus:border-emerald-500 sm:text-sm"
                                />
                            </div>
                            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                                Usada para buscar filmagens de estoque (stock footage) quando o Gemini não gera imagens.
                                <br/>Obtenha em <a href="https://www.pexels.com/api/new/" target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline">Pexels API</a>.
                            </p>
                        </div>
                    </div>
                </section>

                {/* ACCOUNT INTEGRATION */}
                <section className="bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60 flex justify-between items-center">
                        <div>
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <User aria-hidden="true" className="w-5 h-5 text-orange-400" />
                            Integração Conta Google
                        </h2>
                        <p className="text-sm text-slate-400 mt-1">Login do app e vínculo com o canal do YouTube, nesta ordem.</p>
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
                                    onChange={(e) => setClientIdInput(e.target.value)}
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
                                <div className="mt-3 flex items-center gap-2">
                                    <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer" className="text-xs text-blue-300 hover:underline flex items-center gap-1 min-h-[32px]">Ir para Google Cloud Console <ExternalLink className="w-3 h-3" /></a>
                                </div>
                            </div>
                        </div>

                        <div className={`transition-opacity duration-300 ${!clientIdInput ? 'opacity-50 pointer-events-none' : 'opacity-100'}`}>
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
                                        <button onClick={logout} className="z-10 flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-red-500/10 text-red-400 border border-red-500/20 hover:bg-red-500/20"><LogOut className="w-4 h-4" /> Sair</button>
                                    </>
                                ) : (
                                    <>
                                        <div className="flex items-center gap-4 z-10">
                                            <div className="w-12 h-12 rounded-full bg-slate-800 flex items-center justify-center"><User className="w-6 h-6 text-slate-500" /></div>
                                            <div><h3 className="font-bold text-white text-lg">Modo Convidado</h3><p className="text-sm text-slate-400">Faça login para salvar.</p></div>
                                        </div>
                                        <button onClick={login} disabled={isAuthLoading || !clientIdInput} className="z-10 flex items-center gap-2 px-5 py-2.5 rounded-lg text-sm font-bold bg-white text-slate-900 hover:bg-orange-50 disabled:opacity-50">{isAuthLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <LogIn className="w-4 h-4" />} Entrar</button>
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
                                                <button onClick={disconnectYoutube} className="px-4 py-2 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded-lg text-sm border border-slate-700">Desconectar</button>
                                            </>
                                        ) : (
                                            <>
                                                <div className="flex items-center gap-4"><div className="w-12 h-12 bg-slate-800 rounded-lg flex items-center justify-center border border-slate-700"><Link2 className="w-6 h-6 text-slate-500" /></div><div><h3 className="font-bold text-white text-lg">Sem Canal</h3><p className="text-sm text-slate-400">Vincule para upload automático.</p></div></div>
                                                <button onClick={() => alert('Conecte o YouTube dentro da aba Settings de cada projeto. Isso garante que cada canal use o refresh token correto.')} disabled={isAuthLoading} className="px-5 py-2.5 bg-red-600 hover:bg-red-500 text-white rounded-lg text-sm font-bold shadow-lg flex items-center gap-2">{isAuthLoading ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Youtube className="w-4 h-4" />} Conectar por projeto</button>
                                            </>
                                        )}
                                    </div>
                                </div>
                            )}
                        </div>
                    </div>
                </section>

                <LocalAgentsPanel />

                <div className="sticky bottom-4 z-20 flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-4 pb-1 bg-slate-950/85 backdrop-blur-md border border-slate-800 rounded-2xl px-4">
                    <p role="status" aria-live="polite" className="text-sm text-slate-300">
                        {isSaving ? 'Salvando e sincronizando…' : saveSuccess ? 'Configurações salvas.' : 'Alterou algo acima? Salve para aplicar e sincronizar com a automação.'}
                    </p>
                    <button
                        type="button"
                        onClick={handleSave}
                        disabled={isSaving}
                        className={`min-h-[48px] justify-center flex items-center gap-2 text-white px-8 py-3 rounded-xl font-bold shadow-lg transition-all disabled:opacity-70 active:scale-95 ${saveSuccess ? 'bg-green-600 hover:bg-green-500' : 'bg-orange-600 hover:bg-orange-500'}`}
                    >
                        {isSaving ? <RefreshCw className="w-5 h-5 animate-spin" /> : saveSuccess ? <CheckCircle className="w-5 h-5" /> : <Save className="w-5 h-5" />}
                        {isSaving ? 'Salvando...' : saveSuccess ? 'Salvo!' : 'Salvar e Criptografar'}
                    </button>
                </div>
            </div>
        </div>
    );
};

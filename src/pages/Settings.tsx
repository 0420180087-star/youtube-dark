import React, { useState, useEffect } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { encryptData, decryptData } from '../services/securityService';
import { supabase } from '../lib/supabaseClient';
import { Settings as SettingsIcon, Key, Shield, LogOut, CheckCircle, RefreshCw, AlertTriangle, LogIn, Copy, ExternalLink, Plus, X, Activity, Cloud, CloudOff } from 'lucide-react';

import { getUserSettings, saveUserSettings, renewGoogleToken } from '../services/userDataService';
import { sendKeysToAutomation, getKeyDropStatus } from '../services/keyDropService';
import { GeminiTest } from '../components/AutomationTestPanel';
import { PageHeader } from '../components/PageHeader';
import { strings } from '../lib/strings';
import { formatDateTime } from '../lib/datetime';

type CloudSyncState = 'unknown' | 'checking' | 'synced' | 'pending' | 'local_only' | 'error';

export const Settings: React.FC = () => {
    const { user, logout, googleClientId, setGoogleClientId } = useAuth();
    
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
    const [confirmClientIdSave, setConfirmClientIdSave] = useState(false);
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
                } catch { /* formato antigo inválido — segue o fallback */ }
            }

            // Fallback: Check for old single key format and migrate
            const singleKeyEnc = localStorage.getItem(singleKeyStorageKey) || localStorage.getItem('ds_api_key');
            if (singleKeyEnc) {
                try {
                    const decrypted = await decryptData(singleKeyEnc);
                    setApiKeys([decrypted]);
                } catch { /* chave única inválida — ignora */ }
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
                } catch { /* chave Pexels local inválida — ignora */ }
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
        await syncToCloud(next, savedPexelsKey);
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
        await syncToCloud(newList, savedPexelsKey);
        setKeyFeedback({ ok: true, text: 'Chave removida da lista. A automação deixa de usá-la; confira o selo da nuvem acima.' });
    };

    const [params, setParams] = useSearchParams();
    const copy = strings.settings;
    const requested = params.get('tab');
    const tab = requested === 'account' || requested === 'advanced' ? requested : 'apis';
    const handleSave = async () => {
        const cleanClientIdEarly = clientIdInput.trim();
        if (tab === 'advanced') {
        if (cleanClientIdEarly && !cleanClientIdEarly.endsWith('.apps.googleusercontent.com') && !confirmClientIdSave) {
            setConfirmClientIdSave(true);
            setSaveFeedback({ ok: false, text: 'Nada foi salvo ainda: o Client ID não parece ser um ID padrão do Google (deve terminar em .apps.googleusercontent.com). Corrija na seção Conta Google ou clique em "Salvar mesmo assim" para gravar do jeito que está.' });
            return;
        }
        setConfirmClientIdSave(false);
        try {
          await setGoogleClientId(cleanClientIdEarly);
          setSaveFeedback({ ok: true, text: copy.saved });
        } catch {
          setSaveFeedback({ ok: false, text: copy.saveError });
        }
        return;
        }
        setIsSaving(true);
        setSaveSuccess(false);
        setSaveFeedback(null);

        try {
            // 2. Save Pexels Key
            if (pexelsKey.trim()) {
                const encPexels = await encryptData(pexelsKey.trim());
                localStorage.setItem('ds_pexels_api_key', encPexels);
            } else {
                localStorage.removeItem('ds_pexels_api_key');
            }

            setSavedPexelsKey(pexelsKey.trim());

            // 4. Sync to Supabase (via Edge Function user-data) so the GitHub
            //    Actions runner can read these keys per user. O selo na tela
            //    reflete a leitura de volta, não o que foi digitado.
            const cloudOk = await syncToCloud(apiKeys, pexelsKey);
            if (!cloudOk) {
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

    const dirty = tab === 'apis' ? pexelsKey.trim() !== savedPexelsKey
      : tab === 'advanced' && clientIdInput.trim() !== googleClientId.trim();
    const saveControl = <div className="space-y-3">
      {saveFeedback && <p role={saveFeedback.ok ? 'status' : 'alert'} className="text-sm">{saveFeedback.text}</p>}
      {saveSuccess && <p role="status">{copy.saved}</p>}
      {(dirty || isSaving) && <button type="button" disabled={isSaving} onClick={handleSave} className="ds-button ds-primary">
        {isSaving ? strings.common.loading : confirmClientIdSave ? copy.forceSave : strings.common.save}
      </button>}
    </div>;
    return (
      <div className="max-w-4xl space-y-6">
        <PageHeader icon={SettingsIcon} title={strings.pages.settings} />
        <nav className="ds-tabs" aria-label={strings.pages.settings}>
          {(['apis','account','advanced'] as const).map(key => <button key={key} aria-pressed={tab === key}
            onClick={() => { setSaveFeedback(null); setSaveSuccess(false); setParams({tab:key}); }}>
            {copy[key]}{(key === 'apis' ? pexelsKey.trim() !== savedPexelsKey || newKeyInput.trim() :
              key === 'advanced' && clientIdInput.trim() !== googleClientId.trim()) ? ' •' : ''}
          </button>)}
        </nav>
        {tab === 'apis' && <>
                {/* API CONFIGURATION */}
                <section id="settings-gemini" className="scroll-mt-24 bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Key aria-hidden="true" className="w-5 h-5 text-orange-400" />
                            Gemini
                        </h2>
                        <p className="text-sm text-muted-foreground">{copy.gemini}</p>
                    </div>
                    
                    <div className="p-6 space-y-6">
                         <div>
                            <div className="flex justify-between items-center mb-2">
                                <label htmlFor="settings-new-gemini-key" className="block text-sm font-medium text-slate-300">
                                    Chaves de API {user?.name ? `(para ${user.name})` : ''}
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

                                <button type="button"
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
                                    <button type="button"
                                        onClick={() => syncToCloud(apiKeys, savedPexelsKey, true)}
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
                                        Último recebimento pela automação ({formatDateTime(dropStatus.at)}): {ok ? 'chaves aplicadas ✔' : dropStatus.detail}
                                        {outdated ? ' (registro antigo — não reflete a tentativa atual)' : ''}
                                    </p>
                                );
                            })()}

                            {cloudInfo && (
                                <p className="mb-2 text-xs text-slate-400">
                                    Na nuvem: <span className="text-slate-200 font-medium">{cloudInfo.count} chave(s)</span> salvas para <span className="text-slate-200 font-medium">{cloudInfo.email}</span>
                                    {cloudInfo.updatedAt ? ` · atualizado em ${formatDateTime(cloudInfo.updatedAt)}` : ''}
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
                                <div key={idx} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3">
                                            <div className="flex items-center gap-2 text-slate-400 font-mono text-xs">
                                                <Key className="w-3 h-3 text-slate-400" />
                                    <span>••••{k.length > 8 && k.slice(-4)}</span>
                                                <span className="text-xs bg-slate-800 px-1 rounded text-slate-400">#{idx + 1}</span>
                                  </div>
                                  <GeminiTest apiKey={k} />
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
                                <a href="https://aistudio.google.com/app/apikey" target="_blank" rel="noreferrer" className="text-orange-300 hover:underline">Google AI Studio</a>
                            </p>
                        </div>
                    </div>
                </section>


                {/* PEXELS CONFIGURATION */}
                <section id="settings-pexels" className="scroll-mt-24 bg-slate-900/40 border border-slate-800 rounded-2xl overflow-hidden">
                    <div className="p-6 border-b border-slate-800 bg-slate-900/60">
                        <h2 className="text-lg font-bold text-white flex items-center gap-2">
                            <Activity aria-hidden="true" className="w-5 h-5 text-emerald-400" />
                            Pexels
                        </h2>
                        <p className="text-sm text-muted-foreground">{copy.pexels}</p>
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
                            ? copy.pending
                                    : savedPexelsKey
                                        ? 'Chave salva (não verificada — ainda não há teste automático para a Pexels).'
                                        : 'Nenhuma chave Pexels salva.'}
                            </p>
                            <p className="mt-2 text-xs text-slate-400 leading-relaxed">
                                Usada para buscar filmagens de estoque quando o Gemini não gera imagens.
                                <br/>Obtenha em <a href="https://www.pexels.com/api/new/" target="_blank" rel="noreferrer" className="text-emerald-300 hover:underline">Pexels API</a>.
                            </p>
                        </div>
                       {saveControl}
                    </div>
                </section>
              </>}
              {tab === 'advanced' && <section className="ds-panel">
                <Link className="action-link" to="/automation?tab=diagnostics">{strings.automation.diagnostics}</Link>
                         <div className="p-5 bg-yellow-900/10 border border-yellow-700/30 rounded-xl mb-4 space-y-4">
                            <div>
                                <label htmlFor="settings-google-client-id" className="block text-xs font-bold text-yellow-400 uppercase tracking-wider mb-2">
                                {strings.login.clientIdLabel}
                                </label>
                                <input
                                id="settings-google-client-id"
                                readOnly={!!import.meta.env.VITE_GOOGLE_CLIENT_ID?.trim()}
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
                                <AlertTriangle aria-hidden="true" className="w-4 h-4" /> {copy.origin}
                                </label>
                                <div className="flex gap-2">
                                    <input
                                        id="settings-js-origin"
                                        type="text"
                                        readOnly
                                        value={currentOrigin}
                                        className="block w-full px-4 py-2 border border-slate-700 rounded-lg bg-slate-900 text-green-400 font-bold text-sm font-mono"
                                    />
                                    <button type="button" onClick={copyOrigin} className="min-h-[44px] px-4 bg-brand hover:bg-orange-400 text-brand-foreground rounded-lg font-bold flex items-center gap-2"><Copy aria-hidden="true" className="w-4 h-4" /> Copiar</button>
                                </div>
                                {copyFeedback && <p role="status" aria-live="polite" className="mt-3 text-sm text-slate-200">{copyFeedback}</p>}
                                <div className="mt-3 flex items-center gap-2">
                                    <a href="https://console.cloud.google.com/apis/credentials" target="_blank" rel="noreferrer" className="text-xs text-blue-300 hover:underline flex items-center gap-1 min-h-[44px]">Ir para Google Cloud Console <ExternalLink className="w-3 h-3" /></a>
                                </div>
                            </div>
                        </div>
                {saveControl}
              </section>}
              {tab === 'account' && <section className="ds-panel" id="settings-conta">
                <p className="text-sm text-muted-foreground">{copy.owner}</p>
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
                                        <button type="button" onClick={logout} className="z-10 min-h-[44px] flex items-center gap-2 px-4 py-2 rounded-lg text-sm font-medium bg-red-500/10 text-red-300 border border-red-500/20 hover:bg-red-500/20 disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"><LogOut className="w-4 h-4" /> Sair</button>
                                    </>
                                ) : (
                                    <p className="text-sm text-slate-400">
                                        Sessão expirada — saia e entre novamente para continuar.
                                    </p>
                                )}
                            </div>

              </section>}
      </div>
    );
};

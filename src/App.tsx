/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { onAuthStateChanged, User } from 'firebase/auth';
import {
  auth,
  signInWithGoogle,
  signInWithGoogleRedirect,
  resolveGoogleRedirectResult,
  signOutFirebase,
} from './firebase';
import firebaseConfig from '../firebase-applet-config.json';
import {
  CompanyConfig,
  WhatsAppSector,
  BioLinkItem,
  LeadRecord,
  PixClickRecord,
  LinkClickRecord,
  ActiveTab,
  AppMode,
  BioStep,
  PrivateIntegrations,
} from './types';
import { isAuthorizedAdminEmail } from './data/initialData';
import {
  loadCompanyConfig,
  saveCompanyConfig,
  loadSectors,
  saveSectors,
  loadBioLinks,
  saveBioLinks,
  loadLeads,
  saveLeads,
  loadPendingLeads,
  loadPixClicks,
  savePixClicks,
  recordLocalPixClick,
  clearPixClicks,
  loadLinkClicks,
  saveLinkClicks,
  recordLocalLinkClick,
  clearLinkClicks,
} from './utils/storage';
import {
  ensureSingleTenantSeeded,
  recoverLegacyLeadsAndTelemetry,
  importLeadsBatchToFirestore,
  syncLeadsFromGoogleSheet,
  flushPendingLeadsToFirestore,
  LeadRecoveryResult,
  subscribeToPublicConfig,
  subscribeToIntegrations,
  subscribeToVisits,
  saveConfigToFirestore,
  subscribeToSectors,
  saveSectorsToFirestore,
  subscribeToBioLinks,
  saveBioLinksToFirestore,
  subscribeToLeads,
  addLeadToFirestore,
  updateLeadStatusInFirestore,
  deleteLeadFromFirestore,
  subscribeToPixClicks,
  recordPixClickInFirestore,
  deletePixClickFromFirestore,
  subscribeToLinkClicks,
  recordLinkClickInFirestore,
  deleteLinkClickFromFirestore,
} from './utils/firestoreService';

import { AdminHeader } from './components/AdminHeader';
import { AdminNavBar } from './components/AdminNavBar';
import { AdminContacts } from './components/AdminContacts';
import { AdminSettings } from './components/AdminSettings';
import { AdminLinks } from './components/AdminLinks';
import { AdminAnalytics } from './components/AdminAnalytics';

import { BioHome } from './components/BioHome';
import { BioLeadForm } from './components/BioLeadForm';

export default function App() {
  const [mode, setMode] = useState<AppMode>('bio');
  const [adminTab, setAdminTab] = useState<ActiveTab>('contacts');

  // Firebase Auth State
  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [loginErrorCode, setLoginErrorCode] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [showLoginModal, setShowLoginModal] = useState(false);

  const bootstrappedUidRef = useRef<string | null>(null);
  const recoveryDoneRef = useRef(false);

  // Domain Data
  const [publicConfig, setPublicConfig] = useState<CompanyConfig>(() => loadCompanyConfig());
  const [integrations, setIntegrations] = useState<Partial<PrivateIntegrations>>({});
  const [visitsCount, setVisitsCount] = useState<number>(0);
  const [sectors, setSectors] = useState<WhatsAppSector[]>(() => loadSectors());
  const [links, setLinks] = useState<BioLinkItem[]>(() => loadBioLinks());
  const [leads, setLeads] = useState<LeadRecord[]>(() => loadLeads());
  const [pixClicks, setPixClicks] = useState<PixClickRecord[]>(() => loadPixClicks());
  const [linkClicks, setLinkClicks] = useState<LinkClickRecord[]>(() => loadLinkClicks());

  // Bio customer journey step
  const [bioStep, setBioStep] = useState<BioStep>('step1_select');
  const [selectedLink, setSelectedLink] = useState<BioLinkItem | null>(null);
  const [selectedSector, setSelectedSector] = useState<WhatsAppSector | null>(null);

  const config: CompanyConfig = useMemo(
    () => ({
      ...publicConfig,
      ...integrations,
      totalVisits: visitsCount || publicConfig.totalVisits || 0,
    }),
    [publicConfig, integrations, visitsCount]
  );

  const isAdmin = Boolean(
    authUser?.emailVerified && isAuthorizedAdminEmail(authUser.email)
  );

  // 1. Firebase Auth Listener & Pending Leads Retry
  useEffect(() => {
    const retryPending = () => {
      flushPendingLeadsToFirestore().catch(() => {});
    };
    retryPending();
    window.addEventListener('online', retryPending);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') retryPending();
    };
    document.addEventListener('visibilitychange', onVisibility);

    const unsub = onAuthStateChanged(auth, (user) => {
      setAuthUser(user);
      setAuthReady(true);
      if (!user) {
        bootstrappedUidRef.current = null;
      }
    });

    resolveGoogleRedirectResult()
      .then((redirectUser) => {
        if (redirectUser?.emailVerified) {
          setShowLoginModal(false);
          setMode('admin');
        }
      })
      .catch((err) => {
        const code = (err as { code?: string })?.code || '';
        if (code === 'auth/unauthorized-domain') {
          setLoginErrorCode('unauthorized-domain');
          setLoginError(
            `Este domínio (${window.location.hostname}) ainda não está autorizado no Firebase Authentication.`
          );
          setShowLoginModal(true);
        }
      });

    return () => {
      unsub();
      window.removeEventListener('online', retryPending);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // 2. Seed / Migrate Single-Tenant Data & Recover Legacy Leads when Admin Authenticates
  useEffect(() => {
    if (!authUser || !isAdmin) return;
    if (bootstrappedUidRef.current !== authUser.uid) {
      bootstrappedUidRef.current = authUser.uid;
      recoveryDoneRef.current = false;
      ensureSingleTenantSeeded(authUser)
        .catch((err) => {
          console.warn('Seed/migration notice:', err);
        })
        .finally(() => {
          recoveryDoneRef.current = true;
        });
    }
  }, [authUser, isAdmin]);

  // 3. Public Subscriptions (safe for anonymous bio visitors)
  useEffect(() => {
    const unsubConfig = subscribeToPublicConfig((remoteConfig) => {
      setPublicConfig(remoteConfig);
      saveCompanyConfig(remoteConfig);
    });

    const unsubVisits = subscribeToVisits((count) => {
      setVisitsCount(count);
    });

    const unsubSectors = subscribeToSectors((remoteSectors) => {
      if (remoteSectors && remoteSectors.length > 0) {
        setSectors(remoteSectors);
        saveSectors(remoteSectors);
      }
    });

    const unsubLinks = subscribeToBioLinks((remoteLinks) => {
      if (remoteLinks && remoteLinks.length > 0) {
        setLinks(remoteLinks);
        saveBioLinks(remoteLinks);
      }
    });

    const handleStorageChange = (e: StorageEvent) => {
      if (e.key === 'smartlink_company_config' && e.newValue) {
        try {
          setPublicConfig(JSON.parse(e.newValue));
        } catch {}
      }
    };

    const handleCustomConfigSync = (e: Event) => {
      const customEvent = e as CustomEvent<{ config: CompanyConfig }>;
      if (customEvent.detail?.config) {
        setPublicConfig(customEvent.detail.config);
      }
    };

    window.addEventListener('storage', handleStorageChange);
    window.addEventListener('smartlink_config_updated', handleCustomConfigSync);

    return () => {
      unsubConfig();
      unsubVisits();
      unsubSectors();
      unsubLinks();
      window.removeEventListener('storage', handleStorageChange);
      window.removeEventListener('smartlink_config_updated', handleCustomConfigSync);
    };
  }, []);

  // 4. Protected Admin-Only Subscriptions (PII & Integrations)
  useEffect(() => {
    if (mode !== 'admin' || !isAdmin) {
      return;
    }

    const unsubIntegrations = subscribeToIntegrations((remoteIntegrations) => {
      setIntegrations(remoteIntegrations);
    });

    const unsubLeads = subscribeToLeads((remoteLeads) => {
      const pending = loadPendingLeads();
      const remoteIds = new Set(remoteLeads.map((l) => l.id));
      const unsyncedLocal = pending.filter((l) => !remoteIds.has(l.id));
      if (unsyncedLocal.length > 0) {
        flushPendingLeadsToFirestore().catch(() => {});
      }
      const merged = unsyncedLocal.length > 0 ? [...unsyncedLocal, ...remoteLeads] : remoteLeads;
      if (merged.length > 0) {
        setLeads(merged);
        saveLeads(merged);
      } else if (recoveryDoneRef.current) {
        setLeads([]);
        saveLeads([]);
      }
    });

    const unsubPix = subscribeToPixClicks((remoteClicks) => {
      setPixClicks(remoteClicks);
      savePixClicks(remoteClicks);
    });

    const unsubLinkClicks = subscribeToLinkClicks((remoteClicks) => {
      setLinkClicks(remoteClicks);
      saveLinkClicks(remoteClicks);
    });

    return () => {
      unsubIntegrations();
      unsubLeads();
      unsubPix();
      unsubLinkClicks();
    };
  }, [mode, isAdmin]);

  // CRUD Handlers
  const handleUpdateConfig = (newConfig: CompanyConfig) => {
    setPublicConfig(newConfig);
    setIntegrations({
      evolutionApiUrl: newConfig.evolutionApiUrl,
      evolutionApiKey: newConfig.evolutionApiKey,
      evolutionInstanceName: newConfig.evolutionInstanceName,
      evolutionAutoSendEnabled: newConfig.evolutionAutoSendEnabled,
      evolutionSendToClient: newConfig.evolutionSendToClient,
      evolutionSendToCompany: newConfig.evolutionSendToCompany,
      evolutionClientMessageTemplate: newConfig.evolutionClientMessageTemplate,
      evolutionCompanyMessageTemplate: newConfig.evolutionCompanyMessageTemplate,
    });
    saveCompanyConfig(newConfig);
    saveConfigToFirestore(newConfig).catch(console.error);
  };

  const handleUpdateSectors = (newSectors: WhatsAppSector[]) => {
    setSectors(newSectors);
    saveSectors(newSectors);
    saveSectorsToFirestore(newSectors).catch(console.error);
  };

  const handleUpdateLinks = (newLinks: BioLinkItem[]) => {
    setLinks(newLinks);
    saveBioLinks(newLinks);
    saveBioLinksToFirestore(newLinks).catch(console.error);
  };

  const handleAddLead = async (newLead: LeadRecord): Promise<void> => {
    setLeads((prev) => {
      const updated = [newLead, ...prev.filter((l) => l.id !== newLead.id)];
      saveLeads(updated);
      return updated;
    });
    await addLeadToFirestore(newLead);
  };

  const handleUpdateLeadStatus = (leadId: string, status: LeadRecord['status']) => {
    const updated = leads.map((l) => (l.id === leadId ? { ...l, status } : l));
    setLeads(updated);
    saveLeads(updated);
    updateLeadStatusInFirestore(leadId, status).catch(console.error);
  };

  const handleDeleteLead = (leadId: string) => {
    const updated = leads.filter((l) => l.id !== leadId);
    setLeads(updated);
    saveLeads(updated);
    deleteLeadFromFirestore(leadId).catch(console.error);
  };

  const handleRecoverLeads = async (extraSlugs?: string[]): Promise<LeadRecoveryResult> => {
    if (!authUser) {
      return {
        recoveredLeads: 0,
        recoveredClicks: 0,
        totalLeads: leads.length,
        foundInRoot: leads.length,
        foundInTenants: 0,
        foundInLocal: 0,
        scannedSlugs: [],
      };
    }
    const result = await recoverLegacyLeadsAndTelemetry(authUser, extraSlugs);
    recoveryDoneRef.current = true;
    return result;
  };

  const handleImportLeads = async (records: LeadRecord[]): Promise<number> => {
    const count = await importLeadsBatchToFirestore(records);
    if (count > 0) {
      const existingIds = new Set(leads.map((l) => l.id));
      const newOnes = records.filter((r) => !existingIds.has(r.id));
      if (newOnes.length > 0) {
        const merged = [...newOnes, ...leads];
        setLeads(merged);
        saveLeads(merged);
      }
    }
    return count;
  };

  const handleSyncFromGoogleSheet = async () => {
    return syncLeadsFromGoogleSheet(config.googleScriptUrl || '');
  };

  const handleClearPixClicks = () => {
    const snapshot = [...pixClicks];
    setPixClicks([]);
    clearPixClicks();
    snapshot.forEach((c) => deletePixClickFromFirestore(c.id).catch(console.error));
  };

  const handleClearLinkClicks = () => {
    const snapshot = [...linkClicks];
    setLinkClicks([]);
    clearLinkClicks();
    snapshot.forEach((c) => deleteLinkClickFromFirestore(c.id).catch(console.error));
  };

  // Flow from Bio Screen 1 -> Screen 2
  const handleBioSelectOption = (link: BioLinkItem, sector?: WhatsAppSector) => {
    const isPix =
      link.id === 'link-4' ||
      link.sectorId === 'pix' ||
      link.title.toLowerCase().includes('pix') ||
      link.subtitle?.toLowerCase().includes('pix');

    const defaultPixUrl = isPix ? 'https://pix.novaisp.com.br/login' : null;
    const rawUrl = link.customUrl || defaultPixUrl;
    let destinationUrl = rawUrl?.trim() || null;
    if (destinationUrl && !/^https?:\/\//i.test(destinationUrl)) {
      destinationUrl = `https://${destinationUrl}`;
    }

    const now = new Date();
    const formattedTimestamp = now.toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' });
    const fullDateIso = now.toISOString();

    const linkRecord: LinkClickRecord = {
      id: `click-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
      timestamp: formattedTimestamp,
      fullDate: fullDateIso,
      linkId: link.id,
      linkTitle: link.title,
      sectorId: link.sectorId,
      sectorName: sector?.name || link.sectorId,
      destinationUrl: destinationUrl || '',
      origin: config.detectedOrigin || 'Instagram Bio',
      isDirectLink: Boolean(destinationUrl),
    };

    const updatedLinkClicks = recordLocalLinkClick(linkRecord);
    setLinkClicks(updatedLinkClicks);
    const pendingSaves: Promise<unknown>[] = [
      recordLinkClickInFirestore(linkRecord).catch(console.error),
    ];

    if (isPix) {
      const pixRecord: PixClickRecord = {
        id: `pix-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`,
        timestamp: formattedTimestamp,
        fullDate: fullDateIso,
        linkId: link.id,
        linkTitle: link.title,
        destinationUrl: destinationUrl || '',
        origin: config.detectedOrigin || 'Instagram Bio',
      };

      const updated = recordLocalPixClick(pixRecord);
      setPixClicks(updated);
      pendingSaves.push(recordPixClickInFirestore(pixRecord).catch(console.error));

      if (config.googleScriptUrl) {
        try {
          pendingSaves.push(
            fetch(config.googleScriptUrl, {
              method: 'POST',
              mode: 'no-cors',
              keepalive: true,
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                action: 'pix_click',
                timestamp: pixRecord.timestamp,
                fullDate: pixRecord.fullDate,
                lead: {
                  id: pixRecord.id,
                  name: 'Clique Direto (PIX)',
                  phone: '-',
                  sector: 'Pague com PIX',
                  origin: pixRecord.origin,
                  timestamp: pixRecord.timestamp,
                  status: 'redirected',
                },
              }),
            }).catch(() => {})
          );
        } catch {}
      }
    }

    if (destinationUrl) {
      const win = window.open(destinationUrl, '_blank', 'noopener,noreferrer');
      if (!win || win.closed || typeof win.closed === 'undefined') {
        void Promise.race([
          Promise.allSettled(pendingSaves),
          new Promise((resolve) => setTimeout(resolve, 1200)),
        ]).finally(() => {
          window.location.href = destinationUrl!;
        });
      }
      return;
    }

    const targetSector =
      sector || sectors.find((s) => s.id === link.sectorId) || sectors[0];
    setSelectedLink(link);
    setSelectedSector(targetSector);
    setBioStep('step2_lead');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const handleBioBackToSelect = () => {
    setBioStep('step1_select');
  };

  // Trigger Admin Access (Google Sign-In)
  const handleRequestAdmin = () => {
    if (authUser && authUser.emailVerified) {
      setMode('admin');
    } else {
      setLoginError('');
      setLoginErrorCode(null);
      setShowLoginModal(true);
    }
  };

  const handleGoogleSignIn = async () => {
    setAuthBusy(true);
    setLoginError('');
    setLoginErrorCode(null);
    try {
      const user = await signInWithGoogle();
      if (!user.emailVerified) {
        setLoginError('Sua conta Google precisa ter o e-mail verificado para acessar o painel.');
        return;
      }
      setShowLoginModal(false);
      setMode('admin');
    } catch (err) {
      const errCode = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : String(err);
      const isTopWindow = typeof window !== 'undefined' && window.self === window.top;

      if (
        errCode === 'auth/popup-closed-by-user' ||
        errCode === 'auth/cancelled-popup-request' ||
        msg.includes('popup-closed-by-user') ||
        msg.includes('cancelled-popup-request')
      ) {
        setLoginError('Login cancelado. Clique novamente para entrar com sua conta Google.');
      } else if (
        errCode === 'auth/unauthorized-domain' ||
        msg.includes('unauthorized-domain')
      ) {
        setLoginErrorCode('unauthorized-domain');
        const currentHost = typeof window !== 'undefined' ? window.location.hostname : 'seu-site.vercel.app';
        setLoginError(
          `Domínio não autorizado (${currentHost}). Adicione este domínio em Firebase Console > Authentication > Configurações > Domínios autorizados.`
        );
      } else if (
        errCode === 'auth/popup-blocked' ||
        errCode === 'auth/operation-not-supported-in-this-environment' ||
        msg.includes('popup-blocked')
      ) {
        if (isTopWindow) {
          try {
            await signInWithGoogleRedirect();
            return;
          } catch (redirectErr) {
            const redirectCode = (redirectErr as { code?: string })?.code || '';
            setLoginErrorCode('popup-blocked');
            setLoginError(
              `O navegador bloqueou o popup de login (${redirectCode || 'popup-blocked'}). Permita popups para este site e tente novamente.`
            );
          }
        } else {
          setLoginErrorCode('popup-blocked');
          setLoginError(
            'O navegador bloqueou a janela do Google. Permita popups para este site e tente novamente.'
          );
        }
      } else if (
        errCode === 'auth/network-request-failed' ||
        msg.includes('network-request-failed')
      ) {
        setLoginError('Falha de rede ao conectar com o Google. Verifique sua internet e tente novamente.');
      } else {
        setLoginError(
          `Não foi possível autenticar com o Google (${errCode || 'erro inesperado'}). Tente novamente.`
        );
      }
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    try {
      await signOutFirebase();
    } catch (err) {
      console.warn('Sign out error:', err);
    }
    setMode('bio');
    setBioStep('step1_select');
  };

  const handleViewBio = () => {
    setMode('bio');
    setBioStep('step1_select');
  };

  const currentSector = selectedSector || sectors[0];
  const currentLink = selectedLink || links[0];

  const getHeaderTitle = () => {
    switch (adminTab) {
      case 'contacts':
        return 'Lead Contacts';
      case 'settings':
        return 'Admin Settings';
      case 'links':
        return 'Gerenciar Links';
      case 'analytics':
        return 'Métricas da Bio';
    }
  };

  return (
    <div className="min-h-screen bg-[#f8f9ff] text-[#0b1c30] flex flex-col font-sans selection:bg-[#6ffbbe] selection:text-[#002113]">
      {/* Main View Router */}
      {mode === 'bio' ? (
        <div className="flex-1 w-full flex flex-col">
          {bioStep === 'step1_select' ? (
            <BioHome
              config={config}
              links={links}
              sectors={sectors}
              onSelectOption={handleBioSelectOption}
              onGoToAdmin={handleRequestAdmin}
              isPreview={false}
            />
          ) : (
            <BioLeadForm
              config={config}
              selectedLink={currentLink}
              selectedSector={currentSector}
              onBack={handleBioBackToSelect}
              onLeadCaptured={handleAddLead}
              onGoToAdmin={handleRequestAdmin}
              isPreview={false}
            />
          )}
        </div>
      ) : (
        /* Admin Mode (Protected by Firebase Google Auth) */
        <div className="flex-1 flex flex-col pt-16">
          <AdminHeader
            title={getHeaderTitle()}
            companyName={config.name}
            userEmail={authUser?.email}
            onViewBio={handleViewBio}
            onLogout={handleAdminLogout}
          />

          <main className="flex-1 w-full pb-20">
            {!authReady ? (
              <div className="max-w-md mx-auto mt-16 p-6 text-center flex flex-col items-center gap-3">
                <div className="w-10 h-10 rounded-full border-2 border-[#10b981] border-t-transparent animate-spin" />
                <p className="text-sm font-medium text-slate-600">
                  Carregando painel...
                </p>
              </div>
            ) : !isAdmin ? (
              <div className="max-w-md mx-auto mt-12 p-6 rounded-2xl bg-white border border-slate-200 shadow-xs text-center flex flex-col items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[28px]">gpp_maybe</span>
                </div>
                <h2 className="font-display font-bold text-lg text-[#0b1c30]">
                  Acesso Restrito
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {authUser?.email
                    ? `A conta (${authUser.email}) não tem permissão de administrador para editar este painel.`
                    : 'Faça login com uma conta autorizada para gerenciar este painel.'}
                </p>
                <div className="flex items-center gap-2 pt-2">
                  {authUser && (
                    <button
                      type="button"
                      onClick={handleAdminLogout}
                      className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-[#0b1c30] cursor-pointer"
                    >
                      Sair
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setMode('bio')}
                    className="h-10 px-4 rounded-xl bg-[#10b981] hover:bg-[#059669] text-white text-xs font-semibold cursor-pointer"
                  >
                    Voltar à Bio
                  </button>
                </div>
              </div>
            ) : (
              <>
                {adminTab === 'contacts' && (
                  <AdminContacts
                    config={config}
                    leads={leads}
                    sectors={sectors}
                    onAddLead={handleAddLead}
                    onUpdateLeadStatus={handleUpdateLeadStatus}
                    onDeleteLead={handleDeleteLead}
                    onRecoverLeads={handleRecoverLeads}
                    onImportLeads={handleImportLeads}
                    onSyncGoogleSheet={handleSyncFromGoogleSheet}
                    onOpenSettings={() => setAdminTab('settings')}
                  />
                )}

                {adminTab === 'settings' && (
                  <AdminSettings
                    config={config}
                    sectors={sectors}
                    onSaveConfig={handleUpdateConfig}
                    onSaveSectors={handleUpdateSectors}
                    onViewBio={handleViewBio}
                  />
                )}

                {adminTab === 'links' && (
                  <AdminLinks
                    links={links}
                    sectors={sectors}
                    onSaveLinks={handleUpdateLinks}
                    onViewBio={handleViewBio}
                  />
                )}

                {adminTab === 'analytics' && (
                  <AdminAnalytics
                    config={config}
                    leads={leads}
                    sectors={sectors}
                    links={links}
                    pixClicks={pixClicks}
                    linkClicks={linkClicks}
                    onClearPixClicks={handleClearPixClicks}
                    onClearLinkClicks={handleClearLinkClicks}
                    onViewBio={handleViewBio}
                  />
                )}
              </>
            )}
          </main>

          {isAdmin && (
            <AdminNavBar
              activeTab={adminTab}
              onSelectTab={(tab) => setAdminTab(tab)}
              leadsCount={leads.length}
            />
          )}
        </div>
      )}

      {/* Firebase Google Authentication Modal */}
      {showLoginModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-2xl flex flex-col gap-4 border border-slate-100">
            <div className="flex flex-col items-center text-center gap-2">
              <div className="w-12 h-12 rounded-full bg-[#10b981]/15 text-[#006c49] flex items-center justify-center">
                <span
                  className="material-symbols-outlined text-[26px]"
                  style={{ fontVariationSettings: "'FILL' 1" }}
                >
                  admin_panel_settings
                </span>
              </div>
              <h2 className="font-display font-semibold text-lg text-[#0b1c30]">
                Painel Administrativo
              </h2>
              <p className="text-xs text-[#3c4a42] leading-relaxed">
                Entre com sua conta Google autorizada para gerenciar leads, links da Bio e configurações.
              </p>
            </div>

            {loginError && (
              <div className="p-3 rounded-xl bg-red-50 text-red-800 text-xs flex flex-col gap-2 border border-red-200">
                <div className="flex items-start gap-1.5">
                  <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5 text-red-600">error</span>
                  <span className="leading-relaxed">{loginError}</span>
                </div>

                {loginErrorCode === 'unauthorized-domain' && typeof window !== 'undefined' && (
                  <div className="flex flex-col gap-2 pt-1 border-t border-red-200/70">
                    <div className="flex items-center justify-between gap-2 bg-white px-2.5 py-1.5 rounded-lg border border-red-200">
                      <code className="text-[11px] font-mono text-[#0b1c30] truncate">
                        {window.location.hostname}
                      </code>
                      <button
                        type="button"
                        onClick={() => {
                          navigator.clipboard.writeText(window.location.hostname).catch(() => {});
                          setCopiedDomain(true);
                          setTimeout(() => setCopiedDomain(false), 2000);
                        }}
                        className="text-[11px] font-bold text-[#0051d5] hover:underline shrink-0 cursor-pointer"
                      >
                        {copiedDomain ? 'Copiado!' : 'Copiar'}
                      </button>
                    </div>
                    <a
                      href={`https://console.firebase.google.com/project/${firebaseConfig.projectId}/authentication/settings`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full h-8 rounded-lg bg-red-600 hover:bg-red-700 text-white text-[11px] font-semibold flex items-center justify-center gap-1"
                    >
                      <span>Abrir Domínios Autorizados no Firebase</span>
                      <span className="material-symbols-outlined text-[14px]">open_in_new</span>
                    </a>
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="button"
                disabled={authBusy}
                onClick={handleGoogleSignIn}
                className="w-full h-11 rounded-xl bg-[#0b1c30] hover:bg-slate-800 disabled:opacity-60 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-xs active:scale-[0.98] transition-all cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">login</span>
                <span>{authBusy ? 'Conectando ao Google...' : 'Entrar com Google'}</span>
              </button>

              {typeof window !== 'undefined' && window.self === window.top && (
                <button
                  type="button"
                  disabled={authBusy}
                  onClick={() => {
                    setAuthBusy(true);
                    setLoginError('');
                    signInWithGoogleRedirect().catch(() => {
                      setAuthBusy(false);
                      setLoginError('Não foi possível iniciar o redirecionamento com o Google.');
                    });
                  }}
                  className="w-full h-9 rounded-xl bg-[#e5eeff] hover:bg-[#dce9ff] disabled:opacity-60 text-[#0051d5] font-semibold text-xs transition-colors cursor-pointer"
                >
                  Alternativa: entrar por redirecionamento
                </button>
              )}

              <button
                type="button"
                disabled={authBusy}
                onClick={() => {
                  setShowLoginModal(false);
                  setLoginError('');
                  setLoginErrorCode(null);
                }}
                className="w-full h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#3c4a42] font-semibold text-xs transition-colors cursor-pointer"
              >
                Cancelar e voltar
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

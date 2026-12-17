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
  signInWithEmail,
  sendVerificationToCurrentUser,
  reloadCurrentUser,
  signOutFirebase,
} from './firebase';
import firebaseConfig from '../firebase-applet-config.json';
import {
  AdminAuthStatus,
  fetchAdminAuthStatus,
  setupAdminPassword,
  loginAdminWithPassword,
  verifyAdminSession,
} from './utils/adminApi';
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
  loadAllRecoverableLocalLeads,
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

  // Server Password Session (in-memory Bearer token only) & Optional Firebase Cloud Auth
  const [adminToken, setAdminToken] = useState<string | null>(null);
  const [authStatus, setAuthStatus] = useState<AdminAuthStatus | null>(null);
  const [statusLoading, setStatusLoading] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [confirmPasswordInput, setConfirmPasswordInput] = useState('');
  const [showPasswordText, setShowPasswordText] = useState(false);

  const [authUser, setAuthUser] = useState<User | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [loginError, setLoginError] = useState('');
  const [loginErrorCode, setLoginErrorCode] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState(false);
  const [showLoginModal, setShowLoginModal] = useState(false);

  const [showCloudPanel, setShowCloudPanel] = useState(false);
  const [cloudEmail, setCloudEmail] = useState('');
  const [cloudPassword, setCloudPassword] = useState('');
  const [cloudSyncBusy, setCloudSyncBusy] = useState(false);
  const [cloudNotice, setCloudNotice] = useState<string | null>(null);
  const [cloudError, setCloudError] = useState<string | null>(null);
  const [pendingCloudChanges, setPendingCloudChanges] = useState(false);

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

  const isFirebaseAdmin = Boolean(
    authUser?.emailVerified && isAuthorizedAdminEmail(authUser.email)
  );
  const isAdmin = Boolean(adminToken) || isFirebaseAdmin;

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
      .catch(() => {});

    return () => {
      unsub();
      window.removeEventListener('online', retryPending);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);

  // Verify in-memory admin session token when entering admin
  useEffect(() => {
    if (mode !== 'admin' || !adminToken) return;
    verifyAdminSession(adminToken).then((valid) => {
      if (!valid) {
        setAdminToken(null);
        if (!isFirebaseAdmin) {
          setMode('bio');
          setShowLoginModal(true);
          setLoginError('Sua sessão expirou. Digite a senha novamente.');
        }
      }
    });
  }, [mode, adminToken, isFirebaseAdmin]);

  // 2. Seed / Migrate Single-Tenant Data & Recover Legacy Leads when Firebase Admin Authenticates
  useEffect(() => {
    if (!authUser || !isFirebaseAdmin) return;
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
  }, [authUser, isFirebaseAdmin]);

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

  // 4. Protected Admin-Only Firestore Subscriptions (requires verified Firebase Admin)
  useEffect(() => {
    if (mode !== 'admin' || !isFirebaseAdmin) {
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
  }, [mode, isFirebaseAdmin]);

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
    if (isFirebaseAdmin) {
      saveConfigToFirestore(newConfig).catch(console.error);
    } else {
      setPendingCloudChanges(true);
    }
  };

  const handleUpdateSectors = (newSectors: WhatsAppSector[]) => {
    setSectors(newSectors);
    saveSectors(newSectors);
    if (isFirebaseAdmin) {
      saveSectorsToFirestore(newSectors).catch(console.error);
    } else {
      setPendingCloudChanges(true);
    }
  };

  const handleUpdateLinks = (newLinks: BioLinkItem[]) => {
    setLinks(newLinks);
    saveBioLinks(newLinks);
    if (isFirebaseAdmin) {
      saveBioLinksToFirestore(newLinks).catch(console.error);
    } else {
      setPendingCloudChanges(true);
    }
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
    if (isFirebaseAdmin) {
      updateLeadStatusInFirestore(leadId, status).catch(console.error);
    }
  };

  const handleDeleteLead = (leadId: string) => {
    const updated = leads.filter((l) => l.id !== leadId);
    setLeads(updated);
    saveLeads(updated);
    if (isFirebaseAdmin) {
      deleteLeadFromFirestore(leadId).catch(console.error);
    }
  };

  const handleRecoverLeads = async (extraSlugs?: string[]): Promise<LeadRecoveryResult> => {
    if (!authUser || !isFirebaseAdmin) {
      await flushPendingLeadsToFirestore().catch(() => {});
      const localRecovered = loadAllRecoverableLocalLeads();
      const existingIds = new Set(leads.map((l) => l.id));
      const newLocal = localRecovered.filter((l) => !existingIds.has(l.id));
      if (newLocal.length > 0) {
        const merged = [...newLocal, ...leads];
        setLeads(merged);
        saveLeads(merged);
      }
      return {
        recoveredLeads: newLocal.length,
        recoveredClicks: 0,
        totalLeads: leads.length + newLocal.length,
        foundInRoot: 0,
        foundInTenants: 0,
        foundInLocal: localRecovered.length,
        scannedSlugs: [],
      };
    }
    const result = await recoverLegacyLeadsAndTelemetry(authUser, extraSlugs);
    recoveryDoneRef.current = true;
    return result;
  };

  const handleImportLeads = async (records: LeadRecord[]): Promise<number> => {
    const existingIds = new Set(leads.map((l) => l.id));
    const newOnes = records.filter((r) => !existingIds.has(r.id));
    if (isFirebaseAdmin) {
      const count = await importLeadsBatchToFirestore(records);
      if (count > 0 && newOnes.length > 0) {
        const merged = [...newOnes, ...leads];
        setLeads(merged);
        saveLeads(merged);
      }
      return count;
    }
    if (newOnes.length > 0) {
      const merged = [...newOnes, ...leads];
      setLeads(merged);
      saveLeads(merged);
    }
    return newOnes.length;
  };

  const handleSyncFromGoogleSheet = async () => {
    if (!isFirebaseAdmin) {
      const scriptUrl = config.googleScriptUrl || '';
      if (!scriptUrl || !scriptUrl.startsWith('http')) {
        return { ok: false, imported: 0, totalRows: 0, reason: 'URL do Google Apps Script não configurada.' };
      }
      try {
        const sep = scriptUrl.includes('?') ? '&' : '?';
        const res = await fetch(`${scriptUrl}${sep}action=get_leads`, { method: 'GET' });
        if (!res.ok) {
          return { ok: false, imported: 0, totalRows: 0, reason: 'O script não respondeu com dados JSON.' };
        }
        const parsed = await res.json();
        const rows = Array.isArray(parsed)
          ? parsed
          : parsed && typeof parsed === 'object' && Array.isArray((parsed as { leads?: unknown[] }).leads)
          ? (parsed as { leads: unknown[] }).leads
          : null;
        if (!rows) {
          return { ok: false, imported: 0, totalRows: 0, reason: 'Formato inesperado retornado pela planilha.' };
        }
        const mapped: LeadRecord[] = rows
          .map((row: unknown, idx: number): LeadRecord | null => {
            if (!row || typeof row !== 'object') return null;
            const r = row as Record<string, unknown>;
            const cleanName = String(r.name ?? r.nome ?? 'Visitante').trim();
            const phone = String(r.phone ?? r.whatsapp ?? r.telefone ?? '-').trim();
            if (!cleanName && phone === '-') return null;
            const st = String(r.status ?? '').toLowerCase();
            return {
              id: String(r.id || `lead-gs-${idx}-${phone.replace(/\D/g, '') || idx}`),
              timestamp: String(r.timestamp ?? r.data ?? ''),
              fullDate: String(r.fullDate ?? ''),
              name: cleanName,
              phone,
              cep: r.cep && String(r.cep) !== '-' ? String(r.cep) : undefined,
              sector: String(r.sector ?? r.setor ?? 'Comercial'),
              sectorId: String(r.sectorId ?? 'comercial'),
              issue: r.issue && String(r.issue) !== '-' ? String(r.issue) : undefined,
              origin: String(r.origin ?? r.origem ?? 'Google Sheets'),
              status: st.includes('atend') || st === 'contacted' ? 'contacted' : st.includes('pend') ? 'pending' : 'redirected',
              initials: cleanName.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase(),
            };
          })
          .filter((item): item is LeadRecord => item !== null);
        const imported = await handleImportLeads(mapped);
        return { ok: true, imported, totalRows: mapped.length };
      } catch {
        return {
          ok: false,
          imported: 0,
          totalRows: 0,
          reason: 'Não foi possível ler da URL do Google Script. Exporte a planilha como CSV e use Importar CSV.',
        };
      }
    }
    return syncLeadsFromGoogleSheet(config.googleScriptUrl || '');
  };

  const handleClearPixClicks = () => {
    const snapshot = [...pixClicks];
    setPixClicks([]);
    clearPixClicks();
    if (isFirebaseAdmin) {
      snapshot.forEach((c) => deletePixClickFromFirestore(c.id).catch(console.error));
    }
  };

  const handleClearLinkClicks = () => {
    const snapshot = [...linkClicks];
    setLinkClicks([]);
    clearLinkClicks();
    if (isFirebaseAdmin) {
      snapshot.forEach((c) => deleteLinkClickFromFirestore(c.id).catch(console.error));
    }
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

  // Trigger Admin Access (Simple Password-Only Authentication)
  const handleRequestAdmin = async () => {
    if (isAdmin) {
      setMode('admin');
      return;
    }
    setPasswordInput('');
    setConfirmPasswordInput('');
    setShowPasswordText(false);
    setLoginError('');
    setLoginErrorCode(null);
    setShowLoginModal(true);
    setStatusLoading(true);
    try {
      const status = await fetchAdminAuthStatus();
      setAuthStatus(status);
    } catch {
      setAuthStatus({ configured: true, source: 'env', hasFirebaseEmailHint: false });
    } finally {
      setStatusLoading(false);
    }
  };

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoginError('');
    setLoginErrorCode(null);

    const needsInitialSetup = authStatus !== null && !authStatus.configured;

    if (needsInitialSetup) {
      if (passwordInput.length < 6) {
        setLoginError('A senha deve ter pelo menos 6 caracteres.');
        return;
      }
      if (passwordInput !== confirmPasswordInput) {
        setLoginError('As senhas digitadas não conferem.');
        return;
      }
      setAuthBusy(true);
      try {
        const res = await setupAdminPassword(passwordInput);
        setAdminToken(res.token);
        setAuthStatus({
          configured: true,
          source: 'claimed',
          hasFirebaseEmailHint: Boolean(res.firebaseEmail),
        });
        if (res.firebaseEmail) {
          signInWithEmail(res.firebaseEmail, passwordInput).catch(() => {});
        }
        setPasswordInput('');
        setConfirmPasswordInput('');
        setShowLoginModal(false);
        setMode('admin');
      } catch (err) {
        setLoginError(err instanceof Error ? err.message : 'Erro ao configurar a senha.');
      } finally {
        setAuthBusy(false);
      }
      return;
    }

    if (!passwordInput) {
      setLoginError('Digite a senha para acessar o painel.');
      return;
    }

    setAuthBusy(true);
    try {
      const result = await loginAdminWithPassword(passwordInput);
      if ('error' in result) {
        if (result.needsSetup) {
          setAuthStatus({ configured: false, source: 'unset', hasFirebaseEmailHint: false });
          setLoginError('Defina a senha inicial para liberar o painel.');
        } else {
          setLoginError(result.error);
        }
        return;
      }
      setAdminToken(result.data.token);
      if (result.data.firebaseEmail) {
        signInWithEmail(result.data.firebaseEmail, passwordInput).catch(() => {});
      }
      setPasswordInput('');
      setConfirmPasswordInput('');
      setShowLoginModal(false);
      setMode('admin');
    } catch {
      setLoginError('Não foi possível validar a senha no servidor. Tente novamente.');
    } finally {
      setAuthBusy(false);
    }
  };

  // Optional Firebase Cloud Sync handlers inside Admin Panel
  const handleGoogleSignIn = async () => {
    setCloudSyncBusy(true);
    setCloudError(null);
    setCloudNotice(null);
    setLoginErrorCode(null);
    try {
      const user = await signInWithGoogle();
      if (!user.emailVerified) {
        setCloudError('Sua conta Google precisa ter o e-mail verificado.');
        return;
      }
      setShowCloudPanel(false);
    } catch (err) {
      const errCode = (err as { code?: string })?.code || '';
      const msg = err instanceof Error ? err.message : String(err);
      const isTopWindow = typeof window !== 'undefined' && window.self === window.top;

      if (errCode === 'auth/unauthorized-domain' || msg.includes('unauthorized-domain')) {
        setLoginErrorCode('unauthorized-domain');
        const currentHost =
          typeof window !== 'undefined' ? window.location.hostname : 'seu-site.vercel.app';
        setCloudError(
          `Domínio (${currentHost}) não autorizado no Firebase para login Google.`
        );
      } else if (
        errCode === 'auth/popup-blocked' ||
        errCode === 'auth/operation-not-supported-in-this-environment'
      ) {
        if (isTopWindow) {
          await signInWithGoogleRedirect().catch(() => {
            setCloudError('O navegador bloqueou o popup do Google.');
          });
        } else {
          setCloudError('Permita popups no navegador para conectar o Google.');
        }
      } else if (
        errCode === 'auth/popup-closed-by-user' ||
        errCode === 'auth/cancelled-popup-request'
      ) {
        setCloudError('Janela do Google fechada antes de concluir.');
      } else {
        setCloudError(`Não foi possível conectar ao Google (${errCode || 'erro'}).`);
      }
    } finally {
      setCloudSyncBusy(false);
    }
  };

  const handleCloudEmailSignIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cloudEmail.trim() || !cloudPassword) {
      setCloudError('Informe o e-mail e a senha do Firebase.');
      return;
    }
    setCloudSyncBusy(true);
    setCloudError(null);
    setCloudNotice(null);
    try {
      const user = await signInWithEmail(cloudEmail, cloudPassword);
      setCloudPassword('');
      if (!user.emailVerified) {
        setCloudNotice(
          'Conta conectada, mas o e-mail ainda não foi verificado no Firebase. Clique em "Reenviar verificação".'
        );
      } else {
        setShowCloudPanel(false);
      }
    } catch (err) {
      const code = (err as { code?: string })?.code || '';
      if (code === 'auth/operation-not-allowed') {
        setCloudError(
          'O provedor E-mail/Senha ainda não está ativado no Firebase Console > Authentication > Sign-in method.'
        );
      } else if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
        setCloudError('E-mail ou senha inválidos no Firebase Authentication.');
      } else {
        setCloudError(`Falha ao conectar (${code || 'erro inesperado'}).`);
      }
    } finally {
      setCloudSyncBusy(false);
    }
  };

  const handlePublishLocalChangesToCloud = async () => {
    if (!isFirebaseAdmin) return;
    setCloudSyncBusy(true);
    try {
      await Promise.all([
        saveConfigToFirestore(config),
        saveSectorsToFirestore(sectors),
        saveBioLinksToFirestore(links),
      ]);
      setPendingCloudChanges(false);
      setCloudNotice('Alterações locais publicadas na nuvem do Firebase!');
    } catch {
      setCloudError('Erro ao enviar alterações para a nuvem.');
    } finally {
      setCloudSyncBusy(false);
    }
  };

  const handleAdminLogout = async () => {
    setAdminToken(null);
    setPasswordInput('');
    setConfirmPasswordInput('');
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
            {!isAdmin && !authReady ? (
              <div className="max-w-md mx-auto mt-16 p-6 text-center flex flex-col items-center gap-3">
                <div className="w-10 h-10 rounded-full border-2 border-[#10b981] border-t-transparent animate-spin" />
                <p className="text-sm font-medium text-slate-600">
                  Carregando painel...
                </p>
              </div>
            ) : !isAdmin ? (
              <div className="max-w-md mx-auto mt-12 p-6 rounded-2xl bg-white border border-slate-200 shadow-xs text-center flex flex-col items-center gap-3">
                <div className="w-12 h-12 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
                  <span className="material-symbols-outlined text-[28px]">lock</span>
                </div>
                <h2 className="font-display font-bold text-lg text-[#0b1c30]">
                  Acesso Restrito
                </h2>
                <p className="text-xs text-slate-600 leading-relaxed">
                  Digite a senha do painel para gerenciar leads, links e configurações.
                </p>
                <div className="flex items-center gap-2 pt-2">
                  <button
                    type="button"
                    onClick={handleRequestAdmin}
                    className="h-10 px-4 rounded-xl bg-[#0b1c30] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                  >
                    Digitar Senha
                  </button>
                  <button
                    type="button"
                    onClick={() => setMode('bio')}
                    className="h-10 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0b1c30] text-xs font-semibold cursor-pointer"
                  >
                    Voltar à Bio
                  </button>
                </div>
              </div>
            ) : (
              <>
                {/* Optional Non-Blocking Firebase Cloud Sync Banner */}
                {!isFirebaseAdmin ? (
                  <div className="max-w-4xl mx-auto px-4 pt-4">
                    <div className="p-3.5 rounded-xl bg-[#e5eeff]/80 border border-[#0051d5]/15 flex flex-col gap-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <span className="material-symbols-outlined text-[18px] text-[#0051d5] shrink-0">
                            cloud_off
                          </span>
                          <p className="text-xs text-[#0b1c30] leading-snug">
                            <span className="font-semibold">Conectado por senha (modo local).</span>{' '}
                            {authUser && !authUser.emailVerified
                              ? `Conta ${authUser.email} aguardando verificação de e-mail.`
                              : authUser && !isAuthorizedAdminEmail(authUser.email)
                              ? `Conta ${authUser.email} não autorizada no Firebase.`
                              : 'Para sincronizar leads na nuvem entre aparelhos, conecte o Firebase (opcional).'}
                          </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0">
                          {authUser && !authUser.emailVerified ? (
                            <>
                              <button
                                type="button"
                                disabled={cloudSyncBusy}
                                onClick={() => {
                                  setCloudSyncBusy(true);
                                  sendVerificationToCurrentUser()
                                    .then(() =>
                                      setCloudNotice(
                                        'E-mail de verificação enviado! Confirme o link e clique em Atualizar.'
                                      )
                                    )
                                    .catch(() =>
                                      setCloudError('Não foi possível enviar o e-mail de verificação.')
                                    )
                                    .finally(() => setCloudSyncBusy(false));
                                }}
                                className="h-8 px-3 rounded-lg bg-[#0051d5] hover:bg-[#0040aa] text-white text-[11px] font-semibold cursor-pointer"
                              >
                                Reenviar verificação
                              </button>
                              <button
                                type="button"
                                disabled={cloudSyncBusy}
                                onClick={() => {
                                  setCloudSyncBusy(true);
                                  reloadCurrentUser()
                                    .then((u) => {
                                      if (u) setAuthUser({ ...u } as User);
                                    })
                                    .finally(() => setCloudSyncBusy(false));
                                }}
                                className="h-8 px-3 rounded-lg bg-white border border-slate-200 text-[#0b1c30] text-[11px] font-semibold cursor-pointer"
                              >
                                Atualizar
                              </button>
                            </>
                          ) : (
                            <button
                              type="button"
                              onClick={() => setShowCloudPanel((v) => !v)}
                              className="h-8 px-3 rounded-lg bg-white hover:bg-slate-50 border border-[#0051d5]/25 text-[#0051d5] text-[11px] font-semibold cursor-pointer"
                            >
                              {showCloudPanel ? 'Ocultar Nuvem' : 'Sincronizar Nuvem'}
                            </button>
                          )}
                        </div>
                      </div>

                      {cloudError && (
                        <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-[11px] flex flex-col gap-1.5">
                          <span>{cloudError}</span>
                          {loginErrorCode === 'unauthorized-domain' && typeof window !== 'undefined' && (
                            <div className="flex items-center justify-between gap-2 bg-white px-2 py-1 rounded border border-red-200">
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
                          )}
                        </div>
                      )}

                      {cloudNotice && (
                        <div className="p-2.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 text-[11px]">
                          {cloudNotice}
                        </div>
                      )}

                      {showCloudPanel && (
                        <div className="pt-2 border-t border-[#0051d5]/15 grid grid-cols-1 sm:grid-cols-2 gap-3">
                          <form onSubmit={handleCloudEmailSignIn} className="flex flex-col gap-2">
                            <span className="text-[11px] font-semibold text-[#0b1c30]">
                              Conectar Firebase por E-mail e Senha
                            </span>
                            <input
                              type="email"
                              value={cloudEmail}
                              onChange={(e) => setCloudEmail(e.target.value)}
                              placeholder="E-mail administrador"
                              className="h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs text-[#0b1c30]"
                            />
                            <input
                              type="password"
                              value={cloudPassword}
                              onChange={(e) => setCloudPassword(e.target.value)}
                              placeholder="Senha do Firebase"
                              className="h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs text-[#0b1c30]"
                            />
                            <button
                              type="submit"
                              disabled={cloudSyncBusy}
                              className="h-9 rounded-lg bg-[#0b1c30] hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
                            >
                              {cloudSyncBusy ? 'Conectando...' : 'Conectar E-mail'}
                            </button>
                          </form>

                          <div className="flex flex-col justify-between gap-2 bg-white/70 p-3 rounded-lg border border-slate-200/80">
                            <div className="flex flex-col gap-1">
                              <span className="text-[11px] font-semibold text-[#0b1c30]">
                                Ou conectar com Google
                              </span>
                              <p className="text-[11px] text-slate-600 leading-relaxed">
                                Requer domínio liberado em Firebase Console ({firebaseConfig.projectId}).
                              </p>
                            </div>
                            <button
                              type="button"
                              disabled={cloudSyncBusy}
                              onClick={handleGoogleSignIn}
                              className="h-9 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-[#0b1c30] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                            >
                              <span className="material-symbols-outlined text-[16px]">login</span>
                              <span>Conectar Google</span>
                            </button>
                          </div>
                        </div>
                      )}
                    </div>
                  </div>
                ) : (
                  pendingCloudChanges && (
                    <div className="max-w-4xl mx-auto px-4 pt-4">
                      <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-3">
                        <span className="text-xs text-emerald-900 font-medium">
                          Você editou configurações enquanto estava desconectado da nuvem. Deseja publicar agora?
                        </span>
                        <button
                          type="button"
                          disabled={cloudSyncBusy}
                          onClick={handlePublishLocalChangesToCloud}
                          className="h-8 px-3 rounded-lg bg-[#006c49] hover:bg-[#00553a] text-white text-xs font-semibold shrink-0 cursor-pointer"
                        >
                          {cloudSyncBusy ? 'Publicando...' : 'Publicar na Nuvem'}
                        </button>
                      </div>
                    </div>
                  )
                )}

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

      {/* Simple Password-Only Admin Login / First-Run Setup Modal */}
      {showLoginModal && (
        <div className="fixed inset-0 z-50 bg-black/60 backdrop-blur-xs flex items-center justify-center p-4">
          <form
            onSubmit={handlePasswordSubmit}
            className="bg-white rounded-2xl p-6 max-w-sm w-full shadow-2xl flex flex-col gap-4 border border-slate-100"
          >
            <div className="flex flex-col items-center text-center gap-2">
              <div className="w-12 h-12 rounded-full bg-[#10b981]/15 text-[#006c49] flex items-center justify-center">
                <span
                  className="material-symbols-outlined text-[26px]"
                  style={{ fontVariationSettings: "'FILL' 1" }}
                >
                  {authStatus && !authStatus.configured ? 'vpn_key' : 'lock'}
                </span>
              </div>
              <h2 className="font-display font-semibold text-lg text-[#0b1c30]">
                {authStatus && !authStatus.configured
                  ? 'Definir Senha do Painel'
                  : 'Painel Administrativo'}
              </h2>
              <p className="text-xs text-[#3c4a42] leading-relaxed">
                {authStatus && !authStatus.configured
                  ? 'Primeiro acesso: crie a senha simples que será usada para entrar no painel.'
                  : 'Digite a senha de acesso para gerenciar leads, links da Bio e configurações.'}
              </p>
            </div>

            {loginError && (
              <div className="p-3 rounded-xl bg-red-50 text-red-800 text-xs flex items-start gap-1.5 border border-red-200">
                <span className="material-symbols-outlined text-[16px] shrink-0 mt-0.5 text-red-600">
                  error
                </span>
                <span className="leading-relaxed">{loginError}</span>
              </div>
            )}

            {statusLoading ? (
              <div className="py-4 flex items-center justify-center gap-2 text-xs text-slate-500">
                <div className="w-4 h-4 rounded-full border-2 border-[#10b981] border-t-transparent animate-spin" />
                <span>Verificando acesso...</span>
              </div>
            ) : (
              <div className="flex flex-col gap-3">
                <div className="flex flex-col gap-1">
                  <label className="text-[11px] font-semibold text-[#3c4a42]">
                    {authStatus && !authStatus.configured ? 'Nova senha' : 'Senha de acesso'}
                  </label>
                  <div className="relative">
                    <input
                      type={showPasswordText ? 'text' : 'password'}
                      autoFocus
                      autoComplete={
                        authStatus && !authStatus.configured ? 'new-password' : 'current-password'
                      }
                      value={passwordInput}
                      onChange={(e) => setPasswordInput(e.target.value)}
                      placeholder="Digite sua senha"
                      className="w-full h-11 pl-3.5 pr-10 rounded-xl bg-[#f8f9ff] border border-slate-200 focus:border-[#10b981] focus:outline-hidden text-sm text-[#0b1c30]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowPasswordText((v) => !v)}
                      className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 cursor-pointer"
                      aria-label={showPasswordText ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      <span className="material-symbols-outlined text-[18px]">
                        {showPasswordText ? 'visibility_off' : 'visibility'}
                      </span>
                    </button>
                  </div>
                </div>

                {authStatus && !authStatus.configured && (
                  <div className="flex flex-col gap-1">
                    <label className="text-[11px] font-semibold text-[#3c4a42]">
                      Confirmar senha
                    </label>
                    <input
                      type={showPasswordText ? 'text' : 'password'}
                      autoComplete="new-password"
                      value={confirmPasswordInput}
                      onChange={(e) => setConfirmPasswordInput(e.target.value)}
                      placeholder="Repita a senha"
                      className="w-full h-11 px-3.5 rounded-xl bg-[#f8f9ff] border border-slate-200 focus:border-[#10b981] focus:outline-hidden text-sm text-[#0b1c30]"
                    />
                  </div>
                )}
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="submit"
                disabled={authBusy || statusLoading}
                className="w-full h-11 rounded-xl bg-[#0b1c30] hover:bg-slate-800 disabled:opacity-60 text-white font-semibold text-xs flex items-center justify-center gap-2 shadow-xs active:scale-[0.98] transition-all cursor-pointer"
              >
                <span className="material-symbols-outlined text-[18px]">
                  {authStatus && !authStatus.configured ? 'check_circle' : 'login'}
                </span>
                <span>
                  {authBusy
                    ? 'Entrando...'
                    : authStatus && !authStatus.configured
                    ? 'Salvar senha e entrar'
                    : 'Entrar no Painel'}
                </span>
              </button>

              <button
                type="button"
                disabled={authBusy}
                onClick={() => {
                  setShowLoginModal(false);
                  setPasswordInput('');
                  setConfirmPasswordInput('');
                  setLoginError('');
                  setLoginErrorCode(null);
                }}
                className="w-full h-9 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#3c4a42] font-semibold text-xs transition-colors cursor-pointer"
              >
                Cancelar e voltar
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}

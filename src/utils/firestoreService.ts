import {
  collection,
  collectionGroup,
  doc,
  getDoc,
  getDocs,
  setDoc,
  deleteDoc,
  onSnapshot,
  updateDoc,
  increment,
  query,
  limit,
  startAfter,
  writeBatch,
  serverTimestamp,
  Query,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import { User } from 'firebase/auth';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import firebaseConfig from '../../firebase-applet-config.json';
import {
  CompanyConfig,
  WhatsAppSector,
  BioLinkItem,
  LeadRecord,
  PixClickRecord,
  LinkClickRecord,
  PrivateIntegrations,
} from '../types';
import {
  isAuthorizedAdminEmail,
  INITIAL_COMPANY_CONFIG,
  INITIAL_SECTORS,
  INITIAL_BIO_LINKS,
} from '../data/initialData';
import {
  loadAllRecoverableLocalLeads,
  loadAllRecoverableLocalPixClicks,
  loadAllRecoverableLocalLinkClicks,
  loadPendingLeads,
  enqueuePendingLead,
  removePendingLead,
} from './storage';

function getRecordTimeMs(item: { fullDate?: string; timestamp?: string; id?: string }): number {
  if (item.fullDate) {
    const t = Date.parse(item.fullDate);
    if (!Number.isNaN(t)) return t;
  }
  if (item.timestamp) {
    const match = item.timestamp.match(
      /(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:[,\s]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/
    );
    if (match) {
      const day = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      const year = match[3].length === 2 ? 2000 + parseInt(match[3], 10) : parseInt(match[3], 10);
      const hours = match[4] ? parseInt(match[4], 10) : 0;
      const mins = match[5] ? parseInt(match[5], 10) : 0;
      const secs = match[6] ? parseInt(match[6], 10) : 0;
      const d = new Date(year, month, day, hours, mins, secs);
      if (!Number.isNaN(d.getTime())) return d.getTime();
    }
    const parsed = Date.parse(item.timestamp);
    if (!Number.isNaN(parsed)) return parsed;
  }
  if (item.id) {
    const m = item.id.match(/(\d{12,13})/);
    if (m) {
      const ts = parseInt(m[1], 10);
      if (!Number.isNaN(ts)) return ts;
    }
  }
  return 0;
}

function parseTimestampToIso(ts?: string): string {
  const ms = getRecordTimeMs({ timestamp: ts });
  return ms > 0 ? new Date(ms).toISOString() : '';
}

function sanitizeForFirestore<T extends Record<string, unknown>>(obj: T): T {
  const result: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(obj)) {
    if (value !== undefined) {
      result[key] = value;
    }
  }
  return result as T;
}

type FirestoreRestValue =
  | { stringValue: string }
  | { booleanValue: boolean }
  | { integerValue: string }
  | { doubleValue: number };

function toFirestoreRestFields(
  payload: Record<string, unknown>
): Record<string, FirestoreRestValue> {
  const fields: Record<string, FirestoreRestValue> = {};
  for (const [key, val] of Object.entries(payload)) {
    if (typeof val === 'string') {
      fields[key] = { stringValue: val };
    } else if (typeof val === 'boolean') {
      fields[key] = { booleanValue: val };
    } else if (typeof val === 'number' && Number.isFinite(val)) {
      if (Number.isInteger(val)) {
        fields[key] = { integerValue: String(val) };
      } else {
        fields[key] = { doubleValue: val };
      }
    }
  }
  return fields;
}

async function createDocViaFirestoreRest(
  collectionPath: string,
  docId: string,
  payload: Record<string, unknown>
): Promise<{ ok: boolean; fatal?: boolean; error?: string }> {
  if (typeof fetch === 'undefined') {
    return { ok: false, error: 'fetch unavailable' };
  }

  const projectId = firebaseConfig.projectId;
  const apiKey = firebaseConfig.apiKey;
  const dbId =
    (firebaseConfig as { firestoreDatabaseId?: string }).firestoreDatabaseId || '(default)';

  if (!projectId || !apiKey) {
    return { ok: false, error: 'Firebase config incomplete' };
  }

  const url = `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(dbId)}/documents/${encodeURIComponent(
    collectionPath
  )}?documentId=${encodeURIComponent(docId)}&key=${encodeURIComponent(apiKey)}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };

  if (auth.currentUser) {
    try {
      const token = await auth.currentUser.getIdToken();
      if (token) {
        headers.Authorization = `Bearer ${token}`;
      }
    } catch {
      // Proceed without bearer token for anonymous-allowed create rules
    }
  }

  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timeoutId = controller ? setTimeout(() => controller.abort(), 6000) : null;

  try {
    const res = await fetch(url, {
      method: 'POST',
      keepalive: true,
      headers,
      body: JSON.stringify({ fields: toFirestoreRestFields(payload) }),
      signal: controller?.signal,
    });

    if (res.ok || res.status === 409) {
      return { ok: true };
    }

    let message = `HTTP ${res.status}`;
    try {
      const errJson = (await res.json()) as { error?: { message?: string; status?: string } };
      if (errJson?.error?.message) {
        message = `${errJson.error.status || res.status}: ${errJson.error.message}`;
      }
    } catch {}

    const fatal = res.status === 400 || res.status === 403;
    return { ok: false, fatal, error: message };
  } catch (err) {
    return {
      ok: false,
      fatal: false,
      error: err instanceof Error ? err.message : String(err),
    };
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

function sanitizeDocId(rawId: unknown, fallbackPrefix = 'item'): string {
  const cleaned = String(rawId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  if (cleaned.length > 0) return cleaned;
  return `${fallbackPrefix}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
}

function sanitizeOptionalId(rawId: unknown, defaultId: string): string {
  const cleaned = String(rawId ?? '')
    .trim()
    .replace(/[^a-zA-Z0-9_\-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned.length > 0 ? cleaned : defaultId;
}

export function getPublicBioUrl(): string {
  if (typeof window === 'undefined') return '/';
  return `${window.location.origin}/`;
}

function extractPublicConfig(config: CompanyConfig): Record<string, unknown> {
  const name = String(config.name ?? '').trim().slice(0, 100) || 'Minha Empresa';
  const bioHeadline =
    String(config.bioHeadline ?? '').trim().slice(0, 200) || 'Olá! Como podemos ajudar?';
  const rawColor = String(config.primaryColor ?? '').trim();
  const primaryColor = (rawColor.length >= 3 ? rawColor : '#10B981').slice(0, 30);

  return sanitizeForFirestore({
    name,
    bioHeadline,
    bioSubtitle: String(config.bioSubtitle ?? '').slice(0, 300),
    logoUrl: String(config.logoUrl ?? '').slice(0, 100000),
    verified: Boolean(config.verified),
    onlineStatus: Boolean(config.onlineStatus),
    onlineLabel: String(config.onlineLabel ?? 'Online agora').slice(0, 50),
    primaryColor,
    bioSlug: String(config.bioSlug ?? '').slice(0, 100),
    officialPhone: String(config.officialPhone ?? '').slice(0, 30),
    googleScriptUrl: String(config.googleScriptUrl ?? '').slice(0, 500),
    sheetsConnected: Boolean(config.sheetsConnected),
    detectedOrigin: String(config.detectedOrigin ?? 'Instagram Bio').slice(0, 100),
    securityNoticeText: String(config.securityNoticeText ?? '').slice(0, 300),
    totalVisits:
      typeof config.totalVisits === 'number' &&
      Number.isFinite(config.totalVisits) &&
      config.totalVisits >= 0
        ? config.totalVisits
        : 0,
  });
}

function extractIntegrations(
  config: Partial<CompanyConfig & PrivateIntegrations>
): Record<string, unknown> {
  return sanitizeForFirestore({
    evolutionApiUrl: String(config.evolutionApiUrl ?? '').slice(0, 500),
    evolutionApiKey: String(config.evolutionApiKey ?? '').slice(0, 300),
    evolutionInstanceName: String(config.evolutionInstanceName ?? '').slice(0, 100),
    evolutionAutoSendEnabled: Boolean(config.evolutionAutoSendEnabled),
    evolutionSendToClient:
      typeof config.evolutionSendToClient === 'boolean' ? config.evolutionSendToClient : true,
    evolutionSendToCompany:
      typeof config.evolutionSendToCompany === 'boolean' ? config.evolutionSendToCompany : true,
    evolutionClientMessageTemplate: String(config.evolutionClientMessageTemplate ?? '').slice(0, 1000),
    evolutionCompanyMessageTemplate: String(config.evolutionCompanyMessageTemplate ?? '').slice(0, 1000),
  });
}

function extractSectorPayload(s: WhatsAppSector): Record<string, unknown> {
  const id = sanitizeDocId(s.id, 'sector');
  return sanitizeForFirestore({
    id,
    name: String(s.name ?? '').trim().slice(0, 100) || 'Setor',
    icon: String(s.icon ?? 'chat').slice(0, 50),
    phone: String(s.phone ?? '').trim().slice(0, 30) || '(11) 99999-0000',
    initialMessage: String(s.initialMessage ?? '').slice(0, 500),
    isOnline: typeof s.isOnline === 'boolean' ? s.isOnline : true,
    responseTime: String(s.responseTime ?? '~5 min').slice(0, 50),
    colorType: ['primary', 'secondary', 'tertiary', 'neutral'].includes(s.colorType)
      ? s.colorType
      : 'primary',
  });
}

function extractBioLinkPayload(l: BioLinkItem): Record<string, unknown> {
  const id = sanitizeDocId(l.id, 'link');
  const order =
    typeof l.order === 'number' && Number.isFinite(l.order)
      ? Math.max(0, Math.min(1000, l.order))
      : 1;

  return sanitizeForFirestore({
    id,
    title: String(l.title ?? '').trim().slice(0, 120) || 'Atendimento',
    subtitle: String(l.subtitle ?? '').slice(0, 200),
    sectorId: sanitizeOptionalId(l.sectorId, 'comercial'),
    responseTime: String(l.responseTime ?? '~5 min').slice(0, 50),
    badgeIcon: String(l.badgeIcon ?? 'bolt').slice(0, 50),
    icon: String(l.icon ?? 'chat').slice(0, 50),
    imageUrl: l.imageUrl ? String(l.imageUrl).slice(0, 100000) : undefined,
    colorType: ['primary', 'secondary', 'tertiary', 'neutral'].includes(l.colorType)
      ? l.colorType
      : 'primary',
    customMessage: l.customMessage ? String(l.customMessage).slice(0, 500) : undefined,
    customUrl: l.customUrl ? String(l.customUrl).slice(0, 500) : undefined,
    active: Boolean(l.active),
    order,
    redirectToWhatsApp:
      typeof l.redirectToWhatsApp === 'boolean' ? l.redirectToWhatsApp : undefined,
    formTitle: l.formTitle ? String(l.formTitle).slice(0, 120) : undefined,
    formSubtitle: l.formSubtitle ? String(l.formSubtitle).slice(0, 300) : undefined,
    nameLabel: l.nameLabel ? String(l.nameLabel).slice(0, 80) : undefined,
    phoneLabel: l.phoneLabel ? String(l.phoneLabel).slice(0, 80) : undefined,
    askQuestion: typeof l.askQuestion === 'boolean' ? l.askQuestion : undefined,
    questionLabel: l.questionLabel ? String(l.questionLabel).slice(0, 150) : undefined,
    questionOptions: Array.isArray(l.questionOptions)
      ? l.questionOptions
          .map((opt) => String(opt).trim().slice(0, 80))
          .filter(Boolean)
          .slice(0, 12)
      : undefined,
    askExtraField: typeof l.askExtraField === 'boolean' ? l.askExtraField : undefined,
    extraFieldLabel: l.extraFieldLabel ? String(l.extraFieldLabel).slice(0, 80) : undefined,
    extraFieldPlaceholder: l.extraFieldPlaceholder
      ? String(l.extraFieldPlaceholder).slice(0, 120)
      : undefined,
    extraFieldType:
      l.extraFieldType === 'cep' || l.extraFieldType === 'text'
        ? l.extraFieldType
        : undefined,
  });
}

function extractLeadPayload(lead: LeadRecord): Record<string, unknown> {
  const id = sanitizeDocId(lead.id, 'lead');
  const name = String(lead.name ?? '').trim().slice(0, 120) || 'Visitante';
  const computedInitials = name
    .split(/\s+/)
    .filter(Boolean)
    .map((p) => p[0])
    .slice(0, 2)
    .join('')
    .toUpperCase();
  const initials = (String(lead.initials ?? '').trim() || computedInitials).slice(0, 10);

  return sanitizeForFirestore({
    id,
    timestamp: String(lead.timestamp ?? '').slice(0, 50),
    fullDate: String(lead.fullDate ?? '').slice(0, 60),
    name,
    phone: String(lead.phone ?? '').trim().slice(0, 30) || '-',
    sector: String(lead.sector ?? '').trim().slice(0, 100) || 'Comercial',
    sectorId: String(lead.sectorId ?? '').slice(0, 64),
    origin: String(lead.origin ?? 'Bio').slice(0, 100),
    status: ['redirected', 'pending', 'contacted'].includes(lead.status)
      ? lead.status
      : 'redirected',
    initials,
    issue: lead.issue ? String(lead.issue).slice(0, 300) : undefined,
    questionLabel: lead.questionLabel ? String(lead.questionLabel).slice(0, 150) : undefined,
    cep: lead.cep ? String(lead.cep).slice(0, 150) : undefined,
    extraLabel: lead.extraLabel ? String(lead.extraLabel).slice(0, 80) : undefined,
  });
}

function extractPixClickPayload(click: PixClickRecord): Record<string, unknown> {
  const id = sanitizeDocId(click.id, 'pix');
  return sanitizeForFirestore({
    id,
    timestamp: String(click.timestamp ?? '').slice(0, 60),
    fullDate: click.fullDate ? String(click.fullDate).slice(0, 60) : undefined,
    linkId: sanitizeOptionalId(click.linkId, 'link-4'),
    linkTitle: String(click.linkTitle ?? '').trim().slice(0, 100) || 'Pague com PIX',
    destinationUrl: click.destinationUrl ? String(click.destinationUrl).slice(0, 500) : undefined,
    origin: click.origin ? String(click.origin).slice(0, 100) : undefined,
  });
}

function extractLinkClickPayload(click: LinkClickRecord): Record<string, unknown> {
  const id = sanitizeDocId(click.id, 'click');
  return sanitizeForFirestore({
    id,
    timestamp: String(click.timestamp ?? '').slice(0, 60),
    fullDate: click.fullDate ? String(click.fullDate).slice(0, 60) : undefined,
    linkId: sanitizeOptionalId(click.linkId, 'link-1'),
    linkTitle: String(click.linkTitle ?? '').trim().slice(0, 120) || 'Link',
    sectorId: click.sectorId ? String(click.sectorId).slice(0, 64) : undefined,
    sectorName: click.sectorName ? String(click.sectorName).slice(0, 100) : undefined,
    destinationUrl: click.destinationUrl ? String(click.destinationUrl).slice(0, 500) : undefined,
    origin: click.origin ? String(click.origin).slice(0, 100) : undefined,
    isDirectLink: typeof click.isDirectLink === 'boolean' ? click.isDirectLink : undefined,
  });
}

function buildLeadSignature(lead: Partial<LeadRecord>): string | null {
  const cleanName = String(lead.name ?? '').trim().toLowerCase();
  const cleanPhone = String(lead.phone ?? '').replace(/\D/g, '');
  const cleanTime = String(lead.fullDate || lead.timestamp || '').trim();
  if (!cleanPhone || !cleanTime) return null;
  return `${cleanName}|${cleanPhone}|${cleanTime}`;
}

async function fetchAllDocsPaginated(
  baseQuery: Query<DocumentData>,
  pageSize = 500,
  maxPages = 15
): Promise<{ docs: QueryDocumentSnapshot<DocumentData>[]; error?: string }> {
  const allDocs: QueryDocumentSnapshot<DocumentData>[] = [];
  let cursor: QueryDocumentSnapshot<DocumentData> | null = null;
  try {
    for (let page = 0; page < maxPages; page++) {
      const q = cursor
        ? query(baseQuery, startAfter(cursor), limit(pageSize))
        : query(baseQuery, limit(pageSize));
      const snap = await getDocs(q);
      if (snap.empty) break;
      allDocs.push(...snap.docs);
      if (snap.docs.length < pageSize) break;
      cursor = snap.docs[snap.docs.length - 1];
    }
    return { docs: allDocs };
  } catch (err) {
    return {
      docs: allDocs,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export interface LeadRecoveryResult {
  recoveredLeads: number;
  recoveredClicks: number;
  totalLeads: number;
  foundInRoot: number;
  foundInTenants: number;
  foundInLocal: number;
  scannedSlugs: string[];
}

function slugifyCandidate(text?: string | null): string {
  return String(text ?? '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');
}

/**
 * Scans all legacy multi-tenant paths (/tenants/*, /invites, collectionGroup queries) and localStorage
 * backup keys to recover any missing leads and click telemetry into the root collections.
 */
export async function recoverLegacyLeadsAndTelemetry(
  user: User,
  extraSlugs: string[] = []
): Promise<LeadRecoveryResult> {
  if (!user.emailVerified || !isAuthorizedAdminEmail(user.email)) {
    return {
      recoveredLeads: 0,
      recoveredClicks: 0,
      totalLeads: 0,
      foundInRoot: 0,
      foundInTenants: 0,
      foundInLocal: 0,
      scannedSlugs: [],
    };
  }

  await flushPendingLeadsToFirestore().catch(() => {});

  const [
    rootLeadsRes,
    rootPixRes,
    rootLinkClicksRes,
    tenantsSnap,
    invitesSnap,
    publicConfigSnap,
    groupLeadsRes,
    groupPixRes,
    groupLinkClicksRes,
  ] = await Promise.all([
    fetchAllDocsPaginated(collection(db, 'leads')),
    fetchAllDocsPaginated(collection(db, 'pixClicks')),
    fetchAllDocsPaginated(collection(db, 'linkClicks')),
    getDocs(query(collection(db, 'tenants'), limit(100))).catch(() => null),
    getDocs(query(collection(db, 'invites'), limit(200))).catch(() => null),
    getDoc(doc(db, 'config', 'public')).catch(() => null),
    fetchAllDocsPaginated(collectionGroup(db, 'leads')),
    fetchAllDocsPaginated(collectionGroup(db, 'pixClicks')),
    fetchAllDocsPaginated(collectionGroup(db, 'linkClicks')),
  ]);

  const tenantIds = new Set<string>([
    'novaisp',
    'adevip',
    'adevip-oficial',
    'adevipnet',
    'adevip-internet',
    'nova-isp',
    'default',
    'main',
    'empresa',
    'bio',
  ]);

  extraSlugs.forEach((s) => {
    const clean = slugifyCandidate(s);
    if (clean) tenantIds.add(clean);
    const trimmed = String(s || '').trim();
    if (trimmed && /^[a-zA-Z0-9_\-]+$/.test(trimmed)) tenantIds.add(trimmed);
  });

  tenantsSnap?.docs.forEach((d) => {
    if (d.id) tenantIds.add(d.id);
  });

  invitesSnap?.docs.forEach((d) => {
    const tid = (d.data() as { tenantId?: string }).tenantId;
    if (tid) tenantIds.add(tid);
  });

  if (publicConfigSnap?.exists()) {
    const cfg = publicConfigSnap.data() as Partial<CompanyConfig>;
    if (cfg.bioSlug) {
      const parts = String(cfg.bioSlug).split('/').filter(Boolean);
      const last = slugifyCandidate(parts[parts.length - 1]);
      if (last) tenantIds.add(last);
    }
    if (cfg.name) {
      const compact = slugifyCandidate(cfg.name).replace(/-/g, '');
      const dashed = slugifyCandidate(cfg.name);
      if (compact) tenantIds.add(compact);
      if (dashed) tenantIds.add(dashed);
    }
  }

  if (user.email) {
    const localPart = user.email.split('@')[0] || '';
    const dotLast = slugifyCandidate(localPart.split('.').pop());
    const fullLocal = slugifyCandidate(localPart);
    if (dotLast) tenantIds.add(dotLast);
    if (fullLocal) tenantIds.add(fullLocal);
  }

  const scannedSlugs = Array.from(tenantIds);

  const tenantScopedSnaps = await Promise.all(
    scannedSlugs.map(async (tid) => {
      const [leadsRes, pixRes, clicksRes] = await Promise.all([
        fetchAllDocsPaginated(collection(db, 'tenants', tid, 'leads')),
        fetchAllDocsPaginated(collection(db, 'tenants', tid, 'pixClicks')),
        fetchAllDocsPaginated(collection(db, 'tenants', tid, 'linkClicks')),
      ]);
      return { tid, leadsRes, pixRes, clicksRes };
    })
  );

  const existingLeadIds = new Set<string>();
  const existingLeadSigs = new Set<string>();
  rootLeadsRes.docs.forEach((d) => {
    existingLeadIds.add(d.id);
    const sig = buildLeadSignature(d.data() as LeadRecord);
    if (sig) existingLeadSigs.add(sig);
  });

  const existingPixIds = new Set<string>(rootPixRes.docs.map((d) => d.id));
  const existingLinkClickIds = new Set<string>(rootLinkClicksRes.docs.map((d) => d.id));

  const leadsToWrite: Array<{ id: string; data: Record<string, unknown> }> = [];
  const clicksToWrite: Array<{ col: 'pixClicks' | 'linkClicks'; id: string; data: Record<string, unknown> }> = [];

  let collisionCounter = 1;
  const enqueueLead = (rawLead: LeadRecord, fallbackId?: string): boolean => {
    const payload = extractLeadPayload({ ...rawLead, id: rawLead.id || fallbackId || '' });
    let id = String(payload.id);
    const sig = buildLeadSignature(payload as unknown as LeadRecord);

    // If same lead already exists in root (by signature, or same ID with no distinguishable signature)
    if (sig && existingLeadSigs.has(sig)) return false;
    if (existingLeadIds.has(id)) {
      if (!sig) return false;
      // Different lead happened to share a doc ID across tenants — assign unique recovered ID
      let candidate = `${id.slice(0, 50)}-r${collisionCounter++}`;
      while (existingLeadIds.has(candidate)) {
        candidate = `${id.slice(0, 50)}-r${collisionCounter++}`;
      }
      id = candidate;
      payload.id = candidate;
    }

    existingLeadIds.add(id);
    if (sig) existingLeadSigs.add(sig);
    leadsToWrite.push({ id, data: payload });
    return true;
  };

  const enqueuePix = (rawClick: PixClickRecord, fallbackId?: string) => {
    const payload = extractPixClickPayload({ ...rawClick, id: rawClick.id || fallbackId || '' });
    const id = String(payload.id);
    if (existingPixIds.has(id)) return;
    existingPixIds.add(id);
    clicksToWrite.push({ col: 'pixClicks', id, data: payload });
  };

  const enqueueLinkClick = (rawClick: LinkClickRecord, fallbackId?: string) => {
    const payload = extractLinkClickPayload({ ...rawClick, id: rawClick.id || fallbackId || '' });
    const id = String(payload.id);
    if (existingLinkClickIds.has(id)) return;
    existingLinkClickIds.add(id);
    clicksToWrite.push({ col: 'linkClicks', id, data: payload });
  };

  let foundInTenants = 0;

  groupLeadsRes.docs.forEach((d) => {
    if (d.ref.path !== `leads/${d.id}`) {
      foundInTenants += 1;
      enqueueLead(d.data() as LeadRecord, d.id);
    }
  });
  groupPixRes.docs.forEach((d) => {
    if (d.ref.path !== `pixClicks/${d.id}`) {
      enqueuePix(d.data() as PixClickRecord, d.id);
    }
  });
  groupLinkClicksRes.docs.forEach((d) => {
    if (d.ref.path !== `linkClicks/${d.id}`) {
      enqueueLinkClick(d.data() as LinkClickRecord, d.id);
    }
  });

  tenantScopedSnaps.forEach(({ leadsRes, pixRes, clicksRes }) => {
    leadsRes.docs.forEach((d) => {
      foundInTenants += 1;
      enqueueLead(d.data() as LeadRecord, d.id);
    });
    pixRes.docs.forEach((d) => enqueuePix(d.data() as PixClickRecord, d.id));
    clicksRes.docs.forEach((d) => enqueueLinkClick(d.data() as LinkClickRecord, d.id));
  });

  const localLeads = loadAllRecoverableLocalLeads();
  localLeads.forEach((lead) => enqueueLead(lead, lead.id));
  loadAllRecoverableLocalPixClicks().forEach((click) => enqueuePix(click, click.id));
  loadAllRecoverableLocalLinkClicks().forEach((click) => enqueueLinkClick(click, click.id));

  for (let i = 0; i < leadsToWrite.length; i += 400) {
    try {
      const chunkBatch = writeBatch(db);
      leadsToWrite.slice(i, i + 400).forEach((entry) => {
        chunkBatch.set(doc(db, 'leads', entry.id), entry.data);
      });
      await chunkBatch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'leads');
    }
  }

  for (let i = 0; i < clicksToWrite.length; i += 400) {
    try {
      const chunkBatch = writeBatch(db);
      clicksToWrite.slice(i, i + 400).forEach((entry) => {
        chunkBatch.set(doc(db, entry.col, entry.id), entry.data);
      });
      await chunkBatch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'pixClicks | linkClicks');
    }
  }

  return {
    recoveredLeads: leadsToWrite.length,
    recoveredClicks: clicksToWrite.length,
    totalLeads: existingLeadIds.size,
    foundInRoot: rootLeadsRes.docs.length,
    foundInTenants,
    foundInLocal: localLeads.length,
    scannedSlugs,
  };
}

export async function importLeadsBatchToFirestore(records: LeadRecord[]): Promise<number> {
  if (!records.length) return 0;
  const existingRes = await fetchAllDocsPaginated(collection(db, 'leads'));
  const existingIds = new Set<string>();
  const existingSigs = new Set<string>();
  existingRes.docs.forEach((d) => {
    existingIds.add(d.id);
    const sig = buildLeadSignature(d.data() as LeadRecord);
    if (sig) existingSigs.add(sig);
  });

  let collisionCounter = 1;
  const toWrite: Array<{ id: string; data: Record<string, unknown> }> = [];
  records.forEach((r) => {
    const payload = extractLeadPayload(r);
    let id = String(payload.id);
    const sig = buildLeadSignature(payload as unknown as LeadRecord);
    if (sig && existingSigs.has(sig)) return;
    if (existingIds.has(id)) {
      if (!sig) return;
      let candidate = `${id.slice(0, 50)}-imp${collisionCounter++}`;
      while (existingIds.has(candidate)) {
        candidate = `${id.slice(0, 50)}-imp${collisionCounter++}`;
      }
      id = candidate;
      payload.id = candidate;
    }
    existingIds.add(id);
    if (sig) existingSigs.add(sig);
    toWrite.push({ id, data: payload });
  });

  for (let i = 0; i < toWrite.length; i += 400) {
    try {
      const batch = writeBatch(db);
      toWrite.slice(i, i + 400).forEach((entry) => {
        batch.set(doc(db, 'leads', entry.id), entry.data);
      });
      await batch.commit();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'leads');
    }
  }

  return toWrite.length;
}

export async function syncLeadsFromGoogleSheet(scriptUrl: string): Promise<{
  ok: boolean;
  imported: number;
  totalRows: number;
  reason?: string;
}> {
  if (!scriptUrl || !scriptUrl.startsWith('http')) {
    return { ok: false, imported: 0, totalRows: 0, reason: 'URL do Google Apps Script não configurada.' };
  }

  try {
    const sep = scriptUrl.includes('?') ? '&' : '?';
    const res = await fetch(`${scriptUrl}${sep}action=get_leads`, { method: 'GET' });
    if (!res.ok) {
      return { ok: false, imported: 0, totalRows: 0, reason: 'O script não respondeu com dados JSON.' };
    }
    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return {
        ok: false,
        imported: 0,
        totalRows: 0,
        reason: 'Seu Apps Script ainda não tem a função doGet(e) para leitura.',
      };
    }

    const rows = Array.isArray(parsed)
      ? parsed
      : parsed && typeof parsed === 'object' && Array.isArray((parsed as { leads?: unknown[] }).leads)
      ? (parsed as { leads: unknown[] }).leads
      : null;

    if (!rows) {
      return { ok: false, imported: 0, totalRows: 0, reason: 'Formato inesperado retornado pela planilha.' };
    }

    const mapped: LeadRecord[] = rows
      .map((row, idx): LeadRecord | null => {
        if (Array.isArray(row)) {
          const [ts = '', name = '', phone = '', cep = '', sector = '', issue = '', origin = '', statusRaw = ''] = row;
          if (!String(name).trim() && !String(phone).trim()) return null;
          const cleanName = String(name || 'Visitante').trim();
          const st = String(statusRaw || '').toLowerCase();
          const tsStr = String(ts || '');
          return {
            id: `lead-gs-${idx}-${String(phone).replace(/\D/g, '') || idx}`,
            timestamp: tsStr,
            fullDate: parseTimestampToIso(tsStr),
            name: cleanName,
            phone: String(phone || '-'),
            cep: cep && String(cep) !== '-' ? String(cep) : undefined,
            sector: String(sector || 'Comercial'),
            sectorId: String(sector || 'comercial').toLowerCase().replace(/[^a-z0-9]/g, '') || 'comercial',
            issue: issue && String(issue) !== '-' ? String(issue) : undefined,
            origin: String(origin || 'Google Sheets'),
            status: st.includes('atend') || st === 'contacted' ? 'contacted' : st.includes('pend') ? 'pending' : 'redirected',
            initials: cleanName.split(/\s+/).filter(Boolean).map((p) => p[0]).slice(0, 2).join('').toUpperCase(),
          };
        }
        if (row && typeof row === 'object') {
          const r = row as Record<string, unknown>;
          const cleanName = String(r.name ?? r.nome ?? 'Visitante').trim();
          const phone = String(r.phone ?? r.whatsapp ?? r.telefone ?? '-').trim();
          if (!cleanName && phone === '-') return null;
          const st = String(r.status ?? '').toLowerCase();
          const tsStr = String(r.timestamp ?? r.data ?? '');
          const rawFullDate = String(r.fullDate ?? '');
          return {
            id: String(r.id || `lead-gs-${idx}-${phone.replace(/\D/g, '') || idx}`),
            timestamp: tsStr,
            fullDate: rawFullDate || parseTimestampToIso(tsStr),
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
        }
        return null;
      })
      .filter((item): item is LeadRecord => item !== null);

    const imported = await importLeadsBatchToFirestore(mapped);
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

/**
 * Ensures single-tenant root collections are initialized when the Admin signs in.
 * If /config/public does not exist yet, migrates existing data from /tenants/novaisp
 * (or legacy /config/main) or seeds INITIAL_* defaults without overwriting existing root docs.
 * Also runs lead/telemetry recovery across legacy multi-tenant paths and localStorage.
 */
export async function ensureSingleTenantSeeded(user: User): Promise<void> {
  if (!user.emailVerified || !isAuthorizedAdminEmail(user.email)) {
    return;
  }

  const publicConfigRef = doc(db, 'config', 'public');
  let publicSnap;
  try {
    publicSnap = await getDoc(publicConfigRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, 'config/public');
  }

  if (!publicSnap.exists()) {
    const [
      tenantConfigSnap,
      tenantIntegrationsSnap,
      tenantSectorsSnap,
      tenantLinksSnap,
      legacyMainSnap,
      rootIntegrationsSnap,
      rootSectorsSnap,
      rootLinksSnap,
    ] = await Promise.all([
      getDoc(doc(db, 'tenants', 'novaisp', 'config', 'public')).catch(() => null),
      getDoc(doc(db, 'tenants', 'novaisp', 'config', 'integrations')).catch(() => null),
      getDocs(query(collection(db, 'tenants', 'novaisp', 'sectors'), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'tenants', 'novaisp', 'links'), limit(50))).catch(() => null),
      getDoc(doc(db, 'config', 'main')).catch(() => null),
      getDoc(doc(db, 'config', 'integrations')).catch(() => null),
      getDocs(query(collection(db, 'sectors'), limit(50))).catch(() => null),
      getDocs(query(collection(db, 'links'), limit(50))).catch(() => null),
    ]);

    const sourceConfig: CompanyConfig = tenantConfigSnap?.exists()
      ? {
          ...INITIAL_COMPANY_CONFIG,
          ...(tenantConfigSnap.data() as CompanyConfig),
          ...(tenantIntegrationsSnap?.exists()
            ? (tenantIntegrationsSnap.data() as Partial<CompanyConfig>)
            : {}),
        }
      : legacyMainSnap?.exists()
      ? { ...INITIAL_COMPANY_CONFIG, ...(legacyMainSnap.data() as CompanyConfig) }
      : INITIAL_COMPANY_CONFIG;

    try {
      await setDoc(publicConfigRef, extractPublicConfig(sourceConfig));
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, 'config/public');
    }

    if (!rootIntegrationsSnap?.exists()) {
      try {
        await setDoc(doc(db, 'config', 'integrations'), extractIntegrations(sourceConfig));
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'config/integrations');
      }
    }

    if (!rootSectorsSnap || rootSectorsSnap.empty) {
      const sourceSectors: WhatsAppSector[] =
        tenantSectorsSnap && !tenantSectorsSnap.empty
          ? tenantSectorsSnap.docs.map((d) => ({
              ...(d.data() as WhatsAppSector),
              id: (d.data() as WhatsAppSector).id || d.id,
            }))
          : INITIAL_SECTORS;

      try {
        const sectorsBatch = writeBatch(db);
        for (const sector of sourceSectors) {
          const payload = extractSectorPayload(sector);
          sectorsBatch.set(doc(db, 'sectors', String(payload.id)), payload);
        }
        await sectorsBatch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'sectors');
      }
    }

    if (!rootLinksSnap || rootLinksSnap.empty) {
      const sourceLinks: BioLinkItem[] =
        tenantLinksSnap && !tenantLinksSnap.empty
          ? tenantLinksSnap.docs.map((d) => ({
              ...(d.data() as BioLinkItem),
              id: (d.data() as BioLinkItem).id || d.id,
            }))
          : INITIAL_BIO_LINKS;

      try {
        const linksBatch = writeBatch(db);
        for (const link of sourceLinks) {
          const payload = extractBioLinkPayload(link);
          linksBatch.set(doc(db, 'links', String(payload.id)), payload);
        }
        await linksBatch.commit();
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, 'links');
      }
    }
  }

  const LEGACY_RECOVERY_DONE_KEY = 'smartlink_legacy_recovery_v1_done';
  let alreadyRecovered = false;
  try {
    alreadyRecovered = localStorage.getItem(LEGACY_RECOVERY_DONE_KEY) === '1';
  } catch {}

  if (!publicSnap.exists() || !alreadyRecovered) {
    await recoverLegacyLeadsAndTelemetry(user);
    try {
      localStorage.setItem(LEGACY_RECOVERY_DONE_KEY, '1');
    } catch {}
  } else {
    await flushPendingLeadsToFirestore().catch(() => {});
  }
}

export function subscribeToPublicConfig(
  onUpdate: (config: CompanyConfig) => void
): () => void {
  const path = 'config/public';
  const docRef = doc(db, 'config', 'public');

  return onSnapshot(
    docRef,
    async (snap) => {
      if (snap.exists()) {
        onUpdate(snap.data() as CompanyConfig);
        return;
      }

      // Read-only fallback before admin migration runs
      try {
        const tenantFallback = await getDoc(doc(db, 'tenants', 'novaisp', 'config', 'public'));
        if (tenantFallback.exists()) {
          onUpdate(tenantFallback.data() as CompanyConfig);
          return;
        }
      } catch {}

      try {
        const legacySnap = await getDoc(doc(db, 'config', 'main'));
        if (legacySnap.exists()) {
          onUpdate(legacySnap.data() as CompanyConfig);
          return;
        }
      } catch {}

      onUpdate(INITIAL_COMPANY_CONFIG);
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export function subscribeToIntegrations(
  onUpdate: (integrations: PrivateIntegrations) => void
): () => void {
  const path = 'config/integrations';
  const docRef = doc(db, 'config', 'integrations');
  return onSnapshot(
    docRef,
    (snap) => {
      if (snap.exists()) {
        onUpdate(snap.data() as PrivateIntegrations);
      }
    },
    (error) => {
      handleFirestoreError(error, OperationType.GET, path);
    }
  );
}

export function subscribeToVisits(onUpdate: (visits: number) => void): () => void {
  return onSnapshot(
    doc(db, 'stats', 'visits'),
    (snap) => {
      if (snap.exists()) {
        const data = snap.data() as { totalVisits?: number };
        onUpdate(typeof data.totalVisits === 'number' ? data.totalVisits : 0);
      }
    },
    () => {}
  );
}

export async function incrementVisitsInFirestore(): Promise<void> {
  try {
    const visitsRef = doc(db, 'stats', 'visits');
    const existingSnap = await getDoc(visitsRef);
    if (existingSnap.exists()) {
      await updateDoc(visitsRef, {
        totalVisits: increment(1),
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(visitsRef, {
        totalVisits: 1,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking telemetry
  }
}

export async function saveConfigToFirestore(config: CompanyConfig): Promise<void> {
  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'config', 'public'), extractPublicConfig(config));
    batch.set(doc(db, 'config', 'integrations'), extractIntegrations(config));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'config/public | config/integrations');
  }
}

export function subscribeToSectors(
  onUpdate: (sectors: WhatsAppSector[]) => void
): () => void {
  const path = 'sectors';
  const q = query(collection(db, 'sectors'), limit(50));

  return onSnapshot(
    q,
    async (snapshot) => {
      if (!snapshot.empty) {
        onUpdate(snapshot.docs.map((d) => d.data() as WhatsAppSector));
        return;
      }

      try {
        const tenantFallback = await getDocs(
          query(collection(db, 'tenants', 'novaisp', 'sectors'), limit(50))
        );
        if (!tenantFallback.empty) {
          onUpdate(tenantFallback.docs.map((d) => d.data() as WhatsAppSector));
          return;
        }
      } catch {}

      onUpdate(INITIAL_SECTORS);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveSectorsToFirestore(sectors: WhatsAppSector[]): Promise<void> {
  const path = 'sectors';
  try {
    const payloads = sectors.map((s) => extractSectorPayload(s));
    const activeIds = new Set(payloads.map((p) => String(p.id)));
    const existingSnap = await getDocs(query(collection(db, 'sectors'), limit(50)));
    const batch = writeBatch(db);
    for (const d of existingSnap.docs) {
      if (!activeIds.has(d.id)) {
        batch.delete(d.ref);
      }
    }
    for (const payload of payloads) {
      batch.set(doc(db, 'sectors', String(payload.id)), payload);
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeToBioLinks(
  onUpdate: (links: BioLinkItem[]) => void
): () => void {
  const path = 'links';
  const q = query(collection(db, 'links'), limit(50));

  return onSnapshot(
    q,
    async (snapshot) => {
      if (!snapshot.empty) {
        const list = snapshot.docs.map((d) => d.data() as BioLinkItem);
        list.sort((a, b) => a.order - b.order);
        onUpdate(list);
        return;
      }

      try {
        const tenantFallback = await getDocs(
          query(collection(db, 'tenants', 'novaisp', 'links'), limit(50))
        );
        if (!tenantFallback.empty) {
          const list = tenantFallback.docs.map((d) => d.data() as BioLinkItem);
          list.sort((a, b) => a.order - b.order);
          onUpdate(list);
          return;
        }
      } catch {}

      onUpdate(INITIAL_BIO_LINKS);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function saveBioLinksToFirestore(links: BioLinkItem[]): Promise<void> {
  const path = 'links';
  try {
    const payloads = links.map((l) => extractBioLinkPayload(l));
    const activeIds = new Set(payloads.map((p) => String(p.id)));
    const existingSnap = await getDocs(query(collection(db, 'links'), limit(50)));
    const batch = writeBatch(db);
    for (const d of existingSnap.docs) {
      if (!activeIds.has(d.id)) {
        batch.delete(d.ref);
      }
    }
    for (const payload of payloads) {
      batch.set(doc(db, 'links', String(payload.id)), payload);
    }
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export function subscribeToLeads(
  onUpdate: (leads: LeadRecord[]) => void
): () => void {
  const path = 'leads';
  const PAGE_CAP = 5000;
  const q = query(collection(db, 'leads'), limit(PAGE_CAP));
  let cancelled = false;

  const unsub = onSnapshot(
    q,
    async (snapshot) => {
      const byId = new Map<string, LeadRecord>();
      snapshot.docs.forEach((d) => {
        byId.set(d.id, d.data() as LeadRecord);
      });

      if (snapshot.docs.length >= PAGE_CAP) {
        const lastDoc = snapshot.docs[snapshot.docs.length - 1];
        const extra = await fetchAllDocsPaginated(
          query(collection(db, 'leads'), startAfter(lastDoc)),
          500,
          25
        );
        extra.docs.forEach((d) => {
          byId.set(d.id, d.data() as LeadRecord);
        });
      }

      if (cancelled) return;
      const list = Array.from(byId.values());
      list.sort((a, b) => getRecordTimeMs(b) - getRecordTimeMs(a));
      onUpdate(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );

  return () => {
    cancelled = true;
    unsub();
  };
}

export async function addLeadToFirestore(lead: LeadRecord): Promise<void> {
  enqueuePendingLead(lead);
  const payload = extractLeadPayload(lead);
  const id = String(payload.id);
  const path = `leads/${id}`;

  const restResult = await createDocViaFirestoreRest('leads', id, payload);
  if (restResult.ok) {
    removePendingLead(lead.id);
    if (id !== lead.id) removePendingLead(id);
    return;
  }

  if (restResult.fatal) {
    handleFirestoreError(new Error(restResult.error || 'Permission denied'), OperationType.CREATE, path);
  }

  try {
    await setDoc(doc(db, 'leads', id), payload);
    removePendingLead(lead.id);
    if (id !== lead.id) removePendingLead(id);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function flushPendingLeadsToFirestore(): Promise<number> {
  const pending = loadPendingLeads();
  if (!pending.length) return 0;
  let flushed = 0;
  for (const lead of pending) {
    const payload = extractLeadPayload(lead);
    const id = String(payload.id);
    try {
      const restResult = await createDocViaFirestoreRest('leads', id, payload);
      if (!restResult.ok) {
        if (restResult.fatal) continue;
        await setDoc(doc(db, 'leads', id), payload);
      }
      removePendingLead(lead.id);
      if (id !== lead.id) removePendingLead(id);
      flushed += 1;
    } catch {
      // Keep in pending queue for next retry
    }
  }
  return flushed;
}

export async function updateLeadStatusInFirestore(
  leadId: string,
  status: LeadRecord['status']
): Promise<void> {
  const path = `leads/${leadId}`;
  try {
    await updateDoc(doc(db, 'leads', leadId), { status });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function deleteLeadFromFirestore(leadId: string): Promise<void> {
  const path = `leads/${leadId}`;
  try {
    await deleteDoc(doc(db, 'leads', leadId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeToPixClicks(
  onUpdate: (clicks: PixClickRecord[]) => void
): () => void {
  const path = 'pixClicks';
  const PAGE_CAP = 2000;
  const q = query(collection(db, 'pixClicks'), limit(PAGE_CAP));

  return onSnapshot(
    q,
    async (snapshot) => {
      const byId = new Map<string, PixClickRecord>();
      snapshot.docs.forEach((d) => byId.set(d.id, d.data() as PixClickRecord));
      if (snapshot.docs.length >= PAGE_CAP) {
        const lastDoc = snapshot.docs[snapshot.docs.length - 1];
        const extra = await fetchAllDocsPaginated(
          query(collection(db, 'pixClicks'), startAfter(lastDoc)),
          500,
          10
        );
        extra.docs.forEach((d) => byId.set(d.id, d.data() as PixClickRecord));
      }
      const list = Array.from(byId.values());
      list.sort((a, b) => getRecordTimeMs(b) - getRecordTimeMs(a));
      onUpdate(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function recordPixClickInFirestore(click: PixClickRecord): Promise<void> {
  const payload = extractPixClickPayload(click);
  const id = String(payload.id);
  const path = `pixClicks/${id}`;
  const restResult = await createDocViaFirestoreRest('pixClicks', id, payload);
  if (restResult.ok) return;
  if (restResult.fatal) {
    handleFirestoreError(new Error(restResult.error || 'Permission denied'), OperationType.CREATE, path);
  }
  try {
    await setDoc(doc(db, 'pixClicks', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deletePixClickFromFirestore(clickId: string): Promise<void> {
  const path = `pixClicks/${clickId}`;
  try {
    await deleteDoc(doc(db, 'pixClicks', clickId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export function subscribeToLinkClicks(
  onUpdate: (clicks: LinkClickRecord[]) => void
): () => void {
  const path = 'linkClicks';
  const PAGE_CAP = 2000;
  const q = query(collection(db, 'linkClicks'), limit(PAGE_CAP));

  return onSnapshot(
    q,
    async (snapshot) => {
      const byId = new Map<string, LinkClickRecord>();
      snapshot.docs.forEach((d) => byId.set(d.id, d.data() as LinkClickRecord));
      if (snapshot.docs.length >= PAGE_CAP) {
        const lastDoc = snapshot.docs[snapshot.docs.length - 1];
        const extra = await fetchAllDocsPaginated(
          query(collection(db, 'linkClicks'), startAfter(lastDoc)),
          500,
          10
        );
        extra.docs.forEach((d) => byId.set(d.id, d.data() as LinkClickRecord));
      }
      const list = Array.from(byId.values());
      list.sort((a, b) => getRecordTimeMs(b) - getRecordTimeMs(a));
      onUpdate(list);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function recordLinkClickInFirestore(click: LinkClickRecord): Promise<void> {
  const payload = extractLinkClickPayload(click);
  const id = String(payload.id);
  const path = `linkClicks/${id}`;
  const restResult = await createDocViaFirestoreRest('linkClicks', id, payload);
  if (restResult.ok) return;
  if (restResult.fatal) {
    handleFirestoreError(new Error(restResult.error || 'Permission denied'), OperationType.CREATE, path);
  }
  try {
    await setDoc(doc(db, 'linkClicks', id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function deleteLinkClickFromFirestore(clickId: string): Promise<void> {
  const path = `linkClicks/${clickId}`;
  try {
    await deleteDoc(doc(db, 'linkClicks', clickId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

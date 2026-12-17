import {
  CompanyConfig,
  WhatsAppSector,
  BioLinkItem,
  LeadRecord,
  PixClickRecord,
  LinkClickRecord,
} from '../types';
import {
  INITIAL_COMPANY_CONFIG,
  INITIAL_SECTORS,
  INITIAL_BIO_LINKS,
} from '../data/initialData';

export const STORAGE_KEYS = {
  CONFIG: 'smartlink_company_config',
  SECTORS: 'smartlink_sectors',
  LINKS: 'smartlink_bio_links',
  LEADS: 'smartlink_leads_records',
  PENDING_LEADS: 'smartlink_pending_leads',
  PIX_CLICKS: 'smartlink_pix_clicks_records',
  LINK_CLICKS: 'smartlink_all_link_clicks_records',
  VISITS: 'smartlink_bio_visits',
};

const PREV_TENANT_KEYS = {
  CONFIG: 'smartlink_t_novaisp_config',
  SECTORS: 'smartlink_t_novaisp_sectors',
  LINKS: 'smartlink_t_novaisp_links',
  LEADS: 'smartlink_t_novaisp_leads',
  PIX_CLICKS: 'smartlink_t_novaisp_pix_clicks',
  LINK_CLICKS: 'smartlink_t_novaisp_link_clicks',
  VISITS: 'smartlink_t_novaisp_visits',
};

export const loadCompanyConfig = (): CompanyConfig => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.CONFIG);
    if (saved) return JSON.parse(saved);
    const prevTenant = localStorage.getItem(PREV_TENANT_KEYS.CONFIG);
    if (prevTenant) return JSON.parse(prevTenant);
  } catch (e) {
    console.error('Failed to load config from storage', e);
  }
  return INITIAL_COMPANY_CONFIG;
};

export const saveCompanyConfig = (config: CompanyConfig) => {
  try {
    localStorage.setItem(STORAGE_KEYS.CONFIG, JSON.stringify(config));
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('smartlink_config_updated', { detail: { config } })
      );
    }
  } catch (e) {
    console.error('Failed to save config to storage', e);
  }
};

export const loadSectors = (): WhatsAppSector[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.SECTORS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    const prevTenant = localStorage.getItem(PREV_TENANT_KEYS.SECTORS);
    if (prevTenant) {
      const parsed = JSON.parse(prevTenant);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.error('Failed to load sectors', e);
  }
  return INITIAL_SECTORS;
};

export const saveSectors = (sectors: WhatsAppSector[]) => {
  try {
    localStorage.setItem(STORAGE_KEYS.SECTORS, JSON.stringify(sectors));
  } catch (e) {
    console.error('Failed to save sectors', e);
  }
};

export const loadBioLinks = (): BioLinkItem[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.LINKS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    const prevTenant = localStorage.getItem(PREV_TENANT_KEYS.LINKS);
    if (prevTenant) {
      const parsed = JSON.parse(prevTenant);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
  } catch (e) {
    console.error('Failed to load bio links', e);
  }
  return INITIAL_BIO_LINKS;
};

export const saveBioLinks = (links: BioLinkItem[]) => {
  try {
    localStorage.setItem(STORAGE_KEYS.LINKS, JSON.stringify(links));
  } catch (e) {
    console.error('Failed to save bio links', e);
  }
};

export const getBioVisits = (): number => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.VISITS);
    if (saved !== null) return parseInt(saved || '0', 10);
    const prevTenant = localStorage.getItem(PREV_TENANT_KEYS.VISITS);
    if (prevTenant !== null) return parseInt(prevTenant || '0', 10);
    return 0;
  } catch {
    return 0;
  }
};

export const incrementBioVisits = (): number => {
  try {
    const current = getBioVisits();
    const next = current + 1;
    localStorage.setItem(STORAGE_KEYS.VISITS, next.toString());
    return next;
  } catch {
    return 0;
  }
};

export const loadAllRecoverableLocalLeads = (): LeadRecord[] => {
  const seenIds = new Set<string>();
  const seenSignatures = new Set<string>();
  const collected: LeadRecord[] = [];

  try {
    const keys = new Set<string>([
      STORAGE_KEYS.LEADS,
      STORAGE_KEYS.PENDING_LEADS,
      PREV_TENANT_KEYS.LEADS,
      'smartlink_t_adevip_leads',
    ]);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k) {
        keys.add(k);
      }
    }

    keys.forEach((key) => {
      try {
        const raw = localStorage.getItem(key);
        if (!raw || raw.charAt(0) !== '[') return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        parsed.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const obj = item as Record<string, unknown>;
          // Skip sector/link/click records when scanning arbitrary keys
          if ('initialMessage' in obj || 'linkTitle' in obj || ('active' in obj && 'order' in obj)) {
            return;
          }
          const isExplicitLeadKey = /^smartlink_.*leads/i.test(key);
          const hasLeadShape =
            typeof obj.name === 'string' &&
            typeof obj.phone === 'string' &&
            ('sector' in obj || 'status' in obj || 'timestamp' in obj);
          if (!isExplicitLeadKey && !hasLeadShape) return;

          const lead = item as LeadRecord;
          const id = String(lead.id || '').trim();
          const digits = String(lead.phone || '').replace(/\D/g, '');
          const timeKey = String(lead.fullDate || lead.timestamp || '').trim();
          const sig =
            digits && timeKey
              ? `${String(lead.name || '').trim().toLowerCase()}|${digits}|${timeKey}`
              : '';
          if (id && seenIds.has(id) && (!sig || seenSignatures.has(sig))) return;
          if (sig && seenSignatures.has(sig)) return;
          if (id && !seenIds.has(id)) seenIds.add(id);
          if (sig) seenSignatures.add(sig);
          collected.push(lead);
        });
      } catch {}
    });
  } catch (e) {
    console.error('Failed to scan recoverable local leads', e);
  }

  return collected;
};

export const loadAllRecoverableLocalPixClicks = (): PixClickRecord[] => {
  const seenIds = new Set<string>();
  const collected: PixClickRecord[] = [];
  try {
    const keys = new Set<string>([
      STORAGE_KEYS.PIX_CLICKS,
      PREV_TENANT_KEYS.PIX_CLICKS,
      'smartlink_t_adevip_pix_clicks',
    ]);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && /^smartlink_.*pix_clicks/i.test(k)) keys.add(k);
    }
    keys.forEach((key) => {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        parsed.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const click = item as PixClickRecord;
          const id = String(click.id || '').trim();
          if (id && seenIds.has(id)) return;
          if (id) seenIds.add(id);
          collected.push(click);
        });
      } catch {}
    });
  } catch {}
  return collected;
};

export const loadAllRecoverableLocalLinkClicks = (): LinkClickRecord[] => {
  const seenIds = new Set<string>();
  const collected: LinkClickRecord[] = [];
  try {
    const keys = new Set<string>([
      STORAGE_KEYS.LINK_CLICKS,
      PREV_TENANT_KEYS.LINK_CLICKS,
      'smartlink_t_adevip_link_clicks',
    ]);
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (k && /^smartlink_.*link_clicks/i.test(k)) keys.add(k);
    }
    keys.forEach((key) => {
      try {
        const raw = localStorage.getItem(key);
        if (!raw) return;
        const parsed = JSON.parse(raw);
        if (!Array.isArray(parsed)) return;
        parsed.forEach((item) => {
          if (!item || typeof item !== 'object') return;
          const click = item as LinkClickRecord;
          const id = String(click.id || '').trim();
          if (id && seenIds.has(id)) return;
          if (id) seenIds.add(id);
          collected.push(click);
        });
      } catch {}
    });
  } catch {}
  return collected;
};

export const loadLeads = (): LeadRecord[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.LEADS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    const recovered = loadAllRecoverableLocalLeads();
    if (recovered.length > 0) return recovered;
  } catch (e) {
    console.error('Failed to load leads', e);
  }
  return [];
};

export const saveLeads = (leads: LeadRecord[]) => {
  try {
    localStorage.setItem(STORAGE_KEYS.LEADS, JSON.stringify(leads));
  } catch (e) {
    console.error('Failed to save leads', e);
  }
};

export const loadPendingLeads = (): LeadRecord[] => {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.PENDING_LEADS);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
};

export const enqueuePendingLead = (lead: LeadRecord) => {
  try {
    const current = loadPendingLeads().filter((item) => item.id !== lead.id);
    localStorage.setItem(STORAGE_KEYS.PENDING_LEADS, JSON.stringify([lead, ...current].slice(0, 100)));
  } catch {}
};

export const removePendingLead = (leadId: string) => {
  try {
    const current = loadPendingLeads();
    if (!current.length) return;
    const filtered = current.filter((item) => item.id !== leadId);
    localStorage.setItem(STORAGE_KEYS.PENDING_LEADS, JSON.stringify(filtered));
  } catch {}
};

export const loadPixClicks = (): PixClickRecord[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.PIX_CLICKS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    const recovered = loadAllRecoverableLocalPixClicks();
    if (recovered.length > 0) return recovered;
  } catch (e) {
    console.error('Failed to load pix clicks', e);
  }
  return [];
};

export const savePixClicks = (clicks: PixClickRecord[]) => {
  try {
    localStorage.setItem(STORAGE_KEYS.PIX_CLICKS, JSON.stringify(clicks));
  } catch (e) {
    console.error('Failed to save pix clicks', e);
  }
};

export const recordLocalPixClick = (record: PixClickRecord): PixClickRecord[] => {
  const current = loadPixClicks();
  const updated = [record, ...current];
  savePixClicks(updated);
  return updated;
};

export const clearPixClicks = () => {
  try {
    localStorage.setItem(STORAGE_KEYS.PIX_CLICKS, JSON.stringify([]));
  } catch (e) {
    console.error('Failed to clear pix clicks', e);
  }
};

export const loadLinkClicks = (): LinkClickRecord[] => {
  try {
    const saved = localStorage.getItem(STORAGE_KEYS.LINK_CLICKS);
    if (saved) {
      const parsed = JSON.parse(saved);
      if (Array.isArray(parsed) && parsed.length > 0) return parsed;
    }
    const recovered = loadAllRecoverableLocalLinkClicks();
    if (recovered.length > 0) return recovered;
  } catch (e) {
    console.error('Failed to load link clicks', e);
  }
  return [];
};

export const saveLinkClicks = (clicks: LinkClickRecord[]) => {
  try {
    localStorage.setItem(STORAGE_KEYS.LINK_CLICKS, JSON.stringify(clicks));
  } catch (e) {
    console.error('Failed to save link clicks', e);
  }
};

export const recordLocalLinkClick = (record: LinkClickRecord): LinkClickRecord[] => {
  const current = loadLinkClicks();
  const updated = [record, ...current];
  saveLinkClicks(updated);
  return updated;
};

export const clearLinkClicks = () => {
  try {
    localStorage.setItem(STORAGE_KEYS.LINK_CLICKS, JSON.stringify([]));
  } catch (e) {
    console.error('Failed to clear link clicks', e);
  }
};

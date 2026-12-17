export interface PrivateIntegrations {
  evolutionApiUrl?: string;
  evolutionApiKey?: string;
  evolutionInstanceName?: string;
  evolutionAutoSendEnabled: boolean;
  evolutionSendToClient?: boolean;
  evolutionSendToCompany?: boolean;
  evolutionClientMessageTemplate?: string;
  evolutionCompanyMessageTemplate?: string;
}

export interface CompanyConfig {
  name: string;
  bioHeadline: string;
  bioSubtitle: string;
  logoUrl: string;
  verified: boolean;
  onlineStatus: boolean;
  onlineLabel: string;
  primaryColor: string;
  bioSlug: string;
  officialPhone?: string;
  googleScriptUrl: string;
  sheetsConnected: boolean;
  detectedOrigin: string;
  securityNoticeText: string;
  totalVisits?: number;
  evolutionApiUrl?: string;
  evolutionApiKey?: string;
  evolutionInstanceName?: string;
  evolutionAutoSendEnabled?: boolean;
  evolutionSendToClient?: boolean;
  evolutionSendToCompany?: boolean;
  evolutionClientMessageTemplate?: string;
  evolutionCompanyMessageTemplate?: string;
}

export interface WhatsAppSector {
  id: string;
  name: string;
  icon: string;
  phone: string;
  initialMessage: string;
  isOnline: boolean;
  responseTime: string;
  colorType: 'primary' | 'secondary' | 'tertiary' | 'neutral';
}

export interface BioLinkItem {
  id: string;
  title: string;
  subtitle: string;
  sectorId: string;
  responseTime: string;
  badgeIcon: string;
  icon: string;
  colorType: 'primary' | 'secondary' | 'tertiary' | 'neutral';
  active: boolean;
  order: number;
  imageUrl?: string;
  customUrl?: string;
  customMessage?: string;
  redirectToWhatsApp?: boolean;
  formTitle?: string;
  formSubtitle?: string;
  nameLabel?: string;
  phoneLabel?: string;
  askQuestion?: boolean;
  questionLabel?: string;
  questionOptions?: string[];
  askExtraField?: boolean;
  extraFieldLabel?: string;
  extraFieldPlaceholder?: string;
  extraFieldType?: 'cep' | 'text';
}

export interface LeadRecord {
  id: string;
  timestamp: string;
  fullDate: string;
  name: string;
  phone: string;
  sector: string;
  sectorId: string;
  origin: string;
  status: 'redirected' | 'pending' | 'contacted';
  initials: string;
  issue?: string;
  questionLabel?: string;
  cep?: string;
  extraLabel?: string;
}

export interface PixClickRecord {
  id: string;
  timestamp: string;
  fullDate: string;
  linkId: string;
  linkTitle: string;
  destinationUrl: string;
  origin?: string;
}

export interface LinkClickRecord {
  id: string;
  timestamp: string;
  fullDate: string;
  linkId: string;
  linkTitle: string;
  sectorId?: string;
  sectorName?: string;
  destinationUrl?: string;
  origin?: string;
  isDirectLink?: boolean;
}

export type ActiveTab = 'links' | 'analytics' | 'contacts' | 'settings';
export type AppMode = 'bio' | 'admin';
export type BioStep = 'step1_select' | 'step2_lead';

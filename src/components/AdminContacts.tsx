import React, { useState, useMemo } from 'react';
import { CompanyConfig, LeadRecord, WhatsAppSector } from '../types';
import { LeadRecoveryResult } from '../utils/firestoreService';
import { buildWhatsAppLink, formatLeadDateLabel } from '../utils/phone';

interface AdminContactsProps {
  config: CompanyConfig;
  leads: LeadRecord[];
  sectors: WhatsAppSector[];
  onAddLead: (lead: LeadRecord) => Promise<void> | void;
  onUpdateLeadStatus?: (leadId: string, status: LeadRecord['status']) => void;
  onDeleteLead?: (leadId: string) => void;
  onClearLeads?: () => void;
  onRecoverLeads?: (extraSlugs?: string[]) => Promise<LeadRecoveryResult>;
  onImportLeads?: (records: LeadRecord[]) => Promise<number>;
  onSyncGoogleSheet?: () => Promise<{ ok: boolean; imported: number; totalRows: number; reason?: string }>;
  onOpenSettings: () => void;
}

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro'
];

function parseLeadDate(lead: LeadRecord): Date | null {
  if (lead.fullDate) {
    const d = new Date(lead.fullDate);
    if (!isNaN(d.getTime())) return d;
  }
  if (lead.timestamp) {
    const match = lead.timestamp.match(/(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/);
    if (match) {
      const day = parseInt(match[1], 10);
      const month = parseInt(match[2], 10) - 1;
      const year = match[3]
        ? match[3].length === 2
          ? 2000 + parseInt(match[3], 10)
          : parseInt(match[3], 10)
        : new Date().getFullYear();
      const d = new Date(year, month, day);
      if (!isNaN(d.getTime())) return d;
    }
    const d = new Date(lead.timestamp);
    if (!isNaN(d.getTime())) return d;
  }
  if (lead.id && lead.id.startsWith('lead-')) {
    const ts = parseInt(lead.id.replace('lead-', ''), 10);
    if (!isNaN(ts) && ts > 100000000000) {
      return new Date(ts);
    }
  }
  return null;
}

export const AdminContacts: React.FC<AdminContactsProps> = ({
  config,
  leads,
  sectors,
  onAddLead,
  onUpdateLeadStatus,
  onDeleteLead,
  onRecoverLeads,
  onImportLeads,
  onSyncGoogleSheet,
  onOpenSettings,
}) => {
  const officialPhone = config.officialPhone?.trim() || sectors[0]?.phone || '(21) 2762-5350';
  const officialPhoneDigits = officialPhone.replace(/\D/g, '');
  const officialWaNumber =
    officialPhoneDigits.length <= 11 && !officialPhoneDigits.startsWith('55')
      ? `55${officialPhoneDigits}`
      : officialPhoneDigits;
  const [activeFilter, setActiveFilter] = useState<'all' | string>('all');
  const [selectedPeriod, setSelectedPeriod] = useState<'all' | 'today' | 'yesterday' | '7days' | '30days' | 'custom'>('all');
  const [customStartDate, setCustomStartDate] = useState('');
  const [customEndDate, setCustomEndDate] = useState('');
  const [selectedMonth, setSelectedMonth] = useState<string>('all'); // 'all' or 'YYYY-MM'
  const [selectedOrigin, setSelectedOrigin] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [showAddModal, setShowAddModal] = useState(false);
  const [showSheetsModal, setShowSheetsModal] = useState(false);
  const [showRecoveryModal, setShowRecoveryModal] = useState(false);
  const [customSlugsInput, setCustomSlugsInput] = useState('');
  const [lastRecoveryStats, setLastRecoveryStats] = useState<LeadRecoveryResult | null>(null);
  const [isRecovering, setIsRecovering] = useState(false);
  const [isSyncingSheet, setIsSyncingSheet] = useState(false);
  const [sheetSyncFeedback, setSheetSyncFeedback] = useState<string | null>(null);
  const [recoveryNotice, setRecoveryNotice] = useState<string | null>(null);
  const csvInputRef = React.useRef<HTMLInputElement | null>(null);

  // New lead form state for modal
  const [newLeadName, setNewLeadName] = useState('');
  const [newLeadPhone, setNewLeadPhone] = useState('');
  const [newLeadSector, setNewLeadSector] = useState(sectors[0]?.id || 'comercial');
  const [newLeadOrigin, setNewLeadOrigin] = useState('Instagram');
  const [isSavingNewLead, setIsSavingNewLead] = useState(false);
  const [newLeadError, setNewLeadError] = useState<string | null>(null);

  // Available origins list
  const availableOrigins = useMemo(() => {
    const set = new Set<string>();
    leads.forEach((l) => {
      if (l.origin) set.add(l.origin.trim());
    });
    return Array.from(set).sort();
  }, [leads]);

  // Available months list derived from leads
  const availableMonths = useMemo(() => {
    const map = new Map<string, { key: string; label: string; count: number }>();

    // Current month guaranteed as an option
    const now = new Date();
    const currentKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    const currentLabel = `${MONTH_NAMES[now.getMonth()]} de ${now.getFullYear()}`;
    map.set(currentKey, { key: currentKey, label: currentLabel, count: 0 });

    leads.forEach((l) => {
      const d = parseLeadDate(l);
      if (d) {
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
        const label = `${MONTH_NAMES[d.getMonth()]} de ${d.getFullYear()}`;
        const existing = map.get(key);
        if (existing) {
          existing.count += 1;
        } else {
          map.set(key, { key, label, count: 1 });
        }
      }
    });

    return Array.from(map.values()).sort((a, b) => b.key.localeCompare(a.key));
  }, [leads]);

  // Period matcher helper
  const matchesPeriod = (d: Date | null): boolean => {
    if (selectedPeriod === 'all') return true;
    if (!d) return false;

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59);

    if (selectedPeriod === 'today') {
      return d >= todayStart && d <= todayEnd;
    }

    if (selectedPeriod === 'yesterday') {
      const yesterdayStart = new Date(todayStart);
      yesterdayStart.setDate(yesterdayStart.getDate() - 1);
      const yesterdayEnd = new Date(todayEnd);
      yesterdayEnd.setDate(yesterdayEnd.getDate() - 1);
      return d >= yesterdayStart && d <= yesterdayEnd;
    }

    if (selectedPeriod === '7days') {
      const sevenDaysAgo = new Date(todayStart);
      sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7);
      return d >= sevenDaysAgo && d <= todayEnd;
    }

    if (selectedPeriod === '30days') {
      const thirtyDaysAgo = new Date(todayStart);
      thirtyDaysAgo.setDate(thirtyDaysAgo.getDate() - 30);
      return d >= thirtyDaysAgo && d <= todayEnd;
    }

    if (selectedPeriod === 'custom') {
      if (customStartDate) {
        const start = new Date(`${customStartDate}T00:00:00`);
        if (!isNaN(start.getTime()) && d < start) return false;
      }
      if (customEndDate) {
        const end = new Date(`${customEndDate}T23:59:59`);
        if (!isNaN(end.getTime()) && d > end) return false;
      }
      return true;
    }

    return true;
  };

  // Filter calculations taking all date filters into account
  const counts = useMemo(() => {
    const map: Record<string, number> = { all: 0 };
    sectors.forEach((sec) => {
      map[sec.id] = 0;
    });

    leads.forEach((l) => {
      const d = parseLeadDate(l);

      if (!matchesPeriod(d)) return;

      if (selectedMonth !== 'all') {
        if (d) {
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (key !== selectedMonth) return;
        } else {
          return;
        }
      }

      if (selectedOrigin !== 'all' && l.origin !== selectedOrigin) {
        return;
      }

      map.all += 1;
      const matchedSector = sectors.find(
        (sec) =>
          sec.id === l.sectorId ||
          sec.name.toLowerCase().includes((l.sector || '').toLowerCase()) ||
          (l.sector || '').toLowerCase().includes(sec.id.toLowerCase())
      );
      if (matchedSector) {
        map[matchedSector.id] = (map[matchedSector.id] || 0) + 1;
      }
    });

    return map;
  }, [leads, sectors, selectedMonth, selectedPeriod, customStartDate, customEndDate, selectedOrigin]);

  const filteredLeads = useMemo(() => {
    return leads.filter((l) => {
      const d = parseLeadDate(l);

      if (!matchesPeriod(d)) return false;

      if (selectedMonth !== 'all') {
        if (d) {
          const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
          if (key !== selectedMonth) return false;
        } else {
          return false;
        }
      }

      if (selectedOrigin !== 'all' && l.origin !== selectedOrigin) {
        return false;
      }

      if (activeFilter !== 'all') {
        const targetSec = sectors.find((sec) => sec.id === activeFilter);
        const matchesId = l.sectorId === activeFilter;
        const matchesName =
          targetSec &&
          ((l.sector || '').toLowerCase().includes(targetSec.id.toLowerCase()) ||
            targetSec.name.toLowerCase().includes((l.sector || '').toLowerCase()));
        if (!matchesId && !matchesName) return false;
      }

      if (!searchQuery.trim()) return true;
      const q = searchQuery.toLowerCase();
      return (
        (l.name || '').toLowerCase().includes(q) ||
        (l.phone || '').toLowerCase().includes(q) ||
        (l.origin || '').toLowerCase().includes(q) ||
        (l.issue && l.issue.toLowerCase().includes(q)) ||
        (l.cep && l.cep.toLowerCase().includes(q))
      );
    });
  }, [leads, sectors, selectedMonth, selectedPeriod, customStartDate, customEndDate, selectedOrigin, activeFilter, searchQuery]);

  const handleExportCSV = () => {
    const headers = ['Data/Hora', 'Nome', 'WhatsApp', 'CEP', 'Setor', 'Problema', 'Origem', 'Status'];
    const rows = filteredLeads.map((l) => [
      `"${formatLeadDateLabel(l.fullDate, l.timestamp, l.id)}"`,
      `"${l.name}"`,
      `"${l.phone}"`,
      `"${l.cep || ''}"`,
      `"${l.sector}"`,
      `"${l.issue || ''}"`,
      `"${l.origin}"`,
      `"${l.status}"`,
    ]);
    const csvContent =
      'data:text/csv;charset=utf-8,\uFEFF' +
      [headers.join(';'), ...rows.map((e) => e.join(';'))].join('\n');

    const encodedUri = encodeURI(csvContent);
    const link = document.createElement('a');
    link.setAttribute('href', encodedUri);
    const monthSuffix = selectedMonth !== 'all' ? `_${selectedMonth}` : '';
    link.setAttribute('download', `leads_${config.name.replace(/\s+/g, '_')}${monthSuffix}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  const handleRunRecovery = async (customSlugsText?: string) => {
    if (!onRecoverLeads || isRecovering) return;
    setIsRecovering(true);
    setRecoveryNotice(null);
    setSheetSyncFeedback(null);
    try {
      const extraSlugs = (customSlugsText ?? customSlugsInput)
        .split(/[\s,;]+/)
        .map((s) => s.trim())
        .filter(Boolean);
      const res = await onRecoverLeads(extraSlugs);
      setLastRecoveryStats(res);
      if (res.recoveredLeads > 0) {
        setRecoveryNotice(`${res.recoveredLeads} lead(s) recuperado(s) com sucesso!`);
      } else {
        setRecoveryNotice('Varredura concluída: todos os leads encontrados nessas origens já estão no painel.');
      }
    } catch {
      setRecoveryNotice('Não foi possível concluir a recuperação agora. Tente novamente.');
    } finally {
      setIsRecovering(false);
    }
  };

  const handleOpenRecoveryModal = () => {
    setSheetSyncFeedback(null);
    setShowRecoveryModal(true);
    if (!lastRecoveryStats && onRecoverLeads) {
      handleRunRecovery();
    }
  };

  const handleSyncSheetNow = async () => {
    if (!onSyncGoogleSheet || isSyncingSheet) return;
    setIsSyncingSheet(true);
    setSheetSyncFeedback(null);
    try {
      const res = await onSyncGoogleSheet();
      if (res.ok) {
        if (res.imported > 0) {
          setSheetSyncFeedback(`${res.imported} lead(s) novo(s) importado(s) da planilha Google Sheets (de ${res.totalRows} linha(s)).`);
          setRecoveryNotice(`${res.imported} lead(s) sincronizado(s) do Google Sheets!`);
        } else {
          setSheetSyncFeedback(`Planilha lida (${res.totalRows} linha(s)): todos os contatos já estão salvos aqui.`);
        }
      } else {
        setSheetSyncFeedback(res.reason || 'Não foi possível sincronizar diretamente da planilha.');
      }
    } catch {
      setSheetSyncFeedback('Erro ao conectar com o script da planilha. Use a opção de importar CSV.');
    } finally {
      setIsSyncingSheet(false);
    }
  };

  const handleImportCSVFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !onImportLeads) return;

    try {
      const text = (await file.text()).replace(/^\uFEFF/, '').trim();
      if (!text) {
        setRecoveryNotice('O arquivo selecionado está vazio.');
        return;
      }

      const normalizeLead = (raw: Record<string, unknown>, idx: number): LeadRecord | null => {
        const cleanName = String(raw.name ?? raw.nome ?? '').trim() || 'Visitante';
        const cleanPhone = String(raw.phone ?? raw.whatsapp ?? raw.telefone ?? '').trim();
        if (!raw.name && !raw.nome && !cleanPhone) return null;

        const ts = String(raw.timestamp ?? raw.data ?? '').trim();
        let fullDate = String(raw.fullDate ?? '').trim();
        if (!fullDate && ts) {
          const parsedD = parseLeadDate({ id: '', timestamp: ts, fullDate: '', name: cleanName, phone: cleanPhone, sector: '', sectorId: '', origin: '', status: 'redirected', initials: '' });
          if (parsedD) fullDate = parsedD.toISOString();
        }
        if (!fullDate) fullDate = new Date().toISOString();

        const sectorRaw = String(raw.sector ?? raw.setor ?? '').trim();
        const matchedSector = sectors.find(
          (s) =>
            s.id === raw.sectorId ||
            (sectorRaw &&
              (s.name.toLowerCase().includes(sectorRaw.toLowerCase()) ||
                sectorRaw.toLowerCase().includes(s.id.toLowerCase())))
        );

        const statusRaw = String(raw.status ?? '').toLowerCase();
        const status: LeadRecord['status'] =
          statusRaw.includes('atend') || statusRaw === 'contacted'
            ? 'contacted'
            : statusRaw.includes('pend')
            ? 'pending'
            : 'redirected';

        const initials =
          String(raw.initials ?? '').trim() ||
          cleanName
            .split(/\s+/)
            .filter(Boolean)
            .map((p) => p[0])
            .slice(0, 2)
            .join('')
            .toUpperCase();

        const cepVal = String(raw.cep ?? '').trim();
        const issueVal = String(raw.issue ?? raw.problema ?? raw.resposta ?? '').trim();

        return {
          id: String(raw.id || `lead-imp-${Date.now()}-${idx}`),
          timestamp: ts || new Date(fullDate).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' }),
          fullDate,
          name: cleanName,
          phone: cleanPhone || '-',
          cep: cepVal && cepVal !== '-' ? cepVal : undefined,
          sector: sectorRaw || matchedSector?.name.replace('Atendimento ', '') || 'Comercial',
          sectorId: String(raw.sectorId || matchedSector?.id || sectors[0]?.id || 'comercial'),
          issue: issueVal && issueVal !== '-' ? issueVal : undefined,
          origin: String(raw.origin ?? raw.origem ?? '').trim() || 'Importado',
          status,
          initials,
        };
      };

      let parsedLeads: LeadRecord[] = [];

      if (file.name.toLowerCase().endsWith('.json') || text.startsWith('[') || text.startsWith('{')) {
        const json = JSON.parse(text);
        const list = Array.isArray(json)
          ? json
          : Array.isArray(json?.leads)
          ? json.leads
          : [];
        parsedLeads = list
          .map((item: Record<string, unknown>, idx: number) => normalizeLead(item, idx))
          .filter((l: LeadRecord | null): l is LeadRecord => l !== null);
      } else {
        const lines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(Boolean);
        if (lines.length < 2) {
          setRecoveryNotice('Arquivo CSV vazio ou sem registros.');
          return;
        }

        const headerLine = lines[0];
        const semiCount = (headerLine.match(/;/g) || []).length;
        const commaCount = (headerLine.match(/,/g) || []).length;
        const delimiter = semiCount >= commaCount && semiCount > 0 ? ';' : ',';

        const parseRow = (row: string) => {
          const cols: string[] = [];
          let cur = '';
          let inQuotes = false;
          for (let i = 0; i < row.length; i++) {
            const ch = row[i];
            if (ch === '"') {
              if (inQuotes && row[i + 1] === '"') {
                cur += '"';
                i++;
              } else {
                inQuotes = !inQuotes;
              }
            } else if (ch === delimiter && !inQuotes) {
              cols.push(cur.trim());
              cur = '';
            } else {
              cur += ch;
            }
          }
          cols.push(cur.trim());
          return cols;
        };

        const headers = parseRow(lines[0]).map((h) =>
          h.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        );

        const findCol = (keywords: string[], fallbackIdx: number) => {
          const idx = headers.findIndex((h) => keywords.some((k) => h.includes(k)));
          return idx >= 0 ? idx : fallbackIdx;
        };

        const idxTs = findCol(['data', 'hora', 'timestamp', 'date'], 0);
        const idxName = findCol(['nome', 'cliente', 'name'], 1);
        const idxPhone = findCol(['whatsapp', 'telefone', 'celular', 'phone', 'fone'], 2);
        const idxCep = findCol(['cep', 'endereco', 'cidade'], 3);
        const idxSector = findCol(['setor', 'sector', 'departamento'], 4);
        const idxIssue = findCol(['problema', 'assunto', 'resposta', 'issue', 'obs'], 5);
        const idxOrigin = findCol(['origem', 'origin', 'canal', 'fonte'], 6);
        const idxStatus = findCol(['status', 'situacao'], 7);

        lines.slice(1).forEach((line, idx) => {
          const cols = parseRow(line);
          const item = normalizeLead(
            {
              timestamp: cols[idxTs] ?? '',
              name: cols[idxName] ?? '',
              phone: cols[idxPhone] ?? '',
              cep: cols[idxCep] ?? '',
              sector: cols[idxSector] ?? '',
              issue: cols[idxIssue] ?? '',
              origin: cols[idxOrigin] ?? 'Planilha CSV',
              status: cols[idxStatus] ?? 'redirected',
            },
            idx
          );
          if (item) parsedLeads.push(item);
        });
      }

      if (!parsedLeads.length) {
        setRecoveryNotice('Nenhum contato válido encontrado no arquivo.');
        return;
      }

      const importedCount = await onImportLeads(parsedLeads);
      const msg =
        importedCount > 0
          ? `${importedCount} lead(s) novo(s) importado(s) com sucesso!`
          : `Arquivo lido (${parsedLeads.length} registro(s)): todos já estavam salvos no painel.`;
      setRecoveryNotice(msg);
      setSheetSyncFeedback(msg);
      setTimeout(() => setRecoveryNotice(null), 6000);
    } catch {
      setRecoveryNotice('Falha ao ler o arquivo selecionado. Verifique se é CSV ou JSON válido.');
      setTimeout(() => setRecoveryNotice(null), 5000);
    }
  };

  const handleCreateTestLead = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newLeadName.trim() || !newLeadPhone.trim() || isSavingNewLead) return;

    const sectorObj = sectors.find((s) => s.id === newLeadSector) || sectors[0];
    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const year = now.getFullYear();
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const lead: LeadRecord = {
      id: `lead-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      timestamp: `${day}/${month}/${year}, ${hours}:${minutes}`,
      fullDate: now.toISOString(),
      name: newLeadName.trim(),
      phone: newLeadPhone.trim(),
      sector: (sectorObj?.name || 'Comercial').replace('Atendimento ', ''),
      sectorId: sectorObj?.id || 'comercial',
      origin: newLeadOrigin.trim() || 'Manual',
      status: 'redirected',
      initials: newLeadName
        .trim()
        .split(/\s+/)
        .filter(Boolean)
        .map((p) => p[0])
        .slice(0, 2)
        .join('')
        .toUpperCase(),
    };

    setIsSavingNewLead(true);
    setNewLeadError(null);
    try {
      await Promise.resolve(onAddLead(lead));
      setShowAddModal(false);
      setNewLeadName('');
      setNewLeadPhone('');
    } catch {
      setNewLeadError('Não foi possível salvar no servidor agora. Tente novamente.');
    } finally {
      setIsSavingNewLead(false);
    }
  };

  return (
    <div className="flex flex-col w-full max-w-lg mx-auto pb-28 pt-2 px-4 gap-4">
      {/* Top Sync & Sheets Bar */}
      <div className="flex items-center justify-between gap-2 pt-2">
        <div className="flex items-center gap-1.5 text-xs text-[#3c4a42] font-mono">
          <span className="font-bold text-[#0b1c30]">{config.name}</span>
          {config.bioSlug && (
            <>
              <span>·</span>
              <span className="truncate max-w-[140px]">{config.bioSlug}</span>
            </>
          )}
        </div>

        <button
          onClick={() => setShowSheetsModal(true)}
          type="button"
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#e5eeff] hover:bg-[#dce9ff] text-[#0051d5] transition-all active:scale-95 shadow-xs text-xs font-semibold whitespace-nowrap shrink-0 cursor-pointer"
        >
          <span>Google Sheets</span>
          <span className="material-symbols-outlined text-[16px]">north_east</span>
        </button>
      </div>

      {/* Official Contact Phone Display */}
      <div className="flex items-center justify-between p-3.5 rounded-2xl bg-gradient-to-r from-emerald-500/10 via-emerald-500/5 to-white border border-emerald-500/25 shadow-xs">
        <div className="flex items-center gap-3 min-w-0">
          <div className="w-10 h-10 rounded-xl bg-[#10b981] text-white flex items-center justify-center shadow-xs shrink-0">
            <span className="material-symbols-outlined text-[22px]">phone_in_talk</span>
          </div>
          <div className="flex flex-col min-w-0">
            <span className="text-[10px] font-bold uppercase tracking-wider text-[#006c49]">
              Contato Oficial da Empresa
            </span>
            <span className="font-display font-extrabold text-base sm:text-lg text-[#0b1c30] tracking-wide font-mono truncate">
              {officialPhone}
            </span>
          </div>
        </div>

        <a
          href={`https://wa.me/${officialWaNumber}`}
          target="_blank"
          rel="noopener noreferrer"
          title="Abrir WhatsApp oficial"
          className="px-3 py-1.5 rounded-xl bg-[#10b981] hover:bg-[#059669] text-white text-xs font-semibold flex items-center gap-1 shadow-xs active:scale-95 transition-all shrink-0 cursor-pointer"
        >
          <span className="material-symbols-outlined text-[16px]">chat</span>
          <span className="hidden sm:inline">WhatsApp</span>
        </a>
      </div>

      {/* Main Metric Banner */}
      <div className="p-5 rounded-2xl bg-white shadow-sm flex items-center justify-between relative overflow-hidden border border-slate-100">
        <div className="flex flex-col gap-0.5 z-10">
          <span className="text-[11px] font-bold text-[#3c4a42] uppercase tracking-wide">
            Leads Capturados
          </span>
          <div className="flex items-baseline gap-1.5">
            <span className="font-display font-extrabold text-3xl sm:text-4xl text-[#0b1c30] tracking-tight">
              {filteredLeads.length}
            </span>
            <span className="text-xs sm:text-sm text-[#006c49] font-bold">
              leads
            </span>
          </div>
          <p className="text-xs text-[#3c4a42]">
            {selectedMonth === 'all'
              ? 'direcionados automaticamente'
              : `no mês de ${availableMonths.find((m) => m.key === selectedMonth)?.label || selectedMonth}`}
          </p>
        </div>

        <div className="w-14 h-14 rounded-full bg-[#e5eeff] flex items-center justify-center text-[#006c49] z-10 shadow-xs">
          <span
            className="material-symbols-outlined text-[28px]"
            style={{ fontVariationSettings: "'FILL' 1" }}
          >
            table_chart
          </span>
        </div>
        <div className="absolute -right-4 -bottom-6 w-28 h-28 rounded-full bg-[#10b981]/5 pointer-events-none"></div>
      </div>

      {/* Action Toolbar */}
      <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
        <div className="relative flex-1">
          <span className="material-symbols-outlined absolute left-3 top-2.5 text-[18px] text-[#3c4a42]/60">
            search
          </span>
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Buscar nome, número ou origem..."
            className="w-full h-9 pl-9 pr-8 text-xs bg-white rounded-lg border border-slate-200 focus:outline-none focus:border-[#10b981]"
          />
          {searchQuery && (
            <button
              onClick={() => setSearchQuery('')}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
            >
              <span className="material-symbols-outlined text-[15px]">close</span>
            </button>
          )}
        </div>

        {/* Month Selector Filter */}
        <div className="relative shrink-0 flex items-center">
          <div className="flex items-center h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-[#0b1c30] gap-1.5 focus-within:border-[#10b981] shadow-xs w-full sm:w-auto">
            <span className="material-symbols-outlined text-[17px] text-[#006c49]">
              calendar_month
            </span>
            <select
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className="bg-transparent text-xs font-semibold text-[#0b1c30] focus:outline-none cursor-pointer pr-1 w-full sm:w-auto"
            >
              <option value="all">Todos os Meses</option>
              {availableMonths.map((m) => (
                <option key={m.key} value={m.key}>
                  {m.label} ({m.count})
                </option>
              ))}
            </select>
          </div>
        </div>

        {/* Origin Selector Filter */}
        {availableOrigins.length > 1 && (
          <div className="relative shrink-0 flex items-center">
            <div className="flex items-center h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-xs font-semibold text-[#0b1c30] gap-1.5 focus-within:border-[#10b981] shadow-xs w-full sm:w-auto">
              <span className="material-symbols-outlined text-[17px] text-[#0051d5]">
                share
              </span>
              <select
                value={selectedOrigin}
                onChange={(e) => setSelectedOrigin(e.target.value)}
                className="bg-transparent text-xs font-semibold text-[#0b1c30] focus:outline-none cursor-pointer pr-1 w-full sm:w-auto"
              >
                <option value="all">Todas as Origens</option>
                {availableOrigins.map((orig) => (
                  <option key={orig} value={orig}>
                    {orig}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowAddModal(true)}
            type="button"
            title="Adicionar lead manual"
            className="flex-1 sm:flex-initial h-9 px-3 rounded-lg bg-[#10b981] hover:bg-[#059669] text-white text-xs font-semibold flex items-center justify-center gap-1 shrink-0 active:scale-95 transition-all shadow-xs cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">add</span>
            <span>Novo Lead</span>
          </button>

          <button
            onClick={handleExportCSV}
            type="button"
            title="Exportar como CSV"
            className="h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-[#0b1c30] text-xs font-semibold flex items-center justify-center gap-1 shrink-0 hover:bg-slate-50 active:scale-95 transition-all shadow-xs cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">download</span>
            <span>CSV</span>
          </button>

          {onRecoverLeads && (
            <button
              onClick={handleOpenRecoveryModal}
              type="button"
              disabled={isRecovering}
              title="Buscar e recuperar leads antigos, por slug ou planilha"
              className="h-9 px-2.5 rounded-lg bg-[#e5eeff] hover:bg-[#dce9ff] text-[#0051d5] text-xs font-semibold flex items-center justify-center gap-1 shrink-0 active:scale-95 transition-all shadow-xs cursor-pointer disabled:opacity-60"
            >
              <span className={`material-symbols-outlined text-[16px] ${isRecovering ? 'animate-spin' : ''}`}>
                {isRecovering ? 'sync' : 'history'}
              </span>
              <span>{isRecovering ? 'Buscando...' : 'Recuperar'}</span>
            </button>
          )}

          {onImportLeads && (
            <>
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv,.json,application/json"
                className="hidden"
                onChange={handleImportCSVFile}
              />
              <button
                onClick={() => csvInputRef.current?.click()}
                type="button"
                title="Importar leads de arquivo CSV ou JSON"
                className="h-9 px-2.5 rounded-lg bg-white border border-slate-200 text-[#0b1c30] text-xs font-semibold flex items-center justify-center gap-1 shrink-0 hover:bg-slate-50 active:scale-95 transition-all shadow-xs cursor-pointer"
              >
                <span className="material-symbols-outlined text-[16px]">upload_file</span>
                <span>Importar</span>
              </button>
            </>
          )}
        </div>
      </div>

      {recoveryNotice && (
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 rounded-xl bg-emerald-50 border border-emerald-200 text-xs font-semibold text-[#006c49]">
          <div className="flex items-center gap-2">
            <span className="material-symbols-outlined text-[17px]">check_circle</span>
            <span>{recoveryNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setRecoveryNotice(null)}
            className="text-[#006c49]/70 hover:text-[#006c49] cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px]">close</span>
          </button>
        </div>
      )}

      {/* Date Periods Quick Filters Bar */}
      <div className="flex flex-col gap-2 p-2.5 bg-slate-50/80 rounded-xl border border-slate-200/60">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-1 text-[11px] font-bold uppercase tracking-wider text-slate-500">
            <span className="material-symbols-outlined text-[14px]">filter_alt</span>
            <span>Filtrar por Período</span>
          </div>

          {(selectedPeriod !== 'all' || selectedMonth !== 'all' || selectedOrigin !== 'all' || searchQuery) && (
            <button
              type="button"
              onClick={() => {
                setSelectedPeriod('all');
                setSelectedMonth('all');
                setSelectedOrigin('all');
                setSearchQuery('');
                setCustomStartDate('');
                setCustomEndDate('');
              }}
              className="text-[11px] text-rose-600 hover:underline font-semibold flex items-center gap-0.5 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[13px]">restart_alt</span>
              <span>Limpar todos os filtros</span>
            </button>
          )}
        </div>

        <div className="flex items-center gap-1.5 flex-wrap">
          {[
            { id: 'all', label: 'Todo o histórico' },
            { id: 'today', label: 'Hoje' },
            { id: 'yesterday', label: 'Ontem' },
            { id: '7days', label: 'Últimos 7 dias' },
            { id: '30days', label: 'Últimos 30 dias' },
            { id: 'custom', label: 'Data personalizada...' },
          ].map((period) => (
            <button
              key={period.id}
              type="button"
              onClick={() => setSelectedPeriod(period.id as any)}
              className={`px-2.5 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                selectedPeriod === period.id
                  ? 'bg-[#0b1c30] text-white shadow-xs'
                  : 'bg-white text-slate-700 hover:bg-slate-100 border border-slate-200'
              }`}
            >
              {period.label}
            </button>
          ))}
        </div>

        {/* Custom Date Range Picker */}
        {selectedPeriod === 'custom' && (
          <div className="flex items-center gap-2 pt-1 animate-fadeIn flex-wrap">
            <div className="flex items-center gap-1 bg-white px-2 py-1 rounded-lg border border-slate-200 text-xs">
              <span className="text-[10px] text-slate-400 uppercase font-semibold">De:</span>
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="text-xs text-[#0b1c30] focus:outline-none"
              />
            </div>
            <div className="flex items-center gap-1 bg-white px-2 py-1 rounded-lg border border-slate-200 text-xs">
              <span className="text-[10px] text-slate-400 uppercase font-semibold">Até:</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="text-xs text-[#0b1c30] focus:outline-none"
              />
            </div>
            {(customStartDate || customEndDate) && (
              <button
                type="button"
                onClick={() => {
                  setCustomStartDate('');
                  setCustomEndDate('');
                }}
                className="text-xs text-slate-500 hover:text-slate-800 underline"
              >
                Limpar datas
              </button>
            )}
          </div>
        )}
      </div>

      {/* Month active indicator */}
      {selectedMonth !== 'all' && (
        <div className="flex items-center justify-between px-3 py-1.5 rounded-xl bg-emerald-50/80 border border-emerald-200/60 text-xs text-[#006c49]">
          <span className="flex items-center gap-1.5 font-medium">
            <span className="material-symbols-outlined text-[16px]">event</span>
            <span>
              Exibindo contatos de:{' '}
              <strong className="font-bold">
                {availableMonths.find((m) => m.key === selectedMonth)?.label || selectedMonth}
              </strong>
            </span>
          </span>
          <button
            onClick={() => setSelectedMonth('all')}
            type="button"
            className="text-[11px] font-bold text-[#005236] hover:underline flex items-center gap-0.5 ml-2"
          >
            <span className="material-symbols-outlined text-[14px]">close</span>
            Limpar mês
          </button>
        </div>
      )}

      {/* Filter Chips Bar */}
      <div className="flex items-center gap-2 overflow-x-auto no-scrollbar py-1">
        <button
          onClick={() => setActiveFilter('all')}
          type="button"
          className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all active:scale-95 shadow-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
            activeFilter === 'all'
              ? 'bg-[#0b1c30] text-[#f8f9ff]'
              : 'bg-white text-[#0b1c30] hover:bg-slate-100 border border-slate-100'
          }`}
        >
          <span>Todos</span>
          <span className="font-mono text-[11px] opacity-80">
            {counts.all || 0}
          </span>
        </button>

        {sectors.map((sec) => (
          <button
            key={sec.id}
            onClick={() => setActiveFilter(sec.id)}
            type="button"
            className={`px-3.5 py-1.5 rounded-full text-xs font-semibold transition-all active:scale-95 shadow-xs flex items-center gap-1.5 whitespace-nowrap cursor-pointer ${
              activeFilter === sec.id
                ? 'bg-[#0b1c30] text-[#f8f9ff]'
                : 'bg-white text-[#0b1c30] hover:bg-slate-100 border border-slate-100'
            }`}
          >
            <span>{sec.name.replace('Atendimento ', '')}</span>
            <span className="font-mono text-[11px] opacity-80">
              {counts[sec.id] || 0}
            </span>
          </button>
        ))}
      </div>

      {/* Subhead with Live Sync Status */}
      <div className="flex items-center justify-between mb-1 px-1">
        <span className="text-[11px] font-bold text-[#3c4a42] uppercase tracking-wider">
          Últimos Registros da Planilha
        </span>
        <span className="text-xs text-[#3c4a42] flex items-center gap-1">
          <span className="material-symbols-outlined text-[15px] text-[#006c49]">
            sync
          </span>
          <span>Atualizado agora</span>
        </span>
      </div>

      {/* Lead Cards List */}
      <div className="flex flex-col gap-3">
        {filteredLeads.length === 0 ? (
          <div className="p-8 text-center bg-white rounded-2xl border border-slate-100 shadow-xs flex flex-col items-center justify-center">
            <div className="w-12 h-12 rounded-full bg-emerald-50 text-[#006c49] flex items-center justify-center mb-3">
              <span className="material-symbols-outlined text-[24px]">chat_bubble_outline</span>
            </div>
            <p className="text-sm font-semibold text-[#0b1c30]">
              {searchQuery || activeFilter !== 'all'
                ? 'Nenhum contato encontrado no filtro'
                : `Nenhum lead registrado em ${config.name} ainda`}
            </p>
            <p className="text-xs text-[#3c4a42] mt-1 max-w-xs leading-relaxed">
              {searchQuery || activeFilter !== 'all'
                ? 'Tente ajustar sua busca ou limpar os filtros.'
                : 'Conforme os visitantes solicitarem atendimento pela página da Bio, os leads aparecerão aqui em tempo real.'}
            </p>
            {!searchQuery && activeFilter === 'all' && onRecoverLeads && (
              <div className="flex items-center gap-2 mt-4 flex-wrap justify-center">
                <button
                  type="button"
                  onClick={handleOpenRecoveryModal}
                  disabled={isRecovering}
                  className="h-9 px-4 rounded-xl bg-[#0051d5] hover:bg-blue-700 text-white text-xs font-semibold flex items-center gap-1.5 shadow-xs active:scale-95 transition-all cursor-pointer disabled:opacity-60"
                >
                  <span className={`material-symbols-outlined text-[16px] ${isRecovering ? 'animate-spin' : ''}`}>
                    {isRecovering ? 'sync' : 'history'}
                  </span>
                  <span>{isRecovering ? 'Buscando leads...' : 'Recuperar Leads Antigos'}</span>
                </button>
                {onImportLeads && (
                  <button
                    type="button"
                    onClick={() => csvInputRef.current?.click()}
                    className="h-9 px-4 rounded-xl bg-slate-100 hover:bg-slate-200 text-[#0b1c30] text-xs font-semibold flex items-center gap-1.5 active:scale-95 transition-all cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">upload_file</span>
                    <span>Importar CSV / JSON</span>
                  </button>
                )}
              </div>
            )}
          </div>
        ) : (
          filteredLeads.map((item) => {
            const safeSector = item.sector || 'Comercial';
            const safeOrigin = item.origin || 'Bio';
            const safePhone = item.phone || '-';
            const isComercial = safeSector.toLowerCase().includes('comercial');
            const isSuporte = safeSector.toLowerCase().includes('suporte');
            const isFinanceiro = safeSector.toLowerCase().includes('financeiro');
            const isPix = safeSector.toLowerCase().includes('pix');

            const badgeStyle = isComercial
              ? { bg: 'bg-[#6ffbbe]', text: 'text-[#002113]', dot: 'bg-[#006c49]' }
              : isSuporte
              ? { bg: 'bg-[#dbe1ff]', text: 'text-[#00174b]', dot: 'bg-[#0051d5]' }
              : isFinanceiro
              ? { bg: 'bg-[#d3e4fe]', text: 'text-[#0b1c30]', dot: 'bg-[#565e74]' }
              : isPix
              ? { bg: 'bg-[#6ffbbe]/40', text: 'text-[#005236]', dot: 'bg-[#10b981]' }
              : { bg: 'bg-[#eff4ff]', text: 'text-[#0b1c30]', dot: 'bg-[#565e74]' };

            const originIcon = safeOrigin.toLowerCase().includes('instagram')
              ? 'campaign'
              : safeOrigin.toLowerCase().includes('site')
              ? 'language'
              : 'link';

            const sectorObj = sectors.find(
              (s) => s.id === item.sectorId || s.name.includes(safeSector)
            );
            const phoneDigits = safePhone.replace(/\D/g, '');
            const waNumber =
              phoneDigits.length <= 11 && !phoneDigits.startsWith('55')
                ? `55${phoneDigits}`
                : phoneDigits;
            const waHref = `https://wa.me/${waNumber}`;

            return (
              <div
                key={item.id}
                className="rounded-xl p-3.5 bg-white shadow-xs hover:shadow-md transition-all active:scale-[0.99] flex flex-col gap-3 border border-slate-100"
              >
                {/* Header Row */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-1.5 text-xs text-[#3c4a42]">
                    <span className="material-symbols-outlined text-[16px] text-slate-400">
                      schedule
                    </span>
                    <span className="font-medium text-slate-700">
                      {formatLeadDateLabel(item.fullDate, item.timestamp, item.id)}
                    </span>
                  </div>

                  <span
                    className={`inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold ${badgeStyle.bg} ${badgeStyle.text}`}
                  >
                    <span
                      className={`w-1.5 h-1.5 rounded-full ${badgeStyle.dot}`}
                    ></span>
                    <span>{item.sector}</span>
                  </span>
                </div>

                {/* Profile and Phone Row */}
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-[#dce9ff] flex items-center justify-center text-[#0b1c30] font-display font-semibold text-sm shrink-0">
                      {item.initials}
                    </div>

                    <div className="flex flex-col min-w-0">
                      <span className="font-display font-semibold text-sm sm:text-base text-[#0b1c30] truncate">
                        {item.name}
                      </span>
                      <span className="text-xs text-[#3c4a42] flex items-center gap-1 font-mono">
                        <span className="material-symbols-outlined text-[14px]">
                          call
                        </span>
                        <span>{item.phone}</span>
                      </span>
                    </div>
                  </div>

                  {/* Direct WhatsApp Callout Button */}
                  <a
                    href={waHref}
                    target="_blank"
                    rel="noopener noreferrer"
                    title={`Conversar com ${item.name} no WhatsApp`}
                    className="w-9 h-9 rounded-full bg-[#10b981] hover:bg-[#059669] text-white flex items-center justify-center shadow-xs active:scale-90 transition-transform shrink-0"
                  >
                    <span className="material-symbols-outlined text-[20px]">
                      chat
                    </span>
                  </a>
                </div>

                {/* Optional Question / Issue Reported Row */}
                {item.issue && (
                  <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#dbe1ff]/40 text-[#00174b] text-xs font-medium border border-[#b4c5ff]/50">
                    <span className="material-symbols-outlined text-[15px] text-[#0051d5]">
                      help_outline
                    </span>
                    <span>
                      {item.questionLabel || (item.sectorId === 'suporte' ? 'Problema relatado' : 'Resposta')}: <strong>{item.issue}</strong>
                    </span>
                  </div>
                )}

                {/* Optional Extra Field (CEP / Custom) */}
                {item.cep && (
                  <div className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#6ffbbe]/25 text-[#002113] text-xs font-medium border border-[#6ffbbe]/40">
                    <span className="material-symbols-outlined text-[15px] text-[#006c49]">
                      location_on
                    </span>
                    <span>
                      {item.extraLabel || 'CEP'}: <strong className="font-mono">{item.cep}</strong>
                    </span>
                  </div>
                )}

                {/* Footer Row */}
                <div className="flex items-center justify-between pt-1 bg-[#eff4ff] rounded-lg px-3 py-1.5 text-xs gap-2">
                  <div className="flex items-center gap-1 text-[#3c4a42] min-w-0">
                    <span className="material-symbols-outlined text-[16px]">
                      {originIcon}
                    </span>
                    <span className="truncate">
                      Origem: <strong className="font-semibold">{item.origin}</strong>
                    </span>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    {onUpdateLeadStatus ? (
                      <select
                        value={item.status}
                        onChange={(e) =>
                          onUpdateLeadStatus(item.id, e.target.value as LeadRecord['status'])
                        }
                        className="text-[11px] font-bold text-[#006c49] bg-transparent focus:outline-none cursor-pointer"
                      >
                        <option value="redirected">Redirecionado</option>
                        <option value="pending">Pendente</option>
                        <option value="contacted">Atendido</option>
                      </select>
                    ) : (
                      <span className="text-[11px] font-bold text-[#006c49]">
                        {item.status === 'contacted'
                          ? 'Atendido'
                          : item.status === 'pending'
                          ? 'Pendente'
                          : 'Redirecionado'}
                      </span>
                    )}

                    {onDeleteLead && (
                      <button
                        type="button"
                        onClick={() => onDeleteLead(item.id)}
                        title="Excluir registro"
                        className="text-slate-400 hover:text-rose-600 transition-colors cursor-pointer"
                      >
                        <span className="material-symbols-outlined text-[15px]">delete</span>
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })
        )}
      </div>

      {/* Educational Serverless Info Card */}
      <div className="mt-4 p-4 rounded-xl bg-[#eff4ff] text-[#3c4a42] flex items-start gap-3 border border-slate-200/60">
        <div className="p-2 rounded-lg bg-[#e5eeff] text-[#006c49] shrink-0">
          <span className="material-symbols-outlined text-[20px]">bolt</span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="font-semibold text-xs text-[#0b1c30]">
            Arquitetura Serverless Leve
          </span>
          <p className="text-xs leading-relaxed">
            Cada lead é inserido instantaneamente via Google Apps Script na sua
            planilha pessoal, dispensando bancos de dados complexos ou servidores
            intermediários.
          </p>
        </div>
      </div>

      {/* Modal: Add Manual Lead */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-5 max-w-sm w-full shadow-xl flex flex-col gap-4 border border-slate-100">
            <div className="flex items-center justify-between">
              <h3 className="font-display font-semibold text-base text-[#0b1c30]">
                Cadastrar Novo Lead Manual
              </h3>
              <button
                onClick={() => setShowAddModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <form onSubmit={handleCreateTestLead} className="flex flex-col gap-3">
              {newLeadError && (
                <div className="p-2.5 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700 flex items-center gap-1.5">
                  <span className="material-symbols-outlined text-[15px]">error</span>
                  <span>{newLeadError}</span>
                </div>
              )}

              <div>
                <label className="text-xs font-semibold text-[#0b1c30]">
                  Nome Completo
                </label>
                <input
                  type="text"
                  required
                  placeholder="Ex: Amanda Silva"
                  value={newLeadName}
                  onChange={(e) => setNewLeadName(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg bg-[#eff4ff] text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-[#10b981]"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-[#0b1c30]">
                  WhatsApp (com DDD)
                </label>
                <input
                  type="tel"
                  required
                  placeholder="(21) 98888-7777"
                  value={newLeadPhone}
                  onChange={(e) => setNewLeadPhone(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg bg-[#eff4ff] text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-[#10b981]"
                />
              </div>

              <div>
                <label className="text-xs font-semibold text-[#0b1c30]">Setor</label>
                <select
                  value={newLeadSector}
                  onChange={(e) => setNewLeadSector(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg bg-[#eff4ff] text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-[#10b981]"
                >
                  {sectors.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="text-xs font-semibold text-[#0b1c30]">Origem</label>
                <input
                  type="text"
                  value={newLeadOrigin}
                  onChange={(e) => setNewLeadOrigin(e.target.value)}
                  placeholder="Instagram, Site Direto, etc."
                  className="w-full h-10 px-3 rounded-lg bg-[#eff4ff] text-sm mt-1 focus:outline-none focus:ring-2 focus:ring-[#10b981]"
                />
              </div>

              <div className="flex gap-2 pt-2">
                <button
                  type="button"
                  disabled={isSavingNewLead}
                  onClick={() => {
                    setShowAddModal(false);
                    setNewLeadError(null);
                  }}
                  className="flex-1 h-10 rounded-lg bg-slate-100 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={isSavingNewLead}
                  className="flex-1 h-10 rounded-lg bg-[#10b981] hover:bg-[#059669] disabled:opacity-60 text-white text-xs font-semibold shadow-xs cursor-pointer"
                >
                  {isSavingNewLead ? 'Salvando...' : 'Salvar Lead'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Modal: Google Sheets Quick View */}
      {showSheetsModal && (
        <div className="fixed inset-0 z-50 bg-black/40 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-5 max-w-md w-full shadow-xl flex flex-col gap-4 border border-slate-100">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="material-symbols-outlined text-[#006c49] text-[24px]">
                  table_chart
                </span>
                <h3 className="font-display font-semibold text-base text-[#0b1c30]">
                  Google Sheets Integrado
                </h3>
              </div>
              <button
                onClick={() => setShowSheetsModal(false)}
                className="text-slate-400 hover:text-slate-600"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            <p className="text-xs text-[#3c4a42] leading-relaxed">
              Todos os {leads.length} contatos registrados aqui são enviados em tempo real para a sua planilha através do Google Apps Script configurado em Ajustes.
            </p>

            <div className="p-3 bg-[#eff4ff] rounded-xl text-xs flex flex-col gap-2">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#0b1c30]">Status da Conexão:</span>
                <span className="px-2 py-0.5 rounded-full bg-[#6ffbbe] text-[#002113] text-[10px] font-bold">
                  {config.sheetsConnected ? 'Ativo & Sincronizado' : 'Pendente'}
                </span>
              </div>
              <div className="flex items-center justify-between">
                <span className="font-semibold text-[#0b1c30]">Endpoint Ativo:</span>
                <span className="text-slate-500 truncate max-w-[200px] font-mono text-[11px]">
                  {config.googleScriptUrl || 'Não configurado'}
                </span>
              </div>
            </div>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => {
                  setShowSheetsModal(false);
                  onOpenSettings();
                }}
                className="flex-1 h-10 rounded-lg bg-[#e5eeff] hover:bg-[#dce9ff] text-[#0051d5] text-xs font-semibold flex items-center justify-center gap-1"
              >
                <span className="material-symbols-outlined text-[16px]">tune</span>
                <span>Configurar Webhook</span>
              </button>
              <button
                type="button"
                onClick={() => {
                  window.open('https://sheets.google.com', '_blank', 'noopener,noreferrer');
                }}
                className="flex-1 h-10 rounded-lg bg-[#10b981] hover:bg-[#059669] text-white text-xs font-semibold flex items-center justify-center gap-1 shadow-xs"
              >
                <span>Acessar Planilhas</span>
                <span className="material-symbols-outlined text-[16px]">north_east</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Modal: Recuperar Todos os Leads */}
      {showRecoveryModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl p-5 max-w-md w-full shadow-2xl flex flex-col gap-4 border border-slate-100 max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2">
                <div className="w-9 h-9 rounded-xl bg-[#e5eeff] text-[#0051d5] flex items-center justify-center">
                  <span className="material-symbols-outlined text-[20px]">history</span>
                </div>
                <div>
                  <h3 className="font-display font-semibold text-base text-[#0b1c30]">
                    Recuperar Leads
                  </h3>
                  <p className="text-[11px] text-[#3c4a42]">
                    Varredura completa por slugs antigos, navegador e planilha
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowRecoveryModal(false)}
                className="text-slate-400 hover:text-slate-600 cursor-pointer"
              >
                <span className="material-symbols-outlined text-[20px]">close</span>
              </button>
            </div>

            {lastRecoveryStats && (
              <div className="grid grid-cols-2 gap-2 p-3 rounded-xl bg-[#eff4ff] border border-slate-200/70 text-xs">
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-slate-500">No Painel Agora</span>
                  <span className="font-display font-bold text-base text-[#0b1c30]">{lastRecoveryStats.totalLeads}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-slate-500">Recuperados Agora</span>
                  <span className="font-display font-bold text-base text-[#006c49]">+{lastRecoveryStats.recoveredLeads}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-slate-500">Encontrados em Slugs</span>
                  <span className="font-semibold text-[#0b1c30]">{lastRecoveryStats.foundInTenants}</span>
                </div>
                <div className="flex flex-col">
                  <span className="text-[10px] font-bold uppercase text-slate-500">Salvos neste Navegador</span>
                  <span className="font-semibold text-[#0b1c30]">{lastRecoveryStats.foundInLocal}</span>
                </div>
              </div>
            )}

            {/* 1. Scan by custom old slugs */}
            <div className="flex flex-col gap-2 p-3 rounded-xl border border-slate-200 bg-slate-50/70">
              <label className="text-xs font-bold text-[#0b1c30]">
                1. Buscar por identificadores (slugs) antigos
              </label>
              <p className="text-[11px] text-[#3c4a42] leading-relaxed">
                Se você usou algum identificador antigo na URL quando o app tinha multi-empresas, digite abaixo separados por vírgula.
              </p>
              <input
                type="text"
                value={customSlugsInput}
                onChange={(e) => setCustomSlugsInput(e.target.value)}
                placeholder="Ex: adevip, minha-empresa, suporte-bio"
                className="w-full h-9 px-3 rounded-lg bg-white border border-slate-200 text-xs focus:outline-none focus:border-[#0051d5]"
              />
              <button
                type="button"
                disabled={isRecovering}
                onClick={() => handleRunRecovery(customSlugsInput)}
                className="h-9 rounded-lg bg-[#0051d5] hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
              >
                <span className={`material-symbols-outlined text-[16px] ${isRecovering ? 'animate-spin' : ''}`}>
                  {isRecovering ? 'sync' : 'manage_search'}
                </span>
                <span>{isRecovering ? 'Buscando em todas as fontes...' : 'Buscar Agora'}</span>
              </button>
            </div>

            {/* 2. Pull directly from Google Sheets / Import CSV */}
            <div className="flex flex-col gap-2 p-3 rounded-xl border border-emerald-200 bg-emerald-50/50">
              <span className="text-xs font-bold text-[#0b1c30]">
                2. Recuperar da Planilha Google Sheets
              </span>
              <p className="text-[11px] text-[#3c4a42] leading-relaxed">
                Os leads enviados antes podem estar gravados na sua planilha Google Sheets. Puxe direto pelo script ou importe o arquivo CSV exportado da planilha.
              </p>

              {sheetSyncFeedback && (
                <div className="p-2.5 rounded-lg bg-white border border-emerald-200 text-[11px] text-[#0b1c30] font-medium">
                  {sheetSyncFeedback}
                </div>
              )}

              <div className="flex flex-col sm:flex-row gap-2">
                {onSyncGoogleSheet && config.googleScriptUrl && (
                  <button
                    type="button"
                    disabled={isSyncingSheet}
                    onClick={handleSyncSheetNow}
                    className="flex-1 h-9 px-3 rounded-lg bg-[#10b981] hover:bg-[#059669] disabled:opacity-60 text-white text-xs font-semibold flex items-center justify-center gap-1.5 shadow-xs cursor-pointer"
                  >
                    <span className={`material-symbols-outlined text-[16px] ${isSyncingSheet ? 'animate-spin' : ''}`}>
                      {isSyncingSheet ? 'sync' : 'cloud_download'}
                    </span>
                    <span>{isSyncingSheet ? 'Puxando...' : 'Puxar da Planilha'}</span>
                  </button>
                )}

                {onImportLeads && (
                  <button
                    type="button"
                    onClick={() => csvInputRef.current?.click()}
                    className="flex-1 h-9 px-3 rounded-lg bg-white hover:bg-slate-50 border border-slate-300 text-[#0b1c30] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
                  >
                    <span className="material-symbols-outlined text-[16px]">upload_file</span>
                    <span>Importar CSV / JSON</span>
                  </button>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={() => setShowRecoveryModal(false)}
              className="w-full h-9 rounded-lg bg-slate-100 hover:bg-slate-200 text-xs font-semibold text-slate-700 cursor-pointer"
            >
              Fechar
            </button>
          </div>
        </div>
      )}
    </div>
  );
};

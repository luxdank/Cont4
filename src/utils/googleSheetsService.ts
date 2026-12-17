import { LeadRecord, LinkClickRecord, PixClickRecord } from '../types';
import { getAccessToken } from './googleAuth';

const SHEETS_BASE_URL = 'https://sheets.googleapis.com/v4/spreadsheets';

export interface SpreadsheetInfo {
  id: string;
  title: string;
  url: string;
  sheets: string[];
}

/**
 * Creates a brand-new Google Spreadsheet with "Leads" and "Cliques" formatted tabs
 */
export async function createNewSpreadsheet(title: string): Promise<SpreadsheetInfo> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Você precisa fazer login com sua Conta Google para criar a planilha.');
  }

  const payload = {
    properties: {
      title: title || 'Nova ISP - Leads & Cliques Bio',
    },
    sheets: [
      {
        properties: {
          title: 'Leads',
          gridProperties: {
            frozenRowCount: 1,
          },
        },
        data: [
          {
            startRow: 0,
            startColumn: 0,
            rowData: [
              {
                values: [
                  { userEnteredValue: { stringValue: 'Data/Hora' } },
                  { userEnteredValue: { stringValue: 'Nome' } },
                  { userEnteredValue: { stringValue: 'WhatsApp' } },
                  { userEnteredValue: { stringValue: 'Setor' } },
                  { userEnteredValue: { stringValue: 'Origem' } },
                  { userEnteredValue: { stringValue: 'CEP' } },
                  { userEnteredValue: { stringValue: 'Assunto / Problema' } },
                  { userEnteredValue: { stringValue: 'Status' } },
                  { userEnteredValue: { stringValue: 'ID Lead' } },
                ],
              },
            ],
          },
        ],
      },
      {
        properties: {
          title: 'Cliques',
          gridProperties: {
            frozenRowCount: 1,
          },
        },
        data: [
          {
            startRow: 0,
            startColumn: 0,
            rowData: [
              {
                values: [
                  { userEnteredValue: { stringValue: 'Data/Hora' } },
                  { userEnteredValue: { stringValue: 'Botão / Link' } },
                  { userEnteredValue: { stringValue: 'Setor' } },
                  { userEnteredValue: { stringValue: 'Destino URL' } },
                  { userEnteredValue: { stringValue: 'Origem' } },
                  { userEnteredValue: { stringValue: 'Tipo' } },
                  { userEnteredValue: { stringValue: 'ID Clique' } },
                ],
              },
            ],
          },
        ],
      },
    ],
  };

  const response = await fetch(SHEETS_BASE_URL, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(payload),
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(
      errorData?.error?.message ||
        `Erro (${response.status}) ao criar planilha no Google Sheets.`
    );
  }

  const data = await response.json();
  const spreadsheetId = data.spreadsheetId;
  const sheetNames = data.sheets?.map((s: any) => s.properties?.title) || ['Leads', 'Cliques'];

  return {
    id: spreadsheetId,
    title: data.properties?.title || title,
    url: data.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`,
    sheets: sheetNames,
  };
}

/**
 * Checks an existing spreadsheet and verifies its title and tabs
 */
export async function verifySpreadsheet(spreadsheetId: string): Promise<SpreadsheetInfo> {
  const token = await getAccessToken();
  if (!token) {
    throw new Error('Você precisa fazer login com sua Conta Google para verificar a planilha.');
  }

  const cleanId = extractSpreadsheetId(spreadsheetId);
  const response = await fetch(`${SHEETS_BASE_URL}/${cleanId}?fields=spreadsheetId,properties.title,spreadsheetUrl,sheets.properties.title`, {
    headers: {
      Authorization: `Bearer ${token}`,
    },
  });

  if (!response.ok) {
    const errorData = await response.json().catch(() => ({}));
    throw new Error(
      errorData?.error?.message ||
        `Não foi possível acessar a planilha ID: "${cleanId}". Verifique se você tem permissão.`
    );
  }

  const data = await response.json();
  const sheetNames = data.sheets?.map((s: any) => s.properties?.title) || [];

  return {
    id: data.spreadsheetId,
    title: data.properties?.title || 'Planilha Google Sheets',
    url: data.spreadsheetUrl || `https://docs.google.com/spreadsheets/d/${data.spreadsheetId}/edit`,
    sheets: sheetNames,
  };
}

/**
 * Ensures "Leads" and/or "Cliques" tabs exist in the target spreadsheet.
 * If not present, creates them with proper column headers.
 */
async function ensureTabExists(
  spreadsheetId: string,
  tabName: 'Leads' | 'Cliques',
  token: string
): Promise<string> {
  const cleanId = extractSpreadsheetId(spreadsheetId);

  // 1. Fetch current tabs
  const metaRes = await fetch(`${SHEETS_BASE_URL}/${cleanId}?fields=sheets.properties.title`, {
    headers: { Authorization: `Bearer ${token}` },
  });

  if (!metaRes.ok) {
    throw new Error(`Falha ao ler abas da planilha (${metaRes.status})`);
  }

  const metaData = await metaRes.json();
  const existingSheets: string[] = metaData.sheets?.map((s: any) => s.properties?.title) || [];

  // Match case-insensitively or exact
  const foundExact = existingSheets.find(
    (name) => name.trim().toLowerCase() === tabName.toLowerCase()
  );
  if (foundExact) {
    return foundExact;
  }

  // If there's only 1 default sheet like "Página1" or "Sheet1", check if we can add the tab or use it
  try {
    // Add tab via batchUpdate
    const addSheetRes = await fetch(`${SHEETS_BASE_URL}/${cleanId}:batchUpdate`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        requests: [
          {
            addSheet: {
              properties: {
                title: tabName,
                gridProperties: {
                  frozenRowCount: 1,
                },
              },
            },
          },
        ],
      }),
    });

    if (addSheetRes.ok) {
      // Add header row to the newly created tab
      const headers =
        tabName === 'Leads'
          ? [
              'Data/Hora',
              'Nome',
              'WhatsApp',
              'Setor',
              'Origem',
              'CEP',
              'Assunto / Problema',
              'Status',
              'ID Lead',
            ]
          : [
              'Data/Hora',
              'Botão / Link',
              'Setor',
              'Destino URL',
              'Origem',
              'Tipo',
              'ID Clique',
            ];

      await fetch(
        `${SHEETS_BASE_URL}/${cleanId}/values/'${tabName}'!A1:append?valueInputOption=USER_ENTERED`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            values: [headers],
          }),
        }
      ).catch(() => {});

      return tabName;
    }
  } catch (err) {
    console.warn(`Could not add sheet ${tabName}, falling back to first tab`, err);
  }

  return existingSheets[0] || 'Sheet1';
}

/**
 * Appends a single captured Lead into Google Sheets
 */
export async function appendLeadToSheet(
  spreadsheetId: string,
  lead: LeadRecord
): Promise<boolean> {
  const token = await getAccessToken();
  if (!token || !spreadsheetId) return false;

  const cleanId = extractSpreadsheetId(spreadsheetId);
  const targetTab = await ensureTabExists(cleanId, 'Leads', token);

  const row = [
    lead.timestamp,
    lead.name,
    lead.phone,
    lead.sector,
    lead.origin,
    lead.cep || '-',
    lead.issue || '-',
    lead.status,
    lead.id,
  ];

  const range = `'${targetTab}'!A:I`;
  const url = `${SHEETS_BASE_URL}/${cleanId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      range,
      majorDimension: 'ROWS',
      values: [row],
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err?.error?.message || `Erro (${res.status}) ao gravar lead no Google Sheets.`
    );
  }

  return true;
}

/**
 * Appends a click record (PIX or Bio Link) into Google Sheets
 */
export async function appendClickToSheet(
  spreadsheetId: string,
  click: (LinkClickRecord & { sectorName?: string }) | PixClickRecord
): Promise<boolean> {
  const token = await getAccessToken();
  if (!token || !spreadsheetId) return false;

  const cleanId = extractSpreadsheetId(spreadsheetId);
  const targetTab = await ensureTabExists(cleanId, 'Cliques', token);

  const linkTitle = click.linkTitle || (click as any).title || 'Clique';
  const sectorName = (click as any).sectorName || (click as any).sector || '-';
  const destinationUrl = click.destinationUrl || '-';
  const origin = click.origin || 'Bio';
  const isDirect = (click as any).isDirectLink ? 'Link Direto' : 'Formulário';

  const row = [
    click.timestamp,
    linkTitle,
    sectorName,
    destinationUrl,
    origin,
    isDirect,
    click.id,
  ];

  const range = `'${targetTab}'!A:G`;
  const url = `${SHEETS_BASE_URL}/${cleanId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      range,
      majorDimension: 'ROWS',
      values: [row],
    }),
  });

  if (!res.ok) {
    return false;
  }

  return true;
}

/**
 * Batch appends multiple leads into Google Sheets at once
 */
export async function batchAppendLeadsToSheet(
  spreadsheetId: string,
  leads: LeadRecord[]
): Promise<{ count: number }> {
  if (!leads.length) return { count: 0 };

  const token = await getAccessToken();
  if (!token) {
    throw new Error('Faça login com sua Conta Google para enviar os dados.');
  }

  const cleanId = extractSpreadsheetId(spreadsheetId);
  const targetTab = await ensureTabExists(cleanId, 'Leads', token);

  const rows = leads.map((l) => [
    l.timestamp,
    l.name,
    l.phone,
    l.sector,
    l.origin,
    l.cep || '-',
    l.issue || '-',
    l.status,
    l.id,
  ]);

  const range = `'${targetTab}'!A:I`;
  const url = `${SHEETS_BASE_URL}/${cleanId}/values/${encodeURIComponent(range)}:append?valueInputOption=USER_ENTERED&insertDataOption=INSERT_ROWS`;

  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      range,
      majorDimension: 'ROWS',
      values: rows,
    }),
  });

  if (!res.ok) {
    const err = await res.json().catch(() => ({}));
    throw new Error(
      err?.error?.message || `Erro (${res.status}) ao gravar lote de leads na planilha.`
    );
  }

  return { count: rows.length };
}

/**
 * Extracts raw spreadsheet ID from a full Google Sheets URL or raw ID string
 */
export function extractSpreadsheetId(input: string): string {
  if (!input) return '';
  const trimmed = input.trim();
  // Match https://docs.google.com/spreadsheets/d/{ID}/...
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match && match[1]) {
    return match[1];
  }
  return trimmed;
}

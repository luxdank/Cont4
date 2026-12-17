import React, { useState, useEffect, useMemo } from 'react';
import { CompanyConfig, WhatsAppSector, BioLinkItem, LeadRecord } from '../types';
import { formatBrazilianPhone, formatCEP, buildWhatsAppLink, getInitials } from '../utils/phone';
import { sendEvolutionTextMessage } from '../utils/evolutionService';

interface BioLeadFormProps {
  config: CompanyConfig;
  selectedLink: BioLinkItem;
  selectedSector: WhatsAppSector;
  onBack: () => void;
  onLeadCaptured: (lead: LeadRecord) => Promise<void> | void;
  onGoToAdmin?: () => void;
  isPreview?: boolean;
}

export const BioLeadForm: React.FC<BioLeadFormProps> = ({
  config,
  selectedLink,
  selectedSector,
  onBack,
  onLeadCaptured,
}) => {
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [cep, setCep] = useState('');
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [success, setSuccess] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const shouldRedirectToWhatsApp = selectedLink.redirectToWhatsApp !== false;

  // Legacy defaults for existing links
  const isSupport =
    selectedSector.id === 'suporte' ||
    selectedSector.name.toLowerCase().includes('suporte') ||
    selectedLink.title.toLowerCase().includes('suporte');

  const isCommercial =
    selectedSector.id === 'comercial' ||
    selectedSector.name.toLowerCase().includes('comercial') ||
    selectedLink.title.toLowerCase().includes('contrat');

  const showQuestionBlock = selectedLink.askQuestion ?? isSupport;
  const questionLabel =
    selectedLink.questionLabel?.trim() ||
    (isSupport ? 'Qual é o seu problema?' : 'Como podemos ajudar?');

  const questionOptions = useMemo(() => {
    if (selectedLink.questionOptions !== undefined) {
      return selectedLink.questionOptions.map((o) => o.trim()).filter(Boolean);
    }
    return isSupport ? ['Sem acesso', 'Lentidão', 'Quedas', 'Outros'] : [];
  }, [selectedLink.questionOptions, isSupport]);

  const showExtraField = selectedLink.askExtraField ?? isCommercial;
  const extraFieldType: 'cep' | 'text' =
    selectedLink.extraFieldType ||
    (isCommercial && !selectedLink.extraFieldLabel ? 'cep' : 'text');
  const extraFieldLabel = selectedLink.extraFieldLabel?.trim() || 'Seu CEP';
  const extraFieldPlaceholder =
    selectedLink.extraFieldPlaceholder?.trim() ||
    (extraFieldType === 'cep' ? 'Ex: 01310-100' : 'Digite sua resposta');

  const formTitle = selectedLink.formTitle?.trim() || 'Quase lá!';
  const formSubtitle =
    selectedLink.formSubtitle?.trim() ||
    (shouldRedirectToWhatsApp
      ? 'Para iniciar a conversa no WhatsApp, digite apenas seu nome e número:'
      : 'Preencha seus dados abaixo para registrar sua solicitação:');
  const nameLabel = selectedLink.nameLabel?.trim() || 'Seu Nome';
  const phoneLabel = selectedLink.phoneLabel?.trim() || 'Seu WhatsApp';

  const [selectedIssue, setSelectedIssue] = useState<string>(questionOptions[0] || '');
  const [customIssueDetail, setCustomIssueDetail] = useState<string>('');

  useEffect(() => {
    setSelectedIssue(questionOptions[0] || '');
    setCustomIssueDetail('');
    setSuccess(false);
    setErrorMessage('');
  }, [selectedLink.id, questionOptions]);

  const isOtherOption = (opt: string) => /^outr[oa]s?$/i.test(opt.trim());

  const handlePhoneChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const formatted = formatBrazilianPhone(e.target.value);
    setPhone(formatted);
    if (errorMessage) setErrorMessage('');
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();

    if (!name.trim()) {
      setErrorMessage('Por favor, informe seu nome.');
      return;
    }

    const digitsOnly = phone.replace(/\D/g, '');
    if (digitsOnly.length < 10) {
      setErrorMessage('Por favor, digite um número de WhatsApp válido com DDD.');
      return;
    }

    setIsSubmitting(true);
    setErrorMessage('');

    const now = new Date();
    const day = String(now.getDate()).padStart(2, '0');
    const month = String(now.getMonth() + 1).padStart(2, '0');
    const year = now.getFullYear();
    const hours = String(now.getHours()).padStart(2, '0');
    const minutes = String(now.getMinutes()).padStart(2, '0');
    const timeFormatted = `${day}/${month}/${year}, ${hours}:${minutes}`;

    let finalIssue: string | undefined;
    if (showQuestionBlock) {
      if (questionOptions.length > 0) {
        finalIssue =
          isOtherOption(selectedIssue) && customIssueDetail.trim()
            ? `${selectedIssue}: ${customIssueDetail.trim()}`
            : selectedIssue || undefined;
      } else if (customIssueDetail.trim()) {
        finalIssue = customIssueDetail.trim();
      }
    }

    const finalExtraValue = showExtraField && cep.trim() ? cep.trim() : undefined;

    const uniqueSuffix = Math.random().toString(36).slice(2, 6);
    const newLead: LeadRecord = {
      id: `lead-${Date.now()}-${uniqueSuffix}`,
      timestamp: timeFormatted,
      fullDate: now.toISOString(),
      name: name.trim(),
      phone: phone,
      sector: selectedSector.name.replace('Atendimento ', ''),
      sectorId: selectedSector.id,
      origin: config.detectedOrigin || 'Instagram Bio',
      status: shouldRedirectToWhatsApp ? 'redirected' : 'pending',
      initials: getInitials(name),
      issue: finalIssue,
      questionLabel: finalIssue ? questionLabel : undefined,
      cep: finalExtraValue,
      extraLabel: finalExtraValue ? extraFieldLabel : undefined,
    };

    let leadSaveError: unknown = null;
    const saveLeadPromise = Promise.resolve(onLeadCaptured(newLead)).catch((err) => {
      leadSaveError = err;
      console.error('Erro ao salvar lead no Firestore:', err);
    });

    const extraSideEffectPromises: Promise<unknown>[] = [];

    // Envio direto para o Google Apps Script da Planilha
    if (config.googleScriptUrl && config.googleScriptUrl.startsWith('http')) {
      try {
        const payload = JSON.stringify({
          timestamp: new Date().toLocaleString('pt-BR'),
          name: newLead.name,
          phone: newLead.phone,
          cep: newLead.cep || '-',
          sector: newLead.sector,
          issue: newLead.issue || '-',
          origin: newLead.origin || 'Bio',
          company: config.name,
          status: shouldRedirectToWhatsApp ? 'Redirecionado' : 'Salvo no App',
        });

        extraSideEffectPromises.push(
          fetch(config.googleScriptUrl, {
            method: 'POST',
            mode: 'no-cors',
            keepalive: true,
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: payload,
          }).catch(() => {})
        );
      } catch {}
    }

    // Disparo Automático via Evolution API (apenas quando configurada)
    if (
      config.evolutionAutoSendEnabled &&
      config.evolutionApiUrl &&
      config.evolutionApiKey &&
      config.evolutionInstanceName
    ) {
      if (config.evolutionSendToClient !== false && newLead.phone) {
        const clientTemplate =
          config.evolutionClientMessageTemplate ||
          'Olá, {nome}! Recebemos seu contato através da nossa Bio para o setor *{setor}*. Em instantes um de nossos atendentes falará com você!';

        const clientText = clientTemplate
          .replace(/\{nome\}/gi, newLead.name)
          .replace(/\{telefone\}/gi, newLead.phone)
          .replace(/\{setor\}/gi, newLead.sector)
          .replace(/\{origem\}/gi, newLead.origin)
          .replace(/\{cep\}/gi, newLead.cep ? `${extraFieldLabel}: ${newLead.cep}` : '')
          .replace(/\{problema\}/gi, newLead.issue ? `${questionLabel}: ${newLead.issue}` : '');

        extraSideEffectPromises.push(
          sendEvolutionTextMessage({
            serverUrl: config.evolutionApiUrl,
            apiKey: config.evolutionApiKey,
            instanceName: config.evolutionInstanceName,
            number: newLead.phone,
            text: clientText,
          }).catch(() => {})
        );
      }

      if (config.evolutionSendToCompany !== false) {
        const companyNumber =
          selectedSector.phone || config.officialPhone || '(11) 99999-0000';
        const companyTemplate =
          config.evolutionCompanyMessageTemplate ||
          '🔔 *Novo Lead Capturado na Bio!*\n\n👤 *Nome:* {nome}\n📱 *WhatsApp:* {telefone}\n🎯 *Setor:* {setor}\n📍 *Origem:* {origem}';

        const companyText = companyTemplate
          .replace(/\{nome\}/gi, newLead.name)
          .replace(/\{telefone\}/gi, newLead.phone)
          .replace(/\{setor\}/gi, newLead.sector)
          .replace(/\{origem\}/gi, newLead.origin)
          .replace(/\{cep\}/gi, newLead.cep ? `${extraFieldLabel}: ${newLead.cep}` : '')
          .replace(/\{problema\}/gi, newLead.issue ? `${questionLabel}: ${newLead.issue}` : '');

        extraSideEffectPromises.push(
          sendEvolutionTextMessage({
            serverUrl: config.evolutionApiUrl,
            apiKey: config.evolutionApiKey,
            instanceName: config.evolutionInstanceName,
            number: companyNumber,
            text: companyText,
          }).catch(() => {})
        );
      }
    }

    // Prioritize lead persistence in Firestore before navigating away
    await Promise.race([
      saveLeadPromise,
      new Promise((resolve) => setTimeout(resolve, 5000)),
    ]);

    if (extraSideEffectPromises.length > 0) {
      await Promise.race([
        Promise.allSettled(extraSideEffectPromises),
        new Promise((resolve) => setTimeout(resolve, 2000)),
      ]);
    }

    if (!shouldRedirectToWhatsApp) {
      if (leadSaveError) {
        setIsSubmitting(false);
        setErrorMessage('Não foi possível salvar seu contato no servidor. Tente novamente em instantes.');
        return;
      }
      setIsSubmitting(false);
      setSuccess(true);
      return;
    }

    const customMessage =
      selectedLink.customMessage?.trim() ||
      selectedSector.initialMessage?.trim() ||
      '';

    const targetPhone = selectedSector.phone || config.officialPhone || '(11) 99999-0000';
    const waUrl = buildWhatsAppLink(
      targetPhone,
      newLead.name,
      selectedSector.name,
      newLead.origin,
      customMessage,
      finalIssue,
      finalExtraValue,
      config.name
    );

    setIsSubmitting(false);
    setSuccess(true);

    try {
      const win = window.open(waUrl, '_blank', 'noopener,noreferrer');
      if (!win || win.closed || typeof win.closed === 'undefined') {
        window.location.href = waUrl;
      }
    } catch {
      window.location.href = waUrl;
    }
  };

  return (
    <div className="min-h-screen bg-[#f8f9ff] text-[#0b1c30] flex flex-col justify-between selection:bg-[#6ffbbe] selection:text-[#002113]">
      <main className="flex-1 w-full max-w-[480px] mx-auto px-4 py-4 flex flex-col">
        {/* Top Navigation Row */}
        <div className="flex items-center justify-between py-2 mb-3">
          <button
            onClick={onBack}
            type="button"
            className="flex items-center gap-1 text-[#3c4a42] hover:text-[#0b1c30] transition-colors p-1.5 -ml-1 rounded-full active:bg-[#dce9ff] cursor-pointer"
          >
            <span className="material-symbols-outlined text-[20px]">arrow_back</span>
            <span className="text-xs sm:text-sm font-semibold">Voltar</span>
          </button>

          <span className="text-[11px] font-bold text-[#3c4a42] uppercase tracking-wider font-mono">
            Passo 2 / 2
          </span>
        </div>

        {/* Central Card */}
        <div className="bg-white rounded-2xl p-5 sm:p-6 shadow-sm flex flex-col gap-5 border border-slate-200/80">
          {success && !shouldRedirectToWhatsApp ? (
            <div className="py-4 flex flex-col items-center text-center gap-3">
              <div className="w-16 h-16 rounded-full bg-[#10b981]/15 text-[#006c49] flex items-center justify-center">
                <span
                  className="material-symbols-outlined text-[36px]"
                  style={{ fontVariationSettings: "'FILL' 1" }}
                >
                  check_circle
                </span>
              </div>
              <h1 className="font-display font-bold text-xl text-[#0b1c30]">
                Solicitação salva com sucesso!
              </h1>
              <p className="text-xs text-[#3c4a42] max-w-[320px] leading-relaxed">
                Obrigado, <strong>{name}</strong>. Suas informações foram registradas para{' '}
                <strong>{config.name}</strong> e nossa equipe responderá em breve.
              </p>

              <div className="flex flex-col sm:flex-row items-center justify-center gap-2 w-full pt-2">
                <button
                  type="button"
                  onClick={onBack}
                  className="w-full sm:w-auto px-5 h-10 rounded-full bg-[#10b981] hover:bg-[#059669] text-white text-xs font-semibold cursor-pointer"
                >
                  Voltar ao início
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setName('');
                    setPhone('');
                    setCep('');
                    setCustomIssueDetail('');
                    setSelectedIssue(questionOptions[0] || '');
                    setSuccess(false);
                  }}
                  className="w-full sm:w-auto px-5 h-10 rounded-full bg-slate-100 hover:bg-slate-200 text-[#0b1c30] text-xs font-semibold cursor-pointer"
                >
                  Enviar outro contato
                </button>
              </div>
            </div>
          ) : (
            <>
              <div className="flex flex-col items-center text-center gap-2">
                <div className="w-14 h-14 rounded-2xl bg-[#10b981]/15 flex items-center justify-center text-[#006c49] mb-1">
                  <span
                    className="material-symbols-outlined text-[32px]"
                    style={{ fontVariationSettings: "'FILL' 1" }}
                  >
                    forum
                  </span>
                </div>

                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#e5eeff] text-[#003ea8] max-w-full">
                  <span className="material-symbols-outlined text-[16px] text-[#006c49] shrink-0">
                    {selectedSector.icon || 'chat'}
                  </span>
                  <span className="text-xs font-semibold truncate">
                    {config.name} · {selectedSector.name}
                  </span>
                </div>

                <div className="flex flex-col gap-1 mt-1">
                  <h1 className="font-display font-semibold text-lg text-[#0b1c30]">
                    {formTitle}
                  </h1>
                  <p className="text-xs text-[#3c4a42] max-w-[320px] leading-relaxed">
                    {formSubtitle}
                  </p>
                </div>
              </div>

              <form onSubmit={handleSubmit} className="flex flex-col gap-4">
                {errorMessage && (
                  <div className="p-2.5 rounded-lg bg-red-50 text-red-700 text-xs flex items-center gap-1.5 border border-red-200">
                    <span className="material-symbols-outlined text-[16px]">error</span>
                    <span>{errorMessage}</span>
                  </div>
                )}

                {showQuestionBlock && (
                  <div className="flex flex-col gap-2 text-left p-3.5 bg-[#eff4ff] rounded-xl border border-slate-200/60">
                    <div className="flex items-center justify-between gap-2">
                      <label className="text-xs font-semibold text-[#0b1c30]">
                        {questionLabel}
                      </label>
                      <span className="text-[10px] text-[#0051d5] font-bold uppercase tracking-wider shrink-0">
                        {selectedSector.name.replace('Atendimento ', '')}
                      </span>
                    </div>

                    {questionOptions.length > 0 ? (
                      <>
                        <div className="grid grid-cols-2 gap-2 mt-1">
                          {questionOptions.map((issueOption) => {
                            const isSelected = selectedIssue === issueOption;
                            return (
                              <button
                                key={issueOption}
                                type="button"
                                onClick={() => setSelectedIssue(issueOption)}
                                className={`min-h-[36px] px-3 py-1.5 rounded-lg text-xs font-semibold transition-all flex items-center justify-center gap-1.5 cursor-pointer border ${
                                  isSelected
                                    ? 'bg-[#0051d5] text-white border-[#0051d5] shadow-xs'
                                    : 'bg-white text-[#0b1c30] border-slate-200 hover:border-slate-300 hover:bg-slate-50'
                                }`}
                              >
                                {isSelected && (
                                  <span className="material-symbols-outlined text-[15px] shrink-0">
                                    check
                                  </span>
                                )}
                                <span className="truncate">{issueOption}</span>
                              </button>
                            );
                          })}
                        </div>

                        {isOtherOption(selectedIssue) && (
                          <div className="mt-1.5">
                            <input
                              type="text"
                              placeholder="Descreva brevemente (opcional)"
                              value={customIssueDetail}
                              onChange={(e) => setCustomIssueDetail(e.target.value)}
                              className="w-full h-9 px-3 bg-white rounded-lg text-xs text-[#0b1c30] placeholder:text-[#3c4a42]/50 border border-slate-200 focus:outline-none focus:border-[#0051d5]"
                            />
                          </div>
                        )}
                      </>
                    ) : (
                      <input
                        type="text"
                        placeholder="Digite sua resposta"
                        value={customIssueDetail}
                        onChange={(e) => setCustomIssueDetail(e.target.value)}
                        className="w-full h-9 px-3 bg-white rounded-lg text-xs text-[#0b1c30] placeholder:text-[#3c4a42]/50 border border-slate-200 focus:outline-none focus:border-[#0051d5]"
                      />
                    )}
                  </div>
                )}

                <div className="flex flex-col gap-1.5 text-left">
                  <label
                    htmlFor="userName"
                    className="text-xs font-semibold text-[#0b1c30] flex items-center justify-between"
                  >
                    <span>{nameLabel}</span>
                    <span className="text-[11px] text-[#3c4a42]/70 font-normal">
                      Obrigatório
                    </span>
                  </label>
                  <div className="relative flex items-center">
                    <span className="material-symbols-outlined absolute left-3 text-[#3c4a42]/70 text-[20px] pointer-events-none">
                      person
                    </span>
                    <input
                      id="userName"
                      type="text"
                      required
                      value={name}
                      onChange={(e) => {
                        setName(e.target.value);
                        if (errorMessage) setErrorMessage('');
                      }}
                      placeholder="Ex: João Silva"
                      className="w-full h-11 pl-10 pr-3.5 bg-[#eff4ff] rounded-lg text-sm text-[#0b1c30] placeholder:text-[#3c4a42]/50 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#10b981]/30 transition-all border border-transparent focus:border-[#10b981]"
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-1.5 text-left">
                  <label
                    htmlFor="userPhone"
                    className="text-xs font-semibold text-[#0b1c30] flex items-center justify-between"
                  >
                    <span>{phoneLabel}</span>
                    <span className="text-[11px] text-[#3c4a42]/70 font-normal">
                      DDD + Número
                    </span>
                  </label>
                  <div className="relative flex items-center">
                    <div className="absolute left-3 flex items-center pointer-events-none pr-1">
                      <span className="text-xs text-[#3c4a42]/80 font-bold tracking-tight font-mono">
                        +55
                      </span>
                    </div>
                    <input
                      id="userPhone"
                      type="tel"
                      required
                      maxLength={15}
                      value={phone}
                      onChange={handlePhoneChange}
                      placeholder="(21) 99999-9999"
                      className="w-full h-11 pl-14 pr-3.5 bg-[#eff4ff] rounded-lg text-sm font-mono text-[#0b1c30] placeholder:text-[#3c4a42]/50 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#10b981]/30 transition-all border border-transparent focus:border-[#10b981]"
                    />
                  </div>
                </div>

                {showExtraField && (
                  <div className="flex flex-col gap-1.5 text-left">
                    <label
                      htmlFor="userExtraField"
                      className="text-xs font-semibold text-[#0b1c30] flex items-center justify-between"
                    >
                      <span>{extraFieldLabel}</span>
                      {extraFieldType === 'cep' && (
                        <span className="text-[11px] text-[#006c49] font-medium">
                          Consulta de disponibilidade
                        </span>
                      )}
                    </label>
                    <div className="relative flex items-center">
                      <span className="material-symbols-outlined absolute left-3 text-[#3c4a42]/70 text-[20px] pointer-events-none">
                        {extraFieldType === 'cep' ? 'location_on' : 'edit_note'}
                      </span>
                      <input
                        id="userExtraField"
                        type="text"
                        required
                        maxLength={extraFieldType === 'cep' ? 9 : 120}
                        value={cep}
                        onChange={(e) =>
                          setCep(
                            extraFieldType === 'cep'
                              ? formatCEP(e.target.value)
                              : e.target.value
                          )
                        }
                        placeholder={extraFieldPlaceholder}
                        className={`w-full h-11 pl-10 pr-3.5 bg-[#eff4ff] rounded-lg text-sm text-[#0b1c30] placeholder:text-[#3c4a42]/50 focus:outline-none focus:bg-white focus:ring-2 focus:ring-[#10b981]/30 transition-all border border-transparent focus:border-[#10b981] ${
                          extraFieldType === 'cep' ? 'font-mono' : ''
                        }`}
                      />
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between px-3 py-2 bg-[#eff4ff] rounded-lg text-[#3c4a42]">
                  <div className="flex items-center gap-2">
                    <span className="material-symbols-outlined text-[18px] text-[#565e74]">
                      near_me
                    </span>
                    <span className="text-[11px]">Origem detectada</span>
                  </div>
                  <span className="text-[11px] font-semibold text-[#31394d]">
                    {config.detectedOrigin || 'Instagram Bio'}
                  </span>
                </div>

                <div className="flex flex-col gap-2.5 pt-1">
                  <button
                    type="submit"
                    disabled={isSubmitting}
                    className="w-full h-12 rounded-full bg-[#10b981] hover:bg-[#059669] text-white font-semibold text-sm flex items-center justify-center gap-2 shadow-md active:scale-[0.985] transition-all cursor-pointer disabled:opacity-75"
                  >
                    {isSubmitting ? (
                      <>
                        <span className="material-symbols-outlined animate-spin text-[20px]">
                          progress_activity
                        </span>
                        <span>{shouldRedirectToWhatsApp ? 'Conectando...' : 'Salvando...'}</span>
                      </>
                    ) : success ? (
                      <>
                        <span className="material-symbols-outlined text-[20px]">
                          check_circle
                        </span>
                        <span>Redirecionado com Sucesso!</span>
                      </>
                    ) : shouldRedirectToWhatsApp ? (
                      <>
                        <svg className="w-5 h-5 fill-current" viewBox="0 0 24 24">
                          <path d="M12.04 2c-5.46 0-9.91 4.45-9.91 9.91 0 1.75.46 3.45 1.32 4.95L2.05 22l5.25-1.38c1.45.79 3.08 1.21 4.74 1.21 5.46 0 9.91-4.45 9.91-9.91 0-2.65-1.03-5.14-2.9-7.01A9.816 9.816 0 0 0 12.04 2m.01 1.67c2.2 0 4.26.86 5.82 2.42a8.225 8.225 0 0 1 2.41 5.83c0 4.54-3.7 8.24-8.24 8.24-1.48 0-2.93-.4-4.2-1.15l-.3-.18-3.12.82.83-3.04-.2-.31a8.196 8.196 0 0 1-1.26-4.38c0-4.54 3.7-8.24 8.24-8.24m4.52 11.66c-.25-.13-1.47-.72-1.7-.81-.23-.08-.39-.13-.56.13-.17.25-.64.81-.79.97-.14.17-.29.19-.54.06s-1.05-.39-2-1.23c-.74-.66-1.23-1.47-1.38-1.72-.14-.25-.02-.38.11-.51.11-.11.25-.29.37-.44.12-.14.17-.25.25-.42.08-.17.04-.31-.02-.44s-.56-1.35-.77-1.85c-.2-.48-.41-.42-.56-.43h-.48c-.17 0-.44.06-.67.31-.23.25-.88.86-.88 2.1 0 1.23.9 2.42 1.03 2.59.12.17 1.77 2.7 4.29 3.79.6.26 1.07.41 1.44.53.6.19 1.15.16 1.58.1.48-.07 1.47-.6 1.68-1.18.21-.58.21-1.07.15-1.18-.07-.12-.22-.19-.47-.32" />
                        </svg>
                        <span>Chamar no WhatsApp →</span>
                      </>
                    ) : (
                      <>
                        <span className="material-symbols-outlined text-[20px]">send</span>
                        <span>Enviar Cadastro →</span>
                      </>
                    )}
                  </button>

                  <div className="flex items-center justify-center gap-1.5 text-center text-[#3c4a42]/80 text-[11px] px-2">
                    <span className="material-symbols-outlined text-[15px] text-[#006c49]">
                      sync
                    </span>
                    <span>
                      {shouldRedirectToWhatsApp
                        ? 'Registrando atendimento e abrindo conversa...'
                        : 'Salvando seus dados com segurança no sistema...'}
                    </span>
                  </div>
                </div>
              </form>

              <div className="flex items-center gap-2 p-3 bg-[#e5eeff] rounded-xl text-[#3c4a42]">
                <span
                  className="material-symbols-outlined text-[18px] text-[#006c49] shrink-0"
                  style={{ fontVariationSettings: "'FILL' 1" }}
                >
                  verified_user
                </span>
                <p className="text-[11px] leading-relaxed">
                  {config.securityNoticeText ||
                    'Seus dados são usados exclusivamente para o atendimento com segurança e privacidade.'}
                </p>
              </div>

              <div className="flex justify-center -mt-1">
                <button
                  onClick={onBack}
                  type="button"
                  className="text-xs font-semibold text-[#3c4a42] hover:text-red-600 transition-colors py-1 px-3 rounded-lg cursor-pointer"
                >
                  Cancelar e escolher outro setor
                </button>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
};

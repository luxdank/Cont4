import React from 'react';

interface AdminHeaderProps {
  title: string;
  companyName: string;
  userEmail?: string | null;
  onViewBio: () => void;
  onLogout?: () => void;
}

export const AdminHeader: React.FC<AdminHeaderProps> = ({
  title,
  companyName,
  userEmail,
  onViewBio,
  onLogout,
}) => {
  return (
    <header className="fixed top-0 left-0 right-0 z-50 pt-safe bg-[#f8f9ff]/95 backdrop-blur-xl border-b border-slate-200/80">
      <div className="h-16 px-4 max-w-4xl mx-auto flex items-center justify-between gap-2">
        {/* Brand & Title */}
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-7 h-7 rounded-lg bg-[#10b981] flex items-center justify-center text-white shrink-0">
              <span className="material-symbols-outlined text-[16px]">bolt</span>
            </div>
            <span className="font-display font-bold text-sm text-[#0b1c30] truncate max-w-[130px] sm:max-w-[200px]">
              {companyName || 'SmartLink'}
            </span>
          </div>

          <span className="hidden md:inline text-slate-300">/</span>
          <h1 className="hidden md:block font-display font-semibold text-sm text-[#3c4a42] truncate">
            {title}
          </h1>
        </div>

        {/* Actions */}
        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={onViewBio}
            type="button"
            className="min-h-[36px] px-3 py-1.5 rounded-lg bg-[#e5eeff] hover:bg-[#dce9ff] flex items-center gap-1.5 text-[#0b1c30] font-semibold text-xs transition-colors whitespace-nowrap shrink-0 cursor-pointer"
          >
            <span className="material-symbols-outlined text-[16px] text-[#006c49]">visibility</span>
            <span>Ver Bio</span>
          </button>

          {onLogout && (
            <button
              onClick={onLogout}
              type="button"
              title={userEmail ? `Sair (${userEmail})` : 'Sair do Painel'}
              className="min-h-[36px] px-3 py-1.5 rounded-lg bg-white hover:bg-red-50 text-red-600 font-semibold text-xs transition-colors flex items-center gap-1.5 border border-slate-200 hover:border-red-200 whitespace-nowrap shrink-0 cursor-pointer"
            >
              <span className="material-symbols-outlined text-[16px]">logout</span>
              <span className="hidden sm:inline">Sair</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
};

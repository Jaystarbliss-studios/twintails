import React from 'react';
import { BrandLogo } from './BrandLogo';

interface FooterProps {
  onNavigate: (path: string) => void;
}

export function Footer(_props: FooterProps) {
  return (
    <footer className="mt-10 pb-20 lg:pb-8">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 py-4 flex items-center gap-2.5">
        <BrandLogo size={20} />
        <p className="text-xs text-slate-500 whitespace-nowrap">
          © 2026 TwinTails
        </p>
      </div>
    </footer>
  );
}

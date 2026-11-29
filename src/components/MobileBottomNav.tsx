import React from 'react';
import { BookOpen, Bookmark, Compass, Download, Home } from 'lucide-react';

interface MobileBottomNavProps {
  currentPath: string;
  onNavigate: (path: string) => void;
}

const MOBILE_TABS = [
  { label: 'Home', path: '/', icon: Home },
  { label: 'Anime', path: '/anime', icon: Compass },
  { label: 'Manga', path: '/manga', icon: BookOpen },
  { label: 'Downloads', path: '/downloads', icon: Download },
  { label: 'My List', path: '/my-list', icon: Bookmark },
] as const;

export function MobileBottomNav({ currentPath, onNavigate }: MobileBottomNavProps) {
  const isTabActive = (path: string) => {
    if (path === '/') return currentPath === '/';
    if (path === '/anime') {
      return (
        currentPath.startsWith('/discover') ||
        currentPath.startsWith('/browse') ||
        currentPath.startsWith('/anime') ||
        currentPath.startsWith('/movies') ||
        currentPath.startsWith('/series') ||
        currentPath.startsWith('/genres')
      );
    }
    if (path === '/manga') {
      return currentPath.startsWith('/manga') || currentPath.startsWith('/read');
    }
    return currentPath.startsWith(path);
  };

  return (
    <nav
      aria-label="Mobile bottom navigation"
      className="lg:hidden fixed bottom-0 inset-x-0 z-50 h-14 bg-[#0A0B11]/95 backdrop-blur-md border-t border-white/[0.08] px-1 flex items-center justify-around"
    >
      {MOBILE_TABS.map((tab) => {
        const Icon = tab.icon;
        const active = isTabActive(tab.path);
        return (
          <button
            key={tab.path}
            type="button"
            onClick={() => onNavigate(tab.path)}
            aria-current={active ? 'page' : undefined}
            className={`flex flex-col items-center justify-center gap-0.5 min-w-[56px] min-h-[44px] p-0 bg-transparent border-0 transition-colors ${
              active ? 'text-madder-400' : 'text-slate-400 hover:text-slate-200'
            }`}
          >
            <Icon className={`w-5 h-5 ${active ? 'stroke-[2.4]' : ''}`} />
            <span className="text-[10px] font-medium tracking-tight leading-none">{tab.label}</span>
          </button>
        );
      })}
    </nav>
  );
}

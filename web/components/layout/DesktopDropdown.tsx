'use client';

import { useEffect, useRef } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Building2, Calculator, Calendar, FileText, List, Scale, TrendingUp } from 'lucide-react';

// Only the icons the header menus use. `import * as Icons` made the bundler ship the whole
// lucide-react library (about 370 KB gzipped in the analyzer) in the chunk every page loads.
// A new menu icon is added here; the type below makes a missing one a compile error.
const Icons = { Building2, Calculator, Calendar, FileText, List, Scale, TrendingUp };

type IconName = keyof typeof Icons;

interface DropdownItem {
  href: string;
  label: string;
  description: string;
  iconName: IconName;
}

interface DesktopDropdownProps {
  label: string;
  items: DropdownItem[];
  basePath?: string;
  isOpen?: boolean;
  onOpenChange?: (open: boolean) => void;
}

export function DesktopDropdown({ label, items, basePath, isOpen = false, onOpenChange }: DesktopDropdownProps) {
  const pathname = usePathname();
  // A mouse has to hover a button before it can click it. That first click must keep the menu the
  // hover just opened; only a later click closes it.
  const openedByHover = useRef(false);

  useEffect(() => {
    if (!isOpen) openedByHover.current = false;
  }, [isOpen]);

  // Touch and pen also report "entering" the button, just before the tap. Only a mouse hovers.
  const handlePointerEnter = (e: React.PointerEvent) => {
    if (e.pointerType !== 'mouse') return;
    if (!isOpen) openedByHover.current = true;
    onOpenChange?.(true);
  };

  // Both ends of a move must use pointer events: a browser sends them before the mouse events, so
  // closing on mouseleave would undo the open that moving from the panel to a button just asked for.
  // A lifted finger also "leaves", so only a mouse closes the menu this way.
  const handlePointerLeave = (e: React.PointerEvent) => {
    if (e.pointerType === 'mouse') onOpenChange?.(false);
  };

  const handleClick = () => {
    if (openedByHover.current && isOpen) {
      openedByHover.current = false;
      return;
    }
    onOpenChange?.(!isOpen);
  };

  const isActive = (path: string) => {
    return pathname === path || (basePath && pathname.startsWith(basePath));
  };

  // Handle ESC key to close dropdown
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onOpenChange?.(false);
      }
    };

    if (isOpen) {
      window.addEventListener('keydown', handleEscape);
      return () => window.removeEventListener('keydown', handleEscape);
    }
  }, [isOpen, onOpenChange]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onOpenChange?.(!isOpen);
    } else if (e.key === 'Escape') {
      onOpenChange?.(false);
    }
  };

  return (
    <div className="group relative">
      <button
        className={`relative flex items-center space-x-1 text-sm font-medium before:absolute before:-inset-x-2 before:-inset-y-3 before:content-[''] ${
          isActive(basePath || '')
            ? 'text-foreground after:absolute after:bottom-[-4px] after:left-0 after:h-0.5 after:w-full after:bg-primary'
            : 'text-muted-foreground'
        } hover:text-foreground transition-colors`}
        onClick={handleClick}
        onPointerEnter={handlePointerEnter}
        onKeyDown={handleKeyDown}
        aria-haspopup="true"
        aria-expanded={isOpen}
      >
        <span>{label}</span>
        <svg
          className={`h-4 w-4 transition-transform ${isOpen ? 'rotate-180' : ''}`}
          xmlns="http://www.w3.org/2000/svg"
          viewBox="0 0 20 20"
          fill="currentColor"
        >
          <path
            fillRule="evenodd"
            d="M5.293 7.293a1 1 0 011.414 0L10 10.586l3.293-3.293a1 1 0 111.414 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 010-1.414z"
            clipRule="evenodd"
          />
        </svg>
      </button>

      {/* Dropdown Menu */}
      <div
        className={`absolute right-0 top-full mt-2 w-64 rounded-xl border bg-popover p-2 text-popover-foreground shadow-2xl transition-all duration-200 ${
          isOpen ? 'visible opacity-100 translate-y-0' : 'invisible opacity-0 -translate-y-2'
        }`}
        onPointerLeave={handlePointerLeave}
      >
        {items.map((item) => {
          const IconComponent = Icons[item.iconName] as React.ComponentType<{ className?: string }>;
          return (
            <Link
              key={item.href}
              href={item.href}
              className="group/item flex items-center space-x-3 rounded-lg px-4 py-3 text-sm hover:bg-accent hover:text-accent-foreground transition-colors"
              onClick={() => onOpenChange?.(false)}
            >
              <div className="flex-shrink-0">
                <IconComponent className="h-5 w-5" />
              </div>
              <div>
                <p className="font-semibold">{item.label}</p>
                <p className="text-xs text-muted-foreground">
                  {item.description}
                </p>
              </div>
            </Link>
          );
        })}
      </div>
    </div>
  );
}

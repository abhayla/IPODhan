/**
 * ColumnSearch Component
 *
 * Reusable search component for column-level filtering.
 * Supports text input with debouncing and dropdown select.
 *
 * Story 9.8a: Mainboard IPO Prospectus PDF Download Page
 * AC#4, AC#8: Column-level search with 300ms debouncing
 */

'use client';

import { Input } from '@/components/ui/input';
import { useUrlSyncedText } from '@/hooks/useUrlSyncedText';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';

// ==================== TYPES ====================

interface ColumnSearchProps {
  type: 'text' | 'select';
  placeholder?: string;
  value: string;
  /** The page's query string; see useUrlSyncedText. */
  addressKey?: string;
  onChange: (value: string) => void;
  options?: { label: string; value: string }[];
  debounceMs?: number;
}

// ==================== COMPONENT ====================

/**
 * ColumnSearch Component
 *
 * Provides column-level search functionality with debouncing for text inputs
 * and immediate updates for select dropdowns.
 */
export function ColumnSearch({
  type,
  placeholder = '',
  value,
  addressKey,
  onChange,
  options = [],
  debounceMs = 300,
}: ColumnSearchProps) {
  // The address is written only when the reader changes the box. Writing on page
  // load removed the page number, so page 2 jumped back to page 1.
  const {
    text,
    containerRef,
    type: typeText,
  } = useUrlSyncedText({ urlValue: value, addressKey, onWrite: onChange, delayMs: debounceMs });

  // Text Input
  if (type === 'text') {
    return (
      <div ref={containerRef}>
        <Input
          type="text"
          placeholder={placeholder}
          value={text}
          onChange={(e) => typeText(e.target.value)}
          className="h-10"
        />
      </div>
    );
  }

  // Select Dropdown
  if (type === 'select') {
    return (
      <Select value={value} onValueChange={onChange}>
        <SelectTrigger className="h-10">
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    );
  }

  return null;
}

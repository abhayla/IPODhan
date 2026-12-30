'use client';

/**
 * Lot Size Calculator Component
 *
 * Allows users to calculate number of lots they can buy with their investment amount
 * Features:
 * - Real-time calculation with debouncing (300ms)
 * - Input validation with Zod
 * - Currency formatting (₹ with comma separators)
 * - Dropdown to select IPO (standalone mode)
 * - Pre-filled IPO data (embedded mode)
 * - localStorage to remember last used IPO
 * - Mobile-responsive design
 *
 * @component
 */

import { largerBidNote } from '@/lib/ipo-detail/issue-facts';
import type { IndividualCategory } from '@ipodhan/shared/utils/retail-min-lots';
import React, { useState, useEffect, useCallback } from 'react';
import { z } from 'zod';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Skeleton } from '@/components/ui/skeleton';
import { Badge } from '@/components/ui/badge';
import { useCutoffNow } from '@/components/listing/ipo-status';
import { readerStatus } from '@/lib/utils/reader-status';

// ==================== TYPES ====================

interface IPOOption {
  id: string;
  companyName: string;
  slug: string;
  category: string;
  segment: string | null;
  status: string;
  priceRangeMin: number | null;
  priceRangeMax: number | null;
  lotSize: number | null;
  openDate: string | null;
  closeDate: string | null;
  /** Lots in the smallest retail application; null = not verified. */
  minRetailLots?: number | null;
  applicationCategory?: IndividualCategory;
}

interface LotCalculatorProps {
  /**
   * Mode: 'embedded' for IPO detail page, 'standalone' for dedicated page
   */
  mode?: 'embedded' | 'standalone';

  /**
   * Pre-filled IPO data (for embedded mode)
   */
  ipoData?: {
    id: string;
    companyName: string;
    slug: string;
    priceRangeMax: number;
    lotSize: number;
    minRetailLots?: number | null;
    applicationCategory?: IndividualCategory;
    fixedPrice?: boolean;
  };

  /**
   * Custom title (optional)
   */
  title?: string;

  /**
   * Custom description (optional)
   */
  description?: string;
}

interface CalculationResult {
  lots: number;
  totalShares: number;
  totalAmount: number;
}

// ==================== VALIDATION SCHEMA ====================

const investmentAmountSchema = z
  .number()
  .positive('Investment amount must be positive')
  .min(1, 'Investment amount must be at least ₹1');

// ==================== UTILITY FUNCTIONS ====================

/**
 * Format number as Indian Rupee with comma separators
 */
const formatCurrency = (value: number): string => {
  return new Intl.NumberFormat('en-IN', {
    style: 'currency',
    currency: 'INR',
    maximumFractionDigits: 0,
  }).format(value);
};

/**
 * Format number with comma separators (no currency symbol)
 */
const formatNumber = (value: number): string => {
  return new Intl.NumberFormat('en-IN').format(value);
};

/**
 * Parse formatted currency string to number
 */
const parseCurrency = (value: string): number => {
  return Number(value.replace(/[^0-9]/g, ''));
};

/**
 * Calculate lots, shares, and total amount
 */
const calculateLots = (
  investmentAmount: number,
  pricePerShare: number,
  lotSize: number
): CalculationResult => {
  const lots = Math.floor(investmentAmount / (pricePerShare * lotSize));
  const totalShares = lots * lotSize;
  const totalAmount = lots * lotSize * pricePerShare;

  return {
    lots,
    totalShares,
    totalAmount,
  };
};

const lotsLabel = (n: number): string => (n === 1 ? '1 lot' : `${n} lots`);

// ==================== COMPONENT ====================

export function LotCalculator({
  mode = 'standalone',
  ipoData,
  title = 'Lot Size Calculator',
  description = 'Calculate how many lots you can buy with your investment amount',
}: LotCalculatorProps) {
  // State
  const cutoffNow = useCutoffNow();
  const [investmentAmount, setInvestmentAmount] = useState<string>('');
  const [selectedIPOId, setSelectedIPOId] = useState<string>('');
  const [ipoOptions, setIPOOptions] = useState<IPOOption[]>([]);
  const [loading, setLoading] = useState<boolean>(mode === 'standalone');
  const [error, setError] = useState<string>('');
  const [validationError, setValidationError] = useState<string>('');
  const [result, setResult] = useState<CalculationResult | null>(null);
  const [hasDecimal, setHasDecimal] = useState<boolean>(false);

  // Debounce timer ref
  const debounceTimerRef = React.useRef<NodeJS.Timeout | null>(null);

  // ==================== FETCH IPO OPTIONS ====================

  useEffect(() => {
    if (mode === 'standalone') {
      fetchIPOOptions();
    } else if (mode === 'embedded' && ipoData) {
      // In embedded mode, use provided IPO data
      setSelectedIPOId(ipoData.id);
    }
  }, [mode, ipoData]);

  const fetchIPOOptions = async () => {
    try {
      setLoading(true);
      setError('');

      const response = await fetch('/api/tools/lot-calculator');

      if (!response.ok) {
        throw new Error('Failed to fetch IPO data');
      }

      const data = await response.json();
      setIPOOptions(data.ipos || []);

      // Load last selected IPO from localStorage
      const lastIPOId = localStorage.getItem('lastSelectedIPO');
      if (lastIPOId && data.ipos.some((ipo: IPOOption) => ipo.id === lastIPOId)) {
        setSelectedIPOId(lastIPOId);
      } else if (data.ipos.length > 0) {
        setSelectedIPOId(data.ipos[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load IPO data');
    } finally {
      setLoading(false);
    }
  };

  // ==================== GET SELECTED IPO ====================

  const getSelectedIPO = useCallback((): {
    pricePerShare: number;
    lotSize: number;
    companyName: string;
    minRetailLots: number | null;
    applicationCategory?: IndividualCategory;
    fixedPrice?: boolean;
  } | null => {
    if (mode === 'embedded' && ipoData) {
      return {
        pricePerShare: ipoData.priceRangeMax,
        lotSize: ipoData.lotSize,
        companyName: ipoData.companyName,
        minRetailLots: ipoData.minRetailLots === undefined ? 1 : ipoData.minRetailLots,
        applicationCategory: ipoData.applicationCategory,
        fixedPrice: ipoData.fixedPrice,
      };
    }

    const selectedIPO = ipoOptions.find((ipo) => ipo.id === selectedIPOId);
    if (selectedIPO && selectedIPO.priceRangeMax && selectedIPO.lotSize) {
      return {
        pricePerShare: selectedIPO.priceRangeMax,
        lotSize: selectedIPO.lotSize,
        companyName: selectedIPO.companyName,
        minRetailLots: selectedIPO.minRetailLots === undefined ? 1 : selectedIPO.minRetailLots,
        applicationCategory: selectedIPO.applicationCategory,
        fixedPrice: selectedIPO.priceRangeMin === selectedIPO.priceRangeMax,
      };
    }

    return null;
  }, [mode, ipoData, ipoOptions, selectedIPOId]);

  // ==================== HANDLE CALCULATION ====================

  const performCalculation = useCallback((amount: string) => {
    const selectedIPO = getSelectedIPO();

    if (!selectedIPO) {
      setValidationError('Please select an IPO');
      setResult(null);
      return;
    }

    const numericAmount = parseCurrency(amount);

    // Validate investment amount
    const validation = investmentAmountSchema.safeParse(numericAmount);

    if (!validation.success) {
      setValidationError(validation.error.issues[0].message);
      setResult(null);
      return;
    }

    // The minimum retail application is not always 1 lot (SME: 2). Unverified: say so, no guess.
    if (selectedIPO.minRetailLots === null) {
      setValidationError('The minimum application for this IPO is not confirmed yet');
      setResult(null);
      return;
    }
    const minInvestment = selectedIPO.minRetailLots * selectedIPO.pricePerShare * selectedIPO.lotSize;
    if (numericAmount < minInvestment) {
      setValidationError(
        `Minimum investment is ${formatCurrency(minInvestment)} (${lotsLabel(selectedIPO.minRetailLots)})`
      );
      setResult(null);
      return;
    }

    // Calculate
    const calculationResult = calculateLots(
      numericAmount,
      selectedIPO.pricePerShare,
      selectedIPO.lotSize
    );

    setValidationError('');
    setResult(calculationResult);
  }, [getSelectedIPO]);

  // Seed a default investment ONCE (standalone) so the tool shows a live result
  // on landing instead of an empty form floating in whitespace (R21 #6). ~3 lots
  // of the selected IPO; the user overwrites it the moment they type.
  const seededDefaultRef = React.useRef(false);
  useEffect(() => {
    if (mode !== 'standalone' || seededDefaultRef.current) return;
    if (investmentAmount !== '') return;
    const ipo = getSelectedIPO();
    if (!ipo) return;
    seededDefaultRef.current = true;
    // An SME two-lot issue is seeded at the individual application itself, not above it.
    const seedLots = ipo.applicationCategory === 'sme_individual' ? ipo.minRetailLots ?? 2 : Math.max(3, ipo.minRetailLots ?? 1);
    const seed = ipo.pricePerShare * ipo.lotSize * seedLots;
    const display = new Intl.NumberFormat('en-IN').format(seed);
    setInvestmentAmount(display);
    performCalculation(display);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedIPOId, ipoOptions, mode]);

  // ==================== HANDLE INPUT CHANGE (DEBOUNCED) ====================

  const handleInvestmentChange = (value: string) => {
    // Remove all characters except digits and decimal point
    const cleanValue = value.replace(/[^0-9.]/g, '');

    if (cleanValue === '') {
      setInvestmentAmount('');
      setResult(null);
      setValidationError('');
      setHasDecimal(false);
      return;
    }

    // Check if input contains a decimal point
    const containsDecimal = cleanValue.includes('.');

    // For display: If user is typing a decimal (ends with . or has decimal digits),
    // show the clean value without formatting to allow decimal entry
    // Otherwise, format with commas
    let displayValue: string;
    let numericValue: number;

    if (containsDecimal) {
      // Check if this is a complete decimal or user is still typing
      const decimalParts = cleanValue.split('.');

      // If ends with "." or has decimal digits, keep the raw format to allow typing
      if (cleanValue.endsWith('.') || (decimalParts.length === 2 && decimalParts[1].length > 0)) {
        // User is typing a decimal - show unformatted to preserve the decimal point
        displayValue = cleanValue;

        // Parse as float for calculation
        const floatValue = parseFloat(cleanValue);
        numericValue = isNaN(floatValue) ? 0 : Math.round(floatValue);
        setHasDecimal(true);
      } else {
        // Just a decimal point with nothing after - treat as the number before decimal
        const floatValue = parseFloat(cleanValue);
        numericValue = isNaN(floatValue) ? 0 : Math.round(floatValue);
        displayValue = cleanValue;
        setHasDecimal(true);
      }
    } else {
      // No decimal - format with commas
      numericValue = Number(cleanValue);
      displayValue = formatNumber(numericValue);
      setHasDecimal(false);
    }

    setInvestmentAmount(displayValue);

    // Debounce calculation
    if (debounceTimerRef.current) {
      clearTimeout(debounceTimerRef.current);
    }

    debounceTimerRef.current = setTimeout(() => {
      performCalculation(formatNumber(numericValue));
    }, 300);
  };

  // ==================== HANDLE IPO SELECTION ====================

  const handleIPOChange = (ipoId: string) => {
    setSelectedIPOId(ipoId);

    // Save to localStorage
    if (mode === 'standalone') {
      localStorage.setItem('lastSelectedIPO', ipoId);
    }

    // Recalculate if investment amount exists
    if (investmentAmount) {
      // Wait for state update, then recalculate
      setTimeout(() => {
        performCalculation(investmentAmount);
      }, 0);
    }
  };

  // ==================== CLEANUP ====================

  useEffect(() => {
    return () => {
      if (debounceTimerRef.current) {
        clearTimeout(debounceTimerRef.current);
      }
    };
  }, []);

  // ==================== RENDER ====================

  const selectedIPO = getSelectedIPO();

  return (
    <Card className="w-full">
      <CardHeader>
        <CardTitle>{title}</CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* Error Alert */}
        {error && (
          <Alert variant="destructive">
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {/* Loading State */}
        {loading ? (
          <div className="space-y-4">
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-24 w-full" />
          </div>
        ) : (
          <>
            {/* IPO Selection (Standalone Mode) */}
            {mode === 'standalone' && (
              <div className="space-y-2">
                <Label htmlFor="ipo-select">Select IPO</Label>
                <Select value={selectedIPOId} onValueChange={handleIPOChange}>
                  <SelectTrigger id="ipo-select">
                    <SelectValue placeholder="Choose an IPO" />
                  </SelectTrigger>
                  <SelectContent>
                    {ipoOptions.map((option) => (cutoffNow == null ? option : { ...option, status: readerStatus(option.status, option.closeDate?.slice(0, 10), cutoffNow) })).map((ipo) => (
                      <SelectItem key={ipo.id} value={ipo.id}>
                        <div className="flex items-center justify-between w-full gap-3">
                          <div className="flex flex-col flex-1 min-w-0">
                            <span className="font-medium truncate">
                              {ipo.companyName}
                            </span>
                            <div className="flex items-center gap-2 text-xs text-muted-foreground">
                              <span>({ipo.segment || 'N/A'})</span>
                              {ipo.priceRangeMin && ipo.priceRangeMax && (
                                <span className="font-medium text-foreground">
                                  ₹{ipo.priceRangeMin === ipo.priceRangeMax ? ipo.priceRangeMax : `${ipo.priceRangeMin}-${ipo.priceRangeMax}`}
                                </span>
                              )}
                            </div>
                          </div>
                          <Badge
                            variant={
                              ipo.status === 'OPEN'
                                ? 'default'
                                : ipo.status === 'UPCOMING'
                                ? 'secondary'
                                : 'outline'
                            }
                            className={
                              ipo.status === 'OPEN'
                                ? 'bg-green-500 hover:bg-green-600 text-white'
                                : ipo.status === 'UPCOMING'
                                ? 'bg-amber-500 hover:bg-amber-600 text-white'
                                : ''
                            }
                          >
                            {ipo.status}
                          </Badge>
                        </div>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            )}

            {/* IPO Details (Embedded Mode) */}
            {mode === 'embedded' && selectedIPO && (
              <div className="rounded-lg bg-muted p-4">
                <p className="text-sm font-medium">{selectedIPO.companyName}</p>
                <p className="text-xs text-muted-foreground">
                  Price: {formatCurrency(selectedIPO.pricePerShare)} | Lot Size:{' '}
                  {formatNumber(selectedIPO.lotSize)} shares
                </p>
              </div>
            )}

            {getSelectedIPO()?.applicationCategory === 'sme_individual' && (
              <p className="text-xs text-muted-foreground" data-testid="sme-application-note">
                SME issue: an individual investor applies for exactly {getSelectedIPO()?.minRetailLots} lots. A bid for
                more lots {largerBidNote(getSelectedIPO()?.fixedPrice ?? false)}.
              </p>
            )}

            {/* Investment Amount Input */}
            <div className="space-y-2">
              <Label htmlFor="investment-amount">Investment Amount</Label>
              <div className="relative">
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground">
                  ₹
                </span>
                <Input
                  id="investment-amount"
                  type="text"
                  placeholder="Enter amount (e.g., 15,000)"
                  value={investmentAmount}
                  onChange={(e) => handleInvestmentChange(e.target.value)}
                  className="h-11 pl-8"
                />
              </div>
              {validationError && (
                <p className="text-sm text-destructive">{validationError}</p>
              )}
              {hasDecimal && !validationError && (
                <p className="text-sm text-amber-600">
                  Amount rounded to nearest rupee (IPO investments must be in whole rupees)
                </p>
              )}
              {!validationError && !hasDecimal && investmentAmount && (
                <p className="text-sm text-muted-foreground">
                  Enter amount in whole rupees (decimals will be rounded)
                </p>
              )}
            </div>

            {/* Calculation Result */}
            {result && result.lots > 0 && (
              <div className="space-y-4 rounded-lg border border-primary/20 bg-primary/5 p-4">
                <div className="grid gap-4 sm:grid-cols-3">
                  <div>
                    <p className="text-sm text-muted-foreground">Number of Lots</p>
                    <p className="text-2xl font-bold">{result.lots}</p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">Total Shares</p>
                    <p className="text-2xl font-bold">
                      {formatNumber(result.totalShares)}
                    </p>
                  </div>
                  <div>
                    <p className="text-sm text-muted-foreground">
                      Total Investment
                    </p>
                    <p className="text-2xl font-bold">
                      {formatCurrency(result.totalAmount)}
                    </p>
                  </div>
                </div>

                {selectedIPO && (
                  <div className="border-t pt-4">
                    <p className="text-xs text-muted-foreground">
                      Calculation:{' '}
                      <span className="font-mono">
                        {result.lots} lots × {formatNumber(selectedIPO.lotSize)}{' '}
                        shares × {formatCurrency(selectedIPO.pricePerShare)} ={' '}
                        {formatCurrency(result.totalAmount)}
                      </span>
                    </p>
                  </div>
                )}
              </div>
            )}

            {/* No Lots Available */}
            {result && result.lots === 0 && (
              <Alert>
                <AlertDescription>
                  Investment amount is too low. Minimum required:{' '}
                  {selectedIPO &&
                    formatCurrency(
                      (selectedIPO.minRetailLots ?? 1) * selectedIPO.pricePerShare * selectedIPO.lotSize
                    )}{' '}
                  ({lotsLabel(selectedIPO?.minRetailLots ?? 1)})
                </AlertDescription>
              </Alert>
            )}
          </>
        )}
      </CardContent>
    </Card>
  );
}

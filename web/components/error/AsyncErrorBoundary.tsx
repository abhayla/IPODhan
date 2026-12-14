/**
 * Async Error Boundary Component
 *
 * Specialized error boundary for handling async errors and data fetching failures
 */

'use client';

import React, { ReactNode } from 'react';
import { ErrorBoundary } from './ErrorBoundary';

interface AsyncErrorBoundaryProps {
  children: ReactNode;
  fallback?: ReactNode;
  onError?: (error: Error, errorInfo: React.ErrorInfo) => void;
}

/**
 * Async Error Boundary: an ErrorBoundary for sections that fetch data on the server.
 * It adds no Suspense boundary on purpose: a boundary here makes the server send the
 * fallback in the first HTML and the real content later (tracker A37).
 */
export function AsyncErrorBoundary({
  children,
  fallback,
  onError,
}: AsyncErrorBoundaryProps) {
  return (
    <ErrorBoundary fallback={fallback} onError={onError}>
      {children}
    </ErrorBoundary>
  );
}
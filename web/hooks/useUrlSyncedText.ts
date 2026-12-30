'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

const asTyped = (value: string) => value;

interface UrlSyncedTextOptions {
  /** What the web address holds for this box now. */
  urlValue: string;
  /** The whole query string, so that a filter or page click elsewhere is noticed. */
  addressKey?: string;
  /** Puts a new value into the address. Called only when it differs. */
  onWrite: (value: string) => void;
  delayMs?: number;
  /** What the address should hold for a typed text. Must be a stable function. */
  toUrlValue?: (typed: string) => string;
}

/**
 * State for a text box that is mirrored in the web address.
 *
 * The box belongs to the reader. The address overwrites it only when it changes
 * for a reason other than this box's own write (Back button, "clear filters"),
 * and nothing is written while the box already matches the address. Writing on
 * page load, or copying a slow answer back over newer typing, breaks both. A
 * filter or page click made before the write arrives replaces that navigation,
 * so the write is sent again on top of it.
 */
export function useUrlSyncedText({
  urlValue,
  addressKey = urlValue,
  onWrite,
  delayMs = 300,
  toUrlValue = asTyped,
}: UrlSyncedTextOptions) {
  const [text, setText] = useState(urlValue);
  const [isTyping, setIsTyping] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const seenUrlValue = useRef(urlValue);
  const lastWritten = useRef(toUrlValue(urlValue));
  // Written by this box and not yet shown by the address, oldest first.
  const inFlight = useRef<string[]>([]);
  const seenAddress = useRef(addressKey);
  const fromHistory = useRef(false);
  const onWriteRef = useRef(onWrite);

  useEffect(() => {
    onWriteRef.current = onWrite;
  });

  // The server sends the box before the page is ready, so a reader can already
  // have typed into it. Keep that text.
  useLayoutEffect(() => {
    const typed = containerRef.current?.querySelector('input')?.value;
    if (typed !== undefined && typed !== urlValue) setText(typed);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const onHistoryMove = () => {
      fromHistory.current = true;
    };
    window.addEventListener('popstate', onHistoryMove);
    return () => window.removeEventListener('popstate', onHistoryMove);
  }, []);

  const write = useCallback(
    (typed: string) => {
      setIsTyping(false);
      const value = toUrlValue(typed);
      if (value === lastWritten.current) return;
      lastWritten.current = value;
      fromHistory.current = false;
      if (value === seenUrlValue.current) inFlight.current = [];
      else inFlight.current.push(value);
      onWriteRef.current(value);
    },
    [toUrlValue]
  );

  useEffect(() => {
    if (addressKey === seenAddress.current) return;
    seenAddress.current = addressKey;
    const changed = urlValue !== seenUrlValue.current;
    seenUrlValue.current = urlValue;
    const ownWrite = changed ? inFlight.current.indexOf(urlValue) : -1;
    if (ownWrite >= 0) {
      inFlight.current.splice(0, ownWrite + 1);
      return;
    }
    // Back, Forward or "clear filters": the address wins.
    if (changed || fromHistory.current) {
      fromHistory.current = false;
      inFlight.current = [];
      lastWritten.current = toUrlValue(urlValue);
      setText(urlValue);
      setIsTyping(false);
      return;
    }
    // Something else moved the address while this box's write was on its way.
    if (inFlight.current.length > 0) {
      inFlight.current = [lastWritten.current];
      onWriteRef.current(lastWritten.current);
    }
  }, [addressKey, urlValue, toUrlValue]);

  useEffect(() => {
    const timer = setTimeout(() => write(text), delayMs);
    return () => clearTimeout(timer);
  }, [text, delayMs, write]);

  /** The reader changed the box. */
  const type = useCallback((value: string) => {
    setText(value);
    setIsTyping(true);
  }, []);

  /** Set the box and the address at once (Enter, clear, a picked suggestion). */
  const commit = useCallback(
    (value: string) => {
      setText(value);
      write(value);
    },
    [write]
  );

  return { text, isTyping, containerRef, type, commit };
}

/**
 * One GET with a time limit. A failure names the address and the limit: the bare "This operation was aborted"
 * left no record of which page a release's site audit had been waiting on (31 Dec 2026).
 */
export async function timedGet(url, { timeoutMs, headers = {} } = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers });
    return { status: res.status, text: await res.text() };
  } catch (err) {
    const why = ctrl.signal.aborted ? `no answer within ${timeoutMs / 1000} s` : `${err.message}${err.cause ? ` (${err.cause.code ?? err.cause.message})` : ''}`;
    throw new Error(`${why}: ${url}`, { cause: err });
  } finally {
    clearTimeout(t);
  }
}

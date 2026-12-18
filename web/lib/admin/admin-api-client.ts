/**
 * Admin API Client
 *
 * Centralized utility for making authenticated API calls from admin pages.
 * Sends the admin session cookie (httpOnly, set by /api/admin/auth/login) with every call.
 */

interface ApiOptions extends RequestInit {
  headers?: Record<string, string>;
}

interface ApiResponse<T = any> {
  success: boolean;
  data?: T;
  error?: string;
  message?: string;
  [key: string]: any;
}


/**
 * Readable message for a failed admin call. The server sends `error` either as a string or as
 * `{ code, message, requestId }`; the request id is kept so a failure can be traced in the logs.
 */
export function adminErrorMessage(data: unknown, status: number): string {
  const body = (data && typeof data === 'object' ? data : {}) as Record<string, unknown>;
  const err = body.error;
  let text: string | undefined;
  let requestId: string | undefined;
  if (typeof err === 'string') text = err;
  else if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    if (typeof e.message === 'string') text = e.message;
    else if (typeof e.code === 'string') text = e.code;
    if (typeof e.requestId === 'string') requestId = e.requestId;
  }
  if (!text && typeof body.message === 'string') text = body.message;
  const base = text || `Request failed with status ${status}`;
  return requestId ? `${base} (request ${requestId})` : base;
}

/**
 * Make an authenticated API call to admin endpoints
 *
 * @param url - API endpoint URL (e.g., '/api/admin/protection/ipo/123')
 * @param options - Fetch options (method, body, headers, etc.)
 * @returns Parsed JSON response
 * @throws Error if token is missing or request fails
 */
export async function adminApiCall<T = any>(
  url: string,
  options: ApiOptions = {}
): Promise<ApiResponse<T>> {
  const headers = {
    'Content-Type': 'application/json',
    ...options.headers,
  };

  try {
    const response = await fetch(url, {
      credentials: 'same-origin',
      ...options,
      headers,
    });

    const data = await response.json();

    if (!response.ok) {
      throw new Error(adminErrorMessage(data, response.status));
    }

    return data;
  } catch (error) {
    // Re-throw with better error message
    if (error instanceof Error) {
      throw error;
    }
    throw new Error('Failed to make API request');
  }
}

/**
 * Convenience method for GET requests
 */
export async function adminGet<T = any>(url: string): Promise<ApiResponse<T>> {
  return adminApiCall<T>(url, { method: 'GET' });
}

/**
 * Convenience method for POST requests
 */
export async function adminPost<T = any>(
  url: string,
  body?: any
): Promise<ApiResponse<T>> {
  return adminApiCall<T>(url, {
    method: 'POST',
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * Convenience method for PATCH requests
 */
export async function adminPatch<T = any>(
  url: string,
  body?: any
): Promise<ApiResponse<T>> {
  return adminApiCall<T>(url, {
    method: 'PATCH',
    body: body ? JSON.stringify(body) : undefined,
  });
}

/**
 * Convenience method for DELETE requests
 */
export async function adminDelete<T = any>(url: string, body?: unknown): Promise<ApiResponse<T>> {
  return adminApiCall<T>(url, body === undefined ? { method: 'DELETE' } : { method: 'DELETE', body: JSON.stringify(body) });
}

/**
 * Make an authenticated fetch call (for non-JSON responses like file downloads)
 *
 * @param url - API endpoint URL
 * @param options - Fetch options
 * @returns Fetch Response object
 */
export async function adminFetch(url: string, options: ApiOptions = {}): Promise<Response> {
  const headers = {
    ...options.headers,
  };

  return fetch(url, {
    credentials: 'same-origin',
    ...options,
    headers,
  });
}

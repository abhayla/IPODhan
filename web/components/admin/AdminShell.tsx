'use client';

/**
 * The admin panel's chrome (top nav, phone nav toggle §9.2 item 21, sign-out). A client component
 * mounted ONLY by app/admin/(protected)/layout.tsx, after that server layout has verified the
 * session. This file is UI, not the security boundary: its client-side redirect is a convenience
 * for a session that ends while the page is open.
 */
import { useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import Link from 'next/link';
import { useAdminAuth } from '@/lib/context/AdminAuthContext';
import { AdminMobileNavToggle } from '@/components/admin/AdminMobileNavToggle';

export function AdminShell({ children }: { children: React.ReactNode }) {
  const router = useRouter();
  const pathname = usePathname();
  const { isAuthenticated, isLoading, logout, admin } = useAdminAuth();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) {
      router.push('/admin/login');
    }
  }, [isAuthenticated, isLoading, pathname, router]);

  // Show loading during authentication check
  if (isLoading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-900">
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-blue-500 border-t-transparent rounded-full animate-spin mx-auto mb-4"></div>
          <p className="text-gray-400">Loading...</p>
        </div>
      </div>
    );
  }

  // A session that ended after the server layout ran (logout, expiry): render nothing, the
  // effect above sends the browser to the login page.
  if (!isAuthenticated) {
    return null;
  }

  const navigation = [
    { name: 'Dashboard', href: '/admin', icon: '📊' },
    { name: 'Dynamic Admin', href: '/admin/dynamic/ipos/list', icon: '⚡' },
    { name: 'Overrides', href: '/admin/overrides', icon: '🔒' },
    { name: 'Rank rules', href: '/admin/rank-rules', icon: '📊' },
    { name: 'Held claims', href: '/admin/identity-holds', icon: '⏳' },
    { name: 'Refused values', href: '/admin/refused-values', icon: '🚫' },
    { name: 'Notifications', href: '/admin/notifications', icon: '🔔' },
    { name: 'Settings', href: '/admin/settings', icon: '⚙️' },
    { name: 'Audit Log', href: '/admin/audit', icon: '📜' },
    // Owner-only (OD-113); the API refuses non-owners with 403 regardless of this link.
    ...(admin?.isOwner ? [{ name: 'Accounts', href: '/admin/accounts', icon: '👤' }] : []),
  ];

  return (
    <div className="min-h-screen bg-gray-900">
      {/* Top Navigation Bar */}
      <nav className="bg-gray-800 border-b border-gray-700">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex justify-between items-center h-16">
            {/* Logo and Navigation */}
            <div className="flex items-center space-x-4 md:space-x-8 min-w-0">
              <Link href="/admin" className="flex items-center space-x-2 shrink-0">
                <span className="text-2xl font-bold text-white">IPODhan</span>
                <span className="px-2 py-1 bg-blue-600 text-xs font-semibold rounded text-white">
                  ADMIN
                </span>
              </Link>

              {/* Scrolls inside its own box: the links are wider than a tablet. */}
              <div className="hidden md:flex space-x-1 min-w-0 overflow-x-auto whitespace-nowrap">
                {navigation.map((item) => (
                  <Link
                    key={item.name}
                    href={item.href}
                    className={`flex shrink-0 items-center space-x-2 px-3 py-2 min-h-11 rounded-md text-sm font-medium transition-colors ${
                      pathname === item.href
                        ? 'bg-gray-700 text-white'
                        : 'text-gray-300 hover:bg-gray-700 hover:text-white'
                    }`}
                  >
                    <span>{item.icon}</span>
                    <span>{item.name}</span>
                  </Link>
                ))}
              </div>
            </div>

            {/* User Actions (desktop) */}
            <div className="hidden md:flex items-center space-x-4 shrink-0 whitespace-nowrap pl-4">
              {admin && (
                <span className="text-gray-300 text-sm" data-testid="admin-signed-in-as">
                  {admin.adminName}
                </span>
              )}
              <a
                href="/"
                target="_blank"
                rel="noopener noreferrer"
                className="text-gray-300 hover:text-white text-sm flex items-center space-x-1"
              >
                <span>🌐</span>
                <span>View Site</span>
              </a>

              <button
                onClick={async () => {
                  await logout();
                  router.push('/admin/login');
                }}
                className="px-4 py-2 bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-md transition-colors"
              >
                Logout
              </button>
            </div>

            {/* Phone toggle (§9.2 item 21, OD-115) */}
            <AdminMobileNavToggle navigation={navigation} pathname={pathname} />
          </div>
        </div>

        {/* Phone-only user actions, shown under the collapsed menu's own list */}
        <div className="md:hidden border-t border-gray-700 px-4 py-3 flex items-center justify-between">
          {admin && (
            <span className="text-gray-300 text-sm truncate" data-testid="admin-signed-in-as-mobile">
              {admin.adminName}
            </span>
          )}
          <div className="flex items-center space-x-3 shrink-0">
            <a
              href="/"
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center justify-center h-11 w-11 rounded-md text-gray-300 hover:bg-gray-700 hover:text-white"
              aria-label="View site"
            >
              🌐
            </a>
            <button
              onClick={async () => {
                await logout();
                router.push('/admin/login');
              }}
              className="px-3 py-2 min-h-[44px] bg-red-600 hover:bg-red-700 text-white text-sm font-medium rounded-md transition-colors"
            >
              Logout
            </button>
          </div>
        </div>
      </nav>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {children}
      </main>
    </div>
  );
}

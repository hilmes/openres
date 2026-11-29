import type { Metadata, Viewport } from 'next';
import { connection } from 'next/server';
import { PublicDemoProvider } from '@/components/openres/PublicDemo';
import { publicDemoMode } from '@/lib/openres/demo-mode';
import './globals.css';
export const metadata: Metadata = {
  title: 'OpenRes', description: 'Reservations and a restaurant floor desk.',
  referrer: 'no-referrer', robots: { index: false, follow: false },
  appleWebApp: { capable: true, title: 'OpenRes', statusBarStyle: 'black-translucent' },
};
export const viewport: Viewport = { colorScheme: 'dark', themeColor: '#141311', width: 'device-width', initialScale: 1, maximumScale: 5, userScalable: true };
export default async function Layout({ children }: { children: React.ReactNode }) {
  await connection();
  return (
    <html lang="en">
      <body>
        {publicDemoMode() ? (
          <PublicDemoProvider>
            <div className="public-demo-banner">
              Public demo · Synthetic reservations · Resets every hour · No email or payments
            </div>
            {children}
          </PublicDemoProvider>
        ) : children}
      </body>
    </html>
  );
}

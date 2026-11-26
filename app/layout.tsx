import type { Metadata } from 'next';
import './globals.css';

export const metadata: Metadata = {
  title: 'KOSPI Trader',
  description: 'Live KOSPI scanner: daily/weekly 9 EMA confluence with 5m/10m pullback entries',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

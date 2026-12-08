export const metadata = {
  title: 'SIM SARPRAS DIGITAL — SARPRAS ABSW',
  description: 'Sistem Informasi Manajemen Sarana & Prasarana SMAIT As-Syifa Boarding School Wanareja',
  icons: {
    icon: '/favicon.png',
    shortcut: '/favicon.png',
    apple: '/favicon.png',
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}

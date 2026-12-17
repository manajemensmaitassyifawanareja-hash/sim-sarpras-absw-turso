export const metadata = {
  title: 'SIM SARPRAS DIGITAL — SARPRAS ABSW',
  description: 'Sistem Informasi Manajemen Sarana & Prasarana SMAIT As-Syifa Boarding School Wanareja',
  icons: {
    icon: '/api/favicon',
    shortcut: '/api/favicon',
    apple: '/api/favicon',
  },
};

export default function RootLayout({ children }) {
  return (
    <html lang="id">
      <body>{children}</body>
    </html>
  );
}

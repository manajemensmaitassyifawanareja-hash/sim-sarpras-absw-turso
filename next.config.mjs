/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: false,
  async rewrites() {
    return [
      { source: '/', destination: '/app.html' }
    ];
  },
  async headers() {
    return [
      {
        source: '/:file(logo-sarpras.png|favicon.png|kop-header.png|kop-header.jpg)',
        headers: [
          { key: 'Cache-Control', value: 'public, max-age=604800, stale-while-revalidate=86400' }
        ]
      }
    ];
  }
};

export default nextConfig;

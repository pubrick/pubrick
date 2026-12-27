import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

// All browser API calls stay first-party; Next proxies them to the NestJS api.
const apiInternalUrl = process.env.API_INTERNAL_URL ?? "http://localhost:3001";

const nextConfig: NextConfig = {
  output: "standalone",
  async headers() {
    return [
      {
        source: "/:locale/review/:token",
        headers: [
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "X-Frame-Options", value: "DENY" },
        ],
      },
    ];
  },
  async rewrites() {
    // The dynamic Next handlers stream large renders beyond the standard rewrite timeout.
    // Keep ordinary API paths ahead of the locale page catch-all.
    const streamingRoutes = [
      "content/[^/]+/client-review-week(?:/refresh)?",
      "content/[^/]+/adaptations/[^/]+/instagram/(?:carousel|reel)",
      "content/[^/]+/instagram-studio/(?:reel|stories)/export",
    ].join("|");
    return [
      {
        source: `/api/:path((?!(?:${streamingRoutes})/?$).*)`,
        destination: `${apiInternalUrl}/api/:path`,
      },
    ];
  },
};

export default withNextIntl(nextConfig);

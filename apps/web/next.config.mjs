/** @type {import("next").NextConfig} */
const nextConfig = {
  // URLs may contain share/download credentials, and browser errors may
  // include the current hash. Do not forward either to server logs.
  logging: { incomingRequests: false, browserToTerminal: false },
  transpilePackages: [
    "@buildurprofile/contracts",
    "@buildurprofile/skills",
    "@buildurprofile/storage"
  ],
  serverExternalPackages: ["alipay-sdk", "image-size", "subset-font", "pg"],
  async headers() {
    return [{ source: "/share/:token", headers: [
      { key: "Referrer-Policy", value: "no-referrer" },
      { key: "Cache-Control", value: "private, no-store" }
    ] }];
  },
  async rewrites() {
    return [
      {
        source: "/_internal/agent/:path*",
        destination: "/api/_internal/agent/:path*"
      }
    ];
  }
};

export default nextConfig;

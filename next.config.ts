import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The three old create-bill pages are gone; a bookmark to one opens the new
  // screen with the same way of splitting selected.
  async redirects() {
    return [
      { source: "/open-bill/create-equal", destination: "/open-bill/new?type=equal", permanent: false },
      { source: "/open-bill/create-percent", destination: "/open-bill/new?type=percentage", permanent: false },
      { source: "/open-bill/create-separated", destination: "/open-bill/new?type=personal", permanent: false },
    ];
  },
};

export default nextConfig;

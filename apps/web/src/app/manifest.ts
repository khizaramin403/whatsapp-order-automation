import type { MetadataRoute } from "next";
import { BRAND_NAME } from "@/config/brand";

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND_NAME,
    short_name: BRAND_NAME,
    description: "Operations dashboard for WhatsApp order automation",
    start_url: "/orders",
    display: "standalone",
    background_color: "#F7F7F7",
    theme_color: "#10202D",
    icons: [
      {
        src: "/icons/icon-192.png",
        sizes: "192x192",
        type: "image/png",
      },
      {
        src: "/icons/icon-512.png",
        sizes: "512x512",
        type: "image/png",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

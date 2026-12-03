import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { notionLiteApiPlugin } from "./server/vite-dev-plugin";

export default defineConfig(({ mode }) => ({
  plugins: [
    react(),
    notionLiteApiPlugin(),
    mode === "demo" && {
      name: "demo-without-install-manifest",
      // The showcase is a hosted subpath. The root-scoped install manifest belongs to the PWA build.
      transformIndexHtml: (html) => html.replace(/^ *<link rel="manifest"[^>]+>\r?\n/m, ""),
    },
  ],
  build: { outDir: "dist" },
  base: mode === "demo" ? "/notion-lite/" : "/",
  define: mode === "demo" ? { "import.meta.env.VITE_DEMO_ONLY": JSON.stringify("true") } : undefined,
}));

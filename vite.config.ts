import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { notionLiteApiPlugin } from "./server/vite-dev-plugin";

export default defineConfig({
  plugins: [react(), notionLiteApiPlugin()],
  build: { outDir: "dist" },
});

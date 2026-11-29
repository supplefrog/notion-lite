import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: "node",
          environment: "node",
          include: ["tests/{shared,server}/**/*.{test,spec}.{ts,tsx}"],
        },
      },
      {
        test: {
          name: "client",
          environment: "jsdom",
          include: ["tests/client/**/*.{test,spec}.{ts,tsx}"],
        },
      },
    ],
  },
});

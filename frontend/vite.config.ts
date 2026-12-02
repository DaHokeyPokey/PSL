import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules")) {
            if (id.includes("react-router")) {
              return "router";
            }

            if (id.includes("lucide-react")) {
              return "icons";
            }

            if (id.includes("react-dom") || id.includes("/react/") || id.includes("\\react\\")) {
              return "react-core";
            }

            return "vendor";
          }
        }
      }
    }
  },
  server: {
    proxy: {
      "/api/v1": {
        changeOrigin: false,
        target: "http://127.0.0.1:8000"
      }
    }
  },
  test: {
    environment: "jsdom",
    // Times show in the browser's zone, so pin it; a test that needs another zone sets process.env.TZ itself.
    env: { TZ: "America/New_York" },
    globals: true,
    setupFiles: ["tests/setup.ts"],
    exclude: ["e2e/**", "**/node_modules/**", "**/dist/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "json-summary", "json", "html", "lcov"],
      reportsDirectory: "coverage",
      include: ["src/**/*.{ts,tsx}"],
      exclude: ["src/api/generated/**", "src/vite-env.d.ts"]
    }
  }
});

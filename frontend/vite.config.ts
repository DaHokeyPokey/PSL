import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";

export default defineConfig({
  plugins: [react()],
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
    globals: true
  }
});

import { defineConfig } from "vitest/config";
import path from "path";

// D1's real-module test drives the shipped trigger-projection claim against a real PostgreSQL
// server. It creates and drops its own disposable DATABASE, so it is kept out of the default
// sweep: point NATIVE_POSTGRES_URL at a server where that is acceptable, never a shared one.
// The suite fails loudly when the variable is missing rather than skipping.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["tests/integration/trigger-projection-cas-native.test.ts"],
    globals: false,
    setupFiles: ["tests/helpers/server-only-setup.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});

import { defineConfig } from "vitest/config";
import path from "path";

// The D5 rollback gate suite drives the real rollback executor, including a genuine destructive
// `--execute` against PostgreSQL. It is deliberately kept out of the default run and off any
// shared database: point DISPOSABLE_POSTGRES_URL at a newly created, throwaway database.
// The suite fails loudly when that variable is missing rather than skipping.
export default defineConfig({
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["tests/integration/rollback-command-gate.test.ts"],
    globals: false,
    setupFiles: ["tests/helpers/server-only-setup.ts"],
  },
  resolve: {
    alias: {
      "@": path.resolve(__dirname, "."),
    },
  },
});

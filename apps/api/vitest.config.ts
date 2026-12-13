import swc from "unplugin-swc";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: { globalSetup: ["./src/test-setup.ts"], environment: "node", testTimeout: 30000, hookTimeout: 30000, fileParallelism: false },
});

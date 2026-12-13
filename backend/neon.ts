import { defineConfig } from "@neon/config/v1";

export default defineConfig({
  auth: true,
  functions: {
    sync: {
      name: "RustPad Sync API",
      source: "src/index.ts",
    },
  },
});

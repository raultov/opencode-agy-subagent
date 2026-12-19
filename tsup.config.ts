import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts", "src/follow-cli.ts"],
  format: ["esm"],
  target: "node18",
  clean: true,
  dts: true,
  noExternal: [/(.*)/],
  outDir: "dist",
});

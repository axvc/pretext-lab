import { defineConfig } from "astro/config";
import react from "@astrojs/react";
import mdx from "@astrojs/mdx";
import tailwindcss from "@tailwindcss/vite";

const benchBuild = process.env.BENCH_BUILD === "1";

export default defineConfig({
  output: "static",
  outDir: benchBuild ? "./dist-bench" : "./dist",
  integrations: [react(), mdx()],
  vite: {
    plugins: [tailwindcss()],
    // Bench preview must not silently fall through to another port when 4321 is busy.
    ...(benchBuild ? { preview: { strictPort: true } } : {}),
  },
});

import { defineCollection, z } from "astro:content";
import { glob } from "astro/loaders";
import { RunRecordSchema } from "./lib/results/schema";

const experiments = defineCollection({
  loader: glob({
    pattern: "**/*.{md,mdx}",
    base: "./src/content/experiments",
  }),
  schema: z.object({
    title: z.string(),
    summary: z.string(),
    order: z.number(),
    status: z.enum(["draft", "published", "planned"]),
    apis: z.array(z.string()),
    publishedDate: z.string().optional(),
    quote: z.string().optional(),
    detail: z.string().optional(),
  }),
});

// Committed run records. An invalid file under results/runs/ fails `astro build` and `astro check`.
const runs = defineCollection({
  loader: glob({ pattern: "**/*.json", base: "./results/runs" }),
  schema: RunRecordSchema,
});

export const collections = { experiments, runs };

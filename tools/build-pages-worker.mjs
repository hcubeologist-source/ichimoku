// Bundles the Hono Worker into apps/web/dist/_worker.js (Cloudflare Pages "advanced mode") and limits it to /api/*.
// Static files are then served straight from Pages (free, fast); only API calls invoke the Worker.
import { build } from 'esbuild';
import { writeFileSync } from 'node:fs';

const out = 'apps/web/dist';
await build({
  entryPoints: ['apps/worker/src/index.ts'],
  outfile: `${out}/_worker.js`,
  bundle: true,
  format: 'esm',
  platform: 'neutral',
  mainFields: ['module', 'main'],
  conditions: ['worker', 'browser'],
  target: 'es2022',
  minify: true,
  legalComments: 'none',
});
writeFileSync(`${out}/_routes.json`, JSON.stringify({ version: 1, include: ['/api/*'], exclude: [] }));
console.log('built _worker.js and _routes.json');

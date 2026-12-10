// Bundles the local (stdio) MCP server into one file Node can run with no install step:
//   node packages/mcp/dist/ichimoku-mcp.mjs
import { build } from 'esbuild';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await build({
  entryPoints: [`${root}packages/mcp/src/stdio.ts`],
  outfile: `${root}packages/mcp/dist/ichimoku-mcp.mjs`,
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  legalComments: 'none',
});
console.log('built packages/mcp/dist/ichimoku-mcp.mjs');

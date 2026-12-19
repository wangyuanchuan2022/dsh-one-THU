import { randomUUID } from 'node:crypto'
import { build } from 'esbuild'
import { mkdir, mkdtemp, unlink } from 'node:fs/promises'
await mkdir('.smoke', { recursive: true })
// Never discover the user's saved campus profile during offline unit tests.
process.env.DSH_HOME = await mkdtemp(new URL('../.smoke/empty-', import.meta.url))
// A second build in the same process must not reuse the first ESM cache entry.
const outfile = '.smoke/runtime-' + randomUUID() + '.mjs'
await build({
  stdin: {
    contents: [
      'ratings',
      'shared',
      'facts',
      'input',
      'board',
      'index',
      'reservations',
      'courses',
      'campus',
      'read-tools',
      'capabilities',
      'week',
      'portal',
      'handoff',
      'windows-login',
      'directory',
      'directory-host',
      'info-catalog',
      'records',
      'record-types',
      'record-pages',
      'service-rules',
      'study-records',
      'curriculum',
      'catalog',
      'school',
      'venues',
      'sports-page',
      'webvpn',
    ]
      .map((n) => "export * from './src/" + n + ".ts'")
      .join('\n'),
    resolveDir: process.cwd(),
  },
  platform: 'node',
  format: 'esm',
  bundle: true,
  packages: 'external',
  outfile,
  define: { 'import.meta.url': JSON.stringify(new URL('../dist/index.js', import.meta.url).href) },
})
export const lib = await import('../' + outfile).finally(() => unlink(outfile))

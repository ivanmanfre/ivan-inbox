// The edge functions have two kinds of test files. One rule splits them, so a new file always runs in exactly one place:
// a test under supabase/ that imports vitest runs in Vitest, and every other one runs in Deno.
//   npm run test:deno
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')

/** Paths, from the repo root, of the tests that Deno runs. */
export function denoTests() {
  return readdirSync(resolve(root, 'supabase'), { recursive: true, encoding: 'utf8' })
    .filter(file => /\.(test|spec)\.tsx?$/.test(file))
    .map(file => `supabase/${file.replaceAll('\\', '/')}`)
    .filter(file => !/from\s+['"]vitest['"]/.test(readFileSync(resolve(root, file), 'utf8')))
    .sort()
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // --allow-env: some tests set a made-up address before they load the code. Nothing else is allowed, so no test can
  // reach the network.
  const run = spawnSync('deno', ['test', '--no-lock', '--no-prompt', '--allow-env', ...denoTests()], { cwd: root, stdio: 'inherit' })
  if (run.error) console.error(`Deno did not start (${run.error.message}). Install it from https://deno.com, or run: npx -y deno@2 --version`)
  process.exit(run.status ?? 1)
}

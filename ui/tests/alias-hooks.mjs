// Resolves the dashboard's `@/…` alias (vite.config.ts, tsconfig.app.json) to `src/…` so a test can
// import a module that uses it, such as `src/lib/api.ts`, under Node's own runner with no bundler.
// Registered by the test that needs it (`module.register`), never globally.
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const SRC = new URL('../src/', import.meta.url)

export async function resolve(specifier, context, next) {
  if (!specifier.startsWith('@/')) return next(specifier, context)
  const base = new URL(specifier.slice(2), SRC)
  for (const candidate of [base.href, `${base.href}.ts`, `${base.href}.tsx`, `${base.href}/index.ts`]) {
    const url = new URL(candidate)
    if (existsSync(fileURLToPath(url)) && !url.pathname.endsWith('/')) return next(url.href, context)
  }
  throw new Error(`alias-hooks: cannot resolve ${specifier}`)
}

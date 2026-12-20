import { existsSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { type Registry, RegistryError, createRegistry } from './registry.js'
import type { ModuleDescriptor } from './types.js'

export interface LoadOptions {
  dir?: URL | string
  importModule?: (fileUrl: string) => Promise<unknown>
  listFiles?: (dir: string) => string[]
}

export const DEFAULT_CATALOG_DIR = new URL('../catalog/', import.meta.url)

const isModuleFile = (f: string) => /\.(js|ts)$/.test(f) && !/\.d\.ts$/.test(f) && !/\.spec\./.test(f) && !/^[_.]/.test(f)

/**
 * Scans `dir` for *.js / *.ts files; each default-exports a ModuleDescriptor.
 * The directory is trusted operator configuration: the loader executes what it imports.
 */
export async function loadDescriptors(opts: LoadOptions = {}): Promise<ModuleDescriptor[]> {
  const explicit = opts.dir !== undefined
  const dir = fileURLToPath(opts.dir ?? DEFAULT_CATALOG_DIR)
  if (!existsSync(dir)) {
    if (explicit) throw new RegistryError([{ file: dir, message: 'catalog directory does not exist' }])
    return []
  }
  const files = (opts.listFiles ?? ((d) => readdirSync(d)))(dir).filter(isModuleFile).sort()
  const doImport = opts.importModule ?? ((u: string) => import(u))
  const out: ModuleDescriptor[] = []
  const problems: { file: string; message: string }[] = []
  for (const f of files) {
    try {
      const mod = (await doImport(pathToFileURL(join(dir, f)).href)) as { default?: ModuleDescriptor }
      if (!mod?.default || typeof mod.default !== 'object') problems.push({ file: f, message: 'file must default-export a module descriptor' })
      else out.push(mod.default)
    } catch (e) {
      problems.push({ file: f, message: `import failed: ${e instanceof Error ? e.message : String(e)}` })
    }
  }
  if (problems.length) throw new RegistryError(problems)
  return out
}

export async function loadRegistry(opts: LoadOptions = {}): Promise<Registry> {
  return createRegistry(await loadDescriptors(opts))
}

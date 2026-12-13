// Portable Python test runner.
// Prefers the interpreter the app runs its API with (the app venv), then the
// api/.venv from README step 2, then any python3/python on PATH. Same order as
// electron/main/python-bridge.ts and tools/modly-cli/agent.py.
// Forwards unittest's exit code.
import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { pathToFileURL, fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'
import { homedir } from 'node:os'

// ── Path helpers (pure, so scripts/run-pytests.test.mjs can check every platform) ──

/** Electron's userData folder for Modly, where settings.json and the venv live. */
export function userDataDir(platform, env = process.env, home = homedir()) {
  if (platform === 'win32') {
    return join(env.APPDATA || join(home, 'AppData', 'Roaming'), 'Modly')
  }
  if (platform === 'darwin') {
    return join(home, 'Library', 'Application Support', 'Modly')
  }
  return join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Modly')
}

/** dependenciesDir from settings.json, else <userData>/dependencies (the app default). */
export function readDependenciesDir(userData, readFile = readFileSync) {
  try {
    const settings = JSON.parse(readFile(join(userData, 'settings.json'), 'utf-8'))
    if (typeof settings.dependenciesDir === 'string' && settings.dependenciesDir) {
      return settings.dependenciesDir
    }
  } catch { /* no settings file yet: use the default */ }
  return join(userData, 'dependencies')
}

export function venvPython(venvDir, platform) {
  return platform === 'win32' ? join(venvDir, 'Scripts', 'python.exe') : join(venvDir, 'bin', 'python')
}

/** Where the app puts its venv: dependenciesDir/venv on Windows, userData/venv elsewhere
 *  (electron/main/python-setup.ts getVenvDir). */
export function appVenvDir(platform, userData, dependenciesDir) {
  return platform === 'win32' ? join(dependenciesDir, 'venv') : join(userData, 'venv')
}

// ── Runner ────────────────────────────────────────────────────────────────────

const apiDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'api')

function works({ cmd, prefix = [] }, extra = []) {
  try {
    const r = spawnSync(cmd, [...prefix, ...extra], { stdio: 'ignore' })
    return r.status === 0
  } catch {
    return false
  }
}

function main() {
  const platform = process.platform
  const userData = userDataDir(platform)

  const candidates = [
    { label: 'app venv', cmd: venvPython(appVenvDir(platform, userData, readDependenciesDir(userData)), platform), prefix: [], venv: true },
    { label: 'api/.venv', cmd: venvPython(join(apiDir, '.venv'), platform), prefix: [], venv: true },
    { label: 'python3', cmd: 'python3', prefix: [], venv: false },
    { label: 'python', cmd: 'python', prefix: [], venv: false },
    { label: 'py -3', cmd: 'py', prefix: ['-3'], venv: false },
  ]

  // A venv counts only if its Python can import the API packages, so a half-built
  // venv falls through to the next candidate instead of failing every test.
  const usable = (candidate) => {
    if (candidate.venv) {
      if (!existsSync(candidate.cmd)) return false
      if (!works(candidate, ['--version'])) return false
      return works(candidate, ['-c', 'import fastapi, httpx, numpy'])
    }
    return works(candidate, ['--version'])
  }

  const found = candidates.find(usable)
  if (!found) {
    console.error(
      '[run-pytests] No usable Python found. Tried the app venv, api/.venv, python3, python and py -3.\n' +
      '[run-pytests] Run "npm run dev" once, or set up api/.venv as in the README.'
    )
    process.exit(1)
  }

  console.log(`[run-pytests] Using ${found.label}: ${found.cmd}`)

  const result = spawnSync(found.cmd, [...found.prefix, '-m', 'unittest', 'discover', '-s', 'tests'], {
    cwd: apiDir,
    stdio: 'inherit',
  })
  process.exit(result.status ?? 1)
}

// Run only when this file is executed, not when a test imports its helpers.
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main()
}

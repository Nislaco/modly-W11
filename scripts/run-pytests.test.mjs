import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { userDataDir, readDependenciesDir, venvPython, appVenvDir } from './run-pytests.mjs'

// The app keeps its venv in different places per platform
// (electron/main/python-setup.ts getVenvDir).

test('Windows: userData is APPDATA/Modly', () => {
  const env = { APPDATA: join('C:', 'Users', 'u', 'AppData', 'Roaming') }
  assert.equal(userDataDir('win32', env, join('C:', 'Users', 'u')), join(env.APPDATA, 'Modly'))
})

test('Windows: venv lives under dependenciesDir, not userData', () => {
  const userData = join('C:', 'Users', 'u', 'AppData', 'Roaming', 'Modly')
  const deps = join('E:', 'moldy', 'dependencies')
  const venv = appVenvDir('win32', userData, deps)
  assert.equal(venv, join(deps, 'venv'))
  assert.equal(venvPython(venv, 'win32'), join(deps, 'venv', 'Scripts', 'python.exe'))
})

test('Linux: userData is XDG_CONFIG_HOME/Modly, venv sits inside it', () => {
  const env = { XDG_CONFIG_HOME: join('/home', 'u', '.config') }
  const userData = userDataDir('linux', env, join('/home', 'u'))
  assert.equal(userData, join('/home', 'u', '.config', 'Modly'))
  const venv = appVenvDir('linux', userData, join(userData, 'dependencies'))
  assert.equal(venv, join(userData, 'venv'))
  assert.equal(venvPython(venv, 'linux'), join(userData, 'venv', 'bin', 'python'))
})

test('Linux: an empty XDG_CONFIG_HOME falls back to ~/.config', () => {
  assert.equal(
    userDataDir('linux', {}, join('/home', 'u')),
    join('/home', 'u', '.config', 'Modly')
  )
})

test('macOS: userData is Application Support, venv sits inside it', () => {
  const home = join('/Users', 'u')
  const userData = userDataDir('darwin', {}, home)
  assert.equal(userData, join(home, 'Library', 'Application Support', 'Modly'))
  const venv = appVenvDir('darwin', userData, join(userData, 'dependencies'))
  assert.equal(venv, join(userData, 'venv'))
  assert.equal(venvPython(venv, 'darwin'), join(userData, 'venv', 'bin', 'python'))
})

test('dependenciesDir comes from settings.json when it is set', () => {
  const userData = join('/home', 'u', '.config', 'Modly')
  const readFile = () => JSON.stringify({ dependenciesDir: join('/data', 'modly-deps') })
  assert.equal(readDependenciesDir(userData, readFile), join('/data', 'modly-deps'))
})

test('dependenciesDir falls back to userData/dependencies without settings.json', () => {
  const userData = join('/home', 'u', '.config', 'Modly')
  const readFile = () => { throw new Error('ENOENT') }
  assert.equal(readDependenciesDir(userData, readFile), join(userData, 'dependencies'))
})

test('a settings.json without dependenciesDir uses the default', () => {
  const userData = join('/home', 'u', '.config', 'Modly')
  const readFile = () => JSON.stringify({ modelsDir: join('/m', 'models') })
  assert.equal(readDependenciesDir(userData, readFile), join(userData, 'dependencies'))
})

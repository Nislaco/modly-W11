import test from 'node:test'
import assert from 'node:assert/strict'
import { build } from 'esbuild'
import { createRequire } from 'node:module'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// Bundle the workflow run store with stub stores so a running generation can be
// driven without Electron or the backend.
const dir = mkdtempSync(join(tmpdir(), 'modly-run-warnings-'))
const stub = (name, source) => { const path = join(dir, name); writeFileSync(path, source); return path }
const appStoreStub = stub('app.ts', `
export const appState: any = { apiUrl: 'http://modly.test', currentJob: null,
 setCurrentJob(value: any) { this.currentJob = value },
 updateCurrentJob(value: any) { this.currentJob = { ...(this.currentJob ?? {}), ...value } } }
export const useAppStore: any = (selector: any) => selector(appState)
useAppStore.getState = () => appState
`)
const axiosStub = stub('axios.ts', `const axios: any = { create: () => (globalThis as any).__warningClient }; export default axios; export type AxiosInstance = any`)
const extStub = stub('ext.ts', `export const getWorkflowExtension = (id: string, all: any[]) => all.find((value) => value.id === id); export type WorkflowExtension = any`)
const notifyStub = stub('notify.ts', `export const showCompletionNotification = async () => {}; export const showRunErrorNotification = async () => {}`)
const aliases = new Map([
  ['axios', axiosStub], ['@shared/stores/appStore', appStoreStub],
  ['./mockExtensions', extStub], ['@shared/utils/notification', notifyStub],
])
const outfile = join(dir, 'store.cjs')
writeFileSync(outfile, (await build({
  entryPoints: [resolve('src/areas/workflows/workflowRunStore.ts')], bundle: true,
  platform: 'node', format: 'cjs', write: false,
  plugins: [{ name: 'aliases', setup(build) { build.onResolve({ filter: /.*/ }, (args) => aliases.has(args.path) ? { path: aliases.get(args.path) } : null) } }],
})).outputFiles[0].text)
const { useWorkflowRunStore } = createRequire(import.meta.url)(outfile)

const WARNING = 'View preflight warning: views differ in size (view 1 is 1024x1024, view 2 is 1280x1024); '
  + 'all views must have the same width and height'

test('a warning in the recorded steps stays while a later step is the current one', async () => {
  globalThis.window = { electron: {
    settings: { get: async () => ({ workspaceDir: '/workspace' }) },
    fs: {
      deleteDirectory: async () => ({ success: true }),
      readFileBase64: async () => 'iVBORw0KGgo=',
    },
  } }
  let statusCalls = 0
  let duringRun = null
  globalThis.__warningClient = {
    post: async () => ({ data: { job_id: 'gen-job' } }),
    put: async () => ({ data: {} }),
    get: async (url) => {
      if (url === '/workflow-runs/gen-job') {
        return { data: { steps: [
          { name: 'Loading Multi-Image to 3D…', status: 'done' },
          { name: WARNING, status: 'done' },
          { name: 'Generating mesh…', status: 'running' },
        ] } }
      }
      if (url === '/generate/status/gen-job') {
        statusCalls++
        if (statusCalls === 1) {
          // The live step is already a later label, not the warning.
          return { data: { status: 'running', progress: 5, step: 'Generating mesh…' } }
        }
        // Still running between the two polls: the warning must be visible now.
        duringRun = { ...useWorkflowRunStore.getState().runState }
        return { data: { status: 'done', progress: 100, output_url: '/workspace/Workflows/out.glb' } }
      }
      throw new Error(`unexpected GET ${url}`)
    },
  }
  const workflow = {
    id: 'wf', name: 'Size probe', description: '', createdAt: '', updatedAt: '',
    nodes: [
      { id: 'src', type: 'imageNode', position: { x: 0, y: 0 }, data: { enabled: true, params: { filePath: '/workspace/in.png' } } },
      { id: 'model', type: 'extensionNode', position: { x: 1, y: 0 }, data: { enabled: true, extensionId: 'pixal3d/generate-mv', params: {} } },
    ],
    edges: [{ id: 'e', source: 'src', target: 'model' }],
  }
  const extension = {
    id: 'pixal3d/generate-mv', name: 'Multi-Image to 3D', type: 'model',
    input: 'image', output: 'mesh', params: [],
  }

  await useWorkflowRunStore.getState().run(workflow, [extension])

  assert.ok(statusCalls >= 2, 'the run polled the generation status more than once')
  assert.ok(duringRun, 'the run was observed between two status polls')
  assert.equal(duringRun.status, 'running')
  assert.equal(duringRun.blockStep, 'Generating mesh…')
  assert.deepEqual(duringRun.warnings, [WARNING])
})

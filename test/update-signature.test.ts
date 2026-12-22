import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

type SignatureVerifier = (publisherNames: string[], file: string) => Promise<string | null>

const mocks = vi.hoisted(() => {
  class FakeNsisUpdater {
    autoDownload = true
    allowDowngrade = true
    allowPrerelease = true
    autoInstallOnAppQuit = true
    verifyUpdateCodeSignature: SignatureVerifier
    on = vi.fn()
    checkForUpdates = vi.fn(async () => {})
    downloadUpdate = vi.fn(async () => {})
    quitAndInstall = vi.fn()

    constructor() {
      // The stock electron-updater verifier: an unsigned installer comes back
      // as a failure string, which is what blocks the install.
      this.verifyUpdateCodeSignature = async () =>
        'publisherNames: Beijing Shuju Xiangsu Intelligence Technology Co., Ltd., raw info: unsigned'
    }
  }

  const updater: FakeNsisUpdater | Record<string, unknown> = new FakeNsisUpdater()
  return { FakeNsisUpdater, updater, userData: '' }
})

vi.mock('electron-updater', () => ({
  default: { autoUpdater: mocks.updater, NsisUpdater: mocks.FakeNsisUpdater }
}))
vi.mock('electron', () => ({
  app: {
    isPackaged: true,
    getVersion: () => '1.0.4',
    getPath: () => mocks.userData,
    isReady: () => true
  },
  BrowserWindow: { getAllWindows: () => [] },
  powerMonitor: { on: vi.fn(), removeListener: vi.fn() },
  ipcMain: { handle: vi.fn() }
}))
vi.mock('../src/main/update/update-policy', async (importOriginal) => ({
  ...await importOriginal<object>(),
  supportsAutoUpdates: () => true
}))

let manager: typeof import('../src/main/update/update-manager')

beforeEach(async () => {
  vi.useFakeTimers()
  vi.resetModules()
  vi.resetAllMocks()
  mocks.updater = new mocks.FakeNsisUpdater()
  mocks.userData = await mkdtemp(join(tmpdir(), 'bisheng-update-signature-'))
  manager = await import('../src/main/update/update-manager')
})

afterEach(async () => {
  manager.stopUpdateManager()
  vi.useRealTimers()
  await rm(mocks.userData, { recursive: true, force: true })
})

it('accepts an update that carries no Authenticode signature', async () => {
  manager.startUpdateManager({ prepareToInstall: async () => {} })

  const updater = mocks.updater
  if (!(updater instanceof mocks.FakeNsisUpdater)) {
    throw new Error('the windows updater is not in place')
  }

  const verdict = await updater.verifyUpdateCodeSignature(
    ['Beijing Shuju Xiangsu Intelligence Technology Co., Ltd.'],
    'C:\\Temp\\bisheng-windows-x64-setup.exe'
  )

  expect(verdict).toBeNull()
})

it('leaves an updater that is not the Windows installer updater untouched', async () => {
  const original = async () => 'publisherNames: untouched'
  mocks.updater = {
    autoDownload: true,
    allowDowngrade: true,
    allowPrerelease: true,
    autoInstallOnAppQuit: true,
    verifyUpdateCodeSignature: original,
    on: vi.fn(),
    checkForUpdates: vi.fn(async () => {}),
    downloadUpdate: vi.fn(async () => {}),
    quitAndInstall: vi.fn()
  }
  vi.resetModules()
  manager = await import('../src/main/update/update-manager')

  manager.startUpdateManager({ prepareToInstall: async () => {} })

  const updater = mocks.updater
  expect(updater.verifyUpdateCodeSignature).toBe(original)
})

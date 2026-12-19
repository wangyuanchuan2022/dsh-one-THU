import { setTimeout as delay } from 'node:timers/promises'
import type { Portal } from './portal.ts'

// Decode the untrusted PNG in Chromium. WinRT receives only a bounded Gray8
// raster, never a URL, markup, credentials or a compressed file.
export async function localNewsOCR(portal: Portal, png: string, signal: AbortSignal) {
  if (
    process.platform !== 'win32' ||
    png.length > 2 * 1024 * 1024 ||
    !/^data:image\/png;base64,[a-z0-9+/]+={0,2}$/i.test(png)
  )
    return
  const header = Buffer.from(png.slice(22, 54), 'base64')
  if (header.length !== 24 || header.toString('hex', 0, 16) !== '89504e470d0a1a0a0000000d49484452') return
  const width = header.readUInt32BE(16),
    height = header.readUInt32BE(20)
  if (!width || !height || width * height > 4_000_000 || Math.max(width, height) > 4000) return
  const raster = await portal.readWindow(signal, (page) =>
    page.evaluate(
      async ({ png, width, height }) => {
        if (location.href !== 'about:blank') return
        const bytes = Uint8Array.from(atob(png.slice(22)), (c) => c.charCodeAt(0))
        const image = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
        try {
          if (image.width !== width || image.height !== height) return
          const scale = Math.max(width, height) <= 1000 ? 2 : 1
          const w = width * scale,
            h = height * scale
          const canvas = new OffscreenCanvas(w, h)
          const ctx = canvas.getContext('2d')!
          ctx.fillStyle = 'white'
          ctx.fillRect(0, 0, w, h)
          ctx.drawImage(image, 0, 0, w, h)
          const pixels = ctx.getImageData(0, 0, w, h).data
          const gray = new Uint8Array(w * h)
          for (let i = 0; i < gray.length; i++)
            gray[i] = (pixels[i * 4] * 77 + pixels[i * 4 + 1] * 150 + pixels[i * 4 + 2] * 29) >> 8
          let binary = ''
          for (let i = 0; i < gray.length; i += 16384)
            binary += String.fromCharCode(...gray.subarray(i, i + 16384))
          return { w, h, gray: btoa(binary) }
        } finally {
          image.close()
        }
      },
      { png, width, height },
    ),
  )
  if (!raster) return
  const pixels = Buffer.from(raster.gray, 'base64')
  if (pixels.length !== raster.w * raster.h || pixels.length > 4_000_000) return
  const recognize = await (bindings ??= windowsOCR())
  return recognize(pixels, raster.w, raster.h, signal)
}

// Interface IDs and slot numbers are from Windows.*.winmd. Use the existing
// optional Windows binding. COM references and HSTRINGs stay on this thread.
let bindings: ReturnType<typeof windowsOCR> | undefined
async function windowsOCR() {
  const { default: k } = await import('koffi')
  const win = k.load('combase.dll')
  const initialize = win.func('int __stdcall RoInitialize(uint)')
  const uninitialize = win.func('void __stdcall RoUninitialize()')
  const factory = win.func('int __stdcall RoGetActivationFactory(void *, void *, void *)')
  const activate = win.func('int __stdcall RoActivateInstance(void *, void *)')
  const create = win.func('int __stdcall WindowsCreateString(str16, uint, void *)')
  const destroy = win.func('int __stdcall WindowsDeleteString(void *)')
  const string = win.func('void * __stdcall WindowsGetStringRawBuffer(void *, void *)')
  const iidFromString = k.load('ole32.dll').func('int __stdcall IIDFromString(str16, void *)')
  const prototypes = new Map<string, ReturnType<typeof k.proto>>()
  const ptr = 'void *'
  const size = k.sizeof(ptr)
  const check = (hr: number) => {
    if (hr < 0) throw Error('Windows OCR unavailable')
  }
  function iid(id: string) {
    const value = Buffer.alloc(16)
    check(iidFromString('{' + id + '}', value))
    return value
  }
  function call(obj: bigint, slot: number, ...args: (bigint | Buffer | number)[]) {
    const fn = k.decode(k.decode(obj, ptr), slot * size, ptr)
    const types = args.map((v) => (typeof v === 'number' ? 'uint' : ptr))
    const key = types.join(',')
    let prototype = prototypes.get(key)
    if (!prototype) {
      prototype = k.proto('__stdcall', 'int', [ptr, ...types])
      prototypes.set(key, prototype)
    }
    return k.call(fn, prototype, obj, ...args)
  }
  return async function recognize(pixels: Buffer, width: number, height: number, signal: AbortSignal) {
    signal.throwIfAborted()
    const cleanup: (() => void)[] = []
    function output(run: (out: Buffer) => number, isString = false): bigint {
      const out = Buffer.alloc(size)
      check(run(out))
      const value = k.decode(out, ptr)
      if (!value) throw Error('Windows OCR unavailable')
      cleanup.push(() => (isString ? destroy(value) : call(value, 2)))
      return value
    }
    const hstr = (s: string) => output((out) => create(s, s.length, out), true)
    const get = (name: string, id: string) => output((out) => factory(hstr('Windows.' + name), iid(id), out))
    const query = (obj: bigint, id: string) => output((out) => call(obj, 0, iid(id), out))
    const number = (obj: bigint, slot: number) => {
      const out = Buffer.alloc(4)
      check(call(obj, slot, out))
      return out.readUInt32LE()
    }
    check(initialize(1))
    try {
      const engines = get('Media.Ocr.OcrEngine', '5bffa85a-3384-3540-9940-699120d428a8')
      if (Math.max(width, height) > number(engines, 6)) return
      const languages = get('Globalization.Language', '9b0252ac-0c27-44f8-b792-9793fb66c63e')
      const language = output((out) => call(languages, 6, hstr('zh-Hans'), out))
      const engine = output((out) => call(engines, 9, language, out))
      const instance = output((out) => activate(hstr('Windows.Storage.Streams.DataWriter'), out))
      const writer = query(instance, '64b89265-d341-4922-b38a-dd4af8808c4e')
      check(call(writer, 12, pixels.length, pixels))
      const buffer = output((out) => call(writer, 31, out))
      const bitmaps = get('Graphics.Imaging.SoftwareBitmap', 'df0385db-672f-4a9d-806e-c2442f343e86')
      const bitmap = output((out) => call(bitmaps, 9, buffer, 62, width, height, out))
      const operation = output((out) => call(engine, 6, bitmap, out))
      const info = query(operation, '00000036-0000-0000-c000-000000000046')
      const limit = AbortSignal.any([signal, AbortSignal.timeout(8000)])
      try {
        while (number(info, 7) === 0) await delay(30, undefined, { signal: limit })
      } catch (e) {
        call(info, 9)
        throw e
      }
      const result = output((out) => call(operation, 8, out))
      const lines = output((out) => call(result, 6, out))
      const count = number(lines, 7)
      if (count > 1000) return
      const body: string[] = []
      for (let i = 0; i < count; i++) {
        const line = output((out) => call(lines, 6, i, out))
        const value = output((out) => call(line, 7, out), true)
        const length = Buffer.alloc(4)
        const data = string(value, length)
        const text = k.decode
          .string16(data, length.readUInt32LE())
          .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
          .replace(/(?<=\p{Script=Han}) +| +(?=\p{Script=Han})/gu, '')
          .replace(/(?<!\d)(\d) +(\d)(?= *[月日时分秒：:])/g, '$1$2')
          .replace(/(?<=\d) *[：:] *(?=\d)/g, ':')
        body.push(text)
      }
      return body.join('\n').trim()
    } finally {
      for (const release of cleanup.reverse()) release()
      uninitialize()
    }
  }
}

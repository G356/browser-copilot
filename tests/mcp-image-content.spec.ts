/**
 * MCP adapter transport: content-block passthrough and WebSocket framing.
 *
 * The extension can answer tools/call with standard MCP content blocks
 * (text + image) so annotated screenshots reach the client without being
 * JSON-stringified into text. Those images exceed the adapter's old 1 MiB
 * frame cap, and a browser may split them across RFC 6455 continuation frames
 * (with control frames interleaved), so the adapter must raise the inbound
 * limit to 8 MiB, reassemble fragments, and reject oversized or malformed
 * payloads. Each test spawns the real adapter on an ephemeral port and plays
 * the plugin over raw TCP, which is the only way to send deliberately
 * fragmented or oversized frames.
 */

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import crypto from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const ADAPTER = path.join(ROOT, 'public', 'mcp-server.mjs')
const MAX_FRAME_BYTES = 8 * 1024 * 1024

interface RawFrame {
  fin: boolean
  opcode: number
  payload: Buffer
}

interface FrameWaiter {
  resolve: (frame: RawFrame) => void
  reject: (error: Error) => void
  timer: NodeJS.Timeout
}

interface RawPlugin {
  sendText: (value: unknown) => void
  sendFrame: (opcode: number, payload: Buffer, fin?: boolean) => void
  sendRawBytes: (bytes: Buffer) => void
  nextFrame: (timeoutMs?: number) => Promise<RawFrame>
  nextMessage: (timeoutMs?: number) => Promise<Record<string, unknown>>
  waitClosed: (timeoutMs?: number) => Promise<void>
  close: () => void
}

interface ToolCallResult {
  result?: {
    content?: { type?: string; text?: string; data?: string; mimeType?: string }[]
    isError?: boolean
  }
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Grabs a fresh ephemeral loopback port so the suite never touches a live adapter. */
async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer()
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address() as net.AddressInfo
      server.close(() => resolve(address.port))
    })
  })
}

function adapterEnv(port: number): NodeJS.ProcessEnv {
  return { ...process.env, BROWSER_COPILOT_PORT: String(port) }
}

/** Resolves once a TCP listener accepts connections on 127.0.0.1:port. */
function waitForPort(port: number, timeoutMs = 5000): Promise<void> {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs
    const tryConnect = (): void => {
      const socket = net.connect(port, '127.0.0.1')
      socket.once('connect', () => {
        socket.destroy()
        resolve()
      })
      socket.once('error', () => {
        socket.destroy()
        if (Date.now() > deadline) reject(new Error('timed out waiting for adapter port'))
        else setTimeout(tryConnect, 100).unref()
      })
    }
    tryConnect()
  })
}

/** Sends one JSON-RPC line and resolves with the matching-id response. */
function rpc(
  target: ChildProcessWithoutNullStreams,
  pid: number,
  method: string,
  params: unknown,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const lines = target.stdout
    let buffer = ''
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString('utf8')
      let newline: number
      while ((newline = buffer.indexOf('\n')) !== -1) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        let message: Record<string, unknown>
        try {
          message = JSON.parse(line) as Record<string, unknown>
        } catch {
          continue
        }
        if (message.id === pid) {
          lines.off('data', onData)
          resolve(message)
          return
        }
      }
    }
    lines.on('data', onData)
    target.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: pid, method, params })}\n`)
    setTimeout(() => {
      lines.off('data', onData)
      reject(new Error(`timeout waiting for ${method} response`))
    }, 20_000).unref()
  })
}

/** Builds a masked client -> server frame (RFC 6455 requires client masking). */
function encodeMaskedFrame(opcode: number, payload: Buffer, fin = true): Buffer {
  const maskKey = crypto.randomBytes(4)
  const masked = Buffer.allocUnsafe(payload.length)
  for (let i = 0; i < payload.length; i += 1) {
    masked[i] = payload[i]! ^ maskKey[i & 3]!
  }
  let header: Buffer
  if (payload.length < 126) {
    header = Buffer.from([(fin ? 0x80 : 0) | opcode, 0x80 | payload.length])
  } else if (payload.length < 65536) {
    header = Buffer.alloc(4)
    header[0] = (fin ? 0x80 : 0) | opcode
    header[1] = 0x80 | 126
    header.writeUInt16BE(payload.length, 2)
  } else {
    header = Buffer.alloc(10)
    header[0] = (fin ? 0x80 : 0) | opcode
    header[1] = 0x80 | 127
    header.writeUInt32BE(Math.floor(payload.length / 0x100000000), 2)
    header.writeUInt32BE(payload.length >>> 0, 6)
  }
  return Buffer.concat([header, maskKey, masked])
}

/** Parses one server -> client frame; returns null while the frame is incomplete. */
function parseServerFrame(buffer: Buffer): (RawFrame & { consumed: number }) | null {
  if (buffer.length < 2) return null
  const first = buffer[0]!
  const second = buffer[1]!
  const fin = (first & 0x80) !== 0
  const opcode = first & 0x0f
  const masked = (second & 0x80) !== 0
  let length = second & 0x7f
  let offset = 2
  if (length === 126) {
    if (buffer.length < 4) return null
    length = buffer.readUInt16BE(2)
    offset = 4
  } else if (length === 127) {
    if (buffer.length < 10) return null
    const high = buffer.readUInt32BE(2)
    const low = buffer.readUInt32BE(6)
    length = high * 0x100000000 + low
    offset = 10
  }
  let maskKey: Buffer | null = null
  if (masked) {
    if (buffer.length < offset + 4) return null
    maskKey = buffer.subarray(offset, offset + 4)
    offset += 4
  }
  if (buffer.length < offset + length) return null
  let payload = buffer.subarray(offset, offset + length)
  if (masked && maskKey) {
    const unmasked = Buffer.allocUnsafe(length)
    for (let i = 0; i < length; i += 1) {
      unmasked[i] = payload[i]! ^ maskKey[i & 3]!
    }
    payload = unmasked
  }
  return { fin, opcode, payload, consumed: offset + length }
}

/** Minimal raw WebSocket client so a test can control FIN, opcodes and fragmentation. */
function connectRawPlugin(port: number): Promise<RawPlugin> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, '127.0.0.1')
    const key = crypto.randomBytes(16).toString('base64')
    let handshake = Buffer.alloc(0)
    let upgraded = false
    let closed = false
    let frameBuffer = Buffer.alloc(0)
    const queuedFrames: RawFrame[] = []
    const frameWaiters: FrameWaiter[] = []
    const closeWaiters: (() => void)[] = []

    const failWaiters = (): void => {
      for (const waiter of frameWaiters.splice(0)) {
        waiter.reject(new Error('WebSocket connection closed'))
      }
    }

    const deliver = (frame: RawFrame): void => {
      const waiter = frameWaiters.shift()
      if (waiter) waiter.resolve(frame)
      else queuedFrames.push(frame)
    }

    const drainFrames = (): void => {
      while (true) {
        const frame = parseServerFrame(frameBuffer)
        if (!frame) return
        frameBuffer = frameBuffer.subarray(frame.consumed)
        deliver({ fin: frame.fin, opcode: frame.opcode, payload: frame.payload })
      }
    }

    const nextFrame = (timeoutMs = 5000): Promise<RawFrame> => {
      const queued = queuedFrames.shift()
      if (queued) return Promise.resolve(queued)
      if (closed) return Promise.reject(new Error('WebSocket connection closed'))
      return new Promise<RawFrame>((resolveFrame, rejectFrame) => {
        const waiter: FrameWaiter = {
          resolve: (frame) => {
            clearTimeout(waiter.timer)
            resolveFrame(frame)
          },
          reject: (error) => {
            clearTimeout(waiter.timer)
            rejectFrame(error)
          },
          timer: setTimeout(() => {
            const index = frameWaiters.indexOf(waiter)
            if (index !== -1) frameWaiters.splice(index, 1)
            rejectFrame(new Error('timed out waiting for WebSocket frame'))
          }, timeoutMs),
        }
        frameWaiters.push(waiter)
      })
    }

    const nextMessage = async (timeoutMs = 5000): Promise<Record<string, unknown>> => {
      while (true) {
        const frame = await nextFrame(timeoutMs)
        if (frame.opcode === 0x1) {
          return JSON.parse(frame.payload.toString('utf8')) as Record<string, unknown>
        }
        if (frame.opcode === 0x8) throw new Error('adapter closed the WebSocket')
      }
    }

    const client: RawPlugin = {
      sendText: (value) => {
        socket.write(encodeMaskedFrame(0x1, Buffer.from(JSON.stringify(value), 'utf8')))
      },
      sendFrame: (opcode, payload, fin = true) => {
        socket.write(encodeMaskedFrame(opcode, payload, fin))
      },
      sendRawBytes: (bytes) => {
        socket.write(bytes)
      },
      nextFrame,
      nextMessage,
      waitClosed: (timeoutMs = 5000) => {
        if (closed) return Promise.resolve()
        return new Promise<void>((resolveClosed, rejectClosed) => {
          const timer = setTimeout(() => {
            rejectClosed(new Error('timed out waiting for adapter to close the socket'))
          }, timeoutMs)
          closeWaiters.push(() => {
            clearTimeout(timer)
            resolveClosed()
          })
        })
      },
      close: () => socket.destroy(),
    }

    socket.once('connect', () => {
      socket.write(
        'GET / HTTP/1.1\r\n' +
          `Host: 127.0.0.1:${port}\r\n` +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${key}\r\n` +
          'Sec-WebSocket-Version: 13\r\n\r\n',
      )
    })
    socket.on('data', (chunk: Buffer) => {
      if (!upgraded) {
        handshake = Buffer.concat([handshake, chunk])
        const headerEnd = handshake.indexOf('\r\n\r\n')
        if (headerEnd === -1) return
        const header = handshake.subarray(0, headerEnd).toString('latin1')
        if (!header.startsWith('HTTP/1.1 101')) {
          socket.destroy()
          reject(new Error(`WebSocket upgrade rejected: ${header.split('\r\n')[0] ?? header}`))
          return
        }
        upgraded = true
        resolve(client)
        const rest = handshake.subarray(headerEnd + 4)
        if (rest.length > 0) {
          frameBuffer = Buffer.concat([frameBuffer, rest])
          drainFrames()
        }
        return
      }
      frameBuffer = Buffer.concat([frameBuffer, chunk])
      drainFrames()
    })
    socket.on('error', (error) => {
      if (!upgraded) reject(error)
    })
    socket.on('close', () => {
      closed = true
      failWaiters()
      for (const notify of closeWaiters.splice(0)) notify()
    })
  })
}

const procs: ChildProcessWithoutNullStreams[] = []

afterEach(() => {
  for (const proc of procs) proc.kill()
  procs.length = 0
})

async function spawnMainAdapter(port: number): Promise<ChildProcessWithoutNullStreams> {
  const adapter = spawn(process.execPath, [ADAPTER], {
    cwd: ROOT,
    env: adapterEnv(port),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  adapter.stderr.resume()
  procs.push(adapter)
  await waitForPort(port)
  await rpc(adapter, 0, 'initialize', {})
  return adapter
}

async function spawnProxyAdapter(port: number): Promise<ChildProcessWithoutNullStreams> {
  const adapter = spawn(process.execPath, [ADAPTER], {
    cwd: ROOT,
    env: adapterEnv(port),
    stdio: ['pipe', 'pipe', 'pipe'],
  })
  adapter.stderr.resume()
  procs.push(adapter)
  await sleep(2000) // let the EADDRINUSE fallback finish its WS handshake
  await rpc(adapter, 0, 'initialize', {})
  return adapter
}

async function connectPlugin(port: number): Promise<RawPlugin> {
  const plugin = await connectRawPlugin(port)
  plugin.sendText({ id: 'hb-1', type: 'ping' })
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const message = await plugin.nextMessage()
    if (message.id === 'hb-1') {
      expect(message).toMatchObject({ ok: true, data: { pong: true } })
      return plugin
    }
  }
  throw new Error('plugin registration ping was not acknowledged')
}

async function nextMessageOfType(
  plugin: RawPlugin,
  type: string,
  timeoutMs = 5000,
): Promise<Record<string, unknown>> {
  const deadline = Date.now() + timeoutMs
  for (;;) {
    const remaining = deadline - Date.now()
    if (remaining <= 0) throw new Error(`timed out waiting for plugin message type ${type}`)
    const message = await plugin.nextMessage(remaining)
    if (message.type === type) return message
  }
}

/** Calls read_selected_context and answers the adapter's tool request from the test plugin. */
async function requestToolReply(
  adapter: ChildProcessWithoutNullStreams,
  plugin: RawPlugin,
  rpcId: number,
  reply: () => Record<string, unknown>,
): Promise<ToolCallResult> {
  const callPromise = rpc(adapter, rpcId, 'tools/call', {
    name: 'read_selected_context',
    arguments: {},
  })
  const request = await nextMessageOfType(plugin, 'tool')
  expect(request.tool).toBe('read_selected_context')
  plugin.sendText({ id: request.id, ...reply() })
  return (await callPromise) as ToolCallResult
}

describe('mcp-server content blocks and WebSocket framing', () => {
  it(
    'passes valid text + image content blocks through instead of JSON-wrapping data',
    { timeout: 15_000 },
    async () => {
      const port = await freePort()
      const adapter = await spawnMainAdapter(port)
      const plugin = await connectPlugin(port)
      try {
        const text = JSON.stringify(
          {
            ok: true,
            batchId: 'batch-1',
            elements: [],
            screenshot: { present: true },
          },
          null,
          2,
        )
        const imageData = Buffer.from('fake-png-bytes').toString('base64')
        const call = await requestToolReply(adapter, plugin, 10, () => ({
          ok: true,
          data: {
            content: [
              { type: 'text', text },
              { type: 'image', data: imageData, mimeType: 'image/png' },
            ],
          },
        }))
        expect(call.result?.isError).toBe(false)
        expect(call.result?.content).toEqual([
          { type: 'text', text },
          { type: 'image', data: imageData, mimeType: 'image/png' },
        ])
      } finally {
        plugin.close()
      }
    },
  )

  it('accepts a top-level content array on the plugin reply', { timeout: 15_000 }, async () => {
    const port = await freePort()
    const adapter = await spawnMainAdapter(port)
    const plugin = await connectPlugin(port)
    try {
      const imageData = Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64')
      const call = await requestToolReply(adapter, plugin, 20, () => ({
        ok: true,
        content: [
          { type: 'text', text: 'top-level blocks' },
          { type: 'image', data: imageData, mimeType: 'image/jpeg' },
        ],
      }))
      expect(call.result?.isError).toBe(false)
      expect(call.result?.content).toEqual([
        { type: 'text', text: 'top-level blocks' },
        { type: 'image', data: imageData, mimeType: 'image/jpeg' },
      ])
    } finally {
      plugin.close()
    }
  })

  it(
    'keeps the legacy single text JSON result when no content blocks are returned',
    { timeout: 15_000 },
    async () => {
      const port = await freePort()
      const adapter = await spawnMainAdapter(port)
      const plugin = await connectPlugin(port)
      try {
        const data = { ok: true, result: 'PLUGIN-LEGACY' }
        const call = await requestToolReply(adapter, plugin, 30, () => ({
          ok: true,
          data,
        }))
        expect(call.result?.isError).toBe(false)
        expect(call.result?.content).toEqual([{ type: 'text', text: JSON.stringify(data) }])
      } finally {
        plugin.close()
      }
    },
  )

  it(
    'passes a 2 MiB image whose single inbound frame exceeds the old 1 MiB cap, through a proxy',
    { timeout: 25_000 },
    async () => {
      const port = await freePort()
      const main = await spawnMainAdapter(port)
      const plugin = await connectPlugin(port)
      try {
        const proxy = await spawnProxyAdapter(port)
        const imageData = Buffer.alloc(2 * 1024 * 1024, 0x5a).toString('base64')
        const text = '{"ok":true,"elements":[]}'
        const call = await requestToolReply(proxy, plugin, 40, () => ({
          ok: true,
          data: {
            content: [
              { type: 'text', text },
              { type: 'image', data: imageData, mimeType: 'image/jpeg' },
            ],
          },
        }))
        expect(call.result?.isError).toBe(false)
        expect(call.result?.content?.[0]).toEqual({ type: 'text', text })
        expect(call.result?.content?.[1]).toEqual({
          type: 'image',
          data: imageData,
          mimeType: 'image/jpeg',
        })
        expect(main.exitCode).toBeNull()
      } finally {
        plugin.close()
      }
    },
  )

  it(
    'reassembles continuation frames and answers an interleaved ping mid-message',
    { timeout: 20_000 },
    async () => {
      const port = await freePort()
      const adapter = await spawnMainAdapter(port)
      const plugin = await connectPlugin(port)
      try {
        const imageData = Buffer.alloc(200_000, 0x33).toString('base64')
        const text = `用户批注：${'x'.repeat(120_000)}`
        const callPromise = rpc(adapter, 50, 'tools/call', {
          name: 'read_selected_context',
          arguments: {},
        })
        const request = await nextMessageOfType(plugin, 'tool')
        expect(request.tool).toBe('read_selected_context')
        const reply = JSON.stringify({
          id: request.id,
          ok: true,
          data: {
            content: [
              { type: 'text', text },
              { type: 'image', data: imageData, mimeType: 'image/png' },
            ],
          },
        })
        const bytes = Buffer.from(reply, 'utf8')
        const chineseAt = bytes.indexOf(Buffer.from('用户批注', 'utf8'))
        expect(chineseAt).toBeGreaterThan(-1)
        // Cut inside a multi-byte UTF-8 character: the adapter may only decode
        // after all continuation frames are reassembled.
        const firstCut = chineseAt + 1
        const secondCut = Math.min(bytes.length - 1, firstCut + 250_000)
        plugin.sendFrame(0x1, bytes.subarray(0, firstCut), false)
        plugin.sendFrame(0x9, Buffer.from('mid-fragment'))
        plugin.sendFrame(0x0, bytes.subarray(firstCut, secondCut), false)
        plugin.sendFrame(0x0, bytes.subarray(secondCut), true)

        const pong = await plugin.nextFrame()
        expect(pong.opcode).toBe(0xa)
        expect(pong.payload.toString('utf8')).toBe('mid-fragment')

        const call = (await callPromise) as ToolCallResult
        expect(call.result?.isError).toBe(false)
        expect(call.result?.content?.[0]).toEqual({ type: 'text', text })
        expect(call.result?.content?.[1]).toEqual({
          type: 'image',
          data: imageData,
          mimeType: 'image/png',
        })
      } finally {
        plugin.close()
      }
    },
  )

  it(
    'closes the socket when an inbound frame or reassembled message exceeds 8 MiB',
    { timeout: 25_000 },
    async () => {
      const port = await freePort()
      const adapter = await spawnMainAdapter(port)
      const first = await connectPlugin(port)
      try {
        const closed = first.waitClosed()
        const header = Buffer.alloc(10)
        header[0] = 0x81
        header[1] = 0x80 | 127
        header.writeUInt32BE(0, 2)
        header.writeUInt32BE(MAX_FRAME_BYTES + 1, 6)
        first.sendRawBytes(Buffer.concat([header, crypto.randomBytes(4)]))
        await closed
        expect(adapter.exitCode).toBeNull()
      } finally {
        first.close()
      }

      // A fragmented message that respects the per-frame cap but crosses the
      // reassembled-message cap must be rejected as well.
      const second = await connectPlugin(port)
      try {
        const closed = second.waitClosed()
        second.sendFrame(0x1, Buffer.alloc(MAX_FRAME_BYTES - 100, 0x41), false)
        second.sendFrame(0x0, Buffer.alloc(200, 0x42), true)
        await closed
        expect(adapter.exitCode).toBeNull()
      } finally {
        second.close()
      }
    },
  )

  it(
    'reports malformed content blocks as a tool error instead of passing them through',
    { timeout: 25_000 },
    async () => {
      const port = await freePort()
      const adapter = await spawnMainAdapter(port)
      const plugin = await connectPlugin(port)
      try {
        const oversizedImage = Buffer.alloc(2 * 1024 * 1024 + 1, 0x41).toString('base64')
        const cases: { name: string; content: unknown[] }[] = [
          { name: 'unsupported block type', content: [{ type: 'audio', data: 'AAAA' }] },
          {
            name: 'unsupported image MIME',
            content: [{ type: 'image', data: 'AAAA', mimeType: 'image/gif' }],
          },
          {
            name: 'image data with a data: prefix',
            content: [{ type: 'image', data: 'data:image/png;base64,AAAA', mimeType: 'image/png' }],
          },
          {
            name: 'invalid base64',
            content: [{ type: 'image', data: 'not base64!!', mimeType: 'image/png' }],
          },
          {
            name: 'too many blocks',
            content: [
              { type: 'text', text: 'a' },
              { type: 'text', text: 'b' },
              { type: 'text', text: 'c' },
            ],
          },
          { name: 'empty content', content: [] },
          {
            name: 'oversized image',
            content: [{ type: 'image', data: oversizedImage, mimeType: 'image/png' }],
          },
        ]
        let rpcId = 100
        for (const testCase of cases) {
          rpcId += 1
          const call = await requestToolReply(adapter, plugin, rpcId, () => ({
            ok: true,
            data: { content: testCase.content },
          }))
          expect(call.result?.isError, testCase.name).toBe(true)
          const text = call.result?.content?.[0]?.text ?? ''
          expect(text, testCase.name).toContain('MCP 内容块')
          // Rejected payloads must never be echoed back as text.
          expect(text, testCase.name).not.toContain('base64,')
        }
      } finally {
        plugin.close()
      }
    },
  )
})

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { onConnect } = vi.hoisted(() => ({
  onConnect: { listener: null as null | ((port: unknown) => void) },
}))

class RelayWebSocket {
  static OPEN = 1
  static instances: RelayWebSocket[] = []
  readyState = 0
  sent: string[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: ((event: { reason: string; wasClean: boolean }) => void) | null = null

  constructor(public readonly url: string) {
    RelayWebSocket.instances.push(this)
  }

  send(data: string): void {
    this.sent.push(data)
  }

  close(): void {
    this.readyState = 3
  }
}

beforeEach(() => {
  RelayWebSocket.instances = []
  onConnect.listener = null
  vi.stubGlobal('WebSocket', RelayWebSocket)
  vi.stubGlobal('chrome', {
    runtime: {
      getURL: (path: string) => `chrome-extension://test/${path}`,
      onMessage: { addListener: vi.fn() },
      onConnect: {
        addListener: (listener: (port: unknown) => void) => {
          onConnect.listener = listener
        },
      },
    },
  })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.resetModules()
})

describe('offscreen Agent WebSocket relay', () => {
  it('forwards socket events and payloads over the named runtime port', async () => {
    await import('../src/offscreen/index')
    const listeners: { message?: (message: unknown) => void } = {}
    const postMessage = vi.fn()
    const port = {
      name: 'cogflo-agent-socket',
      postMessage,
      onMessage: {
        addListener: (listener: (message: unknown) => void) => {
          listeners.message = listener
        },
      },
      onDisconnect: { addListener: vi.fn() },
    }
    onConnect.listener?.(port)

    const inbound = listeners.message
    if (!inbound) throw new Error('port message listener was not registered')
    inbound({ type: 'connect', url: 'ws://127.0.0.1:8765' })
    const socket = RelayWebSocket.instances[0]!
    socket.readyState = RelayWebSocket.OPEN
    socket.onopen?.()
    expect(postMessage).toHaveBeenCalledWith({ type: 'open' })

    inbound({ type: 'send', data: '{"type":"ping"}' })
    expect(socket.sent).toEqual(['{"type":"ping"}'])
    socket.onmessage?.({ data: '{"type":"pong"}' })
    expect(postMessage).toHaveBeenCalledWith({ type: 'message', data: '{"type":"pong"}' })
  })
})

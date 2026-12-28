/**
 * WebSocket transport for the local-agent bridge.
 *
 * Chrome records a failed WebSocket created by the service worker as an
 * extension runtime error. The same network failure in the offscreen document
 * only reaches that document's console, so production connections are relayed
 * through the existing offscreen page. Tests without the offscreen APIs keep
 * using the global WebSocket directly.
 *
 * @module background/agent-socket
 */

import { ensureOffscreen } from './driver'
import { AGENT_SOCKET_PORT } from '../lib/agent-socket'

export interface AgentSocketLike {
  readyState: number
  onopen: ((event: unknown) => void) | null
  onmessage: ((event: { data: unknown }) => void) | null
  onerror: ((event: unknown) => void) | null
  onclose: ((event: { reason?: string; wasClean?: boolean }) => void) | null
  send(data: string): void
  close(): void
}

const CONNECTING = 0
const OPEN = 1
const CLOSING = 2
const CLOSED = 3

class OffscreenAgentSocket implements AgentSocketLike {
  readyState = CONNECTING
  onopen: ((event: unknown) => void) | null = null
  onmessage: ((event: { data: unknown }) => void) | null = null
  onerror: ((event: unknown) => void) | null = null
  onclose: ((event: { reason?: string; wasClean?: boolean }) => void) | null = null
  private port: chrome.runtime.Port | null = null
  private closed = false

  constructor(private readonly url: string) {
    void this.open()
  }

  private async open(): Promise<void> {
    try {
      await ensureOffscreen()
      if (this.closed) return
      const port = chrome.runtime.connect({ name: AGENT_SOCKET_PORT })
      this.port = port
      port.onMessage.addListener((message: unknown) => {
        if (!message || typeof message !== 'object') return
        const event = message as {
          type?: string
          data?: unknown
          reason?: string
          wasClean?: boolean
        }
        if (event.type === 'open') {
          this.readyState = OPEN
          this.onopen?.({})
        } else if (event.type === 'message') {
          this.onmessage?.({ data: event.data })
        } else if (event.type === 'error') {
          this.onerror?.({})
        } else if (event.type === 'close') {
          this.readyState = CLOSED
          this.onclose?.({ reason: event.reason, wasClean: event.wasClean })
        }
      })
      port.onDisconnect.addListener(() => {
        if (this.closed) return
        this.readyState = CLOSED
        this.onclose?.({ reason: 'Offscreen connection closed', wasClean: false })
      })
      port.postMessage({ type: 'connect', url: this.url })
    } catch (error) {
      this.readyState = CLOSED
      this.onerror?.(error)
      this.onclose?.({
        reason: error instanceof Error ? error.message : String(error),
        wasClean: false,
      })
    }
  }

  send(data: string): void {
    this.port?.postMessage({ type: 'send', data })
  }

  close(): void {
    if (this.closed) return
    this.closed = true
    this.readyState = CLOSED
    try {
      this.port?.postMessage({ type: 'close' })
    } catch {
      // The offscreen document may already be gone.
    }
    this.port?.disconnect()
    this.port = null
  }
}

export function createAgentSocket(url: string): AgentSocketLike {
  if (
    typeof chrome !== 'undefined' &&
    chrome.offscreen &&
    typeof chrome.runtime.connect === 'function'
  ) {
    return new OffscreenAgentSocket(url)
  }
  return new WebSocket(url) as unknown as AgentSocketLike
}

export const AGENT_SOCKET_READY_STATE = { CONNECTING, OPEN, CLOSING, CLOSED } as const

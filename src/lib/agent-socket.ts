/** Port name and message envelope for the offscreen agent WebSocket relay. */
export const AGENT_SOCKET_PORT = 'cogflo-agent-socket'

export type AgentSocketPortMessage =
  { type: 'connect'; url: string } | { type: 'send'; data: string } | { type: 'close' }

export type AgentSocketEvent =
  | { type: 'open' }
  | { type: 'message'; data: unknown }
  | { type: 'error' }
  | { type: 'close'; reason?: string; wasClean?: boolean }

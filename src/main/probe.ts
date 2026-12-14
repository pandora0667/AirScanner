// Asks a device on the local network which TCP ports it listens on, by connecting to
// each and hanging up at once. Nothing is sent.

import { Socket } from 'node:net'
import { mapLimit } from './exec'

function portOpen(host: string, port: number, timeoutMs: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new Socket()
    const finish = (open: boolean) => {
      socket.destroy()
      resolve(open)
    }
    socket.setTimeout(timeoutMs)
    socket.once('connect', () => finish(true))
    socket.once('timeout', () => finish(false))
    socket.once('error', () => finish(false))
    socket.connect(port, host)
  })
}

/** The ports of `ports` that `host` accepts a connection on, in ascending order. */
export async function openPorts(host: string, ports: readonly number[], timeoutMs = 600, concurrency = 12): Promise<number[]> {
  const open = await mapLimit([...ports], concurrency, (port) => portOpen(host, port, timeoutMs))
  return ports.filter((_, index) => open[index]).sort((a, b) => a - b)
}

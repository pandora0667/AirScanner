// How a report is handed to the user's mail server.

import type { Settings } from './types'

type EmailSettings = Settings['report']['email']

/** A mail server on this Mac itself: nothing crosses a network to reach it. */
function isLoopback(host: string): boolean {
  return /^(localhost|127(\.\d{1,3}){3}|::1|\[::1\])$/i.test(host.trim())
}

/**
 * The connection settings for the mail library. Whichever way TLS is set up, nothing is
 * sent before the connection is encrypted: with TLS from the start, by the connection
 * itself; otherwise the upgrade (STARTTLS) is required, not merely used when offered.
 * A server that does not offer it, or someone in between who hides the offer, would
 * otherwise receive the password and the report in the clear.
 */
export function smtpTransport(email: EmailSettings, password: string | null | undefined) {
  return {
    host: email.host,
    port: email.port,
    secure: email.secure,
    requireTLS: !email.secure && !isLoopback(email.host),
    auth: email.user ? { user: email.user, pass: password ?? '' } : undefined,
    connectionTimeout: 15_000,
    greetingTimeout: 15_000,
    socketTimeout: 30_000,
  }
}

// What a device on the network offers, and what kind of device that makes it: the ports
// worth knocking on, which of them are a risk when open, and a guess at the device from
// its maker, its name and its open ports.

export interface KnownPort {
  port: number
  name: string
  /** plain: sends passwords unencrypted. remote: gives control of the device over the network. */
  risk?: 'plain' | 'remote'
}

/** TCP ports asked of a device: the common services of computers, printers, cameras, TVs and smart-home gear. */
export const DEVICE_PORTS: KnownPort[] = [
  { port: 21, name: 'FTP', risk: 'plain' },
  { port: 22, name: 'SSH' },
  { port: 23, name: 'Telnet', risk: 'plain' },
  { port: 53, name: 'DNS' },
  { port: 80, name: 'HTTP' },
  { port: 88, name: 'Kerberos' },
  { port: 139, name: 'NetBIOS' },
  { port: 443, name: 'HTTPS' },
  { port: 445, name: 'SMB' },
  { port: 548, name: 'AFP' },
  { port: 554, name: 'RTSP' },
  { port: 631, name: 'IPP' },
  { port: 1883, name: 'MQTT' },
  { port: 3389, name: 'RDP', risk: 'remote' },
  { port: 5000, name: 'AirPlay/UPnP' },
  { port: 5357, name: 'WSD' },
  { port: 5900, name: 'VNC', risk: 'remote' },
  { port: 7000, name: 'AirPlay' },
  { port: 8008, name: 'Chromecast' },
  { port: 8009, name: 'Chromecast' },
  { port: 8080, name: 'HTTP' },
  { port: 8443, name: 'HTTPS' },
  { port: 9100, name: 'JetDirect' },
  { port: 32400, name: 'Plex' },
  { port: 49152, name: 'UPnP' },
  { port: 62078, name: 'iPhone sync' },
]

/** Ports asked of the router: how it can be managed from inside the network. */
export const ROUTER_PORTS: KnownPort[] = [
  { port: 21, name: 'FTP', risk: 'plain' },
  { port: 22, name: 'SSH' },
  { port: 23, name: 'Telnet', risk: 'plain' },
  { port: 53, name: 'DNS' },
  { port: 80, name: 'HTTP' },
  { port: 443, name: 'HTTPS' },
  { port: 7547, name: 'TR-069' },
  { port: 8080, name: 'HTTP' },
  { port: 8443, name: 'HTTPS' },
]

const BY_PORT = new Map([...ROUTER_PORTS, ...DEVICE_PORTS].map((known) => [known.port, known]))

export function portName(port: number): string {
  return BY_PORT.get(port)?.name ?? String(port)
}

export function portRisk(port: number): KnownPort['risk'] | null {
  return BY_PORT.get(port)?.risk ?? null
}

export type DeviceKind = 'router' | 'computer' | 'phone' | 'printer' | 'tv' | 'speaker' | 'camera' | 'nas' | 'console' | 'iot' | 'unknown'

/**
 * A guess at what a device is. The open ports say most, the name the device gives itself
 * next, its maker least: a maker builds many kinds of things.
 */
export function guessDeviceKind(device: { vendor: string | null; name: string | null; ports?: readonly number[]; isRouter?: boolean }): DeviceKind {
  if (device.isRouter) return 'router'
  const ports = new Set(device.ports ?? [])
  const name = (device.name ?? '').toLowerCase()
  const vendor = (device.vendor ?? '').toLowerCase()
  const named = (pattern: RegExp) => pattern.test(name)
  const madeBy = (pattern: RegExp) => pattern.test(vendor)

  if (ports.has(9100) || ports.has(631) || named(/print|laserjet|officejet|deskjet|pixma|ecotank/) || madeBy(/brother|canon|epson|lexmark|kyocera|ricoh/)) return 'printer'
  if (ports.has(554) || named(/cam|doorbell|nvr|dvr/) || madeBy(/hikvision|dahua|reolink|wyze|arlo|hanwha|amcrest/)) return 'camera'
  if (ports.has(32400) || named(/nas|synology|diskstation|qnap/) || madeBy(/synology|qnap/)) return 'nas'
  if (named(/playstation|ps[45]\b|xbox|nintendo|switch/) || madeBy(/nintendo|sony interactive/)) return 'console'
  if (named(/homepod|sonos|echo|speaker|nest-?(mini|audio)/) || madeBy(/sonos|bose/)) return 'speaker'
  if (ports.has(8008) || ports.has(8009) || named(/tv|chromecast|roku|bravia|webos|firestick|fire-?tv/) || madeBy(/roku|vizio|tcl/)) return 'tv'
  if (ports.has(62078) || named(/iphone|ipad|galaxy|pixel|android|phone/)) return 'phone'
  if (ports.has(3389) || ports.has(5357) || ports.has(548) || ports.has(88) || (ports.has(445) && ports.has(139)) || named(/macbook|imac|mac-?mini|mac-?studio|mbp|desktop|laptop|-pc\b|thinkpad/)) return 'computer'
  if (ports.has(1883) || madeBy(/espressif|tuya|shelly|signify|philips lighting|xiaomi|sonoff|itead|ikea/) || named(/plug|bulb|light|sensor|thermostat|vacuum/)) return 'iot'
  if (ports.has(7000) && madeBy(/apple/)) return 'tv'
  if (ports.has(22) || ports.has(445)) return 'computer'
  return 'unknown'
}

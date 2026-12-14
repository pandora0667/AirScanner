// The network audit's verdicts, the reading of what a router says over UPnP, and the
// guess at what a device is from its maker, its name and its open ports.

import { describe, expect, it } from 'vitest'
import {
  arpCheck,
  dnsPrivateCheck,
  dnsRedirectCheck,
  gatewayMacCheck,
  igdControl,
  mappingLine,
  natCheck,
  parsePortMapping,
  portMappingsCheck,
  routerPortsCheck,
  soapRequest,
  storedAudit,
  upnpCheck,
  xmlValue,
  type PortMapping,
} from '@shared/audit'
import { DEVICE_PORTS, ROUTER_PORTS, guessDeviceKind, portName, portRisk } from '@shared/services'

const ROUTER = { ip: '192.168.0.1', mac: 'a0:a1:a2:00:00:01' }
const PHONE = { ip: '192.168.0.20', mac: 'a0:a1:a2:00:00:20' }

describe('ARP spoofing', () => {
  it('shows nothing where every address answers from its own hardware address', () => {
    expect(arpCheck([ROUTER, PHONE], ROUTER.ip)).toMatchObject({ id: 'arp', status: 'ok', code: 'ok' })
  })

  it('is suspected when another address answers from the router\'s hardware address', () => {
    const check = arpCheck([ROUTER, PHONE, { ip: '192.168.0.66', mac: ROUTER.mac }], ROUTER.ip)
    expect(check).toMatchObject({ status: 'warn', code: 'shared', params: { mac: ROUTER.mac, n: 1 }, details: ['192.168.0.66'] })
  })

  it('is not judged without the router in the table', () => {
    expect(arpCheck([PHONE], ROUTER.ip)).toMatchObject({ status: 'unknown' })
    expect(arpCheck([], ROUTER.ip)).toMatchObject({ status: 'unknown' })
    expect(arpCheck([ROUTER], null)).toMatchObject({ status: 'unknown' })
  })

  it('does not hold two other devices sharing an address against the router', () => {
    expect(arpCheck([ROUTER, PHONE, { ip: '192.168.0.21', mac: PHONE.mac }], ROUTER.ip)).toMatchObject({ status: 'ok' })
  })
})

describe('the router\'s hardware address', () => {
  it('is noted the first time, fine while it stays, and a warning when it changes', () => {
    expect(gatewayMacCheck(null, ROUTER.mac)).toMatchObject({ status: 'info', code: 'first', params: { mac: ROUTER.mac } })
    expect(gatewayMacCheck(ROUTER.mac, ROUTER.mac)).toMatchObject({ status: 'ok', code: 'same' })
    expect(gatewayMacCheck(ROUTER.mac, PHONE.mac)).toMatchObject({ status: 'warn', code: 'changed', params: { old: ROUTER.mac, mac: PHONE.mac } })
    expect(gatewayMacCheck(ROUTER.mac, null)).toMatchObject({ status: 'unknown' })
  })
})

describe('the name server', () => {
  it('is fine when it says a name that cannot exist does not exist', () => {
    expect(dnsRedirectCheck([])).toMatchObject({ status: 'ok' })
  })

  it('is warned about when it answers for such a name, and not judged when it did not answer at all', () => {
    expect(dnsRedirectCheck(['203.0.113.80'])).toMatchObject({ status: 'warn', code: 'redirect', params: { address: '203.0.113.80' } })
    expect(dnsRedirectCheck(null)).toMatchObject({ status: 'unknown' })
  })

  it('must not send a public name to an address inside a private network', () => {
    const fine = [{ name: 'apple.com', addresses: ['17.253.144.10'] }, { name: 'wikipedia.org', addresses: ['208.80.154.224'] }]
    expect(dnsPrivateCheck(fine)).toMatchObject({ status: 'ok', params: { n: 2 } })
    expect(dnsPrivateCheck([...fine, { name: 'cloudflare.com', addresses: ['104.16.132.229', '192.168.0.9'] }])).toMatchObject({
      status: 'bad',
      code: 'private',
      params: { name: 'cloudflare.com', address: '192.168.0.9' },
    })
    expect(dnsPrivateCheck([{ name: 'apple.com', addresses: ['100.64.1.1'] }])).toMatchObject({ status: 'bad' })
  })

  it('is not judged on names it did not answer for', () => {
    expect(dnsPrivateCheck([{ name: 'apple.com', addresses: null }, { name: 'wikipedia.org', addresses: [] }])).toMatchObject({ status: 'unknown' })
    expect(dnsPrivateCheck([{ name: 'apple.com', addresses: null }, { name: 'wikipedia.org', addresses: ['208.80.154.224'] }])).toMatchObject({ status: 'ok', params: { n: 1 } })
  })
})

// As routers describe themselves, abridged.
const DESCRIPTION = `<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
 <device>
  <deviceType>urn:schemas-upnp-org:device:InternetGatewayDevice:1</deviceType>
  <friendlyName>Example Router</friendlyName>
  <modelName>EX-1000 &amp; Co</modelName>
  <serviceList>
   <service><serviceType>urn:schemas-upnp-org:service:Layer3Forwarding:1</serviceType><controlURL>/ctl/L3F</controlURL></service>
  </serviceList>
  <deviceList><device><deviceList><device>
   <serviceList>
    <service>
     <serviceType>urn:schemas-upnp-org:service:WANIPConnection:1</serviceType>
     <controlURL>/ctl/IPConn</controlURL>
    </service>
   </serviceList>
  </device></deviceList></device></deviceList>
 </device>
</root>`

describe('what a router says over UPnP', () => {
  const location = 'http://192.168.0.1:5000/rootDesc.xml'

  it('names the service that controls its internet connection, on the router itself', () => {
    expect(igdControl(DESCRIPTION, location)).toEqual({ serviceType: 'urn:schemas-upnp-org:service:WANIPConnection:1', controlUrl: 'http://192.168.0.1:5000/ctl/IPConn' })
    const ppp = DESCRIPTION.replace('WANIPConnection:1', 'WANPPPConnection:1')
    expect(igdControl(ppp, location)?.serviceType).toContain('WANPPPConnection')
  })

  it('is not followed to another machine, nor without such a service', () => {
    expect(igdControl(DESCRIPTION.replace('/ctl/IPConn', 'http://203.0.113.9/ctl/IPConn'), location)).toBeNull()
    expect(igdControl(DESCRIPTION.replace('<controlURL>/ctl/IPConn</controlURL>', ''), location)).toBeNull()
    expect(igdControl('<root><device><friendlyName>NAS</friendlyName></device></root>', location)).toBeNull()
    expect(igdControl(DESCRIPTION, 'not a url')).toBeNull()
  })

  it('has its values read with or without a namespace prefix, entities undone', () => {
    expect(xmlValue(DESCRIPTION, 'modelName')).toBe('EX-1000 & Co')
    expect(xmlValue('<u:GetExternalIPAddressResponse><NewExternalIPAddress>203.0.113.7</NewExternalIPAddress></u:GetExternalIPAddressResponse>', 'NewExternalIPAddress')).toBe('203.0.113.7')
    expect(xmlValue('<s:Body><m:NewEnabled xmlns:m="x">1</m:NewEnabled></s:Body>', 'NewEnabled')).toBe('1')
    expect(xmlValue(DESCRIPTION, 'serialNumber')).toBeNull()
  })

  it('is asked in the form UPnP expects', () => {
    const request = soapRequest('urn:schemas-upnp-org:service:WANIPConnection:1', 'GetGenericPortMappingEntry', { NewPortMappingIndex: 3 })
    expect(request.headers.SOAPAction).toBe('"urn:schemas-upnp-org:service:WANIPConnection:1#GetGenericPortMappingEntry"')
    expect(request.body).toContain('<u:GetGenericPortMappingEntry xmlns:u="urn:schemas-upnp-org:service:WANIPConnection:1"><NewPortMappingIndex>3</NewPortMappingIndex></u:GetGenericPortMappingEntry>')
  })

  const ENTRY = `<s:Envelope><s:Body><u:GetGenericPortMappingEntryResponse>
    <NewRemoteHost></NewRemoteHost><NewExternalPort>32400</NewExternalPort><NewProtocol>tcp</NewProtocol>
    <NewInternalPort>32400</NewInternalPort><NewInternalClient>192.168.0.5</NewInternalClient>
    <NewEnabled>1</NewEnabled><NewPortMappingDescription>Plex Media Server</NewPortMappingDescription><NewLeaseDuration>0</NewLeaseDuration>
   </u:GetGenericPortMappingEntryResponse></s:Body></s:Envelope>`

  it('lists the ports it forwards', () => {
    const mapping = parsePortMapping(ENTRY)
    expect(mapping).toEqual({ protocol: 'TCP', externalPort: 32400, internalHost: '192.168.0.5', internalPort: 32400, description: 'Plex Media Server', enabled: true })
    expect(mappingLine(mapping!)).toBe('TCP 32400 → 192.168.0.5:32400 (Plex Media Server)')
    expect(mappingLine({ ...mapping!, description: '' })).toBe('TCP 32400 → 192.168.0.5:32400')
  })

  it('is not read as a mapping when the answer is an error or half an entry', () => {
    expect(parsePortMapping('<s:Fault><errorCode>713</errorCode><errorDescription>SpecifiedArrayIndexInvalid</errorDescription></s:Fault>')).toBeNull()
    expect(parsePortMapping(ENTRY.replace('<NewInternalClient>192.168.0.5</NewInternalClient>', ''))).toBeNull()
    expect(parsePortMapping(ENTRY.replace('<NewExternalPort>32400</NewExternalPort>', '<NewExternalPort>0</NewExternalPort>'))).toBeNull()
  })
})

describe('the verdicts on the router', () => {
  const mapping = (overrides: Partial<PortMapping> = {}): PortMapping => ({ protocol: 'TCP', externalPort: 8080, internalHost: '192.168.0.9', internalPort: 80, description: 'cam', enabled: true, ...overrides })

  it('UPnP: a note when it is on, fine when it is not', () => {
    expect(upnpCheck(true, 'EX-1000')).toMatchObject({ status: 'info', code: 'on', params: { model: 'EX-1000' } })
    expect(upnpCheck(false, null)).toMatchObject({ status: 'ok', code: 'off' })
  })

  it('port mappings: a warning for each port open to the outside, switched-off ones aside', () => {
    expect(portMappingsCheck([])).toMatchObject({ status: 'ok', code: 'none' })
    expect(portMappingsCheck([mapping({ enabled: false })])).toMatchObject({ status: 'ok' })
    expect(portMappingsCheck([mapping(), mapping({ externalPort: 22, enabled: false }), mapping({ protocol: 'UDP', externalPort: 51820, description: '' })])).toMatchObject({
      status: 'warn',
      code: 'open',
      params: { n: 2 },
      details: ['TCP 8080 → 192.168.0.9:80 (cam)', 'UDP 51820 → 192.168.0.9:80'],
    })
    expect(portMappingsCheck(null)).toMatchObject({ status: 'unknown' })
  })

  it('router ports: unencrypted access is a warning, the rest a note', () => {
    expect(routerPortsCheck([])).toMatchObject({ status: 'ok', code: 'none' })
    expect(routerPortsCheck([53, 80, 443])).toMatchObject({ status: 'info', code: 'open', params: { n: 3 }, details: ['53 · DNS', '80 · HTTP', '443 · HTTPS'] })
    expect(routerPortsCheck([23, 80, 21])).toMatchObject({ status: 'warn', code: 'plain', params: { ports: 'Telnet, FTP' } })
    expect(routerPortsCheck(null)).toMatchObject({ status: 'unknown' })
    // A port that was not asked about is not reported.
    expect(routerPortsCheck([12345])).toMatchObject({ status: 'ok', code: 'none' })
  })

  it('address translation: read off the router\'s outside address', () => {
    expect(natCheck('203.0.113.7')).toMatchObject({ status: 'ok', code: 'public' })
    expect(natCheck('192.168.1.2')).toMatchObject({ status: 'warn', code: 'double', params: { address: '192.168.1.2' } })
    expect(natCheck('10.0.0.5')).toMatchObject({ code: 'double' })
    expect(natCheck('100.72.3.4')).toMatchObject({ status: 'warn', code: 'cgnat' })
    for (const unknown of [null, '', 'unknown', '0.0.0']) expect(natCheck(unknown)).toMatchObject({ status: 'unknown' })
  })
})

describe('an audit out of storage', () => {
  it('comes back when it is one, without the entries that are not checks', () => {
    const good = arpCheck([ROUTER], ROUTER.ip)
    expect(storedAudit({ t: 5, checks: [good, null, { ...good, id: 'weather' }, { ...good, status: 'fine' }, { ...good, details: [1] }] })).toEqual({ t: 5, checks: [good] })
    for (const value of [null, 'x', {}, { t: 'now', checks: [] }, { t: 5 }]) expect(storedAudit(value)).toBeNull()
  })
})

describe('services', () => {
  it('each port asked about has a name, and the risky ones say why', () => {
    for (const { port } of [...DEVICE_PORTS, ...ROUTER_PORTS]) expect(portName(port)).not.toBe(String(port))
    expect(portRisk(23)).toBe('plain')
    expect(portRisk(21)).toBe('plain')
    expect(portRisk(3389)).toBe('remote')
    expect(portRisk(5900)).toBe('remote')
    expect(portRisk(443)).toBeNull()
    expect(portName(4444)).toBe('4444')
    // No port is asked about twice.
    expect(new Set(DEVICE_PORTS.map((entry) => entry.port)).size).toBe(DEVICE_PORTS.length)
  })
})

describe('the guess at what a device is', () => {
  const kind = (ports: number[], name: string | null = null, vendor: string | null = null, isRouter = false) => guessDeviceKind({ vendor, name, ports, isRouter })

  it('takes the router for the router, whatever else it offers', () => {
    expect(kind([80, 443, 631], 'printer', 'Brother', true)).toBe('router')
  })

  it('goes by the open ports first', () => {
    expect(kind([80, 631, 9100])).toBe('printer')
    expect(kind([554, 80])).toBe('camera')
    expect(kind([8008, 8009])).toBe('tv')
    expect(kind([62078])).toBe('phone')
    expect(kind([445, 139, 3389])).toBe('computer')
    expect(kind([88, 445, 548, 5900])).toBe('computer')
    expect(kind([32400, 80])).toBe('nas')
    expect(kind([1883])).toBe('iot')
    expect(kind([22])).toBe('computer')
  })

  it('goes by the name the device gives itself where the ports say little', () => {
    expect(kind([], 'Jisoo-iPhone')).toBe('phone')
    expect(kind([], 'LG-webOS-TV')).toBe('tv')
    expect(kind([80], 'DiskStation')).toBe('nas')
    expect(kind([], 'HomePod-Kitchen')).toBe('speaker')
    expect(kind([], 'PlayStation-5')).toBe('console')
    expect(kind([], 'studio-MacBook-Pro')).toBe('computer')
    expect(kind([80], 'doorbell-front')).toBe('camera')
  })

  it('goes by the maker last, and only where a maker makes one kind of thing', () => {
    expect(kind([80], null, 'Seiko Epson')).toBe('printer')
    expect(kind([], null, 'Hangzhou Hikvision Digital Technology')).toBe('camera')
    expect(kind([80], null, 'Espressif')).toBe('iot')
    expect(kind([], null, 'Synology Incorporated')).toBe('nas')
    expect(kind([7000, 5000], null, 'Apple')).toBe('tv')
    // A maker of many kinds of things says nothing by itself.
    expect(kind([], null, 'Apple')).toBe('unknown')
    expect(kind([], null, 'Samsung Electronics')).toBe('unknown')
  })

  it('says so when it cannot tell', () => {
    expect(kind([])).toBe('unknown')
    expect(kind([80, 443])).toBe('unknown')
    expect(guessDeviceKind({ vendor: null, name: null })).toBe('unknown')
  })
})

import { Fragment, useCallback, useEffect, useState, type ReactNode } from 'react'
import { fmt } from '@shared/i18n'
import { rssiQuality } from '@shared/signal'
import type { ConnectionDetails, PublicIpInfo, RouterInfo } from '@shared/types'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { useLiveRssi } from '../components/Sidebar'
import { Card, Disclosure, Empty, Status } from '../components/ui'
import { formatDateTime, formatRate, qualityTone } from '../format'
import { useLocale, useT } from '../hooks'
import { useApp } from '../store'

function Rows({ items }: { items: [string, ReactNode][] }) {
  const t = useT()
  return (
    <dl className="kv">
      {items.map(([label, value]) => (
        <Fragment key={label}>
          <dt>{label}</dt>
          <dd>{value === null || value === undefined || value === '' ? <span className="faint">{t.common.notAvailable}</span> : value}</dd>
        </Fragment>
      ))}
    </dl>
  )
}

export function ConnectionPage() {
  const t = useT()
  const c = t.connection
  const locale = useLocale()
  const link = useApp((state) => state.scan.link)
  const rssi = useLiveRssi()

  const [details, setDetails] = useState<ConnectionDetails | null>(null)
  const [router, setRouter] = useState<RouterInfo | null>(null)
  const [publicIp, setPublicIp] = useState<PublicIpInfo | 'loading' | 'failed' | null>(null)

  const load = useCallback(() => {
    void window.api.connection.getDetails().then(setDetails)
    setRouter(null)
    void window.api.connection.getRouterInfo().then(setRouter, () => setRouter({ found: false } as RouterInfo))
  }, [])

  // Reload when the Mac joins another network or access point.
  useEffect(() => {
    load()
    setPublicIp(null)
  }, [load, link?.ssid, link?.bssid, link?.connected])

  const lookup = () => {
    setPublicIp('loading')
    window.api.connection.getPublicIp().then(setPublicIp, () => setPublicIp('failed'))
  }

  const mono = (value: string | null | undefined) => (value ? <span className="mono">{value}</span> : null)
  // An address may wrap after a colon, never in the middle of a group.
  const breakable = (value: string) =>
    value.split(/(?<=:)/).map((part, i) => (
      <Fragment key={i}>
        {i > 0 && <wbr />}
        {part}
      </Fragment>
    ))
  // The span keeps each line on the surrounding 13px line box, level with its label.
  const list = (values: string[]) =>
    values.length > 0
      ? values.map((value) => (
          <div key={value}>
            <span className="mono">{breakable(value)}</span>
          </div>
        ))
      : null
  const channel = link?.channel
  const snr = rssi !== null && link?.noise != null ? rssi - link.noise : null

  return (
    <Page
      title={c.title}
      subtitle={c.subtitle}
      actions={
        <button className="btn" onClick={load}>
          <Icon name="refresh" size={14} />
          {t.common.refresh}
        </button>
      }
    >
      <div className="stack">
        <div className="grid-2 stacks">
          <div className="stack">
            <Card title={c.wifi}>
              {link?.connected ? (
                <Rows
                  items={[
                    [c.ssid, link.ssid],
                    [c.bssid, mono(link.bssid)],
                    [c.signal, rssi !== null ? <Status tone={qualityTone(rssiQuality(rssi))}>{rssi} dBm · {t.quality[rssiQuality(rssi)]}</Status> : null],
                    [c.noise, link.noise !== null ? `${link.noise} dBm` : null],
                    [c.snr, snr !== null ? `${snr} dB` : null],
                    [c.channel, channel ? `${channel.number} · ${fmt(t.common.band, { band: channel.band })} · ${channel.width} MHz` : null],
                    [c.standard, link.standard],
                    [c.security, link.security],
                    [c.txRate, link.txRate !== null ? formatRate(link.txRate) : null],
                    [c.txPower, link.txPower !== null ? `${link.txPower} mW` : null],
                    [c.country, link.countryCode],
                  ]}
                />
              ) : (
                <Empty icon="wifi">
                  <p>{c.notConnected}</p>
                </Empty>
              )}
            </Card>

            <Card
              title={c.router}
              action={
                details?.gateway ? (
                  <button className="btn" onClick={() => void window.api.app.openRouterAdmin()}>
                    <Icon name="external" size={14} />
                    {c.openAdmin}
                  </button>
                ) : undefined
              }
            >
              <Rows
                items={[
                  [c.routerAddress, mono(details?.gateway)],
                  [c.routerMac, mono(details?.gatewayMac)],
                  [c.routerVendor, router?.manufacturer ?? details?.gatewayVendor],
                  [c.routerName, router?.friendlyName],
                  [c.routerModel, [router?.modelName, router?.modelNumber].filter((part, i, all) => part && all.indexOf(part) === i).join(' ') || router?.modelDescription],
                  [c.routerFirmware, router?.firmware ?? router?.server],
                ]}
              />
              {router === null ? (
                <p className="hint" style={{ marginTop: 10, display: 'flex', alignItems: 'center', gap: 6 }}>
                  <i className="spinner" /> {c.routerSearching}
                </p>
              ) : router.found ? null : details?.gateway && !details.gatewayMac ? (
                <div className="lookup">
                  <button className="btn" onClick={() => void window.api.app.openSystemPane('localNetwork')}>
                    {t.common.openSystemSettings}
                  </button>
                  <span className="hint">{c.routerBlocked}</span>
                </div>
              ) : (
                <p className="hint" style={{ marginTop: 10 }}>
                  {c.routerUnknown}
                </p>
              )}
            </Card>
          </div>

          <div className="stack">
            <Card title={c.ip}>
              <Rows
                items={[
                  [c.interface, details?.interfaceName],
                  [c.ipv4, mono(details?.ipv4)],
                  [c.subnetMask, details?.subnetMask ? <span className="mono">{details.subnetMask}{details.prefix !== null ? ` (/${details.prefix})` : ''}</span> : null],
                  [c.gateway, mono(details?.gateway)],
                  [c.dns, details ? list(details.dnsServers) : null],
                  [c.searchDomains, details?.searchDomains.join(', ')],
                  [c.dhcp, details ? (details.dhcp.enabled ? c.dhcpOn : c.dhcpOff) : null],
                  [c.dhcpServer, mono(details?.dhcp.server)],
                  [c.lease, details?.dhcp.leaseEnd ? formatDateTime(details.dhcp.leaseEnd, locale) : null],
                  [c.ipv6, details ? list(details.ipv6) : null],
                  [c.macAddress, mono(details?.macAddress)],
                  [c.mtu, details?.mtu],
                ]}
              />
            </Card>

            <Card title={c.internet}>
              <Rows
                items={[
                  [c.publicIp, typeof publicIp === 'object' && publicIp ? <span className="mono">{publicIp.ip}</span> : null],
                  [c.location, typeof publicIp === 'object' && publicIp ? [publicIp.country, publicIp.colo].filter(Boolean).join(' · ') : null],
                ]}
              />
              <div className="lookup">
                <button className="btn" disabled={publicIp === 'loading'} onClick={lookup}>
                  {publicIp === 'loading' ? <i className="spinner" /> : <Icon name="search" size={14} />}
                  {c.publicIpLookup}
                </button>
                <span className="hint">{publicIp === 'failed' ? c.publicIpFailed : c.publicIpHint}</span>
              </div>
            </Card>
          </div>
        </div>

        <Card
          title={c.guide}
          hint={c.guideIntro}
          action={
            <>
              <button className="btn" onClick={() => void window.api.app.openSystemPane('wifi')}>
                {c.openWifiSettings}
              </button>
              <button className="btn" onClick={() => void window.api.app.openSystemPane('network')}>
                {c.openNetworkSettings}
              </button>
            </>
          }
        >
          {c.guides.map((guide) => (
            <Disclosure key={guide.title} title={guide.title}>
              <ol>
                {guide.steps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ol>
            </Disclosure>
          ))}
        </Card>
      </div>
    </Page>
  )
}

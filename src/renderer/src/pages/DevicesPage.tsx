import { useEffect, useMemo, useState } from 'react'
import { fmt, relativeTime } from '@shared/i18n'
import { toInt } from '@shared/lan'
import { guessDeviceKind, portName, portRisk } from '@shared/services'
import type { DeviceScanProgress, DeviceScanResult, LanDevice } from '@shared/types'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { Badge, Empty } from '../components/ui'
import { useNow, useT } from '../hooks'
import { useApp } from '../store'

type SortKey = 'name' | 'ip' | 'mac' | 'vendor'

/** What a device is called on the page: the user's name for it, else the one it gives itself. */
const nameOf = (device: LanDevice): string | null => device.label || device.hostname

/** Sort value per column; null sorts last whichever way the column is sorted. */
function sortValue(device: LanDevice, key: SortKey): string | number | null {
  switch (key) {
    case 'name':
      return nameOf(device)?.toLocaleLowerCase() ?? null
    case 'ip':
      return toInt(device.ip)
    case 'mac':
      return device.mac || null
    case 'vendor':
      return device.vendor?.toLocaleLowerCase() ?? null
  }
}

export function DevicesPage() {
  const t = useT()
  const d = t.devices
  const now = useNow(10_000)
  const connected = useApp((state) => Boolean(state.scan.link?.connected))
  const toast = useApp((state) => state.toast)

  const [result, setResult] = useState<DeviceScanResult | null>(null)
  const [scanning, setScanning] = useState(false)
  const [progress, setProgress] = useState<DeviceScanProgress | null>(null)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState<{ key: SortKey; descending: boolean }>({ key: 'ip', descending: false })
  /** The device being renamed, by hardware address, and what has been typed so far. */
  const [renaming, setRenaming] = useState<{ mac: string; text: string } | null>(null)

  useEffect(() => {
    void window.api.devices.getLast().then(setResult)
    return window.api.devices.onProgress(setProgress)
  }, [])

  const scan = async () => {
    setScanning(true)
    setProgress(null)
    try {
      setResult(await window.api.devices.scan())
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    } finally {
      setScanning(false)
    }
  }

  const [probing, setProbing] = useState(false)
  const probe = async () => {
    setProbing(true)
    setProgress(null)
    try {
      const updated = await window.api.devices.probeServices()
      if (updated) setResult(updated)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    } finally {
      setProbing(false)
    }
  }

  const exportCsv = async () => {
    try {
      if (await window.api.devices.exportCsv()) toast(d.exported)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    }
  }

  const rename = async () => {
    if (!renaming) return
    setRenaming(null)
    try {
      const updated = await window.api.devices.setLabel(renaming.mac, renaming.text)
      if (updated) setResult(updated)
    } catch (error) {
      toast(error instanceof Error ? error.message : String(error), true)
    }
  }

  const needle = query.trim().toLocaleLowerCase()
  const devices = useMemo(() => {
    const direction = sort.descending ? -1 : 1
    return (result?.devices ?? [])
      .filter((device) => !needle || [device.label, device.hostname, device.ip, device.mac, device.vendor].some((field) => field?.toLocaleLowerCase().includes(needle)))
      .sort((a, b) => {
        const va = sortValue(a, sort.key)
        const vb = sortValue(b, sort.key)
        if (va === vb) return toInt(a.ip) - toInt(b.ip)
        if (va === null) return 1
        if (vb === null) return -1
        return (typeof va === 'number' && typeof vb === 'number' ? va - vb : String(va).localeCompare(String(vb))) * direction
      })
  }, [result, needle, sort])

  const header = (key: SortKey, label: string) => (
    <th
      className="sortable"
      aria-sort={sort.key === key ? (sort.descending ? 'descending' : 'ascending') : undefined}
      onClick={() => setSort((current) => ({ key, descending: current.key === key ? !current.descending : false }))}
    >
      {label}
      <span className="sort">{sort.key === key ? (sort.descending ? '↓' : '↑') : ''}</span>
    </th>
  )
  const sweeping = progress && progress.done < progress.total
  /** Whether the devices have been asked for their services since this scan. */
  const probed = result?.devices.some((device) => device.ports !== undefined) ?? false

  return (
    <Page
      title={d.title}
      subtitle={result ? `${fmt(d.found, { n: result.devices.length, subnet: result.subnet })} · ${fmt(d.lastScan, { time: relativeTime(t, result.t, now) })}` : d.subtitle}
      flush
      width="list"
      actions={
        <>
          {result && result.devices.length > 0 && (
            <button className="btn" onClick={() => void exportCsv()}>
              <Icon name="download" size={14} />
              {d.exportCsv}
            </button>
          )}
          {result && result.devices.length > 1 && (
            <button className="btn" disabled={scanning || probing} title={d.probeHint} onClick={() => void probe()}>
              {probing ? <i className="spinner" /> : <Icon name="search" size={14} />}
              {d.probe}
            </button>
          )}
          <button className="btn primary" disabled={scanning || probing || !connected} onClick={() => void scan()}>
            {scanning ? <i className="spinner" /> : <Icon name="search" size={14} />}
            {d.scan}
          </button>
        </>
      }
    >
      {scanning && (
        <div className="scan-progress">
          <span className="muted">{sweeping ? fmt(d.scanning, { done: progress.done, total: progress.total }) : progress ? d.resolving : t.status.scanning}</span>
          <div className="progress">
            <i style={{ width: `${progress ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      {probing && (
        <div className="scan-progress">
          <span className="muted">{fmt(d.probing, { done: progress?.done ?? 0, total: progress?.total ?? result?.devices.length ?? 0 })}</span>
          <div className="progress">
            <i style={{ width: `${progress && progress.total > 0 ? (progress.done / progress.total) * 100 : 0}%` }} />
          </div>
        </div>
      )}

      {result?.blocked && !scanning && (
        <div className="banner inline" role="alert">
          <Icon name="lock" size={18} />
          <div className="banner-text">
            <strong>{d.blockedTitle}</strong>
            <span>{d.blockedBody}</span>
          </div>
          <button className="btn" onClick={() => void window.api.app.openSystemPane('localNetwork')}>
            {t.common.openSystemSettings}
          </button>
        </div>
      )}

      {!result ? (
        <Empty icon="devices" title={d.subtitle}>
          <p>{connected ? d.intro : d.notConnected}</p>
        </Empty>
      ) : (
        <>
          <div className="toolbar">
            <div className="search">
              <Icon name="search" size={14} />
              <input className="input" type="search" placeholder={d.search} value={query} onChange={(event) => setQuery(event.target.value)} />
            </div>
            {result.truncated && <span className="hint">{fmt(d.truncated, { subnet: result.subnet })}</span>}
          </div>
          <div className="table-wrap fit">
            {devices.length === 0 ? (
              <Empty icon="devices">
                <p>{needle ? d.noMatch : d.empty}</p>
              </Empty>
            ) : (
              <table className="data devices-table">
                <thead>
                  <tr>
                    {header('name', d.name)}
                    {header('ip', d.ip)}
                    {header('mac', d.mac)}
                    {header('vendor', d.vendor)}
                    {probed && <th>{d.services}</th>}
                  </tr>
                </thead>
                <tbody>
                  {devices.map((device) => (
                    <tr key={device.mac + device.ip}>
                      <td>
                        <span className="name-cell">
                          <Icon name={device.isGateway ? 'router' : 'devices'} size={15} />
                          {renaming?.mac === device.mac && device.mac ? (
                            <input
                              className="input name-edit"
                              autoFocus
                              maxLength={64}
                              aria-label={d.rename}
                              placeholder={device.hostname ?? d.unknownName}
                              title={d.renameHint}
                              value={renaming.text}
                              onChange={(event) => setRenaming({ mac: device.mac, text: event.target.value })}
                              onBlur={() => void rename()}
                              onKeyDown={(event) => {
                                if (event.key === 'Enter') void rename()
                                if (event.key === 'Escape') setRenaming(null)
                              }}
                            />
                          ) : device.label ? (
                            <span className="name" title={device.hostname ? fmt(d.givenName, { name: device.hostname }) : undefined}>
                              {device.label}
                            </span>
                          ) : (
                            <span className={`name ${device.hostname ? '' : 'faint'} ${device.nameRemembered ? 'remembered' : ''}`} title={device.nameRemembered ? d.rememberedHint : undefined}>
                              {device.hostname ?? d.unknownName}
                            </span>
                          )}
                          {device.isSelf && <Badge tone="accent">{d.thisMac}</Badge>}
                          {device.isGateway && <Badge>{d.router}</Badge>}
                          {device.isNew && (
                            <span title={d.newHint}>
                              <Badge tone="warning">{d.isNew}</Badge>
                            </span>
                          )}
                          {device.mac && renaming?.mac !== device.mac && (
                            <button
                              className="btn ghost icon small row-action"
                              title={d.rename}
                              aria-label={`${d.rename}: ${nameOf(device) ?? device.ip}`}
                              onClick={() => setRenaming({ mac: device.mac, text: device.label ?? '' })}
                            >
                              <Icon name="pencil" size={13} />
                            </button>
                          )}
                        </span>
                      </td>
                      <td className="mono selectable">{device.ip}</td>
                      <td className="mono selectable">{device.mac || <span className="faint">{t.common.notAvailable}</span>}</td>
                      <td>
                        {device.vendor ? (
                          <span className="clip wide">{device.vendor}</span>
                        ) : device.localMac ? (
                          <span className="faint" title={d.privateHint}>
                            {d.privateAddress}
                          </span>
                        ) : (
                          <span className="faint">{t.common.notAvailable}</span>
                        )}
                      </td>
                      {probed && (
                        <td>
                          {device.ports ? (
                            <span className="services">
                              <Badge tone="accent">{d.kind[guessDeviceKind({ vendor: device.vendor, name: device.label ?? device.hostname, ports: device.ports, isRouter: device.isGateway })]}</Badge>
                              {device.ports.length === 0 ? (
                                <span className="faint">{d.noServices}</span>
                              ) : (
                                device.ports.map((port) => {
                                  const risk = portRisk(port)
                                  return (
                                    <span key={port} title={`${port}${risk ? ` · ${risk === 'plain' ? d.riskPlain : d.riskRemote}` : ''}`}>
                                      <Badge tone={risk ? 'warning' : 'neutral'}>{portName(port)}</Badge>
                                    </span>
                                  )
                                })
                              )}
                            </span>
                          ) : (
                            <span className="faint">{t.common.notAvailable}</span>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </>
      )}
    </Page>
  )
}

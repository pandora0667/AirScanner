import { useMemo, useState } from 'react'
import { analyzeBand, isPscChannel, ownNetworkIds, type ChannelOption, type CongestionLevel } from '@shared/channels'
import { fmt } from '@shared/i18n'
import { BANDS, type Band } from '@shared/types'
import { Icon } from '../components/Icon'
import { Page } from '../components/Page'
import { ChannelChart } from '../components/charts/ChannelChart'
import { Badge, Card, Disclosure, Empty, Segmented, Status } from '../components/ui'
import { networkName, type Tone } from '../format'
import { useT } from '../hooks'
import { useApp } from '../store'

const LEVEL_TONE: Record<CongestionLevel, Tone> = { clear: 'good', light: 'good', moderate: 'warning', heavy: 'critical' }

export function ChannelsPage() {
  const t = useT()
  const c = t.channels
  const networks = useApp((state) => state.scan.networks)
  const supported = useApp((state) => state.scan.supportedChannels)
  const link = useApp((state) => state.scan.link)
  const country = useApp((state) => state.scan.countryCode)
  const selectedId = useApp((state) => state.selectedId)
  const select = useApp((state) => state.select)
  const setPage = useApp((state) => state.setPage)
  const setNetworkBand = useApp((state) => state.setNetworkBand)

  const [chosen, setChosen] = useState<Band | null>(null)
  const band = chosen ?? link?.channel?.band ?? '2.4'

  const active = useMemo(() => networks.filter((n) => n.active), [networks])
  const inBand = useMemo(() => active.filter((n) => n.channel.band === band), [active, band])
  const ownIds = useMemo(() => ownNetworkIds(active), [active])
  const analysis = useMemo(() => analyzeBand(band, networks, supported[band]), [band, networks, supported])
  // The network to name in the advice: the connected one, else the strongest with a name.
  const own = inBand
    .filter((n) => ownIds.has(n.id))
    .sort((a, b) => Number(b.connected) - Number(a.connected) || Number(b.ssid !== null) - Number(a.ssid !== null) || b.rssi - a.rssi)[0]
  const selected = inBand.find((n) => n.id === selectedId)

  // CoreWLAN reports an empty list for a band the hardware or region does not offer.
  const unsupported = supported[band].length === 0 && Object.values(supported).some((list) => list.length > 0)
  const { current, best, verdict } = analysis

  let title = c.noneTitle
  let body = c.noneBody
  if (best && current && verdict === 'switch') {
    title = fmt(c.switchTitle, { channel: best.channel })
    body = fmt(c.switchBody, { ssid: own ? networkName(own, t) : '', current: current.channel, overlapping: current.overlapping, channel: best.channel })
  } else if (current && verdict === 'keep') {
    title = fmt(c.keepTitle, { channel: current.channel })
    body = fmt(c.keepBody, { ssid: own ? networkName(own, t) : '', width: analysis.width })
  } else if (best) {
    title = fmt(c.bestTitle, { channel: best.channel })
    body = c.bestBody
  }

  const sameBlock = (a: ChannelOption, b: ChannelOption | null) => b !== null && a.lowMHz === b.lowMHz && a.highMHz === b.highMHz
  const allowed24 = supported['2.4'].length > 0 ? `${supported['2.4'][0]}–${supported['2.4'][supported['2.4'].length - 1]}` : null

  return (
    <Page
      title={c.title}
      subtitle={c.subtitle}
      actions={
        <Segmented
          label={t.networks.filterBand}
          value={band}
          onChange={(value) => setChosen(value)}
          options={BANDS.map((b) => ({
            value: b,
            label: `${fmt(t.common.band, { band: b })} · ${active.filter((n) => n.channel.band === b).length}`,
          }))}
        />
      }
    >
      <div className="stack">
        <Card
          title={c.spectrum}
          hint={c.spectrumHint}
          action={
            <div className="legend">
              <span className="legend-item">
                <i className="legend-key box" style={{ background: 'var(--series-1)' }} />
                {c.you}
              </span>
              <span className="legend-item">
                <i className="legend-key box" style={{ background: 'var(--muted-mark)' }} />
                {fmt(c.networksInBand, { n: inBand.length - inBand.filter((n) => ownIds.has(n.id)).length })}
              </span>
            </div>
          }
        >
          {unsupported ? (
            <Empty icon="bars">
              <p>{fmt(c.unsupportedBand, { band })}</p>
            </Empty>
          ) : (
            <>
              <ChannelChart band={band} networks={inBand} ownIds={ownIds} analysis={analysis} selectedId={selectedId} onSelect={select} />
              <p className="hint chart-caption">{c.congestionHint}</p>
              {inBand.length === 0 && <p className="hint chart-caption">{c.emptyBand}</p>}
              {selected && (
                <div className="selection-strip">
                  <strong className="clip">{networkName(selected, t)}</strong>
                  <span className="muted num">
                    {t.detail.channel} {selected.channel.number} · {selected.channel.width} MHz · {selected.rssi} dBm · {selected.security.label}
                  </span>
                  <div style={{ flex: 1 }} />
                  <button
                    className="btn"
                    onClick={() => {
                      setNetworkBand(band)
                      setPage('networks')
                    }}
                  >
                    {t.detail.title}
                  </button>
                </div>
              )}
              <Disclosure title={t.signal.table}>
                <table className="data plain">
                  <thead>
                    <tr>
                      <th>{c.tableChannel}</th>
                      <th className="right">{c.tableNetworks}</th>
                      <th className="right">{c.tableStrongest}</th>
                      <th>{c.tableLevel}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {analysis.channels.map((channel) => (
                      <tr key={channel.channel}>
                        <td className="num">
                          {channel.channel} {channel.dfs && <span className="faint">{c.dfs}</span>}
                        </td>
                        <td className="right num">{channel.overlapping}</td>
                        <td className="right num">{channel.strongest ? `${channel.strongest.rssi} dBm` : t.common.notAvailable}</td>
                        <td>
                          <Status tone={LEVEL_TONE[channel.level]}>{c.level[channel.level]}</Status>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </Disclosure>
            </>
          )}
        </Card>

        {!unsupported && (
          <div className="grid-2 collapse lead">
            <Card title={c.recommendation}>
              <div className="recommendation">
                <Icon name={verdict === 'switch' ? 'refresh' : verdict === 'keep' ? 'check' : 'info'} size={22} />
                <div>
                  <h3>{title}</h3>
                  <p className="muted">{body}</p>
                </div>
              </div>
              {analysis.options.length > 0 && (
                <>
                  <h3 className="sub-title">{fmt(c.ranking, { width: analysis.width })}</h3>
                  <table className="data plain">
                    <thead>
                      <tr>
                        <th>{c.rankChannel}</th>
                        <th>{c.rankLoad}</th>
                        <th className="right">{c.rankOverlap}</th>
                        <th className="right">{c.rankStrongest}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {analysis.options.slice(0, 5).map((option, index) => (
                        <tr key={option.channel}>
                          <td>
                            <span className="rank-channel">
                              <strong className="num">{option.channel}</strong>
                              {index === 0 && <Badge tone="accent">{c.recommended}</Badge>}
                              {sameBlock(option, current) && <Badge>{c.yourChannel}</Badge>}
                              {option.dfs && <Badge>{c.dfs}</Badge>}
                              {isPscChannel(band, option.channel) && <Badge>{c.psc}</Badge>}
                            </span>
                          </td>
                          <td>
                            <Status tone={LEVEL_TONE[option.level]}>{c.level[option.level]}</Status>
                          </td>
                          <td className="right num">{option.overlapping}</td>
                          <td className="right num">{option.strongest ? `${option.strongest.rssi} dBm` : t.common.notAvailable}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </>
              )}
            </Card>

            <Card title={c.howTo}>
              <p className="muted">{c.howToBody}</p>
              <div style={{ margin: '12px 0' }}>
                <button className="btn" onClick={() => void window.api.app.openRouterAdmin()}>
                  <Icon name="external" size={14} />
                  {c.openRouter}
                </button>
              </div>
              <ul className="notes">
                {band === '2.4' && <li>{c.width24Note}</li>}
                {band === '5' && <li>{c.dfsHint}</li>}
                <li>{country && allowed24 ? fmt(c.regulatory, { country, channels: allowed24 }) : c.regulatoryUnknown}</li>
              </ul>
            </Card>
          </div>
        )}
      </div>
    </Page>
  )
}

import { fmt, relativeTime } from '@shared/i18n'
import { rssiPercent, rssiQuality } from '@shared/signal'
import type { WifiNetwork } from '@shared/types'
import { formatRate, networkName, qualityTone, securityTone } from '../format'
import { useNow, useT } from '../hooks'
import { MAX_TRACKED } from '@shared/history'
import { useApp } from '../store'
import { Icon } from './Icon'
import { TimeChart } from './charts/TimeChart'
import { Badge, Meter, Status } from './ui'

const HISTORY_WINDOW_MS = 15 * 60 * 1000

export function NetworkDetail({ network }: { network: WifiNetwork }) {
  const t = useT()
  const now = useNow(5000)
  const select = useApp((state) => state.select)
  const samples = useApp((state) => state.history[network.id])
  const tracked = useApp((state) => state.tracked)
  const toggleTracked = useApp((state) => state.toggleTracked)
  const setPage = useApp((state) => state.setPage)
  const interval = useApp((state) => state.scan.effectiveIntervalSec)

  const d = t.detail
  const dash = t.common.notAvailable
  const quality = rssiQuality(network.rssi)
  const tone = qualityTone(quality)
  const isTracked = network.id in tracked
  const canTrack = isTracked || Object.keys(tracked).length < MAX_TRACKED
  const { security, channel } = network
  const roamingAids = network.roaming ? (['k', 'v', 'r'] as const).filter((aid) => network.roaming![aid]).map((aid) => `802.11${aid}`) : []
  const pmf = security.pmf === 'required' ? d.pmfRequired : security.pmf === 'capable' ? d.pmfCapable : security.pmf === 'none' ? d.pmfNone : dash

  return (
    <aside className="detail" aria-label={d.title}>
      <div className="detail-head">
        <div style={{ minWidth: 0, flex: 1 }}>
          <h2 className="selectable">{networkName(network, t)}</h2>
          <div className="detail-badges">
            {network.connected && <Badge tone="accent">{t.common.connected}</Badge>}
            {!network.active && <Badge>{t.networks.stale}</Badge>}
            {network.hidden && <Badge>{t.networks.hiddenTag}</Badge>}
            <Badge>{t.generation[network.generation]}</Badge>
          </div>
        </div>
        <button className="btn ghost icon" aria-label={t.common.close} onClick={() => select(null)}>
          <Icon name="x" />
        </button>
      </div>

      <div className="detail-scroll">
        <div className="detail-signal">
          <div className="tile-value">
            {network.rssi}
            <small>dBm</small>
          </div>
          <Status tone={tone}>{t.quality[quality]}</Status>
        </div>
        <Meter value={rssiPercent(network.rssi) / 100} tone={tone === 'critical' ? 'critical' : tone === 'serious' || tone === 'warning' ? 'warning' : undefined} />

        <div className="detail-section">
          <h3>{d.signalHistory}</h3>
          {network.identified && (
            <button className={`btn ${isTracked ? 'active' : ''}`} disabled={!canTrack} onClick={() => { if (!isTracked) setPage('signal'); toggleTracked(network.id) }}>
              <Icon name="activity" size={14} />
              {d.trackSignal}
            </button>
          )}
        </div>
        {samples && samples.length >= 2 ? (
          <TimeChart
            series={[{ id: network.id, label: networkName(network, t), color: 'var(--series-1)', points: samples.map((s) => ({ t: s.t, v: s.rssi })) }]}
            from={Math.max(samples[0].t, now - HISTORY_WINDOW_MS)}
            to={Math.max(now, samples[samples.length - 1].t)}
            height={150}
            unit="dBm"
            gapMs={Math.max(45_000, interval * 3000)}
            area
            ariaLabel={d.signalHistory}
          />
        ) : (
          <p className="hint">{d.noHistory}</p>
        )}

        <div className="detail-section">
          <h3>{d.general}</h3>
        </div>
        <dl className="kv">
          <dt>{d.ssid}</dt>
          <dd>{network.ssid ?? dash}</dd>
          <dt>{d.bssid}</dt>
          <dd className="mono">{network.bssid ?? dash}</dd>
          <dt>{d.vendor}</dt>
          <dd>{network.vendor ?? (network.localMac ? t.networks.localMac : dash)}</dd>
          <dt>{d.firstSeen}</dt>
          <dd>{relativeTime(t, network.firstSeen, now)}</dd>
          <dt>{d.lastSeen}</dt>
          <dd>{relativeTime(t, network.lastSeen, now)}</dd>
          {network.ibss && (
            <>
              <dt>{d.adhoc}</dt>
              <dd>{t.common.yes}</dd>
            </>
          )}
        </dl>

        <div className="detail-section">
          <h3>{d.radio}</h3>
        </div>
        <dl className="kv">
          <dt>{d.channel}</dt>
          <dd>
            {channel.number} · {fmt(t.common.band, { band: channel.band })}
          </dd>
          <dt>{d.width}</dt>
          <dd>{channel.width} MHz</dd>
          <dt>{d.frequency}</dt>
          <dd>{fmt(d.channelRange, { low: channel.lowMHz, high: channel.highMHz })}</dd>
          <dt>{d.standard}</dt>
          <dd>{network.standard}</dd>
          <dt>{d.snr}</dt>
          <dd>{network.snr === null ? dash : `${network.snrEstimated ? '≈ ' : ''}${network.snr} dB`}</dd>
          <dt title={d.maxRateHint}>{d.maxRate}</dt>
          <dd>{network.maxRateMbps === null ? dash : formatRate(network.maxRateMbps)}</dd>
          <dt>{d.streams}</dt>
          <dd>{network.streams ?? dash}</dd>
          <dt>{d.utilization}</dt>
          <dd>{network.utilization === null ? dash : `${Math.round(network.utilization * 100)}%`}</dd>
          <dt>{d.stations}</dt>
          <dd>{network.stationCount ?? dash}</dd>
          <dt>{d.beacon}</dt>
          <dd>{network.beaconInterval} TU</dd>
          <dt>{d.country}</dt>
          <dd>{network.countryCode ?? dash}</dd>
          {network.roaming && (
            <>
              <dt title={d.fastRoamingHint}>{d.fastRoaming}</dt>
              <dd>{roamingAids.length > 0 ? roamingAids.join(' · ') : d.fastRoamingNone}</dd>
            </>
          )}
          {network.mlo && (
            <>
              <dt>{d.mlo}</dt>
              {/* How many links may run at once is only said when it is more than one: the figure for one is read differently by different makers. */}
              <dd>{network.mlo.maxLinks && network.mlo.maxLinks > 1 ? `${d.mloOn} · ${fmt(d.mloLinks, { n: network.mlo.maxLinks })}` : d.mloOn}</dd>
            </>
          )}
          {network.powerClass && (
            <>
              <dt>{d.powerClass}</dt>
              <dd>{network.powerClass === 'lpi' ? d.powerLpi : network.powerClass === 'sp' ? d.powerSp : d.powerVlp}</dd>
            </>
          )}
          {network.bssColor != null && (
            <>
              <dt>{d.bssColor}</dt>
              <dd>{network.bssColor}</dd>
            </>
          )}
        </dl>

        <div className="detail-section">
          <h3>{d.securitySection}</h3>
        </div>
        <dl className="kv">
          <dt>{d.security}</dt>
          <dd>
            <Status tone={securityTone(security.level)}>
              {security.label} · {t.securityLevel[security.level]}
            </Status>
          </dd>
          <dt>{d.ciphers}</dt>
          <dd>{security.ciphers.length > 0 ? security.ciphers.join(', ') : dash}</dd>
          <dt>{d.pmf}</dt>
          <dd>{pmf}</dd>
          <dt>{d.wps}</dt>
          <dd>{security.wps ? t.common.on : t.common.off}</dd>
        </dl>
      </div>
    </aside>
  )
}

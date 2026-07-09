import { useEffect, useRef, useState, useCallback } from 'react'
import { createChart, ColorType, CrosshairMode, createSeriesMarkers } from 'lightweight-charts'
import { fetchMonthRange } from '../massiveFinance'

const PRIMARY = 'NQ'
const TF      = '5m'

// ─────────────────────────────────────────────────────────────────────────────
// TradeChart — TradingView-quality candlestick chart built directly in the app.
//
// Shows last 6 hours of NQ 5-min bars + trade entry/exit markers.
// Auto-refreshes every 60 seconds. No TradingView needed.
// ─────────────────────────────────────────────────────────────────────────────

export default function TradeChart({ trades = [], livePrice = null }) {
  const containerRef = useRef(null)
  const chartRef     = useRef(null)
  const candleRef    = useRef(null)
  const markerRef    = useRef(null)
  const priceRef     = useRef(null)   // live price line
  const [loading, setLoading]   = useState(true)
  const [error,   setError]     = useState(null)
  const [barCount, setBarCount] = useState(0)
  const timerRef = useRef(null)

  // ── Initialize chart once ──────────────────────────────────────────────────
  useEffect(() => {
    if (!containerRef.current) return

    const chart = createChart(containerRef.current, {
      layout: {
        background: { type: ColorType.Solid, color: 'transparent' },
        textColor:  '#9ca3af',
        fontSize:   11,
        fontFamily: 'ui-monospace, monospace',
      },
      grid: {
        vertLines: { color: 'rgba(255,255,255,0.05)' },
        horzLines: { color: 'rgba(255,255,255,0.05)' },
      },
      crosshair: {
        mode: CrosshairMode.Normal,
        vertLine: { color: 'rgba(255,255,255,0.3)', width: 1 },
        horzLine: { color: 'rgba(255,255,255,0.3)', width: 1 },
      },
      rightPriceScale: {
        borderColor: 'rgba(255,255,255,0.1)',
        scaleMargins: { top: 0.05, bottom: 0.05 },
      },
      timeScale: {
        borderColor:      'rgba(255,255,255,0.1)',
        timeVisible:      true,
        secondsVisible:   false,
        tickMarkFormatter: (time) => {
          const d = new Date(time * 1000)
          return `${d.getHours().toString().padStart(2,'0')}:${d.getMinutes().toString().padStart(2,'0')}`
        },
      },
      width:  containerRef.current.clientWidth,
      height: 380,
    })

    const candleSeries = chart.addCandlestickSeries({
      upColor:          '#10b981',
      downColor:        '#ef4444',
      borderUpColor:    '#10b981',
      borderDownColor:  '#ef4444',
      wickUpColor:      '#10b981',
      wickDownColor:    '#ef4444',
    })

    chartRef.current  = chart
    candleRef.current = candleSeries

    // Resize observer
    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth })
      }
    })
    ro.observe(containerRef.current)

    return () => {
      ro.disconnect()
      chart.remove()
      chartRef.current  = null
      candleRef.current = null
      priceRef.current  = null
    }
  }, [])

  // ── Fetch data and paint ───────────────────────────────────────────────────
  const loadData = useCallback(async () => {
    if (!candleRef.current) return
    setError(null)

    try {
      const now   = new Date()
      const year  = now.getFullYear()
      const month = now.getMonth() + 1
      const prevY = month === 1 ? year - 1 : year
      const prevM = month === 1 ? 12 : month - 1

      const [curr, prev] = await Promise.all([
        fetchMonthRange(PRIMARY, TF, year, month),
        fetchMonthRange(PRIMARY, TF, prevY, prevM),
      ])

      const all = [...prev, ...curr].slice(-80)  // last ~7 hours of 5-min bars
      if (all.length === 0) {
        setError('No data — market may be closed or outside RTH hours')
        setLoading(false)
        return
      }

      const candles = all.map(b => ({
        time:  Math.floor(b.time / 1000),  // ms → seconds (TV format)
        open:  b.open,
        high:  b.high,
        low:   b.low,
        close: b.close,
      }))

      candleRef.current.setData(candles)
      setBarCount(candles.length)

      // Paint trade markers
      paintMarkers(candles)

      // Fit visible range
      chartRef.current.timeScale().fitContent()
      setLoading(false)
    } catch (e) {
      setError(e.message)
      setLoading(false)
    }
  }, [trades])

  // ── Paint entry/exit markers from trade log ────────────────────────────────
  function paintMarkers(candles) {
    if (!candleRef.current) return

    const markers = []

    for (const t of trades) {
      // Entry marker
      const entryBar = nearestBarTime(candles, t.entryTime)
      if (entryBar !== null) {
        markers.push({
          time:     entryBar,
          position: t.side === 'LONG' ? 'belowBar' : 'aboveBar',
          color:    t.side === 'LONG' ? '#10b981' : '#ef4444',
          shape:    t.side === 'LONG' ? 'arrowUp' : 'arrowDown',
          text:     `${t.side === 'LONG' ? '▲' : '▼'} ${t.entryPrice.toFixed(0)}`,
          size:     2,
        })
      }

      // Exit marker (only for closed trades)
      if (t.exitTime && t.exitPrice) {
        const exitBar = nearestBarTime(candles, t.exitTime)
        if (exitBar !== null) {
          const win = t.pnlDollars >= 0
          const pnl = win ? `+$${t.pnlDollars.toFixed(0)}` : `-$${Math.abs(t.pnlDollars).toFixed(0)}`
          markers.push({
            time:     exitBar,
            position: win ? 'aboveBar' : 'belowBar',
            color:    win ? '#0d9488' : '#9f1239',
            shape:    'circle',
            text:     `✕ ${pnl}`,
            size:     1,
          })
        }
      }
    }

    // Sort by time (required by lightweight-charts)
    markers.sort((a, b) => a.time - b.time)
    // v5: use createSeriesMarkers instead of setMarkers
    if (markerRef.current) {
      try { markerRef.current.detachPrimitive ? markerRef.current.detachPrimitive() : null } catch {}
    }
    markerRef.current = createSeriesMarkers(candleRef.current, markers)
  }

  // ── Live price line ────────────────────────────────────────────────────────
  useEffect(() => {
    if (!chartRef.current || !livePrice) return
    try {
      // Remove old price line
      if (priceRef.current && candleRef.current) {
        try { candleRef.current.removePriceLine(priceRef.current) } catch {}
      }
      priceRef.current = candleRef.current.createPriceLine({
        price:         livePrice,
        color:         '#60a5fa',
        lineWidth:     1,
        lineStyle:     2,  // dashed
        axisLabelVisible: true,
        title:         'Live',
      })
    } catch {}
  }, [livePrice])

  // ── Re-paint markers when trades change ───────────────────────────────────
  useEffect(() => {
    if (!candleRef.current || loading) return
    // Reload data to also pick up new candles
    loadData()
  }, [trades.length])

  // ── Initial load + 60s refresh ────────────────────────────────────────────
  useEffect(() => {
    loadData()
    timerRef.current = setInterval(loadData, 60_000)
    return () => clearInterval(timerRef.current)
  }, [])

  // ── Helper: find bar time nearest to a unix ms timestamp ─────────────────
  function nearestBarTime(candles, ms) {
    if (!candles.length || !ms) return null
    const targetSec = Math.floor(ms / 1000)
    let best = candles[0]
    let bestDiff = Math.abs(best.time - targetSec)
    for (const c of candles) {
      const d = Math.abs(c.time - targetSec)
      if (d < bestDiff) { best = c; bestDiff = d }
    }
    // Only accept if within 10 bars (50 minutes on 5m chart)
    return bestDiff < 50 * 60 ? best.time : null
  }

  return (
    <div style={{ position: 'relative' }}>
      {/* Status bar */}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 10,
        marginBottom: 6, fontSize: 11, color: 'var(--text-dim)',
      }}>
        <span>NQ 5m · last {barCount} bars</span>
        <span>·</span>
        <span style={{ color: '#60a5fa' }}>
          {livePrice ? `Live: ${livePrice.toFixed(2)}` : 'Waiting for price...'}
        </span>
        <div style={{ flex: 1 }} />
        <button
          onClick={loadData}
          style={{ fontSize: 10, color: 'var(--blue)', background: 'none',
            border: 'none', cursor: 'pointer', padding: 0 }}
        >
          ↻ refresh
        </button>
        <span style={{ color: 'var(--text-dim)' }}>auto every 60s</span>
      </div>

      {/* Legend */}
      <div style={{
        display: 'flex', gap: 14, marginBottom: 8, fontSize: 11,
        color: 'var(--text-dim)',
      }}>
        <span>▲ <span style={{ color: '#10b981' }}>Long entry</span></span>
        <span>▼ <span style={{ color: '#ef4444' }}>Short entry</span></span>
        <span>● <span style={{ color: '#0d9488' }}>Win exit</span></span>
        <span>● <span style={{ color: '#9f1239' }}>Loss exit</span></span>
        <span>— <span style={{ color: '#60a5fa' }}>Live price</span></span>
      </div>

      {/* Chart container */}
      <div
        ref={containerRef}
        style={{
          width: '100%', borderRadius: 8,
          border: '1px solid var(--border)',
          background: 'rgba(0,0,0,0.2)',
          overflow: 'hidden',
          minHeight: 380,
        }}
      />

      {/* Loading overlay */}
      {loading && (
        <div style={{
          position: 'absolute', top: 40, left: 0, right: 0, bottom: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0,0,0,0.3)', borderRadius: 8, fontSize: 13,
          color: 'var(--text-dim)',
        }}>
          Loading NQ candles from Massive...
        </div>
      )}

      {/* Error state */}
      {error && !loading && (
        <div style={{
          position: 'absolute', top: 40, left: 0, right: 0, bottom: 0,
          display: 'flex', alignItems: 'center', justifyContent: 'center',
          background: 'rgba(0,0,0,0.3)', borderRadius: 8, fontSize: 12,
          color: 'var(--red)', textAlign: 'center', padding: '0 20px',
        }}>
          {error}
        </div>
      )}
    </div>
  )
}

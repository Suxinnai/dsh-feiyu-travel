window.__ModuleLoader__.load({
  id: 'dsh-feiyu-travel',
  factory(require) {
    const React = require('react')
    const { createElement: h, useEffect, useRef, useState } = React
    const base = '/api/feiyu-travel'
    const refreshMs = 5_000
    const phases = { 'not-started': '尚未出发', traveling: '旅途中', returned: '已返程', unavailable: '状态暂不可读' }
    const deliveries = {
      'not-ready': '返程后推送', preparing: '准备图文', queued: '等待发送',
      sending: '发送中', sent: '已送达', attention: '有投递待核对', unknown: '投递状态暂不可读',
    }
    const currency = new Intl.NumberFormat('zh-CN', { style: 'currency', currency: 'CNY', maximumFractionDigits: 2 })
    const beijingOffset = 8 * 60 * 60 * 1000

    const css = `
.fvt{--ink:var(--dsw-alias-label-primary,#182440);--muted:var(--dsw-alias-label-secondary,#515e78);--line:var(--dsw-alias-border-l1,rgba(62,81,125,.18));--card:var(--dsw-alias-bg-layer-1,#fff);--wash:color-mix(in srgb,var(--ink) 4%,var(--card));--accent:var(--dsw-alias-label-primary,#2d4789);--serif:"Noto Serif SC","Source Han Serif SC","Songti SC","SimSun",serif;--sans:inherit;display:grid;gap:14px;max-width:970px;padding:4px 0 24px;color:var(--ink);font-family:var(--sans);font-size:14px;line-height:1.55;container:fvt/inline-size}
.fvt,.fvt *{box-sizing:border-box}
.fvt h2,.fvt h3,.fvt h4,.fvt p,.fvt ul,.fvt ol{margin:0}
.fvt-top{display:flex;justify-content:space-between;align-items:center;gap:14px;flex-wrap:wrap}
.fvt-top h2{font-size:22px;font-weight:700;letter-spacing:.015em}
.fvt-tools{display:flex;align-items:center;gap:10px;flex-wrap:wrap}
.fvt-sync{color:var(--muted);font-size:12px;font-variant-numeric:tabular-nums}
.fvt-refresh{appearance:none;border:1px solid var(--line);border-radius:9px;background:var(--card);color:var(--ink);font:inherit;font-size:12px;font-weight:600;cursor:pointer;padding:7px 12px;line-height:1.35}
.fvt-refresh:hover:not(:disabled){background:var(--wash);border-color:var(--muted)}
.fvt-refresh:disabled{cursor:progress;opacity:.65}
.fvt-refresh:focus-visible,.fvt-journal summary:focus-visible,.fvt-album button:focus-visible{outline:2px solid #6d8ed7;outline-offset:3px}
.fvt-alert{padding:9px 13px;border:1px solid color-mix(in srgb,#c2855c 45%,var(--line));border-radius:10px;background:var(--wash);font-size:13px;color:var(--ink)}
.fvt-hero{position:relative;isolation:isolate;overflow:hidden;min-height:225px;display:grid;grid-template-columns:minmax(0,1fr) minmax(120px,32%);border-radius:17px;background:radial-gradient(ellipse at 91% 16%,#3d5086 0%,transparent 64%),linear-gradient(126deg,#142341,#252e57 54%,#1d3260 100%);color:#fbfaff;border:1px solid rgba(149,167,230,.25)}
.fvt-hero::after{content:"";position:absolute;z-index:-1;width:430px;aspect-ratio:1;right:-174px;top:-156px;opacity:.31;pointer-events:none;border-radius:50%;background:repeating-radial-gradient(circle at center,transparent 0 30px,rgba(182,198,248,.35) 31px,transparent 32px 47px)}
.fvt-hero-main{align-self:center;min-width:0;padding:23px 7px 23px 25px;display:grid;gap:10px}
.fvt-phase{display:inline-flex;align-items:center;gap:7px;justify-self:start;border-radius:99px;background:#e1e7ff16;border:1px solid #e1e7ff39;padding:3px 9px;color:#f2f3ff;font-size:12px;line-height:1.35;font-weight:600}
.fvt-phase i{width:7px;height:7px;flex:none;border-radius:50%;background:#99a9cd}
.fvt-phase[data-active=true] i{background:#8ee7cc;box-shadow:0 0 0 3px #8ee7cc28}
.fvt-hero h3{font:700 clamp(23px,4.2cqi,37px)/1.2 var(--serif);letter-spacing:.025em;overflow-wrap:anywhere}
.fvt-hero p{font-size:13px;line-height:1.55;color:#dee5fa;overflow-wrap:anywhere}
.fvt-hero p.fvt-reason{max-width:48ch}
.fvt-hero .fvt-mood{color:#f0e4fb;font-size:12px}
.fvt-progress{display:grid;gap:5px;margin-top:3px;max-width:320px}
.fvt-progress span{font-size:12px;color:#e4eaff;font-variant-numeric:tabular-nums}
.fvt progress{appearance:none;-webkit-appearance:none;display:block;width:100%;height:6px;overflow:hidden;border:0;border-radius:99px;background:#e0eaff27;color:#91dfcc}
.fvt progress::-webkit-progress-bar{background:#e0eaff27;border-radius:99px}
.fvt progress::-webkit-progress-value{background:linear-gradient(90deg,#abc0fa,#94e0cc);border-radius:99px}
.fvt progress::-moz-progress-bar{background:linear-gradient(90deg,#abc0fa,#94e0cc);border-radius:99px}
.fvt-illustration{align-self:stretch;justify-self:stretch;margin:0;position:relative;min-width:0;pointer-events:none}
.fvt-illustration img{position:absolute;bottom:5px;right:0;display:block;width:118%;height:calc(100% - 10px);object-fit:contain;object-position:center bottom;filter:drop-shadow(0 7px 16px #0b133a50)}
.fvt-facts,.fvt-details{display:grid;gap:12px;min-width:0;grid-template-columns:repeat(auto-fit,minmax(min(100%,174px),1fr))}
.fvt-details{grid-template-columns:repeat(auto-fit,minmax(min(100%,278px),1fr));align-items:start}
.fvt-card{min-width:0;background:var(--card);border:1px solid var(--line);border-radius:13px;padding:14px 15px}
.fvt-card h4{display:block;font-size:13px;font-weight:650;color:var(--muted);line-height:1.4;margin:0 0 6px}
.fvt-number{display:block;font-size:19px;font-weight:650;line-height:1.3;overflow-wrap:anywhere;font-variant-numeric:tabular-nums}
.fvt-note{display:block;font-size:12px;color:var(--muted);margin-top:4px;overflow-wrap:anywhere}
.fvt-card .fvt-section-title{font-size:15px;font-weight:680;color:var(--ink);margin-bottom:11px}
.fvt-timeline{list-style:none;padding:0;display:grid;gap:0}
.fvt-timeline li{position:relative;padding:0 0 11px 16px;border-left:1px solid var(--line);margin-left:4px;min-width:0}
.fvt-timeline li:last-child{border-color:transparent;padding-bottom:0}
.fvt-timeline li::before{content:"";position:absolute;left:-4px;top:6px;width:7px;height:7px;border-radius:50%;background:#7994d2;box-shadow:0 0 0 3px var(--card)}
.fvt-timeline-heading{display:flex;flex-wrap:wrap;gap:4px 9px;align-items:baseline;color:var(--ink);font-size:13px}
.fvt-timeline-date{font-size:11px;color:var(--muted);font-variant-numeric:tabular-nums}
.fvt-timeline p{white-space:pre-wrap;overflow-wrap:anywhere;font-size:13px;margin-top:3px}
.fvt-timeline p.fvt-note{font-size:12px}
.fvt-diary-title{font-size:14px;font-weight:650;overflow-wrap:anywhere}
.fvt-journal{margin-top:8px;color:var(--muted)}
.fvt-journal summary{display:list-item;color:var(--ink);font-size:12px;font-weight:600;cursor:pointer;padding:5px 1px;list-style:disclosure-closed}
.fvt-journal[open] summary{list-style:disclosure-open}
.fvt-journal pre{white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;margin:6px 0 0;color:var(--ink);font:inherit;font-size:13px;line-height:1.65;max-height:430px;overflow:auto;padding:11px 12px;background:var(--wash);border-radius:9px}
.fvt-photo{margin:12px 0 0}
.fvt-photo img{display:block;width:100%;max-height:310px;object-fit:contain;border-radius:9px;background:var(--wash)}
.fvt-photo figcaption{font-size:12px;color:var(--muted);margin-top:5px}
.fvt-album{margin-top:14px;min-width:0}
.fvt-album header,.fvt-album-nav{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap}
.fvt-album header{font-size:13px;font-weight:650}
.fvt-album-count{font-size:12px;font-weight:400;color:var(--muted);font-variant-numeric:tabular-nums}
.fvt-album .fvt-photo{margin:8px 0}
.fvt-album .fvt-photo img{height:clamp(150px,40cqi,300px)}
.fvt-album-nav button:disabled{cursor:default}
@container fvt (max-width:460px){.fvt-hero{grid-template-columns:minmax(0,1fr) minmax(88px,30%);min-height:190px}.fvt-hero-main{padding:16px 3px 16px 15px;gap:8px}.fvt-hero h3{font-size:24px}.fvt-illustration img{right:-5px;width:130%;height:85%}.fvt-facts{grid-template-columns:repeat(auto-fit,minmax(min(100%,132px),1fr))}}
@container fvt (max-width:320px){.fvt-hero{grid-template-columns:minmax(0,1fr) 72px}.fvt-hero h3{font-size:20px}.fvt-hero p{font-size:12px}.fvt-illustration img{bottom:0;width:117%;height:72%;right:-4px}}
`

    function renderTime(value, clockOnly = false) {
      const instant = typeof value === 'number' ? value : (typeof value === 'string' ? Date.parse(value) : NaN)
      // UTC ISO formatting also works when a browser extension changes the default time zone.
      const shifted = new Date(instant + beijingOffset)
      if (!Number.isFinite(+shifted)) return null
      const iso = shifted.toISOString()
      return clockOnly ? iso.slice(11, 19) : `${Number(iso.slice(5, 7))}/${Number(iso.slice(8, 10))} ${iso.slice(11, 16)}`
    }

    function money(value) {
      return typeof value === 'number' && Number.isFinite(value) ? currency.format(value) : null
    }

    function useStatus() {
      const [view, setView] = useState({ snapshot: null, error: null, readAt: null, busy: true })
      const refresh = useRef(null)

      useEffect(() => {
        let mounted = true
        let pending = null

        async function poll(manual = false) {
          if (pending || (!manual && document.visibilityState === 'hidden')) return
          const controller = new AbortController()
          pending = controller
          if (manual) setView(current => ({ ...current, busy: true }))
          const timeout = window.setTimeout(() => controller.abort(), 10_000)
          try {
            const response = await fetch(base + '/status', { cache: 'no-store', signal: controller.signal })
            if (!response.ok) throw new Error(response.status === 401 || response.status === 403 ? 'auth' : 'request')
            const snapshot = await response.json()
            if (!snapshot || !Object.hasOwn(phases, snapshot.phase)) throw new Error('format')
            if (mounted) setView({ snapshot, error: null, readAt: Date.now(), busy: false })
          } catch (error) {
            if (mounted) setView(current => error.message === 'auth'
              ? { snapshot: null, readAt: null, busy: false, error: '登录已失效或无权访问云旅行。' }
              : { ...current, busy: false, error: '暂时无法读取云旅行状态。' })
          } finally {
            pending = null
            window.clearTimeout(timeout)
          }
        }

        const wake = () => { void poll() }
        refresh.current = () => { void poll(true) }
        document.addEventListener('visibilitychange', wake)
        window.addEventListener('focus', wake)
        const timer = window.setInterval(wake, refreshMs)
        wake()
        return () => {
          mounted = false
          refresh.current = null
          pending?.abort()
          window.clearInterval(timer)
          document.removeEventListener('visibilitychange', wake)
          window.removeEventListener('focus', wake)
        }
      }, [])

      return { ...view, refresh: () => refresh.current?.() }
    }

    function Fact({ label, value, detail }) {
      return h('section', { className: 'fvt-card' }, h('h4', null, label),
        h('strong', { className: 'fvt-number' }, value),
        detail ? h('span', { className: 'fvt-note' }, detail) : null)
    }

    function Hero({ snapshot, initial }) {
      const [showCharacter, setShowCharacter] = useState(true)
      const phase = snapshot?.phase
      const trip = snapshot?.trip
      const phaseLabel = snapshot?.working ? '正在推进' : (phases[phase] ?? (initial ? '读取中' : '状态暂不可读'))
      const dates = [trip?.startedOn ? `${trip.startedOn} 出发` : '', trip?.returnedOn ? `${trip.returnedOn} 返程` : ''].filter(Boolean).join(' · ')
      const planned = trip?.plannedDays
      const completed = trip?.completedDays
      const hasProgress = Number.isInteger(planned) && planned > 0 && Number.isInteger(completed) && completed >= 0
      const description = [trip?.reason, dates].filter(Boolean)
      return h('section', { className: 'fvt-hero', 'aria-label': '当前行程' },
        h('div', { className: 'fvt-hero-main' },
          h('span', { className: 'fvt-phase', 'data-active': Boolean(snapshot?.working || phase === 'traveling') }, h('i', { 'aria-hidden': 'true' }), phaseLabel),
          h('h3', null, trip?.destination || '大肥鱼的旅行'),
          ...description.map((line, index) => h('p', { className: index === 0 && trip?.reason ? 'fvt-reason' : undefined, key: index }, line)),
          trip?.mood ? h('p', { className: 'fvt-mood' }, `此刻心情 · ${trip.mood}`) : null,
          hasProgress ? h('div', { className: 'fvt-progress' },
            h('span', null, `已完成 ${completed} / ${planned} 天`),
            h('progress', { value: Math.min(completed, planned), max: planned, 'aria-label': '旅行日进度' }),
          ) : null,
        ),
        h('figure', { className: 'fvt-illustration', 'aria-hidden': 'true' }, showCharacter ? h('img', {
          src: base + '/character', alt: '', draggable: false, onError: () => setShowCharacter(false),
        }) : null),
      )
    }

    function Timeline({ entries }) {
      return h('section', { className: 'fvt-card' },
        h('h4', { className: 'fvt-section-title' }, '旅行足迹'),
        entries.length ? h('ol', { className: 'fvt-timeline' }, entries.map((entry, index) => {
          const spent = money(entry.spent)
          return h('li', { key: `${entry.date}:${entry.day}:${index}` },
            h('div', { className: 'fvt-timeline-heading' },
              entry.day ? h('strong', null, `第 ${entry.day} 天`) : null,
              entry.date ? h('time', { className: 'fvt-timeline-date' }, entry.date) : null,
            ),
            entry.activity ? h('p', null, entry.activity) : null,
            entry.feeling ? h('p', { className: 'fvt-note' }, entry.feeling) : null,
            spent ? h('span', { className: 'fvt-note' }, `虚拟支出 ${spent}`) : null)
        })) : h('p', { className: 'fvt-note' }, '暂无旅行记录。'),
      )
    }

    function Photo({ tripId, index }) {
      const [failed, setFailed] = useState(false)
      const query = `${base}/photo?tripId=${encodeURIComponent(tripId)}${index ? `&index=${index}` : ''}`
      return h('figure', { className: 'fvt-photo' }, failed
        ? h('figcaption', null, '旅拍照暂时无法加载。')
        : [h('img', { key: 'photo', src: query, alt: index ? `大肥鱼的第 ${index} 张旅行插画` : '大肥鱼的旅行插画',
          loading: 'lazy', onError: () => setFailed(true) }), index ? null : h('figcaption', { key: 'caption' }, '返程旅拍照')])
    }

    function Album({ tripId, count }) {
      const [selected, setSelected] = useState(1)
      const index = Math.min(selected, count)
      return h('section', { className: 'fvt-album', 'aria-label': '返程旅拍相册' },
        h('header', null, '返程旅拍相册', h('span', { className: 'fvt-album-count', 'aria-live': 'polite' }, `${index} / ${count}`)),
        h(Photo, { key: `${tripId}:${index}`, tripId, index }),
        h('nav', { className: 'fvt-album-nav', 'aria-label': '旅拍相册翻页' },
          h('button', { type: 'button', className: 'fvt-refresh', disabled: index === 1, onClick: () => setSelected(index - 1) }, '上一张'),
          h('button', { type: 'button', className: 'fvt-refresh', disabled: index === count, onClick: () => setSelected(index + 1) }, '下一张')))
    }

    function Journal({ journal, tripId, push }) {
      const count = push?.photoCount
      const photo = Number.isInteger(count) && count >= 3 && count <= 5
        ? h(Album, { key: tripId, tripId, count }) : h(Photo, { key: tripId, tripId })
      return h('section', { className: 'fvt-card' },
        h('h4', { className: 'fvt-section-title' }, '最新游记'),
        journal ? h(React.Fragment, null,
          h('p', { className: 'fvt-diary-title' }, journal.title),
          h('details', { className: 'fvt-journal' }, h('summary', null, '查看游记'), h('pre', null, journal.content)),
        ) : h('p', { className: 'fvt-note' }, '暂无游记。'),
        push?.photoReady && tripId ? photo : null,
      )
    }

    function TravelSection() {
      const { snapshot, error, readAt, busy, refresh } = useStatus()
      const trip = snapshot?.trip
      const schedule = snapshot?.schedule
      const counts = snapshot?.push?.counts
      const lastRun = renderTime(schedule?.lastAt)
      const nextRun = renderTime(schedule?.nextAt)
      const spent = money(trip?.spent)
      const budget = money(trip?.budget)
      const updated = renderTime(snapshot?.updatedAt)
      const sync = renderTime(readAt, true)
      const scheduleValue = schedule?.status === 'paused' ? '已暂停' : (nextRun || (schedule?.status === 'active' ? '等待调度' : '暂不可读'))
      const pushValue = deliveries[snapshot?.push?.phase] || '暂不可读'
      const receipt = counts ? [`${counts.sent}/${counts.total} 已确认`, counts.unconfirmed ? `${counts.unconfirmed} 待核对` : null].filter(Boolean).join(' · ') : null

      return h('section', { className: 'fvt', 'aria-label': '大肥鱼云旅行' },
        h('style', null, css),
        h('header', { className: 'fvt-top' }, h('h2', null, '云旅行'),
          h('div', { className: 'fvt-tools' },
            sync ? h('span', { className: 'fvt-sync' }, `${error ? '上次同步' : '已同步'} ${sync}`) : null,
            h('button', { type: 'button', className: 'fvt-refresh', onClick: refresh, disabled: busy }, busy ? '读取中…' : '立即刷新'),
          )),
        error ? h('p', { className: 'fvt-alert', role: 'status' }, error + (snapshot ? ' 面板保留上次读取的内容。' : '')) : null,
        h(Hero, { snapshot, initial: busy && !snapshot }),
        snapshot ? h(React.Fragment, null,
          h('div', { className: 'fvt-facts' },
            h(Fact, { label: '虚拟预算', value: spent ? `已用 ${spent}` : '暂无支出', detail: budget ? `预算 ${budget}` : null }),
            h(Fact, { label: '下一次推进', value: scheduleValue, detail: lastRun ? `上次唤醒 ${lastRun} · 北京时间` : (nextRun ? '北京时间' : null) }),
            h(Fact, { label: 'QQ 返程推送', value: pushValue, detail: receipt }),
          ),
          h('div', { className: 'fvt-details' },
            h(Timeline, { entries: Array.isArray(snapshot.timeline) ? snapshot.timeline : [] }),
            h(Journal, { journal: snapshot.journal, tripId: trip?.id, push: snapshot.push }),
          ),
          updated ? h('span', { className: 'fvt-sync' }, `状态更新于 ${updated} · 北京时间`) : null,
        ) : null,
      )
    }

    function apply(ctx) {
      const slots = ctx.get('slots')
      if (!slots) return
      slots.inject('settings.section', () => slots.register({
        name: 'settings.section', id: 'feiyu-travel', order: 55, label: () => '云旅行',
      }, TravelSection))
    }

    return { apply, inject: ['slots'] }
  },
})

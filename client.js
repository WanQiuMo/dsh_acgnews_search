/**
 * ACG圈热点追踪 — Client half.
 *
 * Registers a sidebar entry (`sidebar.panellist`, id `acg-hotspots`) and a
 * main panel (`main`, key `acg-hotspots`). The page talks to the Host through
 * a same-origin JSON-RPC endpoint (`/acg-hotspots/rpc`) and renders the
 * kanban board, filters, tag management, the directory editor, the detail
 * page, and the draft-generation flow.
 */

window.__ModuleLoader__.load({
  id: 'dsh-acgnews-search',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useMemo, useCallback } = React

    const ROUTE = '/acg-hotspots/rpc'

    async function rpc(method, params) {
      let res
      try {
        res = await fetch(ROUTE, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ method, params: params || {} }),
        })
      } catch (error) {
        throw new Error('无法连接插件后端')
      }
      let json
      try { json = await res.json() } catch { throw new Error('响应解析失败') }
      if (!json || json.ok !== true) throw new Error((json && json.error) || '请求失败')
      return json.data
    }

    function daysSince(iso) {
      const t = Date.parse(iso)
      if (Number.isNaN(t)) return null
      return Math.max(0, Math.floor((Date.now() - t) / 86400000))
    }

    function daysLabel(iso) {
      const d = daysSince(iso)
      if (d === null) return '时间未知'
      if (d === 0) return '今天'
      return `${d} 天前`
    }

    function fmtTime(iso) {
      const t = new Date(iso)
      if (Number.isNaN(t.getTime())) return '未知'
      return `${t.getFullYear()}-${String(t.getMonth() + 1).padStart(2, '0')}-${String(t.getDate()).padStart(2, '0')} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`
    }

    function safeHref(url) {
      const value = String(url || '')
      return /^https?:\/\//i.test(value) ? value : '#'
    }

    // ---------------------------------------------------------------------
    // Styles (component-local, theme tokens only)
    // ---------------------------------------------------------------------
    const CSS = `
      .acg-root { display:flex; flex-direction:column; gap:14px; padding:18px 22px 40px; max-width:1180px; margin:0 auto; width:100%; height:100%; box-sizing:border-box; overflow-x:hidden; overflow-y:auto; color:var(--dsw-alias-label-primary); }
      .acg-root * { box-sizing:border-box; }
      .acg-header { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
      .acg-title { margin:0; font-size:20px; font-weight:650; line-height:1.25; }
      .acg-subtitle { margin:4px 0 0; font-size:12.5px; color:var(--dsw-alias-label-secondary); }
      .acg-btn { appearance:none; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); padding:6px 12px; border-radius:8px; font-size:12.5px; cursor:pointer; white-space:nowrap; }
      .acg-btn:hover { background:var(--dsw-alias-bg-layer-2); }
      .acg-btn:disabled { opacity:.5; cursor:default; }
      .acg-btn-primary { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:#fff; }
      .acg-btn-primary:hover { background:var(--dsw-alias-brand-primary); filter:brightness(.94); }
      .acg-panel { border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); border-radius:12px; padding:12px 14px; }
      .acg-dirbar { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .acg-dirbar .acg-label { font-size:12.5px; color:var(--dsw-alias-label-secondary); }
      .acg-dir { font-family:ui-monospace,SFMono-Regular,Consolas,monospace; font-size:12px; color:var(--dsw-alias-label-primary); background:var(--dsw-alias-bg-layer-2); padding:3px 8px; border-radius:6px; word-break:break-all; }
      .acg-toolbar { display:flex; flex-direction:column; gap:10px; }
      .acg-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; }
      .acg-row .acg-label { font-size:12.5px; color:var(--dsw-alias-label-secondary); white-space:nowrap; }
      .acg-chip { appearance:none; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); color:var(--dsw-alias-label-primary); padding:4px 10px; border-radius:999px; font-size:12px; cursor:pointer; }
      .acg-chip:hover { background:var(--dsw-alias-bg-layer-2); }
      .acg-chip.active { background:var(--dsw-alias-brand-primary); border-color:var(--dsw-alias-brand-primary); color:#fff; }
      .acg-chip-del { margin-left:6px; cursor:pointer; opacity:.7; }
      .acg-chip-del:hover { opacity:1; }
      .acg-input { border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); padding:6px 10px; border-radius:8px; font-size:12.5px; outline:none; }
      .acg-input:focus { border-color:var(--dsw-alias-brand-primary); }
      .acg-board { display:grid; grid-template-columns:repeat(auto-fill,minmax(300px,1fr)); gap:14px; }
      .acg-card { display:flex; flex-direction:column; gap:10px; border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-layer-1); border-radius:12px; padding:14px; cursor:pointer; transition:border-color .12s ease; }
      .acg-card:hover { border-color:var(--dsw-alias-brand-primary); }
      .acg-card-title { margin:0; font-size:14.5px; font-weight:600; line-height:1.35; }
      .acg-card-summary { margin:0; font-size:12.5px; color:var(--dsw-alias-label-secondary); line-height:1.5; display:-webkit-box; -webkit-line-clamp:2; -webkit-box-orient:vertical; overflow:hidden; }
      .acg-card-meta { display:flex; align-items:center; gap:8px; flex-wrap:wrap; font-size:11.5px; color:var(--dsw-alias-label-secondary); }
      .acg-tags { display:flex; flex-wrap:wrap; gap:6px; }
      .acg-tag { font-size:11px; padding:2px 8px; border-radius:6px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
      .acg-badge { font-size:11px; padding:2px 8px; border-radius:6px; background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
      .acg-badge.game { color:var(--dsw-alias-brand-primary); }
      .acg-badge.est { color:var(--dsw-alias-state-warn-primary); }
      .acg-empty { padding:36px 16px; text-align:center; color:var(--dsw-alias-label-secondary); font-size:13px; }
      .acg-error { padding:12px 14px; border:1px solid var(--dsw-alias-state-error-primary); color:var(--dsw-alias-state-error-primary); border-radius:10px; font-size:12.5px; }
      .acg-loadmore { display:flex; justify-content:center; padding:4px 0 0; }
      .acg-detail { display:flex; flex-direction:column; gap:14px; }
      .acg-detail-head { display:flex; align-items:flex-start; gap:12px; }
      .acg-section-title { margin:0 0 8px; font-size:13px; font-weight:650; color:var(--dsw-alias-label-primary); }
      .acg-chain { display:flex; flex-direction:column; gap:10px; }
      .acg-chain-node { display:flex; flex-direction:column; gap:6px; border-left:3px solid var(--dsw-alias-brand-primary); padding-left:12px; }
      .acg-chain-stage { font-size:12.5px; font-weight:650; }
      .acg-chain-text { font-size:13px; line-height:1.6; color:var(--dsw-alias-label-primary); }
      .acg-link { color:var(--dsw-alias-brand-primary); text-decoration:none; font-size:12.5px; word-break:break-all; }
      .acg-link:hover { text-decoration:underline; }
      .acg-list { margin:0; padding-left:18px; display:flex; flex-direction:column; gap:6px; }
      .acg-list li { font-size:13px; line-height:1.55; }
      .acg-point-opt { display:flex; gap:8px; align-items:flex-start; padding:8px 10px; border:1px solid var(--dsw-alias-border-l1); border-radius:8px; cursor:pointer; font-size:13px; }
      .acg-point-opt:hover { background:var(--dsw-alias-bg-layer-2); }
      .acg-point-opt.selected { border-color:var(--dsw-alias-brand-primary); background:var(--dsw-alias-bg-layer-2); }
      .acg-warn { padding:12px 14px; border:1px solid var(--dsw-alias-state-warn-primary); color:var(--dsw-alias-state-warn-primary); border-radius:10px; font-size:12.5px; }
      .acg-settings { display:flex; flex-direction:column; gap:14px; }
      .acg-account-row { display:flex; align-items:center; gap:12px; padding:12px 14px; border:1px solid var(--dsw-alias-border-l1); border-radius:10px; background:var(--dsw-alias-bg-layer-1); }
      .acg-account-main { flex:1; min-width:0; display:flex; flex-direction:column; gap:4px; }
      .acg-account-name { font-size:13.5px; font-weight:600; }
      .acg-account-meta { font-size:12px; color:var(--dsw-alias-label-secondary); word-break:break-all; }
      .acg-status { font-size:11px; padding:2px 8px; border-radius:6px; white-space:nowrap; }
      .acg-status.on { background:var(--dsw-alias-state-success-primary); color:#fff; }
      .acg-status.off { background:var(--dsw-alias-bg-layer-2); color:var(--dsw-alias-label-secondary); }
      .acg-form { display:flex; flex-direction:column; gap:10px; }
      .acg-form-row { display:flex; align-items:center; gap:10px; flex-wrap:wrap; }
      .acg-select { border:1px solid var(--dsw-alias-border-l1); background:var(--dsw-alias-bg-base); color:var(--dsw-alias-label-primary); padding:6px 10px; border-radius:8px; font-size:12.5px; outline:none; max-width:100%; }
      .acg-spinner { display:inline-block; width:14px; height:14px; border:2px solid var(--dsw-alias-border-l1); border-top-color:var(--dsw-alias-brand-primary); border-radius:50%; animation:acgspin .8s linear infinite; }
      @keyframes acgspin { to { transform:rotate(360deg); } }
    `

    function StyleTag() { return h('style', null, CSS) }

    // ---------------------------------------------------------------------
    // Sidebar icon
    // ---------------------------------------------------------------------
    function PanelIcon({ size }) {
      return h('svg', {
        width: size, height: size, viewBox: '0 0 36 36', fill: 'none', 'aria-hidden': true,
      },
        h('rect', { x: 4.5, y: 10, width: 27, height: 16, rx: 7.5, stroke: 'currentColor', strokeWidth: 2.4, fill: 'none' }),
        h('path', { d: 'M12.5 14.2v4.2M10.4 16.3h4.2', stroke: 'currentColor', strokeWidth: 2.2, strokeLinecap: 'round', fill: 'none' }),
        h('circle', { cx: 23.5, cy: 16, r: 2, fill: 'currentColor' }),
        h('circle', { cx: 27.5, cy: 20, r: 2, fill: 'currentColor' }),
        h('path', { d: 'M14.5 7.2c2.1-1.9 4.6 0.3 3.7 2.4-.4 1-1.3 1.3-2.3 1.4-.6-1.1-1-2.5-1.4-3.8z', fill: 'currentColor' }),
      )
    }

    // ---------------------------------------------------------------------
    // Small presentational helpers
    // ---------------------------------------------------------------------
    function TagChips({ tags, selected, onSelect }) {
      return h('div', { className: 'acg-row' },
        h('span', { className: 'acg-label' }, '标签筛选：'),
        h('button', { key: 'all', className: 'acg-chip' + (selected === null ? ' active' : ''), onClick: () => onSelect(null) }, '全部'),
        ...tags.map((tag) => h('button', {
          key: tag,
          className: 'acg-chip' + (selected === tag ? ' active' : ''),
          onClick: () => onSelect(tag),
        }, tag)),
      )
    }

    function TimeFilters({ value, onChange }) {
      const opts = [
        ['all', '全部'],
        ['1', '近1天'],
        ['3', '近3天'],
        ['5', '近5天'],
      ]
      return h('div', { className: 'acg-row' },
        h('span', { className: 'acg-label' }, '时间筛选：'),
        ...opts.map(([key, label]) => h('button', {
          key,
          className: 'acg-chip' + (value === key ? ' active' : ''),
          onClick: () => onChange(key),
        }, label)),
      )
    }

    // ---------------------------------------------------------------------
    // Settings view (account management)
    // ---------------------------------------------------------------------
    function SettingsView({ accounts, applySnapshot, onBack }) {
      const [showAdd, setShowAdd] = useState(false)
      const [name, setName] = useState('')
      const [apiKey, setApiKey] = useState('')
      const [models, setModels] = useState([])
      const [model, setModel] = useState('')
      const [fetchingModels, setFetchingModels] = useState(false)
      const [saving, setSaving] = useState(false)
      const [error, setError] = useState(null)

      const fetchModels = async () => {
        if (!apiKey.trim()) { setError('请先填写 API Key'); return }
        setFetchingModels(true); setError(null); setModels([]); setModel('')
        try {
          const res = await rpc('listModels', { apiKey })
          setModels(res.models || [])
        } catch (err) { setError(err.message || String(err)) }
        finally { setFetchingModels(false) }
      }

      const save = async () => {
        setSaving(true); setError(null)
        try {
          const res = await rpc('addAccount', { name, apiKey, model })
          applySnapshot(res)
          setShowAdd(false); setName(''); setApiKey(''); setModels([]); setModel('')
        } catch (err) { setError(err.message || String(err)) }
        finally { setSaving(false) }
      }

      const enable = async (id) => {
        setError(null)
        try { applySnapshot(await rpc('setAccountEnabled', { id })) } catch (err) { setError(err.message || String(err)) }
      }
      const remove = async (id) => {
        setError(null)
        try { applySnapshot(await rpc('removeAccount', { id })) } catch (err) { setError(err.message || String(err)) }
      }

      const list = accounts || []

      return h('div', { className: 'acg-settings' },
        h('div', { className: 'acg-detail-head' },
          h('button', { className: 'acg-btn', onClick: onBack }, '← 返回看板'),
          h('div', { style: { flex: 1 } },
            h('h1', { className: 'acg-title', style: { fontSize: 17 } }, '设置'),
            h('p', { className: 'acg-subtitle' }, '管理用于生成「延伸论点」的模型账号（同一时间仅一个账号启用）'),
          ),
          h('button', { className: 'acg-btn acg-btn-primary', onClick: () => setShowAdd((v) => !v) }, showAdd ? '收起' : '添加账号'),
        ),
        error && h('div', { className: 'acg-warn' }, error),

        showAdd && h('div', { className: 'acg-panel acg-form' },
          h('h2', { className: 'acg-section-title' }, '添加账号'),
          h('div', { className: 'acg-form-row' },
            h('span', { className: 'acg-label' }, '名称'),
            h('input', { className: 'acg-input', style: { width: 220 }, value: name, onChange: (e) => setName(e.target.value), placeholder: '账号名称' }),
          ),
          h('div', { className: 'acg-form-row' },
            h('span', { className: 'acg-label' }, 'API Key'),
            h('input', { className: 'acg-input', style: { flex: '1 1 320px', minWidth: 0 }, value: apiKey, onChange: (e) => setApiKey(e.target.value), placeholder: 'sk-...' }),
            h('button', { className: 'acg-btn', onClick: fetchModels, disabled: fetchingModels || !apiKey.trim() }, fetchingModels ? '获取中…' : '获取模型'),
          ),
          models.length > 0 && h('div', { className: 'acg-form-row' },
            h('span', { className: 'acg-label' }, '选择模型'),
            h('select', { className: 'acg-select', value: model, onChange: (e) => setModel(e.target.value) },
              h('option', { value: '', disabled: true }, '请选择模型'),
              ...models.map((m) => h('option', { key: m.id, value: m.id }, m.id)),
            ),
          ),
          models.length > 0 && h('div', { className: 'acg-form-row' },
            h('button', { className: 'acg-btn acg-btn-primary', onClick: save, disabled: saving || !model || !name.trim() }, saving ? '保存中…' : '确认保存并启用'),
          ),
        ),

        h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '账号列表'),
          ...(list.length === 0
            ? [h('p', { className: 'acg-subtitle' }, '暂无账号，点击右上角「添加账号」配置。')]
            : list.map((a) => h('div', { key: a.id, className: 'acg-account-row' },
                h('div', { className: 'acg-account-main' },
                  h('span', { className: 'acg-account-name' }, a.name),
                  h('span', { className: 'acg-account-meta' }, `模型：${a.model || '（未选择）'} · API Key：${a.apiKeyMasked || '••••••••'}`),
                ),
                h('span', { className: 'acg-status' + (a.enabled ? ' on' : ' off') }, a.enabled ? '启用' : '停用'),
                !a.enabled && h('button', { className: 'acg-btn', onClick: () => void enable(a.id) }, '启用'),
                h('button', { className: 'acg-btn', onClick: () => void remove(a.id) }, '删除'),
              ))),
        ),
      )
    }

    // ---------------------------------------------------------------------
    // Main page
    // ---------------------------------------------------------------------
    function AcgHotspotsPage() {
      const [data, setData] = useState(null)
      const [loading, setLoading] = useState(true)
      const [error, setError] = useState(null)
      const [view, setView] = useState('board')
      const [selectedId, setSelectedId] = useState(null)
      const [timeFilter, setTimeFilter] = useState('all')
      const [tagFilter, setTagFilter] = useState(null)
      const [visible, setVisible] = useState(10)
      const [editingDir, setEditingDir] = useState(false)
      const [dirDraft, setDirDraft] = useState('')
      const [newTag, setNewTag] = useState('')
      const [busy, setBusy] = useState(false)
      const [loadingMore, setLoadingMore] = useState(false)
      const [draftFlow, setDraftFlow] = useState(null) // { hotspot, selected }
      const [draftResult, setDraftResult] = useState(null)
      const [draftError, setDraftError] = useState(null)

      const load = useCallback(async (preferFresh) => {
        setLoading(true)
        setError(null)
        try {
          let state = await rpc('getState')
          if (preferFresh || !state.hotspots || state.hotspots.length === 0) {
            state = await rpc('refresh')
          }
          setData(state)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setLoading(false)
        }
      }, [])

      useEffect(() => { void load(false) }, [load])

      const allTags = useMemo(() => {
        const set = new Set(data && data.tags ? data.tags : [])
        for (const hp of (data && data.hotspots) || []) for (const t of hp.tags || []) set.add(t)
        return [...set]
      }, [data])

      const filtered = useMemo(() => {
        let list = (data && data.hotspots) || []
        if (timeFilter !== 'all') {
          const maxDays = Number(timeFilter)
          list = list.filter((hp) => {
            const d = daysSince(hp.publishedAt)
            return d !== null && d <= maxDays
          })
        }
        if (tagFilter) list = list.filter((hp) => (hp.tags || []).includes(tagFilter))
        return list
      }, [data, timeFilter, tagFilter])

      const visibleList = filtered.slice(0, visible)
      const selected = view === 'detail' ? (data && data.hotspots || []).find((x) => x.id === selectedId) : null

      const refresh = () => { setVisible(10); void load(true) }
      const loadMoreItems = async () => {
        if (filtered.length > visible) {
          setVisible((v) => v + 10)
          return
        }
        setLoadingMore(true)
        setError(null)
        try {
          const res = await rpc('loadMore')
          setData(res)
          setVisible((v) => v + 10)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setLoadingMore(false)
        }
      }

      const saveDir = async () => {
        setBusy(true)
        setError(null)
        try {
          const res = await rpc('setOutputDir', { dir: dirDraft })
          setData((d) => ({ ...d, outputDir: res.outputDir }))
          setEditingDir(false)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      const addTag = async () => {
        if (!newTag.trim()) return
        setBusy(true)
        setError(null)
        try {
          const res = await rpc('addTag', { tag: newTag })
          setData(res)
          setNewTag('')
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      const removeTag = async (tag) => {
        setBusy(true)
        setError(null)
        try {
          const res = await rpc('removeTag', { tag })
          setData(res)
          if (tagFilter === tag) setTagFilter(null)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      const attachTag = async (hotspotId, tag) => {
        setBusy(true)
        setError(null)
        try {
          const res = await rpc('attachTag', { hotspotId, tag })
          setData(res)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      const detachTag = async (hotspotId, tag) => {
        setBusy(true)
        setError(null)
        try {
          const res = await rpc('detachTag', { hotspotId, tag })
          setData(res)
        } catch (err) {
          setError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      const confirmDraft = async () => {
        if (!draftFlow || !draftFlow.selected) return
        setBusy(true)
        setDraftError(null)
        setDraftResult(null)
        try {
          const res = await rpc('generateDraft', { hotspotId: draftFlow.hotspot.id, point: draftFlow.selected })
          setDraftResult(res)
        } catch (err) {
          setDraftError(err.message || String(err))
        } finally {
          setBusy(false)
        }
      }

      if (view === 'settings') {
        return h('div', { className: 'acg-root' },
          h(StyleTag),
          h(SettingsView, {
            accounts: data ? data.accounts : [],
            applySnapshot: setData,
            onBack: () => setView('board'),
          }),
        )
      }

      if (view === 'detail' && selected) {
        return h('div', { className: 'acg-root' },
          h(StyleTag),
          h(Detail, {
            hotspot: selected,
            onBack: () => { setView('board'); setSelectedId(null) },
            draftFlow, setDraftFlow, draftResult, setDraftResult, draftError, setDraftError,
            confirmDraft, busy, attachTag, detachTag,
          }),
        )
      }

      return h('div', { className: 'acg-root' },
        h(StyleTag),
        h('header', { className: 'acg-header' },
          h('div', null,
            h('h1', { className: 'acg-title' }, 'ACG圈热点追踪'),
            h('p', { className: 'acg-subtitle' }, '全网 ACG 圈热点看板 · 约七成游戏 / 三成其他 · 最近 5 天'),
          ),
          h('div', { className: 'acg-row' },
            h('button', { className: 'acg-btn', onClick: () => setView('settings') }, '设置'),
            h('button', { className: 'acg-btn', onClick: refresh, disabled: loading }, loading ? '搜索中…' : '刷新热点'),
          ),
        ),
        error && h('div', { className: 'acg-error' }, error),
        data && data.searchError && !loading && h('div', { className: 'acg-warn' }, data.searchError),

        // Directory bar
        h('div', { className: 'acg-panel acg-dirbar' },
          h('span', { className: 'acg-label' }, '默认文稿生成目录：'),
          editingDir
            ? h(React.Fragment, null,
                h('input', {
                  className: 'acg-input', style: { flex: '1 1 320px', minWidth: 0 },
                  value: dirDraft,
                  onChange: (e) => setDirDraft(e.target.value),
                  placeholder: '输入目录绝对路径',
                }),
                h('button', { className: 'acg-btn acg-btn-primary', onClick: saveDir, disabled: busy }, '保存'),
                h('button', { className: 'acg-btn', onClick: () => setEditingDir(false) }, '取消'),
              )
            : h(React.Fragment, null,
                h('code', { className: 'acg-dir' }, data && data.outputDir ? data.outputDir : '（未设置）'),
                h('button', {
                  className: 'acg-btn',
                  onClick: () => { setDirDraft(data && data.outputDir ? data.outputDir : ''); setEditingDir(true) },
                }, '修改目录'),
              ),
        ),

        // Filters + tag management
        h('div', { className: 'acg-panel acg-toolbar' },
          h(TimeFilters, { value: timeFilter, onChange: (k) => { setTimeFilter(k); setVisible(10) } }),
          h(TagChips, { tags: allTags, selected: tagFilter, onSelect: (t) => { setTagFilter(t); setVisible(10) } }),
          h('div', { className: 'acg-row' },
            h('span', { className: 'acg-label' }, '标签管理：'),
            h('input', {
              className: 'acg-input', style: { width: 150 },
              value: newTag, onChange: (e) => setNewTag(e.target.value),
              placeholder: '新标签', onKeyDown: (e) => { if (e.key === 'Enter') void addTag() },
            }),
            h('button', { className: 'acg-btn', onClick: addTag, disabled: busy || !newTag.trim() }, '添加'),
            ...((data && data.tags) || []).map((tag) => h('span', { key: 'm-' + tag, className: 'acg-chip' },
              tag,
              h('span', {
                className: 'acg-chip-del', role: 'button', title: '删除标签',
                onClick: () => void removeTag(tag),
              }, '×'),
            )),
          ),
        ),

        // Board
        loading && !data
          ? h('div', { className: 'acg-empty' }, h('span', { className: 'acg-spinner' }), ' 正在搜索全网 ACG 圈热点…')
          : visibleList.length === 0
            ? h('div', { className: 'acg-empty' }, '没有符合条件的热点，试试放宽筛选或点击「刷新热点」。')
            : h(React.Fragment, null,
                h('div', { className: 'acg-board' },
                  ...visibleList.map((hp) => h('article', {
                    key: hp.id,
                    className: 'acg-card',
                    role: 'button',
                    tabIndex: 0,
                    onClick: () => { setSelectedId(hp.id); setView('detail'); setDraftFlow(null); setDraftResult(null); setDraftError(null) },
                    onKeyDown: (e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault()
                        setSelectedId(hp.id); setView('detail'); setDraftFlow(null); setDraftResult(null); setDraftError(null)
                      }
                    },
                  },
                    h('div', { className: 'acg-row' },
                      h('span', { className: 'acg-badge' + (hp.category === 'game' ? ' game' : '') }, hp.category === 'game' ? '游戏' : '其他'),
                      h('span', null, fmtTime(hp.publishedAt)),
                      h('span', null, daysLabel(hp.publishedAt)),
                      hp.dateEstimated && h('span', { className: 'acg-badge est' }, '估算'),
                    ),
                    h('h3', { className: 'acg-card-title' }, hp.title),
                    hp.summary && h('p', { className: 'acg-card-summary' }, hp.summary),
                    (hp.tags && hp.tags.length > 0) && h('div', { className: 'acg-tags' },
                      ...hp.tags.slice(0, 5).map((t) => h('span', { key: t, className: 'acg-tag' }, t)),
                    ),
                  )),
                ),
                h('div', { className: 'acg-loadmore' },
                  h('button', { className: 'acg-btn', onClick: loadMoreItems, disabled: loadingMore }, loadingMore ? '搜索更多中…' : '加载更多'),
                ),
              ),

        data && data.refreshedAt && h('p', { className: 'acg-subtitle', style: { marginTop: 4 } },
          `最近检索：${fmtTime(data.refreshedAt)} · 共 ${filtered.length} 条符合条件`),
      )
    }

    // ---------------------------------------------------------------------
    // Detail view
    // ---------------------------------------------------------------------
    function Detail({ hotspot, onBack, draftFlow, setDraftFlow, draftResult, setDraftResult, draftError, setDraftError, confirmDraft, busy, attachTag, detachTag }) {
      const [attachInput, setAttachInput] = useState('')
      const openDraft = () => {
        setDraftResult(null)
        setDraftError(null)
        setDraftFlow({ hotspot, selected: null })
      }
      const closeDraft = () => { setDraftFlow(null); setDraftResult(null); setDraftError(null) }
      const isOpen = draftFlow && draftFlow.hotspot && draftFlow.hotspot.id === hotspot.id
      const submitAttach = () => {
        if (!attachInput.trim()) return
        void attachTag(hotspot.id, attachInput)
        setAttachInput('')
      }
      const [discussion, setDiscussion] = useState(null)
      const [discussionLoading, setDiscussionLoading] = useState(true)
      useEffect(() => {
        let cancelled = false
        setDiscussion(null)
        setDiscussionLoading(true)
        rpc('getDiscussion', { hotspotId: hotspot.id })
          .then((res) => { if (!cancelled) setDiscussion(res.discussion || []) })
          .catch(() => { if (!cancelled) setDiscussion([]) })
          .finally(() => { if (!cancelled) setDiscussionLoading(false) })
        return () => { cancelled = true }
      }, [hotspot.id])
      const netizenChoices = (discussion && discussion.length > 0)
        ? discussion.map((p) => p.text)
        : (hotspot.netizenPoints || [])
      const [aiPoints, setAiPoints] = useState(null)
      const [aiLoading, setAiLoading] = useState(false)
      const [aiError, setAiError] = useState(null)
      const generateAi = async () => {
        setAiLoading(true); setAiError(null)
        try {
          const res = await rpc('generateAiPoints', { hotspotId: hotspot.id })
          if (res.error) setAiError(res.error)
          setAiPoints(res.points || [])
        } catch (err) {
          setAiError(err.message || String(err))
          setAiPoints([])
        } finally { setAiLoading(false) }
      }
      const aiChoices = (aiPoints && aiPoints.length > 0) ? aiPoints : (hotspot.aiPoints || [])

      return h('div', { className: 'acg-detail' },
        h('div', { className: 'acg-detail-head' },
          h('button', { className: 'acg-btn', onClick: onBack }, '← 返回看板'),
          h('div', { style: { flex: 1 } },
            h('h1', { className: 'acg-title', style: { fontSize: 17 } }, hotspot.title),
            h('div', { className: 'acg-row', style: { marginTop: 6 } },
              h('span', { className: 'acg-badge' + (hotspot.category === 'game' ? ' game' : '') }, hotspot.category === 'game' ? '游戏' : '其他'),
              h('span', { className: 'acg-badge' }, `产生时间：${fmtTime(hotspot.publishedAt)}`),
              h('span', { className: 'acg-badge' }, `距今：${daysLabel(hotspot.publishedAt)}`),
              hotspot.dateEstimated && h('span', { className: 'acg-badge est' }, '估算时间'),
            ),
          ),
          h('button', { className: 'acg-btn acg-btn-primary', onClick: openDraft }, '生成初稿'),
        ),

        h('div', { className: 'acg-panel acg-dirbar' },
          h('span', { className: 'acg-label' }, '标签：'),
          ...(hotspot.tags || []).map((t) => h('span', { key: 'ht-' + t, className: 'acg-chip' },
            t,
            h('span', { className: 'acg-chip-del', role: 'button', title: '从该热点移除标签', onClick: () => void detachTag(hotspot.id, t) }, '×'),
          )),
          h('input', {
            className: 'acg-input', style: { width: 140 }, value: attachInput,
            onChange: (e) => setAttachInput(e.target.value), placeholder: '添加标签',
            onKeyDown: (e) => { if (e.key === 'Enter') submitAttach() },
          }),
          h('button', { className: 'acg-btn', onClick: submitAttach, disabled: busy || !attachInput.trim() }, '添加'),
        ),

        h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '热点信息内容详细介绍'),
          h('p', { style: { margin: 0, fontSize: 13.5, lineHeight: 1.7, whiteSpace: 'pre-wrap' } }, hotspot.detail || hotspot.summary || '（暂无详细介绍）'),
        ),

        h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '起因 · 经过 · 结果 分析链'),
          h('div', { className: 'acg-chain' },
            ...(hotspot.analysis || []).map((node) => h('div', { key: node.stage, className: 'acg-chain-node' },
              h('span', { className: 'acg-chain-stage' }, node.stage),
              h('span', { className: 'acg-chain-text' }, node.text),
              node.url && h('a', { className: 'acg-link', href: safeHref(node.url), target: '_blank', rel: 'noopener noreferrer' }, `可追溯链接：${node.url}`),
            )),
          ),
        ),

        h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '热点信息参考链接'),
          h('ul', { className: 'acg-list' },
            ...(hotspot.sources || []).map((s) => h('li', { key: s.url },
              h('a', { className: 'acg-link', href: safeHref(s.url), target: '_blank', rel: 'noopener noreferrer' }, s.title || s.url),
            )),
          ),
        ),

        h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '网友关注点与讨论点（来自相关网页）'),
          discussionLoading
            ? h('p', { className: 'acg-subtitle' }, '正在抓取相关网页中的网友讨论…')
            : (discussion && discussion.length > 0
              ? h('ul', { className: 'acg-list' },
                  ...discussion.map((p, i) => h('li', { key: 'd' + i },
                    h('span', null, p.text),
                    p.url && h('a', { className: 'acg-link', href: safeHref(p.url), target: '_blank', rel: 'noopener noreferrer', style: { display: 'block' } }, `来源：${p.title || p.url}`),
                  )),
                )
              : h('ul', { className: 'acg-list' },
                  ...(hotspot.netizenPoints || []).map((p, i) => h('li', { key: 'n' + i }, p)),
                )),
        ),

        h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '延伸论点（AI 生成）'),
          aiError && h('div', { className: 'acg-warn' }, aiError),
          aiLoading
            ? h('p', { className: 'acg-subtitle' }, '正在用启用账号的模型生成延伸论点…')
            : (aiPoints && aiPoints.length > 0
              ? h(React.Fragment, null,
                  h('ul', { className: 'acg-list' },
                    ...aiPoints.map((p, i) => h('li', { key: 'ai' + i }, p)),
                  ),
                  h('button', { className: 'acg-btn', onClick: generateAi }, '重新生成'),
                )
              : h(React.Fragment, null,
                  h('p', { className: 'acg-subtitle' }, '点击下方按钮，使用启用账号的模型生成延伸论点。'),
                  h('button', { className: 'acg-btn acg-btn-primary', onClick: generateAi }, '点击生成'),
                )),
        ),

        isOpen && h('div', { className: 'acg-panel' },
          h('h2', { className: 'acg-section-title' }, '生成初稿：选择讨论点'),
          draftError && h('div', { className: 'acg-error' }, draftError),
          h('p', { className: 'acg-subtitle', style: { margin: '0 0 8px' } }, '请选择本稿要展开的讨论点（网友讨论点 或 AI 生成的其他论点）：'),
          h('div', { className: 'acg-section-title', style: { marginTop: 4 } }, '网友讨论点'),
          ...netizenChoices.map((p, i) => h('label', { key: 'sn' + i, className: 'acg-point-opt' + (draftFlow.selected === p ? ' selected' : '') },
            h('input', { type: 'radio', name: 'point', checked: draftFlow.selected === p, onChange: () => setDraftFlow({ hotspot, selected: p }) }),
            h('span', null, p),
          )),
          h('div', { className: 'acg-section-title', style: { marginTop: 10 } }, '延伸论点'),
          ...aiChoices.map((p, i) => h('label', { key: 'sa' + i, className: 'acg-point-opt' + (draftFlow.selected === p ? ' selected' : '') },
            h('input', { type: 'radio', name: 'point', checked: draftFlow.selected === p, onChange: () => setDraftFlow({ hotspot, selected: p }) }),
            h('span', null, p),
          )),
          h('div', { className: 'acg-row', style: { marginTop: 12 } },
            h('button', { className: 'acg-btn acg-btn-primary', onClick: confirmDraft, disabled: busy || !draftFlow.selected }, busy ? '生成中…' : '确认生成'),
            h('button', { className: 'acg-btn', onClick: closeDraft }, '取消'),
          ),
          draftResult && h('div', { className: 'acg-row', style: { marginTop: 10 } },
            h('span', { className: 'acg-badge', style: { background: 'var(--dsw-alias-state-success-primary)', color: '#fff' } }, '已保存'),
            h('code', { className: 'acg-dir' }, draftResult.path),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'layout'],
      apply(ctx) {
        ctx.slots.inject('sidebar.panellist', () => ctx.slots.register({
          name: 'sidebar.panellist',
          id: 'acg-hotspots',
          order: 2,
          label: () => 'ACG圈热点追踪',
        }, PanelIcon))
        ctx.slots.inject('main', () => ctx.slots.register({
          name: 'main',
          key: 'acg-hotspots',
        }, AcgHotspotsPage))
      },
    }
  },
})

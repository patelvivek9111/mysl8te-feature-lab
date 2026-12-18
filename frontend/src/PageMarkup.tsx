import { useEffect, useRef, useState, type PointerEvent } from 'react'
import { api, apiBlob, ApiError } from './api'

export interface PageAnnotation {
  id: string
  type: string
  page: number
  x: number
  y: number
  width: number | null
  height: number | null
  color: string | null
  strokeData: string | null
  content: string | null
  anchor: { kind: string } | null
}

type Point = { x: number; y: number }
type Box = { x: number; y: number; width: number; height: number }
type Tool = 'AREA' | 'FREE_TEXT' | 'FREE_DRAW'

const MAX_POINTS = 5000
const AUTO_RETRIES = 3
const ZOOMS = [100, 125, 150, 200]
const BOX_FIELDS: Array<[keyof Box, string]> = [['x', 'Left'], ['y', 'Top'], ['width', 'Width'], ['height', 'Height']]
const TOOL_LABELS: Record<string, string> = { AREA: 'Area box', FREE_TEXT: 'Text box', FREE_DRAW: 'Drawing' }

function parseStrokes(strokeData: string | null): Point[][] {
  try {
    const parsed = JSON.parse(strokeData ?? '[]') as Point[][]
    return Array.isArray(parsed) ? parsed.filter(Array.isArray) : []
  } catch {
    return []
  }
}

const countPoints = (strokes: Point[][]) => strokes.reduce((sum, stroke) => sum + stroke.length, 0)

const polyline = (points: Point[]) => points.map((point) => `${point.x},${point.y}`).join(' ')

const round = (value: number) => Math.round(value * 10) / 10

const sentence = (message: string) => /[.!?…]$/.test(message) ? message : `${message}.`

function isPageAnnotation(annotation: { type: string; anchor: { kind: string } | null; width: number | null }): boolean {
  if (annotation.type === 'FREE_DRAW') return true
  return annotation.anchor?.kind !== 'text' && (annotation.type === 'AREA' || annotation.type === 'FREE_TEXT') && annotation.width !== null
}

function describe(annotation: PageAnnotation): string {
  const where = `${round(annotation.x)}% from left, ${round(annotation.y)}% from top, ${round(annotation.width ?? 0)} by ${round(annotation.height ?? 0)}%`
  return `${TOOL_LABELS[annotation.type] ?? annotation.type} at ${where}${annotation.content ? `: ${annotation.content}` : ''}`
}

interface Props {
  submissionId: string
  documentId: string
  pages: number
  annotations: PageAnnotation[]
  teacher: boolean
  comment: string
  onSaved: () => Promise<void>
}

export function PageMarkup({ submissionId, documentId, pages, annotations, teacher, comment, onSaved }: Props) {
  const [page, setPage] = useState(1)
  const [loaded, setLoaded] = useState<{ key: string; url: string | null; error: string; canRetry: boolean } | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [tool, setTool] = useState<Tool>('AREA')
  const [area, setArea] = useState<{ from: Point; to: Point } | null>(null)
  const [strokes, setStrokes] = useState<Point[][]>([])
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const [zoom, setZoom] = useState(100)
  const [naturalWidth, setNaturalWidth] = useState(0)
  const [selected, setSelected] = useState<string | null>(null)
  const [drafts, setDrafts] = useState<Partial<Record<keyof Box, string>>>({})
  const drawing = useRef(false)
  const autoRetries = useRef(0)
  const svgRef = useRef<SVGSVGElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)

  const pageKey = `${documentId}:${page}`
  const image = loaded?.key === pageKey ? loaded.url : null
  const loadError = loaded?.key === pageKey ? loaded.error : ''
  const canRetry = loaded?.key === pageKey && loaded.canRetry

  useEffect(() => {
    if (!selected) return
    stageRef.current?.querySelector(`[data-mark-id="${CSS.escape(selected)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  }, [selected, zoom, image])

  useEffect(() => {
    const key = `${documentId}:${page}`
    let url = ''
    let cancelled = false
    let timer = 0
    apiBlob(`/api/documents/${documentId}/pages/${page}`).then((blob) => {
      if (cancelled) return
      url = URL.createObjectURL(blob)
      autoRetries.current = 0
      setLoaded({ key, url, error: '', canRetry: false })
    }).catch((err: unknown) => {
      if (cancelled) return
      const busy = err instanceof ApiError && (err.status === 429 || err.status === 503)
      if (busy && autoRetries.current < AUTO_RETRIES) {
        autoRetries.current += 1
        const wait = err.retryAfter ?? 3
        setLoaded({ key, url: null, error: `${sentence(err.message)} Retrying in ${wait} s…`, canRetry: false })
        timer = window.setTimeout(() => setAttempt((current) => current + 1), wait * 1000)
        return
      }
      setLoaded({ key, url: null, error: err instanceof ApiError ? err.message : 'This page could not be shown.', canRetry: true })
    })
    return () => {
      cancelled = true
      window.clearTimeout(timer)
      if (url) URL.revokeObjectURL(url)
    }
  }, [documentId, page, attempt])

  function retryNow() {
    autoRetries.current = 0
    setAttempt((current) => current + 1)
  }

  function discard() {
    setArea(null)
    setStrokes([])
    setDrafts({})
  }

  function confirmDiscard(): boolean {
    if (!pending) return true
    if (!window.confirm('Discard the unsaved markup on this page?')) return false
    discard()
    return true
  }

  function toPoint(event: PointerEvent<SVGSVGElement>): Point {
    const rect = svgRef.current!.getBoundingClientRect()
    const clamp = (value: number) => Math.round(Math.max(0, Math.min(100, value)) * 100) / 100
    return { x: clamp(((event.clientX - rect.left) / rect.width) * 100), y: clamp(((event.clientY - rect.top) / rect.height) * 100) }
  }

  const pointCount = countPoints(strokes)
  const boxTool = tool === 'AREA' || tool === 'FREE_TEXT'

  function down(event: PointerEvent<SVGSVGElement>) {
    if (!teacher || !event.isPrimary || event.button !== 0) return
    event.preventDefault()
    svgRef.current?.setPointerCapture?.(event.pointerId)
    drawing.current = true
    const point = toPoint(event)
    if (boxTool) {
      setDrafts({})
      setArea({ from: point, to: point })
    }
    else setStrokes((current) => current.length < 50 && countPoints(current) < MAX_POINTS ? [...current, [point]] : current)
  }

  function move(event: PointerEvent<SVGSVGElement>) {
    if (!drawing.current || !event.isPrimary) return
    const point = toPoint(event)
    if (boxTool) {
      setArea((current) => current && { ...current, to: point })
      return
    }
    setStrokes((current) => {
      const last = current[current.length - 1]
      if (!last || countPoints(current) >= MAX_POINTS) return current
      const previous = last[last.length - 1]
      if (Math.hypot(point.x - previous.x, point.y - previous.y) < 0.4) return current
      return [...current.slice(0, -1), [...last, point]]
    })
  }

  function up() {
    drawing.current = false
  }

  const box: Box | null = area && {
    x: Math.min(area.from.x, area.to.x),
    y: Math.min(area.from.y, area.to.y),
    width: Math.abs(area.to.x - area.from.x),
    height: Math.abs(area.to.y - area.from.y),
  }
  const boxReady = Boolean(box && box.width >= 0.5 && box.height >= 0.5)
  const text = comment.trim()
  const pending = tool === 'FREE_DRAW' ? strokes.length > 0 : boxReady
  const limits = (['width', 'height'] as const).filter((field) => {
    const typed = Number(drafts[field])
    return Boolean(box) && drafts[field] !== undefined && drafts[field] !== '' && Number.isFinite(typed) && Math.min(typed, 100) > round(box![field]) + 0.05
  })
  const savable = pending && (tool !== 'FREE_TEXT' || Boolean(text))

  // Typed values stay as drafts, so a field can be cleared and retyped, and a width cut short by a large Left
  // comes back when Left is lowered again. The box on the page uses the last value of each field that parses.
  function setBoxField(field: keyof Box, raw: string) {
    const current = box ?? { x: 10, y: 10, width: 30, height: 10 }
    const next = { ...drafts, [field]: raw }
    for (const [key] of BOX_FIELDS) next[key] ??= String(round(current[key]))
    setDrafts(next)
    const value = (key: keyof Box) => {
      const parsed = Number(next[key])
      return next[key] !== '' && Number.isFinite(parsed) ? Math.max(0, Math.min(100, parsed)) : current[key]
    }
    const x = value('x')
    const y = value('y')
    const width = Math.min(value('width'), 100 - x)
    const height = Math.min(value('height'), 100 - y)
    setArea({ from: { x, y }, to: { x: x + width, y: y + height } })
  }

  async function save() {
    setError('')
    setSaving(true)
    try {
      const content = text || undefined
      const body = tool === 'FREE_DRAW'
        ? { type: 'FREE_DRAW', page, strokeData: JSON.stringify(strokes), content, color: '#c0392b' }
        : { type: tool, page, ...box, content, color: tool === 'FREE_TEXT' ? '#2c5f8a' : '#c0392b' }
      await api(`/api/submissions/${submissionId}/annotations`, { method: 'POST', body: JSON.stringify(body) })
    } catch (err) {
      const message = err instanceof Error ? err.message : 'Could not save the markup'
      const retryable = err instanceof ApiError && [409, 429, 503].includes(err.status)
      setError(retryable ? `${sentence(message)} Your markup is still here, so you can save it again.` : message)
      setSaving(false)
      return
    }
    discard()
    try {
      await onSaved()
    } catch {
      setError('The markup was saved; it will appear when the page next refreshes.')
    } finally {
      setSaving(false)
    }
  }

  function changePage(next: number) {
    if (!confirmDiscard()) return
    autoRetries.current = 0
    setSelected(null)
    setPage(next)
  }

  function changeTool(next: Tool) {
    if (next === tool) return
    if (next !== 'FREE_DRAW' && boxTool) {
      setTool(next)
      return
    }
    if (!confirmDiscard()) return
    setTool(next)
  }

  const onPage = annotations.filter((annotation) => annotation.page === page && isPageAnnotation(annotation))
  const textBoxes = onPage.filter((annotation) => annotation.type === 'FREE_TEXT')
  const zoomed = zoom !== 100 && naturalWidth > 0
  const stageStyle = zoomed ? { width: `calc(min(${naturalWidth}px, 100%) * ${zoom / 100})` } : undefined
  const markClass = (id: string) => selected === id ? 'selected' : undefined

  return (
    <div className="page-markup" data-testid="page-markup">
      <div className="page-toolbar">
        {pages > 1 && (
          <label>Page
            <select data-testid="markup-page" value={page} onChange={(event) => changePage(Number(event.target.value))}>
              {Array.from({ length: pages }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1} of {pages}</option>)}
            </select>
          </label>
        )}
        <label>Zoom
          <select data-testid="markup-zoom" value={zoom} onChange={(event) => setZoom(Number(event.target.value))}>
            {ZOOMS.map((level) => <option key={level} value={level}>{level}%</option>)}
          </select>
        </label>
        {teacher && (
          <fieldset className="layer-toggle">
            <legend>Draw on the page</legend>
            <label><input type="radio" name="markup-tool" data-testid="tool-area" checked={tool === 'AREA'} onChange={() => changeTool('AREA')} /> Area box</label>
            <label><input type="radio" name="markup-tool" data-testid="tool-text" checked={tool === 'FREE_TEXT'} onChange={() => changeTool('FREE_TEXT')} /> Text box</label>
            <label><input type="radio" name="markup-tool" data-testid="tool-freehand" checked={tool === 'FREE_DRAW'} onChange={() => changeTool('FREE_DRAW')} /> Freehand</label>
          </fieldset>
        )}
      </div>
      <div className="page-scroll" data-testid="page-scroll" role="region" aria-label={`Page ${page} at ${zoom}%`} tabIndex={0}>
        <div ref={stageRef} className={zoomed ? 'page-stage zoomed' : 'page-stage'} style={stageStyle} data-testid="page-stage">
          {image && (
            <img
              src={image}
              alt={`Page ${page} of the submission`}
              className="page-image"
              draggable={false}
              onLoad={(event) => setNaturalWidth(event.currentTarget.naturalWidth)}
            />
          )}
          {!image && !loadError && <p className="note">Rendering page…</p>}
          {loadError && (
            <p className="error" role="status" data-testid="page-load-error">
              {loadError} {canRetry && <button type="button" className="link-button" data-testid="page-retry" onClick={retryNow}>Try again</button>}
            </p>
          )}
          {image && (
            <div className="page-text-layer" aria-hidden="true">
              {textBoxes.map((annotation) => (
                <div
                  key={annotation.id}
                  data-testid="saved-text"
                  data-mark-id={annotation.id}
                  className={selected === annotation.id ? 'page-text-box selected' : 'page-text-box'}
                  style={{ left: `${annotation.x}%`, top: `${annotation.y}%`, width: `${annotation.width}%`, height: `${annotation.height}%`, borderColor: annotation.color ?? '#2c5f8a' }}
                >
                  {annotation.content}
                </div>
              ))}
              {tool === 'FREE_TEXT' && box && (
                <div className="page-text-box pending" style={{ left: `${box.x}%`, top: `${box.y}%`, width: `${box.width}%`, height: `${box.height}%` }}>{text}</div>
              )}
            </div>
          )}
          {image && (
            <svg
              ref={svgRef}
              className={teacher ? 'page-overlay drawable' : 'page-overlay'}
              data-testid="page-overlay"
              viewBox="0 0 100 100"
              preserveAspectRatio="none"
              onPointerDown={down}
              onPointerMove={move}
              onPointerUp={up}
              onPointerCancel={up}
              role="img"
              aria-label={`${onPage.length} markup${onPage.length === 1 ? '' : 's'} on page ${page}; listed below the page`}
            >
              {onPage.map((annotation) => {
                if (annotation.type === 'FREE_DRAW') {
                  return (
                    <g key={annotation.id} data-testid="saved-drawing" data-mark-id={annotation.id} className={markClass(annotation.id)} stroke={annotation.color ?? '#c0392b'}>
                      <title>{annotation.content || 'Drawing'}</title>
                      {parseStrokes(annotation.strokeData).map((stroke, index) => <polyline key={index} points={polyline(stroke)} fill="none" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
                    </g>
                  )
                }
                if (annotation.type === 'FREE_TEXT') return null
                return (
                  <rect key={annotation.id} data-testid="saved-area" data-mark-id={annotation.id} className={markClass(annotation.id)} x={annotation.x} y={annotation.y} width={annotation.width ?? 0} height={annotation.height ?? 0} fill="none" stroke={annotation.color ?? '#c0392b'} strokeWidth={2} vectorEffect="non-scaling-stroke">
                    <title>{annotation.content || 'Area'}</title>
                  </rect>
                )
              })}
              {box && tool === 'AREA' && <rect className="pending" {...box} fill="rgba(192,57,43,0.12)" stroke="#c0392b" strokeDasharray="4 3" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
              {tool === 'FREE_DRAW' && strokes.map((stroke, index) => <polyline key={index} className="pending" points={polyline(stroke)} fill="none" stroke="#c0392b" strokeWidth={2} vectorEffect="non-scaling-stroke" />)}
            </svg>
          )}
        </div>
      </div>
      {teacher && boxTool && (
        <fieldset className="box-fields" data-testid="box-fields">
          <legend>Box position in percent of the page (or drag on the page)</legend>
          {BOX_FIELDS.map(([field, label]) => (
            <label key={field}>{label}
              <input
                type="number"
                min={0}
                max={100}
                step={0.5}
                data-testid={`box-${field}`}
                value={drafts[field] ?? (box ? round(box[field]) : '')}
                onChange={(event) => setBoxField(field, event.target.value)}
                aria-describedby={limits.length && (field === 'width' || field === 'height') ? `box-limits-${documentId}` : undefined}
                onBlur={() => {
                  if (box && drafts[field] !== undefined && Number(drafts[field]) !== round(box[field])) {
                    setDrafts((current) => ({ ...current, [field]: String(round(box[field])) }))
                  }
                }}
              />
            </label>
          ))}
          <p className="note" id={`box-limits-${documentId}`} aria-live="polite">
            {box && limits.map((field) => `${field === 'width' ? 'Width' : 'Height'} limited to ${round(box[field])}% by ${field === 'width' ? 'Left' : 'Top'}.`).join(' ')}
          </p>
        </fieldset>
      )}
      {teacher && (
        <div className="button-row">
          <button type="button" data-testid="save-markup" disabled={!savable || saving} onClick={save}>
            {saving ? 'Saving…' : tool === 'AREA' ? 'Save area comment' : tool === 'FREE_TEXT' ? 'Save text box' : 'Save drawing'}
          </button>
          <button type="button" className="link-button" disabled={!pending} onClick={discard}>Clear</button>
          <span className="note">
            {tool === 'AREA' && 'Drag to draw a box, or enter its position. Uses the annotation comment above.'}
            {tool === 'FREE_TEXT' && 'Drag or enter a box; its text is the annotation comment above.'}
            {tool === 'FREE_DRAW' && `Draw one or more strokes, then save. ${pointCount} of ${MAX_POINTS} points. Uses the annotation comment above.`}
          </span>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      {(image || onPage.length > 0) && (
        <div className="page-marks-panel">
          <h3 id={`page-marks-${documentId}`}>Markup on page {page}</h3>
          {onPage.length === 0 && <p className="note">No markup on this page yet.</p>}
          {onPage.length > 0 && (
            <ol className="page-marks" data-testid="page-marks" aria-labelledby={`page-marks-${documentId}`}>
              {onPage.map((annotation) => (
                <li key={annotation.id} data-testid="page-mark">
                  <span>{describe(annotation)}</span>{' '}
                  <button type="button" className="link-button" disabled={!image} aria-pressed={selected === annotation.id} onClick={() => setSelected((current) => current === annotation.id ? null : annotation.id)}>
                    Show on page
                  </button>
                </li>
              ))}
            </ol>
          )}
        </div>
      )}
    </div>
  )
}

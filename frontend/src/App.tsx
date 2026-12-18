import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { BrowserRouter, Link, Navigate, Route, Routes, useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { api, apiBlob, getToken, setToken, signOut, SESSION_EXPIRED_EVENT, type AuthUser } from './api'
import { AiReviewCard, type AiAssessment } from './AiReviewCard'
import { CommentThreads, type ThreadComment } from './CommentThreads'
import { PageMarkup } from './PageMarkup'

interface CourseSummary {
  id: string
  name: string
  code: string
  description: string | null
  assignments: Array<{ id: string; title: string; dueDate: string | null; maxScore: number | null }>
  students?: Array<{ user: { id: string; name: string; email: string } }>
}

interface AssignmentDetail {
  id: string
  title: string
  description: string | null
  dueDate: string | null
  maxScore: number | null
  submissions: Array<{ id: string; studentId: string; status: string; submittedAt: string; version: number }>
  rubric: {
    criteria: Array<{ id: string; title: string; points: number; ratings: Array<{ id: string; title: string; points: number }> }>
  } | null
}

interface TextAnchor { kind: 'text'; start: number; end: number }

interface Annotation {
  id: string
  type: string
  page: number
  x: number
  y: number
  width: number | null
  height: number | null
  content: string | null
  color: string | null
  strokeData: string | null
  isDraft: boolean
  anchor: TextAnchor | { kind: string } | null
  createdBy: { name: string }
  comments: ThreadComment[]
}

interface SimilarityReportView {
  overallSimilarity: number
  excludeQuotes: boolean
  excludeBibliography: boolean
  excludeSmallMatches: boolean
  smallMatchThreshold: number
  sources: Array<{
    id: string
    sourceName: string
    sourceType: string
    similarityPercentage: number
    passages: Array<{ id: string; submissionText: string; matchType: string; startPosition: number; endPosition: number }>
  }>
  excludedMatches: Array<{ id: string; reason: string; startPosition: number | null; endPosition: number | null }>
}

type Piece = { text: string; mark: string | null; comment: string | null }

interface SimilarityOptionsForm { excludeQuotes: boolean; excludeBibliography: boolean; excludeSmallMatches: boolean; smallMatchThreshold: string }

interface SubmissionDetail {
  id: string
  status: string
  version: number
  student: { id: string; name: string }
  document: {
    id: string
    originalFilename: string
    format: string
    processingStatus: string
    processingError: string | null
    pageCount: number | null
    textContent: string | null
    metadata: { previewKind?: string; note?: string } | null
  }
  assignment: AssignmentDetail & { courseId: string; title: string }
  grade: { score: number; maxScore: number; feedback: string | null; isDraft: boolean; rubricScores: Record<string, number> | null } | null
  annotations: Annotation[]
  similarityReport: SimilarityReportView | null
  aiAssessment: AiAssessment | null
}

interface ReviewData {
  submission: SubmissionDetail
  navigation: Array<{ id: string; version: number; student: { id: string; name: string } }>
  markablePages: number
}

function useUser(): AuthUser | null {
  const raw = sessionStorage.getItem('lab_user')
  return raw ? JSON.parse(raw) as AuthUser : null
}

function saveUser(user: AuthUser | null): void {
  if (user) sessionStorage.setItem('lab_user', JSON.stringify(user))
  else sessionStorage.removeItem('lab_user')
}

function Shell({ children }: { children: ReactNode }) {
  const user = useUser()
  const navigate = useNavigate()
  useEffect(() => {
    const onExpired = () => navigate('/login?expired=1', { replace: true })
    window.addEventListener(SESSION_EXPIRED_EVENT, onExpired)
    return () => window.removeEventListener(SESSION_EXPIRED_EVENT, onExpired)
  }, [navigate])
  if (!getToken() || !user) return <Navigate to="/login" replace />
  return (
    <div className="shell">
      <header className="topbar">
        <Link to="/" className="brand">Academic Review Lab</Link>
        <Notifications />
        <p className="role-pill">{user.role === 'TEACHER' ? 'Instructor' : 'Student'} · {user.name}</p>
        <Link to="/account" className="ghost" data-testid="account-link">Account</Link>
        <button className="ghost" onClick={async () => { await signOut(); navigate('/login') }}>Sign out</button>
      </header>
      <main>{children}</main>
    </div>
  )
}

interface NotificationItem { id: string; title: string; message: string; read: boolean; relatedEntity: string | null; relatedEntityId: string | null }

function Notifications() {
  const [items, setItems] = useState<NotificationItem[]>([])
  const [error, setError] = useState('')
  const navigate = useNavigate()
  function load() {
    api<{ notifications: NotificationItem[] }>('/api/notifications')
      .then((data) => setItems(data.notifications))
      .catch(() => setItems([]))
  }
  useEffect(load, [])
  async function markRead(path: string) {
    setError('')
    try {
      await api(path, { method: 'POST' })
      load()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not update notifications')
    }
  }
  const unread = items.filter((item) => !item.read).length
  return (
    <details className="notifications" onToggle={(event) => { if ((event.target as HTMLDetailsElement).open) load() }}>
      <summary data-testid="notifications">{unread} unread</summary>
      <div className="notification-panel">
        {unread > 0 && <button type="button" className="link-button" data-testid="mark-all-read" onClick={() => markRead('/api/notifications/read-all')}>Mark all read</button>}
        <ul>
          {items.slice(0, 8).map((item) => (
            <li key={item.id} className={item.read ? 'read' : 'unread'} data-testid="notification">
              <strong>{item.title}</strong> {item.message}
              <span className="notification-actions">
                {item.relatedEntity === 'submission' && item.relatedEntityId && (
                  <button type="button" className="link-button" onClick={() => {
                    if (!item.read) markRead(`/api/notifications/${item.id}/read`)
                    navigate(`/submissions/${item.relatedEntityId}`)
                  }}>Open</button>
                )}
                {!item.read && <button type="button" className="link-button" data-testid="mark-read" onClick={() => markRead(`/api/notifications/${item.id}/read`)}>Mark read<span className="sr-only">: {item.title}</span></button>}
              </span>
            </li>
          ))}
          {items.length === 0 && <li>No notifications.</li>}
        </ul>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </details>
  )
}

function Login() {
  const navigate = useNavigate()
  const [email, setEmail] = useState('ada@demo.lab')
  const [password, setPassword] = useState('DemoTeacher!2026')
  const [error, setError] = useState('')
  const [params] = useSearchParams()
  const expired = params.has('expired')
  async function submit(event: FormEvent) {
    event.preventDefault()
    setError('')
    try {
      setToken(null)
      const result = await api<{ token: string; user: AuthUser }>('/api/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      })
      setToken(result.token)
      saveUser(result.user)
      navigate('/')
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed')
    }
  }
  return (
    <div className="login-wrap">
      <form className="card login-card" onSubmit={submit}>
        <p className="eyebrow">Synthetic demo · not a production school system</p>
        <h1>Academic Review Lab</h1>
        <p>Review writing, leave anchored comments, grade with a rubric, and read overlap and writing-signal reports.</p>
        <label>Email<input data-testid="email" value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="username" /></label>
        <label>Password<input data-testid="password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" /></label>
        {expired && !error && <p className="notice" role="status" data-testid="session-expired">Your session ended. Sign in again.</p>}
        {error && <p className="error" role="alert">{error}</p>}
        <button data-testid="login-submit" type="submit">Sign in</button>
        <div className="demo-accounts">
          <p>Demo instructor: ada@demo.lab / DemoTeacher!2026</p>
          <p>Demo students: grace@demo.lab and alan@demo.lab / DemoStudent!2026</p>
        </div>
      </form>
    </div>
  )
}

function Dashboard() {
  const user = useUser()
  const [courses, setCourses] = useState<CourseSummary[]>([])
  const [error, setError] = useState('')
  useEffect(() => {
    api<{ courses: CourseSummary[] }>('/api/courses').then((data) => setCourses(data.courses)).catch((err: Error) => setError(err.message))
  }, [])
  return (
    <section>
      <h1>{user?.role === 'TEACHER' ? 'Instructor workspace' : 'Student workspace'}</h1>
      {error && <p className="error">{error}</p>}
      <div className="grid">
        {courses.map((course) => (
          <Link key={course.id} className="card course-card" to={`/courses/${course.id}`} data-testid={`course-${course.code}`}>
            <p className="eyebrow">{course.code}</p>
            <h2>{course.name}</h2>
            <p>{course.description}</p>
            <p>{course.assignments.length} assignment{course.assignments.length === 1 ? '' : 's'}</p>
          </Link>
        ))}
      </div>
    </section>
  )
}

function CoursePage() {
  const { courseId = '' } = useParams()
  const user = useUser()
  const [course, setCourse] = useState<{ id: string; name: string; code: string; assignments: AssignmentDetail[]; students: Array<{ user: { name: string; email: string } }> } | null>(null)
  const [title, setTitle] = useState('Response journal')
  const [description, setDescription] = useState('Upload a short text response.')
  const [error, setError] = useState('')

  function reload() {
    api<{ course: NonNullable<typeof course> }>(`/api/courses/${courseId}`).then((data) => setCourse(data.course)).catch((err: Error) => setError(err.message))
  }
  useEffect(reload, [courseId])

  async function createAssignment(event: FormEvent) {
    event.preventDefault()
    await api(`/api/courses/${courseId}/assignments`, {
      method: 'POST',
      body: JSON.stringify({
        title,
        description,
        maxScore: 10,
        criteria: [{ title: 'Completion', points: 10, ratings: [{ title: 'Complete', points: 10 }, { title: 'Missing', points: 0 }] }],
      }),
    })
    reload()
  }

  if (!course) return <p>Loading course…</p>
  return (
    <section>
      <p className="eyebrow">{course.code}</p>
      <h1>{course.name}</h1>
      {error && <p className="error">{error}</p>}
      {user?.role === 'TEACHER' && (
        <form className="card form-row" onSubmit={createAssignment}>
          <h2>New assignment</h2>
          <label>Title<input data-testid="assignment-title" value={title} onChange={(event) => setTitle(event.target.value)} /></label>
          <label>Prompt<textarea value={description} onChange={(event) => setDescription(event.target.value)} /></label>
          <button data-testid="create-assignment" type="submit">Create assignment</button>
        </form>
      )}
      <div className="stack">
        {course.assignments.map((assignment) => (
          <article key={assignment.id} className="card" data-testid={`assignment-${assignment.title}`}>
            <h2>{assignment.title}</h2>
            <p>{assignment.description}</p>
            <p>Max score {assignment.maxScore ?? '—'} · {assignment.submissions.length} visible submission{assignment.submissions.length === 1 ? '' : 's'}</p>
            {user?.role === 'STUDENT' ? (
              <StudentUpload assignmentId={assignment.id} existing={assignment.submissions[0]} />
            ) : (
              <ul className="plain">
                {latestByStudent(assignment.submissions).map((submission) => (
                  <li key={submission.id}>
                    <Link to={`/submissions/${submission.id}`} data-testid={`open-submission-${submission.id}`}>Open version {submission.version} · {submission.status}</Link>
                  </li>
                ))}
                {assignment.submissions.length === 0 && <li>No submissions yet.</li>}
              </ul>
            )}
          </article>
        ))}
      </div>
      {user?.role === 'TEACHER' && (
        <aside className="card">
          <h2>Roster</h2>
          <ul className="plain">{course.students.map((row) => <li key={row.user.email}>{row.user.name} · {row.user.email}</li>)}</ul>
        </aside>
      )}
    </section>
  )
}

function latestByStudent(submissions: AssignmentDetail['submissions']) {
  const map = new Map<string, AssignmentDetail['submissions'][number]>()
  for (const submission of submissions) {
    const current = map.get(submission.studentId)
    if (!current || submission.version > current.version) map.set(submission.studentId, submission)
  }
  return [...map.values()]
}

function StudentUpload({ assignmentId, existing }: { assignmentId: string; existing?: { id: string; status: string } }) {
  const [file, setFile] = useState<File | null>(null)
  const [message, setMessage] = useState('')
  const navigate = useNavigate()
  async function submit(event: FormEvent) {
    event.preventDefault()
    if (!file) return
    const body = new FormData()
    body.append('file', file)
    const result = await api<{ submissionId: string }>(`/api/assignments/${assignmentId}/submissions`, { method: 'POST', body })
    setMessage('Uploaded. Processing started.')
    navigate(`/submissions/${result.submissionId}`)
  }
  return (
    <form onSubmit={submit} className="upload-row">
      <input data-testid={`file-${assignmentId}`} type="file" onChange={(event) => setFile(event.target.files?.[0] ?? null)} />
      <button data-testid={`upload-${assignmentId}`} type="submit">Upload</button>
      {existing && <Link to={`/submissions/${existing.id}`}>View latest submission</Link>}
      {message && <p>{message}</p>}
    </form>
  )
}

function Review() {
  const { submissionId = '' } = useParams()
  const user = useUser()
  const textRef = useRef<HTMLDivElement>(null)
  const gradeDirty = useRef(false)
  const activeSubmission = useRef(submissionId)
  const pendingAnchor = useRef<TextAnchor | null>(null)
  const [data, setData] = useState<ReviewData | null>(null)
  const [score, setScore] = useState('')
  const [feedback, setFeedback] = useState('')
  const [rubricScores, setRubricScores] = useState<Record<string, number>>({})
  const [comment, setComment] = useState('Look at how certain the families sound.')
  const [error, setError] = useState('')
  const [media, setMedia] = useState<{ documentId: string; url: string } | null>(null)
  const [openedOriginal, setOpenedOriginal] = useState<string | null>(null)
  const [mediaFailed, setMediaFailed] = useState<string | null>(null)
  const [mediaAttempt, setMediaAttempt] = useState(0)
  const [layer, setLayer] = useState<'annotations' | 'similarity'>('annotations')
  const [editedOptions, setEditedOptions] = useState<{ submissionId: string; value: SimilarityOptionsForm } | null>(null)
  const [recalculating, setRecalculating] = useState(false)
  const [recalcNotice, setRecalcNotice] = useState<{ submissionId: string; text: string } | null>(null)
  const similarityOptions = editedOptions?.submissionId === submissionId ? editedOptions.value : null
  const setSimilarityOptions = (value: SimilarityOptionsForm | null) => setEditedOptions(value ? { submissionId, value } : null)
  const recalcMessage = recalcNotice?.submissionId === submissionId ? recalcNotice.text : ''

  const reload = useCallback(async () => {
    const next = await api<ReviewData>(`/api/submissions/${submissionId}`)
    if (activeSubmission.current !== submissionId) return
    setData(next)
    if (!gradeDirty.current) {
      setScore(next.submission.grade ? String(next.submission.grade.score) : '')
      setFeedback(next.submission.grade?.feedback ?? '')
      setRubricScores(next.submission.grade?.rubricScores ?? {})
    }
  }, [submissionId])

  useEffect(() => {
    activeSubmission.current = submissionId
    gradeDirty.current = false
    let stop = false
    const poll = (report: (err: Error) => void) => {
      if (!stop) reload().catch(report)
    }
    const first = window.setTimeout(() => poll((err) => setError(err.message)), 0)
    const timer = window.setInterval(() => poll(() => undefined), 1500)
    return () => { stop = true; window.clearTimeout(first); window.clearInterval(timer) }
  }, [reload, submissionId])

  const previewKind = data?.submission.document.metadata?.previewKind
  const pageDrawable = (data?.markablePages ?? 0) > 0 && data?.submission.document.processingStatus === 'COMPLETED'
  // With page markup on, the original PDF is only a fallback, so it is downloaded when its panel is first opened.
  const originalWanted = previewKind === 'pdf' && (!pageDrawable || openedOriginal === data?.submission.document.id)
  const mediaDocumentId = data && (originalWanted || (!pageDrawable && (previewKind === 'image' || previewKind === 'audio' || previewKind === 'video')))
    ? data.submission.document.id
    : null
  const mediaUrl = media?.documentId === mediaDocumentId ? media.url : null

  useEffect(() => {
    if (!mediaDocumentId) return
    let url = ''
    let cancelled = false
    let retry = 0
    const load = (attempt: number) => {
      apiBlob(`/api/documents/${mediaDocumentId}/file`).then((blob) => {
        if (cancelled) return
        url = URL.createObjectURL(blob)
        setMedia({ documentId: mediaDocumentId, url })
      }).catch(() => {
        if (cancelled) return
        if (attempt < 3) retry = window.setTimeout(() => load(attempt + 1), 2000)
        else setMediaFailed(mediaDocumentId)
      })
    }
    load(1)
    return () => {
      cancelled = true
      window.clearTimeout(retry)
      setMediaFailed((current) => current === mediaDocumentId ? null : current)
      if (url) {
        URL.revokeObjectURL(url)
        setMedia((current) => current?.url === url ? null : current)
      }
    }
  }, [mediaDocumentId, mediaAttempt])

  const text = data?.submission.document.textContent ?? ''
  const showSimilarity = layer === 'similarity' && Boolean(data?.submission.similarityReport)
  const pieces = useMemo(
    () => showSimilarity ? renderSimilarityPieces(text, data?.submission.similarityReport ?? null) : renderPieces(text, data?.submission.annotations ?? []),
    [text, data, showSimilarity],
  )
  if (!data) return <p>Loading submission…</p>
  const submission = data.submission
  const teacher = user?.role === 'TEACHER'
  const pageMarkup = data.markablePages > 0 && submission.document.processingStatus === 'COMPLETED'
  const report = submission.similarityReport
  const options = similarityOptions ?? (report ? {
    excludeQuotes: report.excludeQuotes,
    excludeBibliography: report.excludeBibliography,
    excludeSmallMatches: report.excludeSmallMatches,
    smallMatchThreshold: String(report.smallMatchThreshold),
  } : null)

  async function recalculate(event: FormEvent) {
    event.preventDefault()
    if (!options) return
    const threshold = Number(options.smallMatchThreshold)
    if (!Number.isInteger(threshold) || threshold < 1 || threshold > 200) {
      setError('Minimum match length must be a whole number from 1 to 200 words.')
      return
    }
    setRecalculating(true)
    setError('')
    try {
      const result = await api<{ aiAssessmentRefreshed: boolean }>(`/api/submissions/${submission.id}/similarity/recalculate`, {
        method: 'POST',
        body: JSON.stringify({ ...options, smallMatchThreshold: threshold }),
      })
      setSimilarityOptions(null)
      setRecalcNotice({
        submissionId: submission.id,
        text: result.aiAssessmentRefreshed
          ? 'Similarity recalculated. The paraphrase context changed, so the writing-signal assessment was rebuilt and needs a new review.'
          : 'Similarity recalculated.',
      })
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not recalculate similarity')
    } finally {
      setRecalculating(false)
    }
  }

  function rememberSelection() {
    if (showSimilarity) return
    pendingAnchor.current = selectionAnchor(textRef.current, text)
  }

  async function annotate(type: 'HIGHLIGHT' | 'UNDERLINE' | 'STRIKEOUT' | 'POINT') {
    const anchor = pendingAnchor.current ?? selectionAnchor(textRef.current, text)
    if (!anchor) {
      setError('Select a passage in the document first.')
      return
    }
    pendingAnchor.current = null
    const content = comment.trim()
    setError('')
    try {
      await api(`/api/submissions/${submission.id}/annotations`, {
        method: 'POST',
        body: JSON.stringify({ type, content, anchor, color: ANNOTATION_COLORS[type] }),
      })
      await reload()
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save the annotation')
    }
  }

  function chooseRating(criterionId: string, points: number) {
    gradeDirty.current = true
    const next = { ...rubricScores, [criterionId]: points }
    setRubricScores(next)
    const criteria = submission.assignment.rubric?.criteria ?? []
    if (criteria.length > 0 && criteria.every((criterion) => next[criterion.id] !== undefined)) {
      const total = criteria.reduce((sum, criterion) => sum + Number(next[criterion.id]), 0)
      setScore(String(total))
    }
  }

  async function saveGrade(publish: boolean) {
    const criteria = submission.assignment.rubric?.criteria ?? []
    const complete = criteria.length > 0 && criteria.every((criterion) => rubricScores[criterion.id] !== undefined)
    const total = complete ? criteria.reduce((sum, criterion) => sum + Number(rubricScores[criterion.id]), 0) : Number(score)
    await api(`/api/submissions/${submission.id}/grade`, {
      method: 'POST',
      body: JSON.stringify({
        score: total,
        maxScore: submission.assignment.maxScore ?? 20,
        feedback,
        publish,
        rubricScores: complete ? rubricScores : undefined,
      }),
    })
    gradeDirty.current = false
    await reload()
  }

  const students = new Map<string, { id: string; name: string; version: number }>()
  for (const item of data.navigation) {
    const current = students.get(item.student.id)
    if (!current || item.version > current.version) students.set(item.student.id, { id: item.id, name: item.student.name, version: item.version })
  }

  return (
    <section className="review">
      <div>
        <p className="eyebrow">{submission.assignment.title} · version {submission.version}</p>
        <h1>{submission.student.name}</h1>
        <p data-testid="processing-status">File {submission.document.originalFilename} · {submission.document.format} · {submission.document.processingStatus}</p>
        {submission.document.metadata?.note && <p className="note">{submission.document.metadata.note}</p>}
        {submission.document.processingError && <p className="error">{submission.document.processingError}</p>}
        {teacher && (
          <>
            <label>Annotation comment<input data-testid="annotation-comment" value={comment} onChange={(event) => setComment(event.target.value)} /></label>
            <div className="button-row">
              <button data-testid="highlight" disabled={showSimilarity} onClick={() => annotate('HIGHLIGHT')}>Highlight selection</button>
              <button data-testid="underline" disabled={showSimilarity} onClick={() => annotate('UNDERLINE')}>Underline selection</button>
              <button data-testid="strikeout" disabled={showSimilarity} onClick={() => annotate('STRIKEOUT')}>Strike through selection</button>
              <button disabled={showSimilarity} onClick={() => annotate('POINT')}>Comment on selection</button>
            </div>
            {showSimilarity && <p className="note">Switch to the annotations layer to add highlights and comments.</p>}
          </>
        )}
        {pageMarkup && (
          <PageMarkup
            submissionId={submission.id}
            documentId={submission.document.id}
            pages={data.markablePages}
            annotations={submission.annotations}
            teacher={teacher}
            comment={comment}
            onSaved={reload}
          />
        )}
        {pageMarkup && submission.document.metadata?.previewKind === 'pdf' && (
          <details
            className="original-pdf"
            data-testid="original-pdf"
            onToggle={(event) => { if (event.currentTarget.open) setOpenedOriginal(submission.document.id) }}
          >
            <summary>Original PDF{(submission.document.pageCount ?? 0) > data.markablePages ? ` (pages after ${data.markablePages} are only shown here)` : ''}</summary>
            {mediaUrl && <iframe title="PDF preview" className="pdf-frame" src={mediaUrl} />}
            {!mediaUrl && mediaFailed !== submission.document.id && <p className="note">Loading the original PDF…</p>}
            {!mediaUrl && mediaFailed === submission.document.id && (
              <p className="error" role="status">
                The original PDF could not be loaded.{' '}
                <button type="button" className="link-button" onClick={() => { setMediaFailed(null); setMediaAttempt((current) => current + 1) }}>Try again</button>
              </p>
            )}
          </details>
        )}
        {!pageMarkup && mediaUrl && submission.document.metadata?.previewKind === 'pdf' && <iframe title="PDF preview" className="pdf-frame" src={mediaUrl} />}
        {!pageMarkup && mediaUrl && submission.document.metadata?.previewKind === 'image' && <img alt="Uploaded image preview" className="image-preview" src={mediaUrl} />}
        {mediaUrl && submission.document.metadata?.previewKind === 'audio' && <audio controls src={mediaUrl} />}
        {mediaUrl && submission.document.metadata?.previewKind === 'video' && <video controls className="image-preview" src={mediaUrl} />}
        {text && (
          <fieldset className="layer-toggle">
            <legend>Show in document</legend>
            <label><input type="radio" name="layer" data-testid="layer-annotations" checked={!showSimilarity} onChange={() => setLayer('annotations')} /> Annotations</label>
            <label><input type="radio" name="layer" data-testid="layer-similarity" checked={showSimilarity} onChange={() => setLayer('similarity')} disabled={!report} /> Similarity matches and exclusions</label>
          </fieldset>
        )}
        {showSimilarity && (
          <p className="note legend" data-testid="similarity-legend">
            <mark className="match-exact">Exact match</mark> <mark className="match-near">Near match</mark> <mark className="excluded">Excluded from matching</mark> Hover a marked span to see its source or exclusion reason; screen readers announce it before the span.
          </p>
        )}
        <div ref={textRef} className="document" data-testid="document-text" onMouseUp={rememberSelection}>
          {pieces.map((piece, index) => piece.mark
            ? <mark
                key={index}
                className={MARK_CLASSES[piece.mark] ?? 'highlight'}
                data-mark={piece.mark}
                title={piece.comment || undefined}
              >{showSimilarity && piece.comment && <span className="sr-only">{`${piece.comment}: `}</span>}{piece.text}</mark>
            : <span key={index}>{piece.text}</span>)}
          {!text && <p>No extracted text for this file.</p>}
        </div>
        <a data-testid="export-feedback" href="#" onClick={async (event) => {
          event.preventDefault()
          const blob = await apiBlob(`/api/submissions/${submission.id}/export`)
          const url = URL.createObjectURL(blob)
          const link = document.createElement('a')
          link.href = url
          link.download = 'feedback.pdf'
          link.click()
          URL.revokeObjectURL(url)
        }}>Download annotated feedback (PDF)</a>
        <CommentThreads
          annotations={submission.annotations}
          text={text}
          userId={user?.id ?? ''}
          teacher={teacher}
          canReply={teacher || user?.role === 'STUDENT'}
          onChanged={reload}
        />
      </div>
      <aside className="side">
        {teacher && students.size > 1 && (
          <div className="card">
            <h2>Students</h2>
            <ul className="plain">
              {[...students.values()].map((item) => <li key={item.id}><Link to={`/submissions/${item.id}`}>{item.name}</Link></li>)}
            </ul>
          </div>
        )}
        <div className="card">
          <h2>Grade</h2>
          {teacher ? (
            <>
              <label>Score<input data-testid="score" value={score} onChange={(event) => { gradeDirty.current = true; setScore(event.target.value) }} /></label>
              <label>Feedback<textarea data-testid="feedback" value={feedback} onChange={(event) => { gradeDirty.current = true; setFeedback(event.target.value) }} /></label>
              <div className="button-row">
                <button data-testid="save-draft" onClick={() => saveGrade(false)}>Save draft</button>
                <button data-testid="publish" onClick={() => saveGrade(true)}>Publish</button>
              </div>
              <p>{submission.grade?.isDraft ? 'Draft is hidden from the student.' : submission.grade ? 'Published.' : 'Not graded.'}</p>
            </>
          ) : (
            <div data-testid="published-grade">
              {submission.grade ? <p><strong>{submission.grade.score} / {submission.grade.maxScore}</strong></p> : <p>No published grade yet.</p>}
              <p>{submission.grade?.feedback || 'No published feedback yet.'}</p>
            </div>
          )}
          {submission.assignment.rubric && (
            <div data-testid="rubric">
              <h3>Rubric</h3>
              {teacher ? submission.assignment.rubric.criteria.map((criterion) => (
                <label key={criterion.id}>{criterion.title} · {criterion.points} pts
                  <select
                    data-testid={`rubric-${criterion.title}`}
                    value={rubricScores[criterion.id] ?? ''}
                    onChange={(event) => {
                      if (event.target.value === '') return
                      chooseRating(criterion.id, Number(event.target.value))
                    }}
                  >
                    <option value="">Choose a rating</option>
                    {criterion.ratings.map((rating) => (
                      <option key={rating.id} value={rating.points}>{rating.title} · {rating.points}</option>
                    ))}
                  </select>
                </label>
              )) : (
                <ul className="plain">
                  {submission.assignment.rubric.criteria.map((criterion) => (
                    <li key={criterion.id}>
                      {criterion.title}: {submission.grade?.rubricScores?.[criterion.id] ?? '—'} / {criterion.points}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </div>
        <div className="card" data-testid="similarity-report">
          <h2>Similarity overlap</h2>
          <p>Not proof of plagiarism, and not a Turnitin score. The corpus is public-domain text plus other submissions in this assignment.</p>
          {submission.similarityReport ? (
            <>
              <p data-testid="similarity-score"><strong>{submission.similarityReport.overallSimilarity}%</strong> of words overlap included sources.</p>
              <ul className="plain">
                {submission.similarityReport.sources.map((source) => (
                  <li key={source.id} data-testid="similarity-source">
                    {source.sourceName} · {source.similarityPercentage}% · {source.passages.length} passage{source.passages.length === 1 ? '' : 's'}
                    <ul className="plain">
                      {source.passages.slice(0, 3).map((passage) => (
                        <li key={passage.id} className="note">{passage.matchType === 'NEAR_MATCH' ? 'Near match' : 'Exact'}: “{passage.submissionText.length > 140 ? `${passage.submissionText.slice(0, 140)}…` : passage.submissionText}”</li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ul>
              {submission.similarityReport.excludedMatches.length > 0 && (
                <p className="note" data-testid="similarity-excluded">
                  Excluded from matching: {[...new Set(submission.similarityReport.excludedMatches.map((item) => item.reason.toLowerCase()))].join(', ')}.
                </p>
              )}
              {teacher && options && (
                <form className="similarity-options" data-testid="similarity-options" onSubmit={recalculate}>
                  <h3>Matching options</h3>
                  <label className="check"><input type="checkbox" data-testid="opt-exclude-quotes" checked={options.excludeQuotes} onChange={(event) => setSimilarityOptions({ ...options, excludeQuotes: event.target.checked })} /> Exclude quotations</label>
                  <label className="check"><input type="checkbox" data-testid="opt-exclude-bibliography" checked={options.excludeBibliography} onChange={(event) => setSimilarityOptions({ ...options, excludeBibliography: event.target.checked })} /> Exclude bibliography</label>
                  <label className="check"><input type="checkbox" data-testid="opt-exclude-small" checked={options.excludeSmallMatches} onChange={(event) => setSimilarityOptions({ ...options, excludeSmallMatches: event.target.checked })} /> Exclude matches shorter than</label>
                  <label>Minimum match length (words)<input data-testid="opt-threshold" type="number" min={1} max={200} step={1} value={options.smallMatchThreshold} disabled={!options.excludeSmallMatches} onChange={(event) => setSimilarityOptions({ ...options, smallMatchThreshold: event.target.value })} /></label>
                  <button type="submit" data-testid="recalculate" disabled={recalculating}>{recalculating ? 'Recalculating…' : 'Recalculate'}</button>
                  {recalcMessage && <p className="notice" role="status" data-testid="recalc-message">{recalcMessage}</p>}
                </form>
              )}
            </>
          ) : <p>Report not ready.</p>}
        </div>
        {teacher && <AiReviewCard submissionId={submission.id} assessment={submission.aiAssessment} onSaved={reload} />}
        {error && <p className="error">{error}</p>}
      </aside>
    </section>
  )
}

const MARK_CLASSES: Record<string, string> = {
  HIGHLIGHT: 'highlight',
  UNDERLINE: 'underline',
  STRIKEOUT: 'strikeout',
  POINT: 'point',
  'match-exact': 'match-exact',
  'match-near': 'match-near',
  excluded: 'excluded',
}

const ANNOTATION_COLORS: Record<string, string> = {
  HIGHLIGHT: '#f2c14e',
  UNDERLINE: '#2a6f97',
  STRIKEOUT: '#c0392b',
  POINT: '#f2c14e',
}

const EXCLUSION_LABELS: Record<string, string> = {
  QUOTE: 'Excluded quotation',
  BIBLIOGRAPHY: 'Excluded bibliography',
  SMALL_MATCH: 'Excluded small match',
  MANUAL: 'Excluded by the teacher',
}

class MinHeap<T> {
  private items: T[] = []
  private readonly less: (a: T, b: T) => number

  constructor(less: (a: T, b: T) => number) {
    this.less = less
  }

  peek(): T | undefined {
    return this.items[0]
  }

  push(item: T) {
    const items = this.items
    items.push(item)
    let i = items.length - 1
    while (i > 0) {
      const parent = (i - 1) >> 1
      if (this.less(items[i], items[parent]) >= 0) break
      ;[items[i], items[parent]] = [items[parent], items[i]]
      i = parent
    }
  }

  pop(): T | undefined {
    const items = this.items
    const top = items[0]
    const tail = items.pop()
    if (items.length > 0 && tail !== undefined) {
      items[0] = tail
      let i = 0
      for (;;) {
        const left = 2 * i + 1
        const right = left + 1
        let smallest = i
        if (left < items.length && this.less(items[left], items[smallest]) < 0) smallest = left
        if (right < items.length && this.less(items[right], items[smallest]) < 0) smallest = right
        if (smallest === i) break
        ;[items[i], items[smallest]] = [items[smallest], items[i]]
        i = smallest
      }
    }
    return top
  }
}

// Exclusions win over matches; where matches from different sources overlap, the earlier-listed
// (higher-percentage) source wins. Swept over interval boundaries with a rank heap: O(spans log spans).
function renderSimilarityPieces(text: string, report: SimilarityReportView | null): Piece[] {
  if (!text) return []
  const spans: Array<{ start: number; end: number; mark: string; comment: string; rank: number }> = []
  const clamp = (value: number) => Math.max(0, Math.min(text.length, value))
  let order = 0
  for (const source of report?.sources ?? []) {
    for (const passage of source.passages) {
      const near = passage.matchType === 'NEAR_MATCH'
      spans.push({ start: clamp(passage.startPosition), end: clamp(passage.endPosition), mark: near ? 'match-near' : 'match-exact', comment: `${near ? 'Near match' : 'Exact match'}: ${source.sourceName}`, rank: 1_000_000 + order++ })
    }
  }
  for (const region of report?.excludedMatches ?? []) {
    if (region.startPosition === null || region.endPosition === null) continue
    spans.push({ start: clamp(region.startPosition), end: clamp(region.endPosition), mark: 'excluded', comment: EXCLUSION_LABELS[region.reason] ?? 'Excluded from matching', rank: order++ })
  }
  const boundaries = [...new Set([0, text.length, ...spans.flatMap((span) => [span.start, span.end])])].sort((a, b) => a - b)
  const byStart = spans.filter((span) => span.end > span.start).sort((a, b) => a.start - b.start)
  const active = new MinHeap<(typeof spans)[number]>((a, b) => a.rank - b.rank)
  let next = 0
  const pieces: Piece[] = []
  for (let i = 0; i < boundaries.length - 1; i += 1) {
    const from = boundaries[i]
    const to = boundaries[i + 1]
    while (next < byStart.length && byStart[next].start <= from) active.push(byStart[next++])
    while (active.peek() && active.peek()!.end <= from) active.pop()
    // Every span end is a boundary, so a span still open at `from` covers all of [from, to).
    const best = active.peek() ?? null
    const last = pieces[pieces.length - 1]
    if (last && last.mark === (best?.mark ?? null) && last.comment === (best?.comment ?? null)) last.text += text.slice(from, to)
    else pieces.push({ text: text.slice(from, to), mark: best?.mark ?? null, comment: best?.comment ?? null })
  }
  return pieces
}

function renderPieces(text: string, annotations: Annotation[]): Piece[] {
  const ranges = annotations
    .map((annotation) => annotation.anchor && annotation.anchor.kind === 'text' ? { ...(annotation.anchor as TextAnchor), type: annotation.type, comment: annotation.content } : null)
    .filter((range): range is TextAnchor & { type: string; comment: string | null } => Boolean(range))
    .sort((a, b) => a.start - b.start)
  if (!text) return []
  const pieces: Piece[] = []
  let cursor = 0
  for (const range of ranges) {
    const start = Math.max(0, Math.min(text.length, range.start))
    const end = Math.max(start, Math.min(text.length, range.end))
    if (start < cursor) continue
    if (start > cursor) pieces.push({ text: text.slice(cursor, start), mark: null, comment: null })
    pieces.push({ text: text.slice(start, end), mark: range.type, comment: range.comment })
    cursor = end
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), mark: null, comment: null })
  return pieces
}

function selectionAnchor(root: HTMLDivElement | null, fullText: string): TextAnchor | null {
  const selection = window.getSelection()
  if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null
  const range = selection.getRangeAt(0)
  if (!root.contains(range.startContainer) || !root.contains(range.endContainer)) return null
  const start = caretOffset(root, range.startContainer, range.startOffset)
  const end = caretOffset(root, range.endContainer, range.endOffset)
  const [from, to] = start < end ? [start, end] : [end, start]
  if (to - from < 2 || fullText.slice(from, to).trim().length === 0) return null
  return { kind: 'text', start: from, end: to }
}

function caretOffset(root: HTMLElement, node: Node, offset: number): number {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let count = 0
  let current = walker.nextNode()
  while (current) {
    if (current === node) return count + offset
    count += current.textContent?.length ?? 0
    current = walker.nextNode()
  }
  return count
}

function Account() {
  const navigate = useNavigate()
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  async function changePassword(event: FormEvent) {
    event.preventDefault()
    setMessage('')
    setError('')
    if (newPassword !== confirm) {
      setError('The new passwords do not match')
      return
    }
    try {
      const result = await api<{ revokedOtherSessions: number }>('/api/auth/password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword }),
      })
      setCurrentPassword('')
      setNewPassword('')
      setConfirm('')
      setMessage(`Password changed. Signed out ${result.revokedOtherSessions} other session${result.revokedOtherSessions === 1 ? '' : 's'}.`)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not change the password')
    }
  }
  return (
    <section>
      <h1>Account</h1>
      <form className="card account-card" onSubmit={changePassword}>
        <h2>Change password</h2>
        <p>Use at least 12 characters. Avoid common passwords and your own name or email. Changing it signs out your other sessions.</p>
        <label>Current password<input data-testid="current-password" type="password" value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} autoComplete="current-password" required /></label>
        <label>New password<input data-testid="new-password" type="password" value={newPassword} onChange={(event) => setNewPassword(event.target.value)} autoComplete="new-password" minLength={12} maxLength={200} required /></label>
        <label>Confirm new password<input data-testid="confirm-password" type="password" value={confirm} onChange={(event) => setConfirm(event.target.value)} autoComplete="new-password" required /></label>
        {error && <p className="error" role="alert">{error}</p>}
        {message && <p className="notice" role="status" data-testid="password-changed">{message}</p>}
        <button data-testid="change-password" type="submit">Change password</button>
      </form>
      <div className="card account-card">
        <h2>Sessions</h2>
        <p>Sign out on every device and browser, including this one.</p>
        <button className="danger" data-testid="sign-out-everywhere" onClick={async () => { await signOut(true); navigate('/login') }}>Sign out everywhere</button>
      </div>
    </section>
  )
}

export default function App() {
  return (
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route path="/" element={<Shell><Dashboard /></Shell>} />
        <Route path="/account" element={<Shell><Account /></Shell>} />
        <Route path="/courses/:courseId" element={<Shell><CoursePage /></Shell>} />
        <Route path="/submissions/:submissionId" element={<Shell><Review /></Shell>} />
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  )
}

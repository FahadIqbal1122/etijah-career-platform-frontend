'use client'

// The coach: an avatar that is always on screen, a one-way tip bubble above it, and a chat
// panel (Gemini, POST /coach/chat) that opens when the avatar is tapped. The backend decides
// what the model may know: nothing during the assessment, only the profile summary on results.
// The same panel also hosts the beta feedback questions (see CoachFeedback).

import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import { apiAuthPost } from '@/lib/api'
import type { Bi } from '@/data/coachMessages'
import CoachFeedback, { feedbackThanks, type FeedbackKind } from '@/components/CoachFeedback'
import BreakGame, { pickNextGame, type GameState } from '@/components/BreakGame'
import { breakCopy } from '@/data/breakActivities'
import { pushTelemetry } from '@/lib/telemetry'
import { track } from '@/lib/analytics'
import { GATE_ACTION_LABEL } from '@/data/coachScript'

type Role = 'user' | 'coach'
interface Msg { role: Role; text: string }

export interface CoachFeedbackConfig {
  kind: FeedbackKind
  responseId: string
  onDone: () => void
  // Open the panel on the feedback card as soon as this turns true (once).
  autoOpen?: boolean
  // Short line shown in the tip bubble while the panel is closed and feedback is pending.
  nudge?: Bi
  // true = the report is held back until this is answered, so the panel can't be closed meanwhile.
  required?: boolean
}

export type Spot = HTMLElement | 'start' | 'end' | null

interface Props {
  locale: 'en' | 'ar'
  mode: 'assessment' | 'results' | 'landing' | 'gate'   // gate: the pay step inside the assessment
  responseId?: string                    // results mode
  sessionId?: () => string               // assessment / landing mode: stable per-browser id (rate limiting only)
  questionIndex?: number                 // assessment mode, 1-based
  questionTotal?: number
  // assessment mode: the question currently on screen, so she can explain it (called when a message is sent)
  getQuestion?: () => { text: string; type?: string; options?: string[] } | null
  // assessment mode: the person said they want to change careers, so her chat answers are warmer and ask what they'd like different
  careerChanger?: boolean
  // gate mode (hint mode): the top interest types / personality traits the pay screen already shows for free
  getProfile?: () => { riasec: string[]; big_five: string[] } | null
  place?: 'end' | 'start' | 'center'      // which bottom spot she is at; changing it glides her across
  // Places she can stand during the assessment, rotated by spotIndex (she moves on every tip): an element to glide
  // to (she stands centred on it) or a screen corner. `wide` is used at >= 900px, `narrow` below.
  spots?: { wide: Spot[]; narrow: Spot[] }
  spotIndex?: number
  // Offer the riddle / mini-games (they play inside her panel). tipOffersGame adds the button to the current tip.
  games?: boolean
  // Quick questions shown as chips until the visitor sends their first message (landing page).
  // A suggestion with an `answer` is answered from that text, with no AI call.
  suggestions?: (Bi & { answer?: Bi; id?: string })[]
  // gate mode: the person's segment (sent with the coach events) and whether "Send to my parents" is offered under each answer
  segment?: string
  showParentsAction?: boolean
  // gate mode: a button under her tip (for example 2-B1, "Send to my parents")
  tipAction?: { label: Bi; action: 'parents' | 'unlock' } | null
  tipOffersGame?: boolean
  // Buttons under her tip: each opens the chat and sends `ask` (the landing page's plan chooser).
  tipChoices?: { label: Bi; ask: Bi; answer?: Bi }[]
  // Shows a small cross on her; pressing it sends her away (the page remembers that).
  onHide?: () => void
  dock?: { side: 'l' | 'r'; y: number; peek?: boolean } | null   // where she was dragged to (she stays there)
  onDock?: (d: { side: 'l' | 'r'; y: number }) => void   // given = she can be dragged
  tip?: Bi | null
  onTipDismiss?: () => void
  tipAutoHideMs?: number
  feedback?: CoachFeedbackConfig
}

const T = {
  greetAssessment: {
    en: 'Hi, I’m Sarah, your coach. Ask me anything about how the assessment works. For career questions, finish the assessment first and I’ll help once you see your results.',
    ar: 'مرحباً، أنا سارة، مدرّبتك. اسألني عن طريقة عمل التقييم. أما أسئلة المسار المهني فأكمل التقييم أولاً وسأساعدك عندما ترى نتائجك.',
  },
  greetResults: {
    en: 'Hi, I’m Sarah, your coach. Ask me anything about your results and what they mean.',
    ar: 'مرحباً، أنا سارة، مدرّبتك. اسألني عن نتائجك وماذا تعني.',
  },
  greetGate: {
    en: 'Hi, I’m Sarah. Curious about your results? Ask me for a hint (3 questions), or ask if the full report is worth it or how to talk to your parents about it.',
    ar: 'مرحباً، أنا سارة. تريد أن تعرف المزيد عن نتائجك؟ اسألني وسأعطيك تلميحاً (٣ أسئلة)، أو اسألني إن كان التقرير الكامل يستحق أو كيف تحدّث والديك عنه.',
  },
  greetLanding: {
    en: 'Hi, I’m Sarah. Ask me anything about Etijahi: how the assessment works, what each plan includes, pricing, or how to get in touch.',
    ar: 'مرحباً، أنا سارة. اسألني عن إتجاهي: كيف يعمل التقييم، وماذا تتضمن كل باقة، والأسعار، وطرق التواصل.',
  },
  placeholder: { en: 'Type your question…', ar: 'اكتب سؤالك…' },
  send: { en: 'Send', ar: 'إرسال' },
  close: { en: 'Close', ar: 'إغلاق' },
  hide: { en: 'Hide Sarah', ar: 'إخفاء سارة' },
  open: { en: 'Chat with Sarah', ar: 'تحدث مع سارة' },
  thinking: { en: '…', ar: '…' },
  error: { en: 'I couldn’t answer that just now. Please try again in a moment.', ar: 'لم أستطع الإجابة الآن. حاول مرة أخرى بعد قليل.' },
  limited: { en: 'I’ll take a short rest from chatting now. Keep going, you’re doing great!', ar: 'سآخذ استراحة قصيرة من الدردشة الآن. واصل، أنت تبلي بلاءً حسناً!' },
  askInstead: { en: 'Ask Sarah a question instead', ar: 'اسأل سارة سؤالاً بدلاً من ذلك' },
  backToChat: { en: 'Back to chat', ar: 'العودة إلى المحادثة' },
  tooMany: { en: 'You’ve asked a lot of questions. Please try again a bit later.', ar: 'لقد سألت الكثير من الأسئلة. حاول مرة أخرى لاحقاً.' },
} satisfies Record<string, Bi>

// Sarah never sits in a corner of the page (a corner looks like a customer-support widget): her centre stays at least 190px
// below the top and 200px above the bottom edge, on every page and when dragged. A very short window just centres her.
function keepOffCorners(y: number): number {
  const lo = 190, hi = window.innerHeight - 200
  return hi <= lo ? window.innerHeight / 2 : Math.min(Math.max(y, lo), hi)
}

export default function CoachWidget({
  locale, mode, responseId, sessionId, questionIndex, questionTotal, getQuestion, getProfile, careerChanger,
  place = 'end', spots, spotIndex = 0, games = false, suggestions, segment, showParentsAction = false, tipAction = null, tipOffersGame = false, tipChoices, onHide, dock: dockProp, onDock,
  tip = null, onTipDismiss, tipAutoHideMs = 9000, feedback,
}: Props) {
  const isAr = locale === 'ar'
  const tr = (b: Bi) => b[locale]

  const [open, setOpen] = useState(false)
  const [msgs, setMsgs] = useState<Msg[]>([])
  const [lastBubble, setLastBubble] = useState<string | null>(null)   // gate: the ready-made answer on screen, so its buttons show
  const [moreOpen, setMoreOpen] = useState(false)
  const [input, setInput] = useState('')
  const [sending, setSending] = useState(false)
  const [rested, setRested] = useState(false)
  const [fbDone, setFbDone] = useState(false)
  const [autoOpened, setAutoOpened] = useState(false)
  const [shownTip, setShownTip] = useState<Bi | null>(null)
  // When the feedback questions are showing, the panel is feedback-only; this lets the reader switch to chat instead.
  const [chatInstead, setChatInstead] = useState(false)
  // After the last answer the thank-you stays up for a moment, then the panel closes.
  const [thanksKind, setThanksKind] = useState<FeedbackKind | null>(null)
  // Rendered through a portal into <body>: an ancestor with an animation/transform (the results page's fade-in)
  // would otherwise become the containing block for position:fixed and make her scroll away with the page.
  const inBrowser = useSyncExternalStore(() => () => {}, () => true, () => false)
  const scrollRef = useRef<HTMLDivElement>(null)
  // Riddle / mini-game shown inside the panel (null = normal chat view)
  const [game, setGame] = useState<GameState | null>(null)
  // The anchor (left panel) only exists on wide screens; below 900px she stays in the corner.
  const wide = useSyncExternalStore(
    cb => { const mq = window.matchMedia('(min-width: 900px)'); mq.addEventListener('change', cb); return () => mq.removeEventListener('change', cb) },
    () => window.matchMedia('(min-width: 900px)').matches,
    () => false,
  )
  // Phones: no spots, and the bottom corners are where the Next button is. During the assessment questions she
  // peeks in from the side edge, halfway down, so the question stays clear; she slides fully into view when she
  // has a tip or the chat is open. The green reveal screen keeps her centred.
  const dock = dockProp ?? (mode === 'assessment' && !wide && place !== 'center' && inBrowser
    // ? { side: (isAr ? 'l' : 'r') as 'l' | 'r', y: window.innerHeight / 2, peek: true }   // mid-screen: covered the progress text when it wrapped to more lines
    ? { side: (isAr ? 'l' : 'r') as 'l' | 'r', y: window.innerHeight * 0.72, peek: true }
    : null)
  // Dragging: she follows the pointer, and on release snaps to the nearest side of the screen.
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const dragRef = useRef<{ sx: number; sy: number; moved: boolean } | null>(null)
  const justDragged = useRef(false)
  const clampY = keepOffCorners
  function onPointerDown(e: React.PointerEvent) {
    if (!onDock || e.button > 0) return
    dragRef.current = { sx: e.clientX, sy: e.clientY, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  function onPointerMove(e: React.PointerEvent) {
    const d = dragRef.current
    if (!d) return
    if (!d.moved && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) < 7) return
    d.moved = true
    setDrag({ x: Math.min(Math.max(e.clientX, 34), window.innerWidth - 34), y: clampY(e.clientY) })
  }
  function onPointerUp(e: React.PointerEvent) {
    const d = dragRef.current
    dragRef.current = null
    if (!d?.moved) return
    justDragged.current = true
    setTimeout(() => { justDragged.current = false }, 0)
    onDock?.({ side: e.clientX < window.innerWidth / 2 ? 'l' : 'r', y: clampY(e.clientY) })
    setDrag(null)
  }

  // A spot whose element is not displayed (hidden by CSS on this screen size) is skipped.
  const list = spots ? (wide ? spots.wide : spots.narrow).filter((x): x is NonNullable<Spot> => !!x && (typeof x !== 'object' || x.offsetParent !== null)) : []
  const spot = list.length ? list[spotIndex % list.length] : null
  const target = spot && typeof spot === 'object' ? spot : null
  const effPlace: 'end' | 'start' | 'center' | 'target' = dock || drag ? 'target' : spot === 'start' || spot === 'end' ? spot : target ? 'target' : place

  // Where the target element is on screen (she is centred on it and glides there). Measured in observer/event
  // callbacks, which also fire once on observe.
  const [measured, setPos] = useState<{ x: number; y: number; w?: number } | null>(null)
  // The slow pop-in only plays the first time she arrives on a spot.
  const [arrived, setArrived] = useState(false)
  useEffect(() => {
    if (!target) return
    const measure = () => {
      const r = target.getBoundingClientRect()
      if (target.hasAttribute('data-coach')) {
        // A report section: she hangs on its end-side top corner (outside the card when the page has room, inside
        // on narrow screens) and stays in view, riding down the section's edge as the reader scrolls.
        const rtl = getComputedStyle(target).direction === 'rtl'
        const room = rtl ? r.left : window.innerWidth - r.right
        const off = room >= 70 && r.width > 600 ? 40 : -34
        setPos({
          x: rtl ? r.left - off : r.right + off,
          y: keepOffCorners(Math.min(Math.max(r.top + 38, 118), Math.max(r.bottom - 44, 118), window.innerHeight - 60)),
        })
        return
      }
      // keep her clear of the top bar (logo, report a bug, language) and the screen edges
      // (the corner rule only applies near a side edge: in the middle of the screen it used to push her up off her
      // own spot, onto the text above it)
      const x = Math.min(Math.max(r.left + r.width / 2, 70), window.innerWidth - 70)
      // She stands at the top of her spot (the spot grows downward to make room for her speech bubble, see below).
      const y = Math.min(Math.max(r.top + Math.min(r.height / 2, 88), 150), window.innerHeight - 70)
      const nearSide = x < 160 || x > window.innerWidth - 160
      const ny = nearSide ? keepOffCorners(y) : y
      const w = target.classList.contains('coach-slot') ? Math.round(r.width) : undefined
      setPos(prev => (prev && Math.abs(prev.x - x) < 0.5 && Math.abs(prev.y - ny) < 0.5 && prev.w === w ? prev : { x, y: ny, w }))   // no re-render when she hasn't moved
      // was: setPos({ x: ..., y: keepOffCorners(Math.min(Math.max(r.top + r.height / 2, 150), window.innerHeight - 70)) })
    }
    const ro = new ResizeObserver(measure)
    ro.observe(target); ro.observe(document.body)
    // Her spot can move without resizing (a longer fun fact below it re-centres the column), so watch the
    // spot's neighbours too.
    target.parentElement?.childNodes.forEach(n => { if (n instanceof HTMLElement && n !== target) ro.observe(n) })
    // The fun fact under the stars is replaced on every question (a new element, which the observers above never
    // saw), and a longer one pushes her spot down without resizing anything she watches. So also re-measure whenever
    // the spot's column changes, once on the next frame and again after the layout has settled.
    let t1 = 0, t2 = 0
    const remeasure = () => { cancelAnimationFrame(t1); clearTimeout(t2); t1 = requestAnimationFrame(measure); t2 = window.setTimeout(measure, 250) }
    const column = target.parentElement
    const mo = column ? new MutationObserver(remeasure) : null
    if (column) mo?.observe(column, { childList: true, subtree: true, characterData: true, attributes: true })
    window.addEventListener('resize', measure)
    window.addEventListener('scroll', measure, true)
    return () => { ro.disconnect(); mo?.disconnect(); cancelAnimationFrame(t1); clearTimeout(t2); window.removeEventListener('resize', measure); window.removeEventListener('scroll', measure, true) }
  }, [target])

  const edge = dock?.peek && !open && !tip ? 6 : wide ? 76 : 44   // distance of her centre from the screen edge (6 = half hidden)
  const pos = drag ?? (dock && inBrowser ? { x: dock.side === 'l' ? edge : window.innerWidth - edge, y: clampY(dock.y) } : measured)

  // Derived-state updates during render (keeps these out of effects).
  if (feedback?.autoOpen && !autoOpened) { setAutoOpened(true); setOpen(true) }
  if (tip && tip !== shownTip) setShownTip(tip)

  const feedbackActive = !!feedback && !fbDone
  // Feedback-only panel: shown once the feedback has been triggered (loading screen, or the reader reached the
  // end of the report). Before that, and after it is answered, the panel is the normal chat.
  const feedbackMode = feedbackActive && !!feedback?.autoOpen && !chatInstead
  const required = feedbackActive && !!feedback?.required

  // Tip auto-hide (only while the panel is closed).
  useEffect(() => {
    if (!tip || !tipAutoHideMs || open || !onTipDismiss) return
    const id = setTimeout(onTipDismiss, tipAutoHideMs)
    return () => clearTimeout(id)
  }, [tip, tipAutoHideMs, open, onTipDismiss])

  useEffect(() => {
    if (!thanksKind) return
    const id = setTimeout(() => { setThanksKind(null); setOpen(false) }, 2600)
    return () => clearTimeout(id)
  }, [thanksKind])

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [msgs, sending, open, fbDone])

  // Keep the bubble / panel on screen when she stands near an edge, and flip them below her near the top.
  const vw = inBrowser ? window.innerWidth : 0
  const clampShift = (width: number) => {
    if (!pos) return 0
    const w = Math.min(width, vw - 24)
    const want = pos.x - w / 2
    return Math.max(12, Math.min(want, vw - w - 12)) - want
  }
  // The panel opens on the side with more room and is capped to fit, so it never runs off the screen.
  const vh = inBrowser ? window.innerHeight : 0
  const half = wide ? 72 : 56   // half her height: 144px on desktop, 112px below the desktop breakpoint
  const roomAbove = pos ? pos.y - half - 12 : 0
  const roomBelow = pos ? vh - pos.y - half - 12 : 0
  const panelBelow = effPlace === 'target' && !!pos && roomAbove < 440 && roomBelow > roomAbove
  // On the assessment's left panel (her spot is the .coach-slot) the bubble sits BELOW her, in space the layout reserves
  // for it, so it never covers the stars, the percentage or the fun fact.
  const onSlot = !!target && target.classList.contains('coach-slot')
  const tipBelow = effPlace === 'target' && !!pos && (onSlot || pos.y - half < 130)   // was: only when near the top
  const panelMax = Math.max(220, Math.min(560, 0.7 * vh, panelBelow ? roomBelow : roomAbove))
  const targetStyle = effPlace === 'target'
    ? ({
        left: pos?.x ?? -999, top: pos?.y ?? -999, opacity: pos ? undefined : 0,
        '--shift-panel': `${clampShift(380)}px`, '--shift-tip': `${clampShift(onSlot ? Math.min(measured?.w ?? 280, 420) : 280)}px`, '--panel-max': `${panelMax}px`,
        ...(onSlot ? { '--tip-w': `${Math.min(measured?.w ?? 280, 420)}px` } : {}),
      } as React.CSSProperties)
    : undefined

  const greeting = mode === 'results' ? tr(T.greetResults) : mode === 'landing' ? tr(T.greetLanding) : mode === 'gate' ? tr(T.greetGate) : tr(T.greetAssessment)
  const nudge = feedbackActive && !open ? feedback?.nudge : undefined
  const bubbleText = !open ? (nudge ? tr(nudge) : tip ? tr(tip) : null) : null
  const bubbleVisible = !!bubbleText
  const bubbleShown = nudge ? tr(nudge) : shownTip ? tr(shownTip) : ''

  // Reserve room under her for the bubble: the spot grows by the bubble's height (CSS var on the spot), and the star
  // map above shrinks to give it back. Reset when the bubble goes or she leaves the spot.
  const tipRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!onSlot || !target || open) return
    const el = tipRef.current
    if (!el) return
    const apply = () => target.style.setProperty('--coach-extra', bubbleVisible ? `${Math.ceil(el.offsetHeight) + 14}px` : '0px')
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(el)
    return () => { ro.disconnect(); target.style.setProperty('--coach-extra', '0px') }
  }, [onSlot, target, open, bubbleVisible, bubbleShown])

  function startGame() {
    const next = pickNextGame(game)
    setGame(next)
    setOpen(true)
    if (tip) onTipDismiss?.()
    pushTelemetry({ event_type: 'break_open', activity_kind: next.kind })
  }

  function toggleOpen() {
    if (open) { if (!required) setOpen(false); return }   // a required feedback card keeps the panel open
    setOpen(true)
    if (mode === 'gate') track('coach_opened', { segment })
    if (tip) onTipDismiss?.()
  }

  // Buttons under a ready-made answer and under her tip: tell the pay screen what to do (it listens, see AssessmentGate).
  function gateAction(action: 'parents' | 'unlock' | 'another', bubbleId?: string | null) {
    track('coach_cta_click', { bubble_id: bubbleId ?? undefined, button: action, segment })
    if (action === 'another') { setLastBubble(null); setMoreOpen(true); return }
    window.dispatchEvent(new CustomEvent('etijahi:gate-action', { detail: action }))
    setOpen(false)
    onTipDismiss?.()
  }

  // Shows a ready-made question and answer in the chat without calling the AI (no cost, never fails).
  function sayLocal(question: string, answer: Bi, bubbleId?: string) {
    if (mode === 'gate') { track('coach_bubble_opened', { bubble_id: bubbleId, segment }); setLastBubble(bubbleId ?? null) }
    setMsgs(m => [...m, { role: 'user', text: question }, { role: 'coach', text: tr(answer) }])
  }

  function askAndOpen(ask: string, answer?: Bi) {
    if (answer) { setOpen(true); onTipDismiss?.(); sayLocal(ask, answer); return }
    setOpen(true)
    onTipDismiss?.()
    void send(ask)
  }

  async function send(preset?: string) {
    const text = (preset ?? input).trim()
    if (!text || sending || rested) return
    const history = msgs.slice(-6)
    const qc = mode === 'assessment' ? getQuestion?.() ?? null : null
    setLastBubble(null)
    setMsgs(m => [...m, { role: 'user', text }])
    setInput('')
    setSending(true)
    try {
      const res = await apiAuthPost<{ reply: string | null; limited: boolean }>('/coach/chat', {
        mode, message: text, history, locale,
        response_id: mode === 'results' ? responseId : undefined,
        session_id: mode !== 'results' ? sessionId?.() : undefined,
        question_index: questionIndex, question_total: questionTotal,
        question_text: qc?.text || undefined, question_type: qc?.type, question_options: qc?.options,
        career_changer: mode === 'assessment' && careerChanger ? true : undefined,
        profile: mode === 'gate' ? getProfile?.() ?? undefined : undefined,
      })
      if (res.limited || !res.reply) {
        setRested(true)
        setMsgs(m => [...m, { role: 'coach', text: tr(T.limited) }])
      } else {
        setMsgs(m => [...m, { role: 'coach', text: res.reply as string }])
      }
    } catch (e) {
      const tooMany = e instanceof Error && /too many/i.test(e.message)
      setMsgs(m => [...m, { role: 'coach', text: tr(tooMany ? T.tooMany : T.error) }])
    } finally {
      setSending(false)
    }
  }

  const widget = (
    <div className={`coach-widget ${open ? 'is-open' : ''} ${panelBelow ? 'panel-below' : ''} ${tipBelow ? 'tip-below' : ''} ${arrived ? 'has-arrived' : ''} ${dock || drag || target?.hasAttribute('data-coach') ? 'is-pinned' : ''} ${drag ? 'is-dragging' : ''} ${onDock ? 'is-draggable' : ''} ${mode === 'assessment' && wide && !dock ? 'is-big' : ''}`} data-place={effPlace}
      onAnimationEnd={e => { if (e.target === e.currentTarget && effPlace === 'target') setArrived(true) }} style={targetStyle} dir={isAr ? 'rtl' : 'ltr'}>
      {open && (
        <div className="coach-panel" role="dialog" aria-label="Sarah">
          {!required && (
            <button className="coach-close" onClick={() => setOpen(false)} aria-label={tr(T.close)}>✕</button>
          )}
          {thanksKind ? (
            <div className="coach-panel-scroll coach-panel-feedback">
              <div className="coach-msg coach-msg-coach coach-msg-card"><p className="coach-fb-thanks">{feedbackThanks(thanksKind, locale)}</p></div>
            </div>
          ) : feedbackMode && feedback ? (
            <div className="coach-panel-scroll coach-panel-feedback">
              <div className="coach-msg coach-msg-coach coach-msg-card">
                <CoachFeedback
                  kind={feedback.kind} responseId={feedback.responseId} locale={locale}
                  onDone={() => { setThanksKind(feedback.kind); setFbDone(true); feedback.onDone() }}
                />
              </div>
              <button type="button" className="coach-link" onClick={() => setChatInstead(true)}>{tr(T.askInstead)}</button>
            </div>
          ) : game ? (
            <div className="coach-panel-scroll coach-panel-game">
              <BreakGame
                key={game.n} locale={locale} game={game}
                onAnother={startGame} onExit={() => setGame(null)} exitLabel={tr(T.backToChat)}
              />
            </div>
          ) : (
            <>
              <div className="coach-panel-scroll" ref={scrollRef}>
                <div className="coach-msg coach-msg-coach">{greeting}</div>
                {msgs.map((m, i) => (
                  <div key={i} className={`coach-msg ${m.role === 'user' ? 'coach-msg-user' : 'coach-msg-coach'}`}>{m.text}</div>
                ))}
                {sending && <div className="coach-msg coach-msg-coach coach-typing">{tr(T.thinking)}</div>}
              </div>
              {/* at the pay gate the ready-made questions stay available, so a student can ask another one after the first answer */}
              {suggestions && (!msgs.length || mode === 'gate') && (
                <div className="coach-chips">
                  {/* at the gate three questions show first and "More questions" opens the rest (brief) */}
                  {suggestions.filter((_, i) => mode !== 'gate' || moreOpen || suggestions.length <= 4 || i < 3).map(sg => (
                    <button key={sg.en} type="button" disabled={sending} onClick={() => { if (sg.answer) sayLocal(tr(sg), sg.answer, sg.id); else { setLastBubble(null); void send(tr(sg)) } }}>{tr(sg)}</button>
                  ))}
                  {mode === 'gate' && !moreOpen && suggestions.length > 4 && (
                    <button type="button" onClick={() => setMoreOpen(true)}>{isAr ? 'أسئلة أخرى' : 'More questions'}</button>
                  )}
                </div>
              )}
              {mode === 'gate' && lastBubble && !sending && (
                <div className="coach-chips coach-actions">
                  <button type="button" onClick={() => gateAction('unlock', lastBubble)}>{tr(GATE_ACTION_LABEL.unlock)}</button>
                  <button type="button" onClick={() => gateAction('another', lastBubble)}>{tr(GATE_ACTION_LABEL.another)}</button>
                  {showParentsAction && <button type="button" onClick={() => gateAction('parents', lastBubble)}>{tr(GATE_ACTION_LABEL.parents)}</button>}
                </div>
              )}
              {games && (
                <div className="coach-chips">
                  <button type="button" onClick={startGame}>{breakCopy.trigger[locale]}</button>
                </div>
              )}
              <form className="coach-input" onSubmit={e => { e.preventDefault(); void send() }}>
                <input
                  value={input} onChange={e => setInput(e.target.value)} maxLength={500}
                  placeholder={tr(T.placeholder)} disabled={rested} aria-label={tr(T.placeholder)}
                />
                <button type="submit" disabled={sending || rested || !input.trim()}>{tr(T.send)}</button>
              </form>
            </>
          )}
        </div>
      )}

      {!open && (
        <div ref={tipRef} className={`coach-speech coach-speech-tip ${bubbleVisible ? 'is-in' : 'is-out'}`} role="status" aria-live="polite">
          {tip && !nudge && onTipDismiss && (
            <button className="coach-close" onClick={onTipDismiss} aria-label={tr(T.close)}>✕</button>
          )}
          <p>{bubbleShown}</p>
          {tipChoices && tip && !nudge && (
            <div className="coach-tip-choices">
              {tipChoices.map(c => (
                <button key={c.label.en} type="button" className="coach-tip-action" onClick={() => askAndOpen(tr(c.ask), c.answer)}>{tr(c.label)}</button>
              ))}
            </div>
          )}
          {tipAction && tip && !nudge && (
            <div className="coach-tip-choices">
              <button type="button" className="coach-tip-action" onClick={() => gateAction(tipAction.action)}>{tr(tipAction.label)}</button>
            </div>
          )}
          {games && tipOffersGame && tip && !nudge && (
            <button type="button" className="coach-tip-action" onClick={startGame}>{breakCopy.trigger[locale]}</button>
          )}
        </div>
      )}

      {onHide && !open && !required && (
        <button type="button" className="coach-hide" onClick={onHide} aria-label={tr(T.hide)} title={tr(T.hide)}>✕</button>
      )}
      <button
        type="button" className={`coach-avatar coach-avatar-btn ${bubbleVisible ? 'is-nudging' : ''}`}
        onClick={() => { if (!justDragged.current) toggleOpen() }}
        onDragStart={e => e.preventDefault()} onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
        aria-label={tr(T.open)} aria-expanded={open}
      >
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/coach-avatar.jpg" alt="" width={112} height={112} draggable={false} />
      </button>
    </div>
  )
  return inBrowser ? createPortal(widget, document.body) : null
}

'use client'

// AssessmentForm — Etijahi "UFUQ" gamified assessment.
// One question at a time over the REAL question set (src/data/questions.ts):
// a rising constellation, periodic encouragement "reveal" takeovers, skip
// logic, existing-user check, and backend submit.

import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useTranslations, useLocale } from 'next-intl'
// import { useRouter, usePathname } from '@/i18n/navigation'
import { useRouter, usePathname, Link } from '@/i18n/navigation'
import { questions, BEHAVIORAL_SCALE, Question } from '@/data/questions'
import { SPECIALISMS } from '@/data/specialisms'
import PhoneInput from 'react-phone-input-2'
import 'react-phone-input-2/lib/style.css'
import { apiAuthGet, apiAuthPost, apiGet, apiPost } from '@/lib/api'
import { supabase } from '@/lib/supabase'
import Logomark from '@/components/brand/Logomark'
// import Constellation, { CHAPTER_CONSTELLATION } from '@/components/brand/Constellation'   // replaced by ChapterStars
import ChapterStars from '@/components/brand/ChapterStars'
import BreakPanel from '@/components/BreakPanel'
import AssessmentGate from '@/components/AssessmentGate'
// import CoachBubble from '@/components/CoachBubble'   // replaced by CoachWidget (two-way chat)
import CoachWidget from '@/components/CoachWidget'
import IntroProof from '@/components/assessment/IntroProof'
import { useCoachSwitches } from '@/lib/useCoachEnabled'
import { fillScript, firstName, welcomeId, goalQuestionKey, goalReplyId, segmentGroup, gateBubbles, gateEventLine, gateReturningLine, hintProfile, gateOpeningLine, gatePersonalSummary, GATE_ACTION_LABEL, loadScriptOverrides, type GateCoachEvent } from '@/data/coachScript'
import { formatPrice } from '@/lib/pricing'
import { useDisplayCurrency } from '@/lib/useDisplayCurrency'
import { COACH_BREAK, COACH_MOTIVATION, COACH_REVEAL, COACH_CAREER_CHANGER, COACH_CAREER_CHANGER_REVEAL, type Bi } from '@/data/coachMessages'

// How many times Sarah may speak up unprompted during one visit to the assessment.
const COACH_MAX_TIPS = 3

// module-level so the random call stays out of render (only used in an effect)
function pickCoachReveal(careerChanger = false): Bi {
  const pool = careerChanger ? COACH_CAREER_CHANGER_REVEAL : COACH_REVEAL
  return pool[Math.floor(Math.random() * pool.length)]
}
function pickCoachPool(): { pool: Bi[]; isBreak: boolean } {
  const isBreak = Math.random() < 0.35
  return { pool: isBreak ? COACH_BREAK : COACH_MOTIVATION, isBreak }
}
import BugReportModal from '@/components/BugReportModal'
import FieldOfStudyInfo from '@/components/FieldOfStudyInfo'
import LanguageSelect from '@/components/LanguageSelect'
import FieldOfStudySelect from '@/components/FieldOfStudySelect'
import IconTiles from '@/components/IconTiles'
import PictureChoices, { hasPictures } from '@/components/PictureChoices'
import ScaleRow from '@/components/ScaleRow'
import FlagChoices from '@/components/FlagChoices'
import { FLAG_FILES, optionEmoji } from '@/data/optionIcons'
import AgeWheel from '@/components/AgeWheel'
import { buildReveal, computeRanked } from '@/data/revealScoring'
import { CHAPTERS, CHAPTER_COUNT, chapterIndexOf } from '@/data/chapters'
import { getAttribution } from '@/lib/attribution'
import { gateVariantFor } from '@/lib/gateVariant'
import { initTelemetry, pushTelemetry, getTelemetrySessionId, rotateTelemetrySession, flush as flushTelemetry } from '@/lib/telemetry'
import { track, trackOnce } from '@/lib/analytics'
import DemoReportsButton from '@/components/shared/DemoReportsButton'

// ── skip / auto-fill rules (identical to the original form) ──────────────────
// The real (non-"not applicable") study fields picked in QO5, in pick order.
const realFields = (a: Record<string, any>): string[] =>
  (Array.isArray(a['QO5']) ? a['QO5'] : []).filter((f: string) => f && f !== 'not_applicable' && f !== 'other')
const PRO_STAGES = ['working_exploring', 'career_changer', 'returning', 'between_roles', 'other']
const SKIP_RULES: { condition: (a: Record<string, any>) => boolean; ids: Record<string, any> }[] = [
  // The old two-step field-of-study questions (QO5, then QO5D1/QO5D2) are replaced by the single QOFS list; they
  // stay defined in questions.ts but are never shown. (Must come before the high-school rule, which sets QO5.)
  { condition: () => true, ids: { QO5: [], QO5D1: '', QO5D2: '' } },
  // The phone number is no longer asked (the question stays defined in questions.ts, and old answers keep their QD3).
  { condition: () => true, ids: { QD3: '' } },
  { condition: a => a['QO4'] === 'high_school', ids: { QO5: ['not_applicable'], QOFS: [], QO5A: '', QO5B: '', QO5C: '' } },
  { condition: a => !['still_deciding', 'not_chosen'].includes(a['QO5A']), ids: { QO5B: '' } },
  // Year of study is only asked of university students; the high-school goal question only of high-school users.
  { condition: a => a['QO4'] !== 'university', ids: { QOYR: '' } },
  { condition: a => a['QO4'] !== 'high_school', ids: { QO5C_HS: '' } },
  // Specific-area follow-ups: one per real field picked in QO5 (max 2).
  { condition: a => realFields(a).length < 1, ids: { QO5D1: '' } },
  { condition: a => realFields(a).length < 2, ids: { QO5D2: '' } },
  // Goal question: QO5C for students/graduates, QO5C_PRO (same values, work wording) for everyone
  // who is working or between roles. Exactly one of the two is shown once QO4 is answered.
  { condition: a => PRO_STAGES.includes(a['QO4']), ids: { QO5C: '' } },
  { condition: a => !!a['QO4'] && !PRO_STAGES.includes(a['QO4']), ids: { QO5C_PRO: '' } },
  // Resilience chapter. Q58 never fed a score, so nobody is asked it. School students and the first three
  // years of university skip the whole block (long-term focus Q53–Q57 and the four job scenarios Q59/60/61/64):
  // the dimension is then simply absent, and the report leaves resilience out. Nothing is filled in for it.
  { condition: () => true, ids: { Q58: '' } },
  {
    condition: a => a['QO4'] === 'high_school' || (a['QO4'] === 'university' && ['year_1', 'year_2', 'year_3'].includes(a['QOYR'])),
    ids: { Q53: '', Q54: '', Q55: '', Q56: '', Q57: '', Q59: '', Q60: '', Q61: '', Q64: '' },
  },
  { condition: a => a['QO7'] === 'employee', ids: { Q69: 1, Q71: 'B', Q73: 1 } },
  // Someone who wants to stay local is not asked which country to work in: it is where they live now.
  { condition: a => a['QO9'] === 'no', ids: { QOTC: 'same_as_current' } },
  // "What brought you here today" overlapped the goal question, so it is no longer asked (kept in questions.ts;
  // why_here is filled from the goal answer at submit).
  { condition: () => true, ids: { QO10: '' } },
]
function getAutoFills(answers: Record<string, any>): Record<string, any> {
  return SKIP_RULES.filter(r => r.condition(answers)).reduce((acc, r) => ({ ...acc, ...r.ids }), {})
}

// ── "Save & exit" draft (client-side only — no backend, no cross-device sync) ──
const DRAFT_KEY = 'ufuq_assessment_draft'
const DRAFT_VERSION = 1
const DRAFT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000 // 30 days

type Draft = {
  version: number
  savedAt: number
  totalQuestions: number // sanity check: bail if the question set has changed shape since
  answers: Record<string, any>
  index: number
  revealedFrameworks: string[]
}

function saveDraft(answers: Record<string, any>, index: number, revealedFrameworks: Set<string>) {
  try {
    const draft: Draft = {
      version: DRAFT_VERSION,
      savedAt: Date.now(),
      totalQuestions: questions.length,
      answers,
      index,
      revealedFrameworks: [...revealedFrameworks],
    }
    window.localStorage.setItem(DRAFT_KEY, JSON.stringify(draft))
  } catch {
    // localStorage unavailable (private mode, quota, etc.) — saving is best-effort
  }
}

// Is a saved draft (browser copy or the emailed-link copy on the server) still usable with the current question list?
// A "What do you enjoy doing?" warm-up (QWARM) was live as the first question for a short while and has been removed again.
// A draft saved in that window has exactly one question more and a QWARM answer. It is still valid: resumeDraft moves its
// position one place back.
function sameShape(total: number, answers: Record<string, unknown> | null | undefined): boolean {
  if (total === questions.length) return true
  return total === questions.length + 1 && !!answers && answers['QWARM'] !== undefined
}

function loadDraft(): Draft | null {
  try {
    const raw = window.localStorage.getItem(DRAFT_KEY)
    if (!raw) return null
    const draft = JSON.parse(raw) as Draft
    if (draft.version !== DRAFT_VERSION) return null
    if (!sameShape(draft.totalQuestions, draft.answers)) return null
    if (Date.now() - draft.savedAt > DRAFT_MAX_AGE_MS) return null
    if (!draft.answers || Object.keys(draft.answers).length === 0) return null
    return draft
  } catch {
    return null
  }
}

function clearDraft() {
  try {
    window.localStorage.removeItem(DRAFT_KEY)
    window.localStorage.removeItem(DRAFT_TOKEN_KEY)
    window.localStorage.removeItem('assessment:atGate')
  } catch {
    // ignore
  }
}

// ── server-side copy of the draft (powers the reminder email's "continue" link) ──
// The browser keeps working off localStorage exactly as before; this additionally mirrors the draft to the
// backend under an unguessable resume token, so the link in the reminder email restores it on any device.
const DRAFT_TOKEN_KEY = 'ufuq_assessment_draft_token'
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
// Nothing is sent to the server until the "Your Details" block is done (that is also when the returning-user
// check has run), so people who leave on the first screens are never recorded.
const DETAILS_DONE_INDEX = questions.findIndex(x => x.id === 'QD2')   // QD3 (phone) is no longer asked

function getDraftToken(): string | null {
  try { return window.localStorage.getItem(DRAFT_TOKEN_KEY) } catch { return null }
}

function setDraftToken(token: string) {
  try { window.localStorage.setItem(DRAFT_TOKEN_KEY, token) } catch { /* best-effort */ }
}

function saveDraftToServer(answers: Record<string, unknown>, index: number, revealed: Set<string>, locale: string) {
  const email = String(answers['QD2'] || '').trim()
  if (index <= DETAILS_DONE_INDEX || !EMAIL_RE.test(email)) return
  apiPost<{ resume_token: string }>('/assessment/draft', {
    resume_token: getDraftToken(),
    email,
    full_name: answers['QD1'] || null,
    locale,
    answers,
    current_index: index,
    revealed_frameworks: [...revealed],
    total_questions: questions.length,
  })
    .then(r => { if (r?.resume_token) setDraftToken(r.resume_token) })
    .catch(() => { /* best-effort: the local draft still works */ })
}

const CONFIRM_MS = 560
const CHROME: Record<string, Record<string, string>> = {
  en: {
    asideEyebrow: 'Discovering you', // ambient label on the desktop split panel
    unlockNote: 'After the interests and personality questions you’ll see a first look at your profile. To finish the assessment and get your full report, you’ll create an account and pay once.',
    orgCovered: 'Good news: your organization covers your full report, so there is nothing to pay.',
    revealCta: 'Keep going',
    finishHead: 'Your map is taking shape.',
    finishBody: 'You’ve lit the path. This is the start of your Etijahi profile — the full reading is next.',
    finishCta: 'Reveal my result',
    or: 'or',
    ageHint: 'Scroll to your age, or tap a number',
    ageType: 'Type it instead',
    ageWheelBack: 'Use the wheel',
    chapterWord: 'Chapter',
    chapterOf: 'of',
    chapterDone: 'complete',
    chapterNext: 'Next',
    journeyTitle: 'Your journey',
    journeySub: 'Each star is a chapter. Finish it and it lights up.',
    youLabel: 'You',
    towardStar: 'On the way to star',
    starLit: 'star',
    starLitDone: 'is lit',
    // saveExit: 'Save & exit',
    saveExit: 'Save & continue later',
    welcomeTitle: 'Welcome back!',
    welcomeBody: 'We found a previous assessment linked to your details. View those results, or retake the assessment?',
    welcomeBodyBlocked: 'Your plan includes one full report, and it is ready. Open your results to view it.',
    retakeNotIncluded: 'Your plan includes one full report, which you have already used. Open your results from your dashboard.',
    viewPrevious: 'View previous results',
    retake: 'Retake the assessment',
    draftTitle: 'Pick up where you left off?',
    draftBody: 'You have an assessment in progress. Continue from where you saved, or start fresh?',
    draftContinue: 'Continue where I left off',
    draftRestart: 'Start over',
  },
  ar: {
    asideEyebrow: 'نكتشفك', // ambient label on the desktop split panel
    unlockNote: 'بعد أسئلة الميول والشخصية سترى لمحة أولى عن ملفك. ولإكمال التقييم والحصول على تقريرك الكامل، ستنشئ حساباً وتدفع مرة واحدة.',
    orgCovered: 'خبر سار: جهتك تتكفّل بتقريرك الكامل، فلا يوجد ما تدفعه.',
    revealCta: 'أكمل',
    finishHead: 'خريطتك تتشكّل.',
    finishBody: 'لقد أضأت الطريق. هذه بداية ملفك في إتجاهي — والقراءة الكاملة تنتظرك.',
    finishCta: 'اكشف نتيجتي',
    or: 'أو',
    ageHint: 'مرّر لاختيار عمرك، أو اضغط على الرقم',
    ageType: 'اكتبه بدلاً من ذلك',
    ageWheelBack: 'استخدم العجلة',
    chapterWord: 'الفصل',
    chapterOf: 'من',
    chapterDone: 'اكتمل',
    chapterNext: 'التالي',
    journeyTitle: 'رحلتك',
    journeySub: 'كل نجمة فصل. أكمله فتضيء.',
    youLabel: 'أنت',
    towardStar: 'في طريقك إلى النجمة',
    starLit: 'أضاءت النجمة',
    starLitDone: '',
    // saveExit: 'احفظ واخرج',
    saveExit: 'احفظ وأكمل لاحقاً',
    welcomeTitle: 'أهلاً بعودتك!',
    welcomeBody: 'وجدنا تقييماً سابقاً مرتبطاً ببياناتك. اعرض تلك النتائج، أو أعد التقييم؟',
    welcomeBodyBlocked: 'تتضمن خطتك تقريراً كاملاً واحداً، وهو جاهز. افتح نتائجك لعرضه.',
    retakeNotIncluded: 'تتضمن خطتك تقريراً كاملاً واحداً وقد استخدمته. افتح نتائجك من لوحة التحكم.',
    viewPrevious: 'عرض النتائج السابقة',
    retake: 'إعادة التقييم',
    draftTitle: 'أتريد إكمال ما بدأته؟',
    draftBody: 'لديك تقييم لم تكمله بعد. أكمل من حيث توقفت، أم تفضّل البدء من جديد؟',
    draftContinue: 'أكمل من حيث توقفت',
    draftRestart: 'ابدأ من جديد',
  },
}

// Rotating pure-encouragement copy — no raw question counts or time
// estimates, which tended to alarm test users ("80 questions left") or read
// as a broken promise when the pace estimate was off. Milestones (halfway,
// last question) stay since they're reassuring rather than daunting.
// Interleaved with light career/psychology trivia and clean jokes so the
// same handful of "keep going" lines don't repeat the whole way through —
// ordered so a plain encouragement line and a fun one alternate.
const ENCOURAGEMENT: Record<'en' | 'ar', string[]> = {
  en: [
    'You’re doing great',
    'Fun fact: most people change careers 5–7 times in their life',
    'Keep going',
    'Did you know? Curiosity is one of the strongest predictors of career happiness',
    'Nice pace',
    'Why did the résumé break up with the cover letter? It needed some space',
    'Making great progress',
    'Trivia: the personality model behind this assessment has been used since the 1950s',
    'You’ve got this',
    'What did one job interview say to the other? You’re a-peeling',
  ],
  ar: [
    'أنت تبلي بلاءً حسناً',
    'معلومة طريفة: كثيرون يغيّرون مسارهم المهني من ٥ إلى ٧ مرات خلال حياتهم',
    'استمر',
    'هل تعلم؟ الفضول من أقوى العوامل المرتبطة بالرضا الوظيفي',
    'وتيرة رائعة',
    'طرفة: لماذا رفضت السيرة الذاتية الذهاب للمقابلة؟ لأنها لم تكن مستعدة للتقديم على نفسها',
    'تقدّم ممتاز',
    'معلومة: النموذج النفسي الذي يعتمد عليه هذا التقييم مستخدم منذ الخمسينيات',
    'أنت قادر على ذلك',
    'طرفة: ما سر نجاح الباحث عن عمل الخجول؟ يتحدث بثقة… في سيرته الذاتية فقط',
  ],
}

function buildProgressMessage(index: number, total: number, locale: string): string {
  if (!total) return ''
  // clamp to >=1 rather than >=0 — if skip-logic ever shrinks `total` below
  // `index` mid-session, fall back to the "last question" copy instead of a
  // nonsensical "0 questions left"
  const remaining = Math.max(1, total - index)
  const pct = index / total
  const isAr = locale === 'ar'

  // Shown once, on the very first question only — the constellation otherwise
  // gives no indication it's a progress indicator at all (people register it
  // as ambient decoration until they happen to notice a star has lit). One
  // plain-language line the moment someone has the most attention to spare,
  // rather than a persistent number/percentage — those were tried before and
  // read as daunting (see the ENCOURAGEMENT comment above).
  if (index === 0) return isAr ? '✦ تضيء نجمة مع إكمال كل فصل' : '✦ A star lights up as you finish each chapter'

  if (remaining === 1) return isAr ? 'سؤال أخير!' : 'Last question!'
  if (pct >= 0.48 && pct < 0.52) return isAr ? 'منتصف الطريق! استمر' : 'Halfway there — keep going'
  if (remaining <= 5) return isAr ? 'أنت على وشك الانتهاء' : 'So close — almost done'

  const pool = ENCOURAGEMENT[isAr ? 'ar' : 'en']
  return pool[index % pool.length]
}

// Pay-to-continue is shown to a share of starters (Admin: paywall_percent, 0-100). Each browser keeps one random number
// from 1 to 100 so it stays in the same group; it sees the step when its number is within the share.
const PAYWALL_BUCKET_KEY = 'paywall_bucket'
function getPaywallBucket(): number {
  const fresh = () => 1 + Math.floor(Math.random() * 100)
  try {
    const saved = Number(window.localStorage.getItem(PAYWALL_BUCKET_KEY))
    if (saved >= 1 && saved <= 100) return saved
    const v = fresh()
    window.localStorage.setItem(PAYWALL_BUCKET_KEY, String(v))
    return v
  } catch {
    return fresh()
  }
}
// The gate comes right after this chapter's reveal screen (0-based: About You = 0, Interests & Personality = 1).
const GATE_AFTER_CHAPTER = 1
const ASSESSMENT_MINUTES = 15   // how long the whole assessment takes, as the parent page and the pay screen say

const MANUAL_TYPES = new Set(['multi_select', 'text_input', 'number_input', 'email_input', 'phone_input'])

export default function AssessmentForm() {
  const locale = useLocale()
  const dir = locale === 'ar' ? 'rtl' : 'ltr'
  const router = useRouter()
  const pathname = usePathname()
  const chrome = CHROME[locale] ?? CHROME.en

  const tForm = useTranslations('form')
  // const tSections = useTranslations('sections')   // section names replaced by chapter titles (src/data/chapters.ts)
  const tQ = useTranslations('questions')
  const tScale = useTranslations('scale')

  const [answers, setAnswers] = useState<Record<string, any>>({})
  const [index, setIndex] = useState(0)
  // furthest position reached — lets a forward arrow reappear after going back
  // without re-answering, instead of just re-triggering auto-advance.
  const [maxIndex, setMaxIndex] = useState(0)
  const [phase, setPhase] = useState<'question' | 'reveal' | 'gate' | 'finish'>('question')
  const [picked, setPicked] = useState<any>(null)
  const [confirming, setConfirming] = useState(false)
  const [revealMsg, setRevealMsg] = useState<{ head: string; body: string; chapter: number } | null>(null)
  const [rippleKey, setRippleKey] = useState(0)
  const [maxSelectHit, setMaxSelectHit] = useState(false)
  const [enterKey, setEnterKey] = useState(0)
  const [checking, setChecking] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [leaving, setLeaving] = useState(false)
  const [error, setError] = useState('')
  const [showExistingModal, setShowExistingModal] = useState(false)
  const [existingResultId, setExistingResultId] = useState<string | null>(null)
  // A paid account that has used its one full report: the returning-user modal offers no retake.
  const [retakeBlocked, setRetakeBlocked] = useState(false)
  const [showClaimedModal, setShowClaimedModal] = useState(false)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [ageTyping, setAgeTyping] = useState(false) // age question: typed box instead of the wheel
  // Logged-in visitors get a Dashboard button in the header so it is clear how to leave the assessment
  const [loggedIn, setLoggedIn] = useState(false)
  useEffect(() => {
    let cancelled = false
    supabase.auth.getSession().then(({ data: { session } }) => { if (!cancelled) setLoggedIn(!!session) })
    const { data: sub } = supabase.auth.onAuthStateChange((_e, session) => setLoggedIn(!!session))
    return () => { cancelled = true; sub.subscription.unsubscribe() }
  }, [])
  // Pay-to-continue: whether this visitor is asked to create an account and pay after chapter 2, and whether this page
  // load is the buyer coming back from the payment page (?paid=1), which waits for the payment to be confirmed.
  const [gateRequired, setGateRequired] = useState(false)
  // A child who opened the link their parent paid for and agreed on it: the gate does its work unseen, so no pay lines from the coach.
  const [giftChild, setGiftChild] = useState(false)
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- read once from storage on the client
    try { const t = window.localStorage.getItem('etijahi:gift'); setGiftChild(!!t && window.localStorage.getItem('etijahi:gift-consent') === t) } catch { /* ignore */ }
  }, [])
  const [returningPaid, setReturningPaid] = useState(false)
  const [paymentFailed, setPaymentFailed] = useState(false)
  const gatePassedRef = useRef(false)
  const orgOfferRef = useRef(false)   // the typed email's domain has a company free-seat offer: skip the paywall
  const [orgOffer, setOrgOffer] = useState(false)   // the same, for what is shown: the "organization covers it" line under the email
  const [hasAccess, setHasAccess] = useState(false)   // signed in and already past the pay step (paid, company seat, admin)
  // The page was reloaded onto the gate (back from the payment page): the place in the question list is gone, so once the
  // gate lets the person through they are put on the first question not answered yet.
  const restoreOnUnlockRef = useRef(false)

  // Admin switch (Coach tab): off = no coach in the assessment, the break-panel button is back as it was before her.
  // The riddle / games button is a separate switch (Coach tab): off = no game button anywhere in the assessment.
  const { coach: coachEnabled, games: gamesEnabled } = useCoachSwitches()

  // One-way coach bubble: a random break/motivation nudge every 8–12 questions, at most 3 tips in total
  // (first around Q4–6), never during reveal/finish, each message at most once.
  const [coachMsg, setCoachMsg] = useState<Bi | null>(null)
  // was: useRef(3 + Math.floor(Math.random() * 3)). The scripted welcome and goal reply now cover the first questions, so the
  // first random nudge waits until about Q8 to Q11.
  const coachNextAt = useRef(8 + Math.floor(Math.random() * 4))
  const coachUsed = useRef<Set<string>>(new Set())
  // Sarah speaks up on her own at most COACH_MAX_TIPS times per visit (random nudges, the career-changer welcome and the
  // reveal-screen lines all share this). Her chat, when the person opens it, is not limited by this.
  const coachTipsShown = useRef(0)
  // When a scripted line (welcome, goal reply, check-in...) was last shown, so a random nudge never replaces it a moment later.
  const scriptedAtMs = useRef(0)
  // Sarah moves around so she is never parked in one place: on desktop she glides between a few spots (under the
  // text, in the sky above the stars, over the top of the question card), on phones she hops between the two
  // bottom corners. She changes spot every time she has a tip, and comes to the middle of the screen on the green
  // reveal screen with an encouraging line (revealTip).
  const [coachSide, setCoachSide] = useState<'end' | 'start'>('end')
  const [coachSpot, setCoachSpot] = useState(0)
  const [revealTip, setRevealTip] = useState<Bi | null>(null)
  const [coachTipGame, setCoachTipGame] = useState(false)
  // Desktop spots she can stand on (elements she glides to): under the text, in the sky above the stars, beside the text.
  const [coachSlot, setCoachSlot] = useState<HTMLElement | null>(null)
  const [coachQuestionSlot, setCoachQuestionSlot] = useState<HTMLElement | null>(null)
  const dismissCoach = useCallback(() => { setCoachMsg(null); setRevealTip(null); setCoachSpot(0) }, [])
  useEffect(() => {
    if (!coachEnabled || phase !== 'question' || index < coachNextAt.current) return
    if (coachTipsShown.current >= COACH_MAX_TIPS) return
    if (Date.now() - scriptedAtMs.current < 30000) return   // a scripted line was just shown: wait for the next question
    const { pool: basePool, isBreak } = pickCoachPool()
    const pool = basePool.filter(m => !coachUsed.current.has(m.en))
    // was: index + 4 + Math.floor(Math.random() * 4)  (a nudge every 4-7 questions)
    coachNextAt.current = index + 8 + Math.floor(Math.random() * 5)   // spread out so the 3 tips cover the whole assessment
    if (!pool.length) return
    const pick = pool[Math.floor(Math.random() * pool.length)]
    coachUsed.current.add(pick.en)
    coachTipsShown.current += 1
    // she stays where she is now (no hopping between sides or stepping over to the question while she comments)
    // setCoachSide(s => (s === 'end' ? 'start' : 'end'))
    // setCoachSpot(1)   // she steps over to the question while she comments on it
    setCoachTipGame(isBreak)   // break tips also offer the riddle / games
    setCoachMsg(pick)
  }, [index, phase])

  const pendingRef = useRef(0)
  const answersRef = useRef<Record<string, any>>({}) // latest answers, for choice-based reveals
  const revealedRef = useRef<Set<string>>(new Set())  // frameworks already revealed
  const timers = useRef<number[]>([])
  useEffect(() => () => timers.current.forEach(clearTimeout), [])
  const after = (ms: number, fn: () => void) => {
    const id = window.setTimeout(fn, ms)
    timers.current.push(id)
    return id
  }

  // offer to resume a saved draft on mount (once). localStorage isn't available
  // during SSR, so this has to run post-mount rather than as a lazy useState
  // initializer — otherwise the server/client render would mismatch.
  // A ?resume=<token> link from the reminder email wins over the browser-local draft, so it works on any
  // device; if the token is stale or the question set has changed, fall back to the local draft. The token
  // is stripped from the address bar either way.
  useEffect(() => {
    let cancelled = false
    const local = loadDraft()
    // Back from the payment page: no "pick up where you left off" prompt. The gate confirms the payment, then carries on.
    if (new URLSearchParams(window.location.search).get('paid') === '1') {
      if (local) {
        answersRef.current = local.answers
        revealedRef.current = new Set(local.revealedFrameworks)
        // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the page address and browser storage
        setAnswers(local.answers)
      }
      // The shop adds status=paid or status=failed to the address it sends the buyer back to.
      const failed = new URLSearchParams(window.location.search).get('status') === 'failed'
      restoreOnUnlockRef.current = true
      setReturningPaid(!failed); setPaymentFailed(failed); setGateRequired(true); setPhase('gate')
      try { window.history.replaceState(null, '', window.location.pathname) } catch { /* ignore */ }
      return
    }
    const token = new URLSearchParams(window.location.search).get('resume')
    if (!token) {
      // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of an external (browser-only) store, not a derived/cascading update
      if (local) setDraft(local)
      return
    }
    apiGet<{ answers: Record<string, unknown>; current_index: number; revealed_frameworks: string[]; total_questions: number }>(
      `/assessment/draft/${encodeURIComponent(token)}`,
    )
      .then(s => {
        if (cancelled) return
        if (!sameShape(s.total_questions, s.answers) || !s.answers || Object.keys(s.answers).length === 0) throw new Error('stale')
        setDraftToken(token) // later autosaves update this same server row
        setDraft({
          version: DRAFT_VERSION, savedAt: Date.now(), totalQuestions: s.total_questions,
          answers: s.answers, index: s.current_index, revealedFrameworks: s.revealed_frameworks || [],
        })
      })
      .catch(() => { if (!cancelled && local) setDraft(local) })
      .finally(() => { try { window.history.replaceState(null, '', window.location.pathname) } catch { /* ignore */ } })
    return () => { cancelled = true }
  }, [])

  // Someone who paid but has not finished, opening the assessment on a browser with no saved draft (another device, cleared
  // storage): offer to carry on from the copy saved at the gate. Not offered to people who have not paid, or they would
  // skip the payment step.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    if (params.has('paid') || params.has('resume')) return
    let cancelled = false
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session || cancelled || loadDraft()) return
      return apiAuthGet<{ has_access: boolean; answers: Record<string, any> | null }>('/assessment/gate').then(g => {
        if (cancelled || !g.has_access || !g.answers || Object.keys(g.answers).length === 0) return
        setDraft({
          version: DRAFT_VERSION, savedAt: Date.now(), totalQuestions: questions.length, answers: g.answers,
          index: Math.max(0, questions.length - 1), revealedFrameworks: ['ch0', 'ch1'],
        })
      })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Pay-to-continue: is this visitor in the group that is asked to pay after chapter 2? (Admin: paywall_percent.) If the
  // lookup fails they carry on free; with the paywall on for everybody the submit then sends them back to the gate.
  // Coach lines at the pay gate (brief idea 2). The "I'll email you a link" promise is only made when that email is switched on.
  const [reminderEmailOn, setReminderEmailOn] = useState(false)
  const [gateTip, setGateTip] = useState<Bi | null>(null)
  // Coach lines can be edited in Admin: read the saved wording once, then draw again so it shows.
  const [, setScriptLoaded] = useState(false)
  useEffect(() => { loadScriptOverrides().then(() => setScriptLoaded(true)) }, [])
  const [gateTipAction, setGateTipAction] = useState<'parents' | null>(null)   // 2-B1: a button under her line
  const gateCurrency = useDisplayCurrency()
  const gatePrice = formatPrice('pathfinder', gateCurrency, locale)
  // What she may say about this person before payment: their top two interests and a work-style trait (brief, idea 16).
  const hint = useMemo(() => hintProfile(answers), [answers])
  const onGateCoachEvent = useCallback((e: GateCoachEvent) => {
    const ctx = { name: firstName(answersRef.current['QD1']), price: gatePrice }
    const p = hintProfile(answersRef.current)
    const hit = gateEventLine(e, ctx.name, reminderEmailOn, p ? gatePersonalSummary(p, ctx) : null, Number(answersRef.current['QO3']) < 18)
    if (!hit) return
    track('coach_gate_line', { message_id: hit.id, segment: String(answersRef.current['QO4'] ?? '') })
    setGateTip(hit.line)
    setGateTipAction(hit.action ?? null)
  }, [reminderEmailOn, gatePrice])
  // 16-ALL-00: when the pay screen opens she says one personal line about their strongest interest (not on the way back from payment,
  // and not when the welcome-back line is already up).
  const gateOpeningShown = useRef(false)
  useEffect(() => {
    if (phase !== 'gate' || !coachEnabled || gateOpeningShown.current) return
    if (returningPaid || !hint || gateTip) { if (gateTip || returningPaid) gateOpeningShown.current = true; return }   // another line is up already: no second one
    gateOpeningShown.current = true
    track('coach_gate_line', { message_id: '16-ALL-00', segment: String(answers['QO4'] ?? '') })
    // eslint-disable-next-line react-hooks/set-state-in-effect -- shown once, when the gate opens
    setGateTip(gateOpeningLine(hint, { name: firstName(answers['QD1']), price: gatePrice }))
  }, [phase, coachEnabled, returningPaid, hint, gateTip, answers, gatePrice])
  useEffect(() => {
    let cancelled = false
    apiGet<{ percent: number; reminder_email?: boolean }>('/paywall-config')
      .then(r => { if (!cancelled) { setGateRequired(getPaywallBucket() <= (r?.percent ?? 0)); setReminderEmailOn(r?.reminder_email === true) } })
      .catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Company free-seat offer: if the typed email's domain has one, the pay step is skipped (the seat is claimed on the
  // results page once the email is confirmed).
  useEffect(() => {
    orgOfferRef.current = false   // a changed email never keeps the previous answer
    // eslint-disable-next-line react-hooks/set-state-in-effect -- cleared with the ref when the email changes
    setOrgOffer(false)
    const email = String(answers.QD2 ?? '').trim().toLowerCase()
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) return
    let cancelled = false
    const id = window.setTimeout(() => {
      apiGet<{ offer: boolean }>(`/org-offer-check?email=${encodeURIComponent(email)}`)
        .then(r => { if (!cancelled) { orgOfferRef.current = !!r?.offer; setOrgOffer(!!r?.offer) } })
        .catch(() => {})
    }, 500)
    return () => { cancelled = true; clearTimeout(id) }
  }, [answers.QD2])

  // A paid account that has used its one full report is told now, before any question, and pointed to that report.
  useEffect(() => {
    let cancelled = false
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (!session || cancelled) return
      return apiAuthGet<{ blocked: boolean; latest_response_id: string | null; has_access?: boolean }>('/assessment/allowance').then(a => {
        if (!cancelled && a.has_access) setHasAccess(true)
        if (cancelled || !a.blocked || !a.latest_response_id) return
        setExistingResultId(a.latest_response_id)
        setRetakeBlocked(true)
        setShowExistingModal(true)
      })
    }).catch(() => {})
    return () => { cancelled = true }
  }, [])

  // Logged-in users shouldn't have to retype their name/email — pre-fill QD1/QD2
  // from the Supabase session, without clobbering anything already answered
  // (e.g. a resumed draft) and leaving the fields editable either way.
  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      const user = session?.user
      if (!user) return
      if (!answersRef.current.QD1 && user.user_metadata?.full_name) setAnswer('QD1', user.user_metadata.full_name)
      if (!answersRef.current.QD2 && user.email) setAnswer('QD2', user.email)
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setAnswer is a stable helper closing over refs, safe to omit
  }, [])

  // Continuous autosave (debounced) — the manual "Save & exit" button was the
  // only thing persisting a draft, so a real browser back-button/gesture (not
  // the in-app arrow) or an accidental tab close mid-assessment lost every
  // answer with no recovery. This keeps a draft current without the user
  // having to remember to save.
  useEffect(() => {
    if (Object.keys(answers).length === 0) return
    const id = window.setTimeout(() => {
      saveDraft(answersRef.current, index, revealedRef.current)
      saveDraftToServer(answersRef.current, index, revealedRef.current, locale)
    }, 1000)
    return () => clearTimeout(id)
  }, [answers, index, locale])

  // Remember that the gate is on screen, so a refresh or reopened tab goes back to it instead of resuming past it
  // (the saved position is already beyond the gate). Cleared when the gate lets the person through.
  useEffect(() => {
    if (phase !== 'gate') return
    try { window.localStorage.setItem('assessment:atGate', '1') } catch { /* best-effort */ }
  }, [phase])

  function resumeDraft() {
    if (!draft) return
    answersRef.current = draft.answers
    scriptedFired.current = new Set(['welcome', 'goal'])   // a resumed visit does not replay the welcome or the goal reply
    revealedRef.current = new Set(draft.revealedFrameworks)
    setAnswers(draft.answers)
    // Left for the payment page from the gate (browser Back, closed tab): go back to the gate, not into the questions.
    let wasAtGate = false
    try { wasAtGate = window.localStorage.getItem('assessment:atGate') === '1' } catch { /* ignore */ }
    // (gateRequired loads asynchronously and can still be false here, so the flag alone decides: it is only set once the gate was shown.)
    // if (wasAtGate && gateRequired) {
    if (wasAtGate) {
      restoreOnUnlockRef.current = true
      setGateRequired(true)
      if (coachEnabled) setGateTip(gateReturningLine(firstName(draft.answers['QD1'])))   // brief 2-B5
      setPhase('gate'); setEnterKey(k => k + 1); setDraft(null)
      return
    }
    // A draft stores a position in the question order it was saved under. The order has changed since (the "about you"
    // questions moved to the end), so never resume past a question the draft has no answer for: stop at the first gap.
    const skippedIds = new Set(Object.keys(getAutoFills(draft.answers)))
    const unanswered = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
    // A draft saved while the removed warm-up (QWARM) was the first question counts one place further along: move it back one.
    const draftIndex = draft.answers['QWARM'] !== undefined && draft.index > 0 ? draft.index - 1 : draft.index
    const firstGap = questions.filter(x => !skippedIds.has(x.id)).findIndex(x => !x.optional && unanswered(draft.answers[x.id]))
    const resumeAt = firstGap === -1 ? draftIndex : Math.min(draftIndex, firstGap)
    setIndex(resumeAt)
    setMaxIndex(resumeAt)
    setPhase('question')
    setDraft(null)
    if (coachEnabled) { scriptedAtMs.current = Date.now(); setCoachMsg(fillScript('18-ALL-05', { name: firstName(draft.answers['QD1']) })) }   // brief 18-ALL-05
  }

  function discardDraft() {
    // "Start fresh": also forget the server copy so no reminder is sent for it
    const token = getDraftToken()
    if (token) apiPost('/assessment/draft/discard', { resume_token: token }).catch(() => { /* best-effort */ })
    clearDraft()
    setDraft(null)
    rotateTelemetrySession() // starting over — don't conflate with the abandoned attempt
  }

  // Behavioral telemetry (device type, break-panel plays, per-question
  // pacing) for the admin "Behavior" dashboard — see src/lib/telemetry.ts.
  // Runs once on mount; locale is re-synced separately below since the
  // in-page language toggle can change it without remounting.
  useEffect(() => {
    pushTelemetry({ event_type: 'session_start', payload: { user_agent: navigator.userAgent, attribution: getAttribution() } })
    // best-effort flush when the tab is hidden/closed — an in-flight fetch
    // would otherwise get cancelled before an ordinary POST completes.
    const onHide = () => { if (document.visibilityState === 'hidden') flushTelemetry(true) }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onHide)
    }
  }, [])

  useEffect(() => { initTelemetry(locale) }, [locale])

  // Effective (non-skipped) question list — recomputed as answers change.
  const autoFills = getAutoFills(answers)
  const skipped = new Set(Object.keys(autoFills))
  const visibleQuestions = questions.filter(q => !skipped.has(q.id))
  const total = visibleQuestions.length
  const rawQ = visibleQuestions[Math.min(index, total - 1)]
  // Dynamic questions (QO5D1/2) get their options from the field picked in QO5. Memoised so `q` keeps a
  // stable identity between renders (effects below depend on it).
  const dynField = rawQ?.dynamic ? realFields(answers)[rawQ.dynamic.index] : undefined
  const q = useMemo<Question>(() => {
    if (!rawQ?.dynamic) return rawQ
    return { ...rawQ, options: (SPECIALISMS[dynField ?? ''] ?? []).map(k => ({ value: `${dynField}_${k}`, label: k })) }
  }, [rawQ, dynField])
  // High-school students see plainer school-level wording (messages: `<id>_HS`) where one exists. Only the
  // translation lookup changes; answers are still stored and scored under q.id.
  const hsId = q && answers['QO4'] === 'high_school' && tQ.has(`${q.id}_HS.text`) ? `${q.id}_HS` : null
  const mid = hsId ?? q?.msgId ?? q?.id
  const qTextStr = q ? tQ(`${mid}.text`, dynField ? { field: tQ(`QO5.options.${dynField}`) } : undefined) : ''

  // Scripted coach lines (Pay Gate IT Brief, ideas 17 and 18; copy in data/coachScript.ts, keyed by message ID):
  //  - a welcome for every kind of person, as soon as we know their first name (the name question comes after QO4, so the
  //    welcome appears right after it is answered), and
  //  - a reply after the goal question.
  // Each fires once per visit and never replays when a saved draft is resumed. These are not counted in the 3 random tips.
  const scriptedFired = useRef<Set<string>>(new Set())
  useEffect(() => {
    if (!coachEnabled || phase !== 'question') return
    const name = firstName(answers['QD1'])
    const goalKey = goalQuestionKey(answers['QO4'])
    let id: string | null = null
    let kind = ''
    if (!scriptedFired.current.has('welcome') && name && welcomeId(answers['QO4']) && q?.id !== 'QD1' && q?.id !== 'QO4') {
      id = welcomeId(answers['QO4']); kind = 'welcome'
    } else if (goalKey && !scriptedFired.current.has('goal') && answers[goalKey] && q?.id !== goalKey) {
      id = goalReplyId(answers['QO4'], answers[goalKey]); kind = 'goal'
    }
    if (!id) return
    const line = fillScript(id, { name })
    scriptedFired.current.add(kind)
    if (!line) return
    track('welcome_shown', { segment: String(answers['QO4']), message_id: id })
    setCoachTipGame(false)
    scriptedAtMs.current = Date.now()
    setCoachMsg(line)
  }, [answers, phase, q?.id, coachEnabled])

  // Check-ins along the Interests & Personality chapter (brief 18): halfway (arriving at Q13, right after the interest
  // items), and "two more questions" (arriving at Q21). Each once per visit; CHG people get the work-minded halfway line.
  useEffect(() => {
    if (!coachEnabled || phase !== 'question') return
    const group = segmentGroup(answers['QO4'], answers['QO3'])
    let id: string | null = null
    if (q?.id === 'Q13' && !scriptedFired.current.has('half')) { scriptedFired.current.add('half'); id = group === 'CHG' ? '18-CHG-02' : '18-ALL-02' }
    else if (q?.id === 'Q21' && !scriptedFired.current.has('two-left')) { scriptedFired.current.add('two-left'); id = '18-ALL-03' }
    if (!id) return
    setCoachTipGame(false)
    scriptedAtMs.current = Date.now()
    setCoachMsg(fillScript(id))
  }, [phase, q?.id, coachEnabled]) // eslint-disable-line react-hooks/exhaustive-deps

  // "No rush": if a question sits unanswered for 45 seconds, Sarah says so (once per chapter).
  useEffect(() => {
    if (!coachEnabled || phase !== 'question' || !q || maxIndex === 0) return   // silent on the first question
    const key = `idle:${curChapter}`
    if (scriptedFired.current.has(key)) return
    const qid = q.id
    const t = window.setTimeout(() => {
      const v = answersRef.current[qid]
      const empty = v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
      if (!empty || scriptedFired.current.has(key)) return
      scriptedFired.current.add(key)
      setCoachTipGame(false)
      scriptedAtMs.current = Date.now()
      setCoachMsg(fillScript('18-ALL-04'))
    }, 45000)
    return () => window.clearTimeout(t)
  }, [phase, q?.id, coachEnabled]) // eslint-disable-line react-hooks/exhaustive-deps

  // Old career-changer-only welcome, replaced by the scripted lines above:
  // // When someone says they want to change careers (QO4), Sarah welcomes them once, on the next question.
  // // The ref makes it fire once per visit, even if they go back and forward.
  // const careerChangerGreeted = useRef(false)
  // useEffect(() => {
  //   if (!coachEnabled || phase !== 'question' || careerChangerGreeted.current) return
  //   if (answers['QO4'] !== 'career_changer' || q?.id === 'QO4') return
  //   careerChangerGreeted.current = true
  //   coachTipsShown.current += 1   // counts towards the 3 unprompted tips
  //   // eslint-disable-next-line react-hooks/set-state-in-effect -- one-off reaction to an answer, guarded by a ref
  //   setCoachTipGame(false)
  //   setCoachMsg(COACH_CAREER_CHANGER[Math.floor(Math.random() * COACH_CAREER_CHANGER.length)])
  // }, [answers, phase, q?.id, coachEnabled])

  // Tag Manager: the page was seen (fires on every load of the assessment).
  // assessment_start now fires from doAdvance() when question 1 is actually answered.
  useEffect(() => {
    track('assessment_view', { lang: locale })
  }, [])

  // Old behaviour — fired on render of question 1, so it counted page visits as starts:
  // useEffect(() => {
  //   if (phase !== 'question' || !q) return
  //   trackOnce(`assessment_start:${getTelemetrySessionId()}`, 'assessment_start', { lang: locale })
  // }, [phase, q])

  // Per-question pacing — the cleanup fires exactly when `q.id`/`phase`
  // changes (next question, back, a reveal takeover, finish) or on unmount
  // (closing the tab mid-question), so this needs no manual ref bookkeeping.
  useEffect(() => {
    if (phase !== 'question' || !q) return
    const startedAt = Date.now()
    const questionId = q.id
    return () => {
      pushTelemetry({ event_type: 'question_view', question_id: questionId, duration_ms: Date.now() - startedAt })
    }
  }, [phase, q])

  // clamped to 1 — if skip-logic shrinks `total` below `index` mid-session
  // (editing an earlier answer while ahead of it), the raw ratio can exceed 1
  // Chapters: one star each, earned when the chapter is finished (the green screen lights it).
  const chapterOfVisible = visibleQuestions.map(v => chapterIndexOf(v.id, v.section))
  const curChapter = phase === 'finish'
    ? CHAPTER_COUNT - 1
    : phase === 'reveal' && revealMsg ? revealMsg.chapter : q ? chapterIndexOf(q.id, q.section) : 0
  // Where the person is inside the current chapter; only used to place the travelling light, never shown as numbers.
  const chapterTotal = chapterOfVisible.filter(c => c === curChapter).length
  const chapterPos = chapterOfVisible.slice(0, index + 1).filter(c => c === curChapter).length
  // Stars already earned stay lit when stepping back into an earlier chapter: use the furthest chapter reached.
  const furthestChapter = chapterOfVisible[Math.min(maxIndex, total - 1)] ?? curChapter
  const litCount = phase === 'finish' ? CHAPTER_COUNT : phase === 'reveal' ? curChapter + 1 : Math.max(curChapter, furthestChapter)
  const chapterTitle = (c: number) => CHAPTERS[c]?.title[locale === 'ar' ? 'ar' : 'en'] ?? ''
  const chapterLabel = (c: number) => `${chrome.chapterWord} ${c + 1} ${chrome.chapterOf} ${CHAPTER_COUNT}`
  // "Chapter 2 of 5 complete" / «اكتمل الفصل 2 من 5»
  const chapterDoneLabel = (c: number) => locale === 'ar' ? `${chrome.chapterDone} ${chapterLabel(c)}` : `${chapterLabel(c)} ${chrome.chapterDone}`
  // Arabic uses «من» between the numbers so the digits don't flip order inside the right-to-left line.
  // const chapterCount = locale === 'ar' ? `${chapterPos} من ${chapterTotal}` : `${chapterPos} / ${chapterTotal}`   // question counts are not shown any more
  // Overall progress as a percentage of the assessment (no question counts).
  const percentDone = total ? Math.max(0, Math.min(100, Math.round((index / total) * 100))) : 0
  // Minutes left: the whole assessment takes about 15 minutes. Arabic follows the brief's rules: Arabic-Indic digits, دقائق for
  // 3 to 10, دقيقة for 11 and more.
  const minutesLeft = total ? Math.ceil(ASSESSMENT_MINUTES * (1 - index / total)) : 0
  const arDigits = (n: number) => String(n).replace(/\d/g, d => '٠١٢٣٤٥٦٧٨٩'[Number(d)])
  const minutesLabel = minutesLeft <= 0 ? ''
    : locale === 'ar'
      ? (minutesLeft === 1 ? 'متبقٍ نحو دقيقة' : minutesLeft === 2 ? 'متبقٍ نحو دقيقتين' : `متبقٍ نحو ${arDigits(minutesLeft)} ${minutesLeft <= 10 ? 'دقائق' : 'دقيقة'}`)
      : `about ${minutesLeft} ${minutesLeft === 1 ? 'minute' : 'minutes'} left`
  const percentLabel = (locale === 'ar' ? `اكتمل ${percentDone}%` : `${percentDone}% complete`) + (minutesLabel && phase === 'question' ? ` · ${minutesLabel}` : '')
  // The travelling light: finished chapters plus how far through the current one (never moves backwards past a lit star).
  const journeyProgress = Math.max(
    litCount,
    phase === 'finish' ? CHAPTER_COUNT : phase === 'reveal' ? curChapter + 1 : curChapter + Math.max(0, chapterPos - 1) / Math.max(1, chapterTotal),
  )
  const starTarget = Math.min(litCount, CHAPTER_COUNT - 1)   // 0-based star being travelled to
  const starShort = (c: number) => CHAPTERS[c]?.short[locale === 'ar' ? 'ar' : 'en'] ?? ''
  // "Chapter 2 of 5 complete · star 2 is lit" / «اكتمل الفصل 2 من 5 · أضاءت النجمة 2»
  const starLitLabel = (c: number) => `${chrome.starLit} ${c + 1}${chrome.starLitDone ? ` ${chrome.starLitDone}` : ''}`
  // const journeyCaption = `${chrome.towardStar} ${starTarget + 1} ${chrome.chapterOf} ${CHAPTER_COUNT} · ${percentLabel}`   // shortened to the percentage only
  const journeyCaption = percentLabel

  const progressMsg = buildProgressMessage(index, total, locale)

  // "Other" needs its free-text field filled before the answer counts —
  // applies whether "other" is a lone value (single_select) or one entry in
  // a multi_select array.
  function otherTextFilled(questionId: string): boolean {
    return String(answers[`${questionId}_other`] || '').trim().length > 0
  }

  function isAnswerValid(question: Question): boolean {
    const a = answers[question.id]
    // Optional questions can be skipped (empty); if something is typed it still has to be a real answer.
    if (question.optional) {
      const t = String(a ?? '').trim()
      return t === '' || t.length >= 2
    }
    if (a === undefined || a === null || a === '') return false
    if (Array.isArray(a)) {
      if (a.length === 0) return false
      if (a.includes('other') && !otherTextFilled(question.id)) return false
      return true
    }
    if (question.type === 'phone_input') return String(a).replace(/\D/g, '').length >= 7
    if (question.type === 'email_input') return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(a))
    if (question.type === 'text_input') return String(a).trim().length >= 2
    if (question.type === 'number_input') {
      const n = Number(a)
      return Number.isInteger(n) && n >= 16 && n <= 80
    }
    if (a === 'other' && !otherTextFilled(question.id)) return false
    return true
  }

  async function checkExistingUser(email: string, phone: string) {
    // Authenticated so the backend can tell "someone else's claimed account"
    // apart from "the logged-in user's own prior response" — see main.py's
    // check_existing.
    return apiAuthPost<{ id: string | null; claimed?: boolean; retake_blocked?: boolean } | null>('/assessment/check-existing', { email, phone })
  }

  // single source of truth for answers — keep the ref in sync so reveals can
  // score the choices made right up to (and including) the current question.
  function setAnswer(id: string, value: any) {
    answersRef.current = { ...answersRef.current, [id]: value }
    setAnswers(answersRef.current)
  }

  function doAdvance() {
    // Tag Manager funnel events. Keyed by the telemetry session id so Back/forward doesn't double-fire.
    const sid = getTelemetrySessionId()
    // Real start: the first question answered and Next clicked.
    if (index === 0) trackOnce(`assessment_start:${sid}`, 'assessment_start', { lang: locale })
    // Name + email step submitted (QD2 is now the last details question; the phone question is no longer asked).
    if (q?.id === 'QD2') trackOnce(`assessment_details_submitted:${sid}`, 'assessment_details_submitted')
    const next = index + 1
    const done = next >= total
    // Every advance pulses the constellation's current star, not just the
    // handful of "reveal" moments below — most answers otherwise only fade
    // a node's color, a change easy to miss entirely since attention is on
    // the question card, not the aside. A visible pulse each time ties the
    // graphic's motion directly to the action that just happened.
    setRippleKey(k => k + 1)
    // Fire the green "chapter complete" screen when we cross out of a chapter. Chapters with a scoring framework
    // (interests, values, strengths) reflect what the user leaned toward; the others use fixed copy.
    const curCh = q ? chapterIndexOf(q.id, q.section) : 0
    const nextCh = !done ? chapterIndexOf(visibleQuestions[next].id, visibleQuestions[next].section) : curCh
    const chKey = `ch${curCh}`
    const shouldReveal = !done && nextCh !== curCh && !revealedRef.current.has(chKey)

    if (shouldReveal) {
      revealedRef.current.add(chKey)
      const ch = CHAPTERS[curCh]
      const lang = locale === 'ar' ? 'ar' : 'en'
      const msg = ch.revealFramework
        ? buildReveal(answersRef.current, ch.revealFramework, locale)
        : ch.done?.[lang] ?? buildReveal(answersRef.current, 'riasec', locale)
      setRevealMsg({ ...msg, chapter: curCh })
      // setRevealTip(pickCoachReveal(answersRef.current['QO4'] === 'career_changer'))   // was: a line on every reveal screen
      if (coachTipsShown.current < COACH_MAX_TIPS) {
        coachTipsShown.current += 1
        setRevealTip(pickCoachReveal(answersRef.current['QO4'] === 'career_changer'))
      } else {
        setRevealTip(null)
      }
      pendingRef.current = next
      setPhase('reveal')
    } else if (done) {
      setPhase('finish')
    } else {
      setIndex(next)
      setMaxIndex(m => Math.max(m, next))
      setPhase('question')
    }
    setEnterKey(k => k + 1)
  }

  // step back to the previous question without losing the answer already
  // given there — lets someone correct a wrong tap instead of restarting.
  function goBack() {
    if (confirming || checking || index === 0) return
    setPicked(null)
    setIndex(i => Math.max(0, i - 1))
    setPhase('question')
    setEnterKey(k => k + 1)
  }

  // re-advance to the furthest point already reached, without re-answering
  // the question currently shown (only available after goBack()). Blocked on
  // an unanswered current question — if editing an earlier answer changed
  // the skip-logic list, a position that used to be answered can now hold a
  // different, newly-required question that the maxIndex bookmark knows
  // nothing about; without this check, forward would step past it unanswered.
  function goForward() {
    if (confirming || checking || index >= maxIndex || !isAnswerValid(q)) return
    setPicked(null)
    setIndex(i => Math.min(maxIndex, i + 1))
    setPhase('question')
    setEnterKey(k => k + 1)
  }

  async function handleProceed() {
    // After the last "Your Details" question, check for a returning user.
    if (q.id === 'QD2') {
      setChecking(true)
      try {
        const existing = await checkExistingUser(answers['QD2'], answers['QD3'] ?? '')
        setChecking(false)
        if (existing?.claimed) {
          setShowClaimedModal(true)
          return
        }
        if (existing?.id) {
          setExistingResultId(existing.id)
          setRetakeBlocked(!!existing.retake_blocked)
          setShowExistingModal(true)
          return
        }
      } catch {
        setChecking(false)
      }
    }
    doAdvance()
  }

  // auto-advance types (scale / forced_choice / single_select) — tap commits.
  // Picking "other" is the one exception: it needs a free-text field filled
  // in first, so it waits for the explicit Continue button instead.
  function pick(value: any) {
    if (confirming || checking) return
    setPicked(value)
    setAnswer(q.id, value)
    if (value === 'other') return
    setConfirming(true)
    after(CONFIRM_MS, () => {
      setConfirming(false)
      setPicked(null)
      handleProceed()
    })
  }

  // manual types (multi-select / inputs / "other") — explicit Continue
  function proceedManual() {
    if (confirming || checking || !isAnswerValid(q)) return
    setConfirming(true)
    after(CONFIRM_MS, () => {
      setConfirming(false)
      setPicked(null)
      handleProceed()
    })
  }

  // Enter commits text/email/phone inputs (pills/choices already advance on
  // click, and Enter on a focused <button> would just re-fire that click).
  function handleStageKeyDown(e: React.KeyboardEvent) {
    if (e.key !== 'Enter') return
    if ((e.target as HTMLElement).tagName === 'BUTTON') return
    if (!q || !(MANUAL_TYPES.has(q.type) || sel === 'other')) return
    e.preventDefault()
    proceedManual()
  }

  function toggleMulti(value: string, maxSelect?: number) {
    const current: string[] = answersRef.current[q.id] || []
    if (current.includes(value)) {
      setAnswer(q.id, current.filter(v => v !== value))
      return
    }
    if (maxSelect && current.length >= maxSelect) {
      // tapping a new option at the cap previously did nothing visible at
      // all — briefly flash the "Select up to N" label so it's clear the
      // tap registered but was rejected, not just unresponsive.
      setMaxSelectHit(true)
      after(400, () => setMaxSelectHit(false))
      return
    }
    setAnswer(q.id, [...current, value])
  }

  // Field-of-study picks (QOFS): up to 2, and "I have not studied at university" excludes everything else.
  function toggleField(value: string) {
    const current: string[] = answersRef.current['QOFS'] || []
    if (value === 'not_applicable') {
      setAnswer('QOFS', current.includes(value) ? [] : [value])
      return
    }
    const base = current.filter(v => v !== 'not_applicable')
    if (base.includes(value)) {
      setAnswer('QOFS', base.filter(v => v !== value))
      return
    }
    if (base.length >= 2) {
      setMaxSelectHit(true)
      after(400, () => setMaxSelectHit(false))
      return
    }
    setAnswer('QOFS', [...base, value])
  }

  function continueFromReveal() {
    // After the Interests & Personality chapter new people create an account and pay before the rest.
    // A child from a parent's paid link always goes through the gate: that is where the parent's payment is applied
    // (and the parent gets the report link), whatever the paywall setting or the child's email domain.
    if (((gateRequired && !orgOfferRef.current) || giftChild) && !gatePassedRef.current && revealMsg?.chapter === GATE_AFTER_CHAPTER) {
      pushTelemetry({ event_type: 'gate_reached', payload: { gate_variant: gateVariantFor(answers) } }); flushTelemetry()
      trackOnce(`assessment_gate_reached:${getTelemetrySessionId()}`, 'assessment_gate_reached', { lang: locale })
      setPhase('gate')
      setEnterKey(k => k + 1)
      return
    }
    proceedAfterReveal()
  }

  // The gate says this account may go on (paid, company seat, admin). Straight after the chapter-2 reveal it simply carries
  // on; coming back from the payment page it restores the answers (from this browser, or the saved copy on another device)
  // and goes to the first question not answered yet.
  function onGateUnlocked(serverAnswers: Record<string, any> | null) {
    gatePassedRef.current = true
    pushTelemetry({ event_type: 'gate_passed' }); flushTelemetry()
    try { window.localStorage.removeItem('assessment:atGate') } catch { /* ignore */ }
    const restoring = restoreOnUnlockRef.current || Object.keys(answersRef.current).length === 0
    if (!restoring) { proceedAfterReveal(); return }
    restoreOnUnlockRef.current = false
    if (Object.keys(answersRef.current).length === 0 && serverAnswers) {
      answersRef.current = serverAnswers
      setAnswers(serverAnswers)
    }
    revealedRef.current.add('ch0'); revealedRef.current.add('ch1')
    const a = answersRef.current
    const skippedIds = new Set(Object.keys(getAutoFills(a)))
    const unanswered = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
    const firstGap = questions.filter(x => !skippedIds.has(x.id)).findIndex(x => !x.optional && unanswered(a[x.id]))
    setReturningPaid(false)
    if (firstGap === -1) setPhase('finish')
    else { setIndex(firstGap); setMaxIndex(firstGap); setPhase('question') }
    setEnterKey(k => k + 1)
  }

  function proceedAfterReveal() {
    const next = pendingRef.current
    if (next >= total) setPhase('finish')
    else {
      // revealMsg.chapter is the chapter just finished (0-based), so +2 = the chapter now starting (2..5).
      if (revealMsg) {
        const chapter = revealMsg.chapter + 2
        trackOnce(`assessment_chapter_${chapter}:${getTelemetrySessionId()}`, 'assessment_chapter', { chapter })
      }
      setIndex(next)
      setMaxIndex(m => Math.max(m, next))
      setPhase('question')
    }
    setEnterKey(k => k + 1)
  }

  async function handleSubmit() {
    if (submitting) return
    const finalAnswers = { ...answers, ...autoFills }
    // Field of study: the single QOFS list is turned into the same three values the old QO5 / QO5D1 / QO5D2
    // questions produced (broad fields, then up to two specific areas), so the backend and reports are unchanged.
    // Only picks that really exist in SPECIALISMS are kept.
    const fsPicks: string[] = Array.isArray(finalAnswers['QOFS']) ? finalAnswers['QOFS'].slice(0, 2) : []
    const fsFields: string[] = []
    const fsAreas: string[] = []
    for (const p of fsPicks) {
      if (p === 'other') { if (!fsFields.includes('other')) fsFields.push('other'); continue }
      const field = Object.keys(SPECIALISMS).find(f => p.startsWith(`${f}_`) && SPECIALISMS[f].includes(p.slice(f.length + 1)))
      if (!field) continue
      if (!fsFields.includes(field)) fsFields.push(field)
      fsAreas.push(p)
    }
    finalAnswers['QO5'] = fsFields.length ? fsFields : ['not_applicable']
    finalAnswers['QO5D1'] = fsAreas[0] ?? ''
    finalAnswers['QO5D2'] = fsAreas[1] ?? ''
    if (fsFields.includes('other')) finalAnswers['QO5_other'] = String(finalAnswers['QOFS_other'] ?? '').trim()
    else delete finalAnswers['QO5_other']
    // Optional "field you have in mind": trimmed, and left out entirely when skipped.
    const fieldInMind = String(finalAnswers['QOFIELD'] ?? '').trim()
    if (fieldInMind) finalAnswers['QOFIELD'] = fieldInMind
    else delete finalAnswers['QOFIELD']
    const goalAnswer = finalAnswers['QO5C'] || finalAnswers['QO5C_PRO'] || finalAnswers['QO5C_HS'] || ''
    // How they came to their field (QO5A) is stored as yes/no; "something else" stays unset and its typed text travels in answers.
    const ownChoice = ['wanted', 'guided'].includes(finalAnswers['QO5A']) ? 'yes'
      : ['still_deciding', 'not_chosen'].includes(finalAnswers['QO5A']) ? 'no' : null
    setSubmitting(true)
    setError('')
    try {
      const result = await apiAuthPost<{ response_id: string; claim_token?: string }>('/assessment/submit', {
        full_name: answers['QD1'],
        email: answers['QD2'],
        phone: answers['QD3'] ?? '',
        country: answers['QO1'],
        nationality: answers['QO2'],
        age: Number(answers['QO3']),
        experience_level: answers['QO3B'],
        current_stage: answers['QO4'],
        education_field: finalAnswers['QO5'] || [],
        major_was_own_choice: ownChoice,
        major_choice_reason: ownChoice === 'no' ? (finalAnswers['QO5B'] || null) : null,
        // "Other (type your own)" on the goal question is scored as "not sure"; the typed text travels in answers.
        career_direction: goalAnswer === 'other' ? 'not_sure' : (goalAnswer || null),
        sectors_of_interest: answers['QO6'] || [],
        career_structure: answers['QO7'],
        languages: answers['QO8'] || [],
        geographic_openness: answers['QO9'],
        why_here: finalAnswers['QO10'] || goalAnswer || 'not_asked',
        answers: finalAnswers,
        completed: true,
        locale,
        telemetry_session_id: getTelemetrySessionId(),
      })
      // Proof that this browser took the assessment: lets the report be saved to the account created later.
      try { if (result.claim_token) window.localStorage.setItem(`claim:${result.response_id}`, result.claim_token) } catch {}
      // The email typed here, so the sign-up page can pre-fill it (an account with this email also picks the report up by email).
      try { window.localStorage.setItem(`claimEmail:${result.response_id}`, String(answers['QD2'] || '').trim()) } catch {}
      track('assessment_complete', { lang: locale })
      clearDraft()
      // this attempt is done — flush what's queued so it isn't lost, then
      // start a fresh session id for any future retake.
      flushTelemetry()
      rotateTelemetrySession()
      setLeaving(true)
      // Marks this as a fresh completion so the results page shows the inline
      // beta feedback survey — a bookmarked/emailed link back to the same
      // results page later should not re-trigger it.
      try { sessionStorage.setItem(`justCompleted:${result.response_id}`, '1') } catch {}
      // navigate once the .leaving fade (500ms, see .assess-screen in globals.css)
      // has actually finished, instead of cutting it off mid-transition
      after(520, () => router.push(`/results/${result.response_id}`))
    } catch (err: any) {
      console.error('Submission error:', err)
      // Pay-to-continue is on for everybody and this account has not paid (e.g. the setting changed mid-assessment).
      if (err?.message === 'payment_required') {
        setGateRequired(true)
        setSubmitting(false)
        pushTelemetry({ event_type: 'gate_reached', payload: { gate_variant: gateVariantFor(answers) } }); flushTelemetry()
        trackOnce(`assessment_gate_reached:${getTelemetrySessionId()}`, 'assessment_gate_reached', { lang: locale })
        setPhase('gate')
        return
      }
      setError(err?.message === 'retake_not_included' ? chrome.retakeNotIncluded : (err?.message || tForm('error')))
      setSubmitting(false)
    }
  }

  function switchLocale(next: string) {
    router.replace(pathname, { locale: next })
  }

  const arrow = dir === 'rtl' ? '←' : '→'
  const sel = picked !== null ? picked : q ? answers[q.id] : undefined

  // Question 1 only: testimonials + client logos instead of the constellation and text
  const showIntroProof = phase === 'question' && maxIndex === 0
  // first question: Sarah is on screen but can't be opened (opening her takes up the space the testimonials use)
  useEffect(() => {
    document.body.classList.toggle('intro-quiet', showIntroProof)
    return () => document.body.classList.remove('intro-quiet')
  }, [showIntroProof])

  return (
    <div className={`assess-screen ${phase === 'reveal' ? 'is-reveal' : ''} ${leaving ? 'leaving' : ''}`} dir={dir} lang={locale}>
      <div className="assess-topbar">
        {/* <Logomark size={30} tone="dark" /> */}
        <Link href="/" aria-label={locale === 'ar' ? 'الصفحة الرئيسية' : 'Home'} style={{ display: 'inline-flex' }}>
          <Logomark size={30} tone="dark" />
        </Link>
        <div className="assess-topbar-actions">
          {loggedIn && (
            <Link href="/dashboard" className="assess-lang">
              {locale === 'ar' ? 'لوحة التحكم' : 'Dashboard'}
            </Link>
          )}
          <DemoReportsButton
            locale={locale}
            source="assessment_header"
            track="assessment_header_sample_report"
            className="assess-lang"
          >
            {locale === 'ar' ? 'نماذج التقارير' : 'Sample reports'}
          </DemoReportsButton>
          <BugReportModal locale={locale as 'en' | 'ar'} page={q ? `${phase}:${q.id}` : phase} />
          <button className="assess-lang" onClick={() => switchLocale(locale === 'en' ? 'ar' : 'en')}>
            {locale === 'en' ? 'العربية' : 'English'}
          </button>
        </div>
      </div>

      {phase === 'question' && (
        <>
          {!showIntroProof && <div className="assess-progress-label">{progressMsg}</div>}
          {!showIntroProof && <div className="assess-break-mobile-slot">
            <BreakPanel locale={locale as 'en' | 'ar'} eyebrow={chrome.asideEyebrow} progressMsg={progressMsg} questionIndex={index} compact hideTrigger={coachEnabled || !gamesEnabled} />
          </div>}
        </>
      )}

      {/* ── main: ambient panel (left on desktop) + question column (right) ── */}
      <div className="assess-main">
        <aside className="assess-aside">
          {showIntroProof ? (
            <IntroProof locale={locale as 'en' | 'ar'} />
          ) : (<>
          <div className="cst-wrap">
            {/* <Constellation geometry={CHAPTER_CONSTELLATION} litCount={litCount} theme={phase === 'reveal' ? 'teal' : 'dark'} rippleKey={rippleKey} accent="#00C9A7" /> */}
            <ChapterStars
              litCount={litCount} progress={journeyProgress} theme={phase === 'reveal' ? 'teal' : 'dark'}
              rippleKey={rippleKey} accent="#00C9A7"
              youLabel={phase === 'question' ? chrome.youLabel : undefined}
              nextLabel={phase === 'question' ? starShort(starTarget) : undefined}
            />
            {/* "Your journey / Each star is a chapter…" heading removed: too much text; the map explains itself
            {phase === 'question' && (
              <div className="cst-heading">
                <strong>{chrome.journeyTitle}</strong>
                <span>{chrome.journeySub}</span>
              </div>
            )} */}
            {phase === 'question' && (
              <div className="cst-progress-text">
                {journeyCaption}
              </div>
            )}
          </div>
          {/* Sarah's home on desktop: between the stars and the writing */}
          {/* desktop-only progress context beneath the constellation */}
          <div className="assess-aside-context">
            {phase === 'question' ? (
              <BreakPanel locale={locale as 'en' | 'ar'} eyebrow={percentLabel} progressMsg={progressMsg} questionIndex={index} hideTrigger={coachEnabled || !gamesEnabled} />
            ) : (
              <div className="assess-aside-eyebrow">{percentLabel}</div>
            )}
          </div>
          </>)}
          {/* Sarah's home on desktop: between the stars (or, on the first question, the logos) and the writing */}
          {coachEnabled && <div className="coach-slot" ref={setCoachSlot} />}
        </aside>

        {/* ── question ──────────────────────────────────────────────────── */}
        <div className="assess-content">
          {coachEnabled && <div className="coach-spot coach-spot-question" ref={setCoachQuestionSlot} />}
          {phase === 'question' && q && (
            <div className="assess-stage">
              <div
                className={`qbody ${confirming ? 'confirming' : ''}`}
                key={`q-${index}-${enterKey}`}
                onKeyDown={handleStageKeyDown}
              >
            {/* old: section name — <div className="qsection">{safe(() => tSections(q.section), q.section)}</div> */}
            <div className="qsection">{chapterLabel(curChapter)} · {chapterTitle(curChapter)}</div>
            {/* Brief 18: one guiding line for the Interests & Personality chapter, written for the person's segment */}
            {q.id === 'Q1' && (() => {
              const g = segmentGroup(answers['QO4'], answers['QO3'])
              const line = fillScript(g === 'HS' ? '18-HS-01' : g === 'UNI' ? '18-UNI-01' : '18-CHG-01')
              return line ? <p className="chapter-guide" style={{ fontSize: 14, opacity: 0.8, margin: '4px 0 12px' }}>{locale === 'ar' ? line.ar : line.en}</p> : null
            })()}

            {q.type === 'behavioral_scale' && (
              <>
                <div className="qcard"><p className="qtext">{qTextStr}</p></div>
                {/* Old version: a vertical list of six text pills.
                <div className="pills">
                  {BEHAVIORAL_SCALE.map(opt => (
                    <button key={opt.value} className={`pill ${sel === opt.value ? 'sel' : ''}`} onClick={() => pick(opt.value)}>
                      <span className="pill-dot" />
                      <span className="pill-label">{tScale(String(opt.value))}</span>
                    </button>
                  ))}
                </div> */}
                {/* One colour-graded row, lowest to highest (BEHAVIORAL_SCALE is listed highest first) */}
                <ScaleRow
                  values={[...BEHAVIORAL_SCALE].map(o => o.value).sort((a, b) => a - b)}
                  selected={sel}
                  onPick={pick}
                  label={v => tScale(String(v))}
                />
              </>
            )}

            {q.type === 'forced_choice' && hasPictures(q.id) && (
              <div className="choice-wrap">
                <p className="choice-prompt">{qTextStr}</p>
                <PictureChoices
                  qid={q.id}
                  locale={locale}
                  options={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                  selected={sel ? [String(sel)] : []}
                  onPick={pick}
                />
              </div>
            )}

            {q.type === 'forced_choice' && !hasPictures(q.id) && (
              <div className="choice-wrap">
                <p className="choice-prompt">{qTextStr}</p>
                {/* "this or that" cards: big centred cards, with an "or" chip between the two sides of an A/B pair */}
                <div className={`choices cards cards-${q.options?.length ?? 0}`}>
                  {q.options?.map((opt, k) => (
                    <Fragment key={opt.value}>
                      {k > 0 && (q.options?.length ?? 0) === 2 && <span className="choice-or" aria-hidden="true">{chrome.or}</span>}
                      <button
                        className={`choice ${sel === opt.value ? 'sel' : ''} ${sel && sel !== opt.value ? 'dim' : ''}`}
                        onClick={() => pick(opt.value)}
                      >
                        <span className="choice-tag">{opt.value}</span>
                        <span className="choice-text">{tQ(`${mid}.options.${opt.value}`)}</span>
                      </button>
                    </Fragment>
                  ))}
                </div>
              </div>
            )}

            {q.type === 'single_select' && (
              <>
                <div className="qcard"><p className="qtext">{qTextStr}</p></div>
                {hasPictures(q.id) ? (
                  <PictureChoices
                    qid={q.id}
                    locale={locale}
                    options={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                    selected={sel ? [String(sel)] : []}
                    onPick={pick}
                  />
                ) : q.id in FLAG_FILES ? (
                  <FlagChoices
                    qid={q.id}
                    options={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                    selected={sel ? String(sel) : undefined}
                    onPick={pick}
                  />
                ) : (
                <div className="pills">
                  {q.options?.map(opt => (
                    <button key={opt.value} className={`pill ${sel === opt.value ? 'sel' : ''}`} onClick={() => pick(opt.value)}>
                      {optionEmoji(q.id, opt.value) && <span className="pill-ico" aria-hidden="true">{optionEmoji(q.id, opt.value)}</span>}
                      <span className="pill-label">{tQ(`${mid}.options.${opt.value}`)}</span>
                    </button>
                  ))}
                </div>
                )}
                {sel === 'other' && (
                  <input
                    className="qinput"
                    style={{ marginTop: 12 }}
                    type="text"
                    value={answers[`${q.id}_other`] || ''}
                    onChange={e => setAnswer(`${q.id}_other`, e.target.value)}
                    placeholder={tForm('otherPlaceholder')}
                    autoFocus
                  />
                )}
              </>
            )}

            {q.type === 'multi_select' && (
              <>
                <div className="qcard"><p className="qtext">{qTextStr}</p></div>
                {q.maxSelect && <p className={`qsection ${maxSelectHit ? 'shake' : ''}`} style={{ marginBottom: 12 }}>{tForm('selectUpTo', { max: q.maxSelect })}</p>}
                {q.id === 'QO5' && (
                  <FieldOfStudyInfo
                    locale={locale === 'ar' ? 'ar' : 'en'}
                    optionLabels={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                  />
                )}
                {q.id === 'QWARM' ? (
                  <PictureChoices
                    qid={q.id}
                    locale={locale}
                    multi
                    options={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                    selected={answers[q.id] || []}
                    onPick={v => toggleMulti(v, q.maxSelect)}
                  />
                ) : q.id === 'QOFS' ? (
                  <FieldOfStudySelect
                    groups={Object.entries(SPECIALISMS).map(([field, areas]) => ({
                      field,
                      title: tQ(`QO5.options.${field}`),
                      items: areas.map(a => ({ value: `${field}_${a}`, label: tQ(`QO5D.options.${field}_${a}`) })),
                    }))}
                    extras={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                    selected={answers[q.id] || []}
                    onToggle={toggleField}
                    searchPlaceholder={tForm('searchFields')}
                    noMatch={tForm('noMatchField')}
                    extrasTitle={tForm('fieldExtrasTitle')}
                  />
                ) : q.id === 'QO6' ? (
                  <IconTiles
                    options={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                    selected={answers[q.id] || []}
                    onToggle={v => toggleMulti(v, q.maxSelect)}
                  />
                ) : q.id === 'QO8' ? (
                  <LanguageSelect
                    options={(q.options || []).map(opt => ({ value: opt.value, label: tQ(`${mid}.options.${opt.value}`) }))}
                    selected={answers[q.id] || []}
                    onToggle={v => toggleMulti(v, q.maxSelect)}
                    locale={locale}
                    searchPlaceholder={tForm('searchLanguages')}
                    noMatch={tForm('noMatch')}
                  />
                ) : (
                <div className="pills">
                  {q.options?.map(opt => {
                    const selected: string[] = answers[q.id] || []
                    const on = selected.includes(opt.value)
                    return (
                      <button key={opt.value} className={`pill ${on ? 'sel' : ''}`} onClick={() => toggleMulti(opt.value, q.maxSelect)}>
                        <span className="pill-check">{on && '✓'}</span>
                        {optionEmoji(q.id, opt.value) && <span className="pill-ico" aria-hidden="true">{optionEmoji(q.id, opt.value)}</span>}
                        <span className="pill-label">{tQ(`${mid}.options.${opt.value}`)}</span>
                      </button>
                    )
                  })}
                </div>
                )}
                {(answers[q.id] || []).includes('other') && (
                  <input
                    className="qinput"
                    style={{ marginTop: 12 }}
                    type="text"
                    value={answers[`${q.id}_other`] || ''}
                    onChange={e => setAnswer(`${q.id}_other`, e.target.value)}
                    placeholder={tForm('otherPlaceholder')}
                    autoFocus
                  />
                )}
              </>
            )}

            {(q.type === 'text_input' || q.type === 'email_input') && (
              <>
                <div className="qcard"><p className="qtext">{qTextStr}</p></div>
                <input
                  className="qinput"
                  type={q.type === 'email_input' ? 'email' : 'text'}
                  value={answers[q.id] || ''}
                  onChange={e => setAnswer(q.id, e.target.value)}
                  placeholder={q.optional ? tForm('optionalPlaceholder') : tForm('placeholder')}
                  maxLength={q.optional ? 80 : undefined}
                  autoFocus
                />
                {q.id === 'QD2' && (
                  <p style={{ margin: '10px 4px 0', fontSize: 13, lineHeight: 1.5, opacity: 0.7 }}>{tForm('emailConsent')}</p>
                )}
                {q.id === 'QD2' && (
                  <label style={{ display: 'flex', alignItems: 'flex-start', gap: 8, margin: '10px 4px 0', fontSize: 13, lineHeight: 1.5, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      checked={!!answers['QD2_NO_MARKETING']}
                      onChange={e => setAnswer('QD2_NO_MARKETING', e.target.checked)}
                      style={{ marginTop: 3, width: 16, height: 16, flexShrink: 0 }}
                    />
                    <span>{tForm('noMarketing')}</span>
                  </label>
                )}
                {/* previous place of the pay note (the name question, question 4 since the stage/country/age questions moved first);
                    it now sits under question 1, see "Pay note" below.
                {q.id === 'QD1' && (
                  <p style={{ margin: '12px 4px 0', fontSize: 15, fontWeight: 500, lineHeight: 1.55, opacity: 0.85 }}>{chrome.unlockNote}</p>
                )} */}
                {q.id === 'QD2' && orgOffer && (
                  <p style={{ margin: '12px 4px 0', fontSize: 15, fontWeight: 600, lineHeight: 1.55, color: 'var(--teal, #0f9d8a)' }}>{chrome.orgCovered}</p>
                )}
              </>
            )}

            {q.type === 'number_input' && (
              <>
                <div className="qcard"><p className="qtext">{qTextStr}</p></div>
                {q.id === 'QO3' && !ageTyping ? (
                  <AgeWheel
                    value={String(answers[q.id] ?? '')}
                    onChange={v => setAnswer(q.id, v)}
                    hint={chrome.ageHint}
                    typeLabel={chrome.ageType}
                    onType={() => setAgeTyping(true)}
                  />
                ) : (
                  <>
                    <input
                      className="qinput"
                      type="number"
                      inputMode="numeric"
                      step={1}
                      min={16}
                      max={80}
                      value={answers[q.id] || ''}
                      onChange={e => setAnswer(q.id, e.target.value)}
                      placeholder={tForm('placeholder')}
                      autoFocus
                    />
                    {q.id === 'QO3' && (
                      <button type="button" className="age-type" onClick={() => setAgeTyping(false)}>{chrome.ageWheelBack}</button>
                    )}
                  </>
                )}
              </>
            )}

            {q.type === 'phone_input' && (
              <>
                <div className="qcard"><p className="qtext">{qTextStr}</p></div>
                <PhoneInput
                  country={'bh'}
                  value={answers[q.id] || ''}
                  onChange={val => setAnswer(q.id, val)}
                  containerClass="!w-full"
                  inputClass="!w-full !h-12 !rounded-2xl !text-base"
                  buttonClass="!rounded-s-2xl"
                />
              </>
            )}

            {/* Pay note on question 1: only for people who will meet the pay step (paywall on for them), not for a child whose
                parent already paid, a signed-in account that already has access, or an email whose organization covers the report.
                Anonymous organization people are only recognised at the email question, where they then see the "covered" line. */}
            {index === 0 && gateRequired && !giftChild && !hasAccess && !orgOffer && (
              <p style={{ margin: '14px 4px 0', fontSize: 15, fontWeight: 500, lineHeight: 1.55, opacity: 0.85 }}>{chrome.unlockNote}</p>
            )}

            {/* footer: Continue (manual types) + save & exit */}
            <div style={{ marginTop: 'auto', paddingTop: 18 }}>
              {(MANUAL_TYPES.has(q.type) || sel === 'other') && (
                <button
                  className="cta"
                  style={{ width: '100%' }}
                  disabled={!isAnswerValid(q) || checking}
                  onClick={proceedManual}
                >
                  {/* tForm('next') already carries a bundled arrow (shared with the legacy
                      form's plain-text buttons) — strip it here since we render our own
                      animated .cta-arrow span. */}
                  <span>{checking ? '…' : (q.optional && !String(answers[q.id] ?? '').trim() ? tForm('skip') : tForm('next').replace(/[→←]\s*$/, ''))}</span>
                  {!checking && <span className="cta-arrow">{arrow}</span>}
                </button>
              )}
              <div className="step-nav">
                <button
                  type="button"
                  className="step-arrow"
                  disabled={index === 0}
                  onClick={goBack}
                >
                  {tForm('back')}
                </button>
                <button
                  className="save-exit"
                  onClick={() => {
                    saveDraft(answersRef.current, index, revealedRef.current)
                    router.push('/')
                  }}
                >
                  {chrome.saveExit}
                </button>
                {index < maxIndex ? (
                  <button
                    type="button"
                    className="step-arrow"
                    onClick={goForward}
                  >
                    {tForm('forward')}
                  </button>
                ) : (
                  <span className="step-arrow-spacer" />
                )}
              </div>
            </div>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* phone, first question only: a small testimonial box at the bottom */}
      {showIntroProof && <IntroProof locale={locale as 'en' | 'ar'} variant="bottom" />}

      {/* ── create an account and pay to continue (full-screen overlay) ──── */}
      {phase === 'gate' && (
        <AssessmentGate locale={locale} answers={answers} confirming={returningPaid} paymentFailed={paymentFailed} onUnlocked={onGateUnlocked} onCoachEvent={onGateCoachEvent} />
      )}

      {/* ── reveal takeover (full-screen overlay) ───────────────────────── */}
      {phase === 'reveal' && revealMsg && (
        <div className="reveal" key={`rv-${enterKey}`}>
          <div className="reveal-inner">
            {/* <div className="reveal-spark">✦</div>  — replaced by the star map: the newly lit star, and the next one named */}
            <div className="reveal-stars">
              <ChapterStars litCount={litCount} progress={litCount} theme="dark" rippleKey={rippleKey} accent="#FFFFFF"
                youLabel={chrome.youLabel} nextLabel={revealMsg.chapter + 1 < CHAPTER_COUNT ? starShort(revealMsg.chapter + 1) : undefined} />
            </div>
            <div className="reveal-chapter">{chapterDoneLabel(revealMsg.chapter)} · {starLitLabel(revealMsg.chapter)} ✦</div>
            <h1 className="reveal-head">{revealMsg.head}</h1>
            <p className="reveal-body">{revealMsg.body}</p>
            {revealMsg.chapter + 1 < CHAPTER_COUNT && (
              <p className="reveal-next">{chrome.chapterNext}: {chapterLabel(revealMsg.chapter + 1)} · {chapterTitle(revealMsg.chapter + 1)}</p>
            )}
          </div>
          <button className="cta" data-track="assessment_continue" onClick={continueFromReveal}>
            <span>{chrome.revealCta}</span>
            <span className="cta-arrow">{arrow}</span>
          </button>
        </div>
      )}

      {/* ── finish (full-screen overlay) ────────────────────────────────── */}
      {phase === 'finish' && (
        <div className="reveal finish" key={`fn-${enterKey}`}>
          <div className="reveal-inner">
            {/* <div className="reveal-spark">✦</div>  — replaced by the finished star map */}
            <div className="reveal-stars">
              <ChapterStars litCount={CHAPTER_COUNT} progress={CHAPTER_COUNT} theme="dark" rippleKey={rippleKey} accent="#FFFFFF" />
            </div>
            <div className="reveal-chapter">{chapterDoneLabel(CHAPTER_COUNT - 1)} · {starLitLabel(CHAPTER_COUNT - 1)} ✦</div>
            <h1 className="reveal-head">{chrome.finishHead}</h1>
            <p className="reveal-body">{chrome.finishBody}</p>
            {error && <p style={{ color: '#e11d48', fontSize: 14, marginTop: 12 }}>{error}</p>}
          </div>
          <button className="cta" data-track="assessment_submit" onClick={handleSubmit} disabled={submitting}>
            {submitting && <span className="cta-spinner" aria-hidden="true" />}
            <span>{submitting ? tForm('submitting') : chrome.finishCta}</span>
            {!submitting && <span className="cta-arrow">{arrow}</span>}
          </button>
        </div>
      )}

      {/* ── returning-user modal ────────────────────────────────────────── */}
      {showExistingModal && existingResultId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" dir={dir}>
          <div className="card w-full max-w-sm p-8 space-y-4">
            <h3 className="text-lg font-extrabold text-charcoal">{chrome.welcomeTitle}</h3>
            <p className="text-sm text-charcoal/60">{retakeBlocked ? chrome.welcomeBodyBlocked : chrome.welcomeBody}</p>
            <div className="flex flex-col gap-3 pt-2">
              <button className="cta" data-track="assessment_view_previous_result" style={{ width: '100%' }} onClick={() => router.push(`/results/${existingResultId}`)}>
                {chrome.viewPrevious}
              </button>
              {!retakeBlocked && (
              <button
                className="w-full py-3 rounded-2xl border border-[var(--line-strong)] text-charcoal/70 font-medium hover:bg-lightblue transition-colors"
                onClick={() => {
                  setShowExistingModal(false)
                  doAdvance()
                }}
              >
                {chrome.retake}
              </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ── already-has-an-account modal ────────────────────────────────── */}
      {showClaimedModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" dir={dir}>
          <div className="card w-full max-w-sm p-8 space-y-4">
            <h3 className="text-lg font-extrabold text-charcoal">This email already has an account</h3>
            <p className="text-sm text-charcoal/60">Log in to view your previous results.</p>
            <div className="flex flex-col gap-3 pt-2">
              <button className="cta" data-track="assessment_login" style={{ width: '100%' }} onClick={() => router.push('/login')}>
                Log in
              </button>
              <button
                className="w-full py-3 rounded-2xl border border-[var(--line-strong)] text-charcoal/70 font-medium hover:bg-lightblue transition-colors"
                onClick={() => {
                  setShowClaimedModal(false)
                  doAdvance()
                }}
              >
                {chrome.retake}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ── resume-draft modal ───────────────────────────────────────────── */}
      {draft && !retakeBlocked && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 px-4" dir={dir}>
          <div className="card w-full max-w-sm p-8 space-y-4">
            <h3 className="text-lg font-extrabold text-charcoal">{chrome.draftTitle}</h3>
            <p className="text-sm text-charcoal/60">{chrome.draftBody}</p>
            <div className="flex flex-col gap-3 pt-2">
              <button className="cta" style={{ width: '100%' }} onClick={resumeDraft}>
                {chrome.draftContinue}
              </button>
              <button
                className="w-full py-3 rounded-2xl border border-[var(--line-strong)] text-charcoal/70 font-medium hover:bg-lightblue transition-colors"
                onClick={discardDraft}
              >
                {chrome.draftRestart}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* <CoachBubble locale={locale as 'en' | 'ar'} message={phase === 'question' ? coachMsg : null} onDismiss={dismissCoach} /> */}
      {/* At the pay step Sarah explains what the report includes, answers "is it worth it?" and helps with asking parents. */}
      {coachEnabled && phase === 'gate' && !giftChild && <CoachWidget
        locale={locale as 'en' | 'ar'} mode="gate" sessionId={getTelemetrySessionId}
        tip={gateTip} tipAutoHideMs={20000} onTipDismiss={() => { setGateTip(null); setGateTipAction(null) }}
        segment={String(answers['QO4'] ?? '')} showParentsAction={Number(answers['QO3']) < 18}
        tipAction={gateTipAction ? { label: GATE_ACTION_LABEL.parents, action: gateTipAction } : null}
        // Hint mode: she sees only what the pay screen already shows for free (top interest types and personality traits).
        getProfile={() => ({
          riasec: computeRanked(answers, 'riasec').slice(0, 3).map(r => r.dimension),
          big_five: computeRanked(answers, 'big_five').slice(0, 2).map(r => r.dimension),
        })}
        suggestions={[
          // Brief ideas 2 + 16: ready-made questions for the person's segment, answered from fixed text (no AI call).
          ...gateBubbles(answers['QO4'], answers['QO3'], hint, { name: firstName(answers['QD1']), price: gatePrice }),
          // Without scores yet these two stay as AI questions; with scores the personal bubbles C2 and C7 above replace them.
          ...(hint ? [] : [
            { en: 'What does my result say about me?', ar: 'ماذا تقول نتيجتي عني؟' },
            { en: 'Is it worth it?', ar: 'هل يستحق الدفع؟' },
          ]),
          // { en: 'What is included in the report?', ar: 'ماذا يتضمن التقرير؟' },   // replaced by the C1 bubble above
          { en: 'How do I ask my parents?', ar: 'كيف أطلب من والديّ؟' },
        ]}
      />}
      {coachEnabled && phase !== 'gate' && <CoachWidget
        locale={locale as 'en' | 'ar'} mode="assessment" sessionId={getTelemetrySessionId}
        careerChanger={answers['QO4'] === 'career_changer'}
        questionIndex={index + 1} questionTotal={total}
        getQuestion={() => {
          if (phase !== 'question' || !q || !qTextStr) return null
          const hasChoices = q.type === 'single_select' || q.type === 'multi_select' || q.type === 'forced_choice'
          return {
            text: qTextStr, type: q.type,
            options: hasChoices ? (q.options || []).slice(0, 10).map(o => (rawQ?.dynamic ? o.label : tQ(`${mid}.options.${o.value}`))) : undefined,
          }
        }}
        place={phase === 'question' ? coachSide : 'center'}
        spots={phase === 'question' ? { wide: [coachSlot, coachQuestionSlot], narrow: [] } : undefined}
        spotIndex={coachSpot}
        games={gamesEnabled} tipOffersGame={gamesEnabled && phase === 'question' && coachTipGame}
        tip={phase === 'question' ? (maxIndex === 0 ? null : coachMsg) : phase === 'reveal' ? revealTip : null}   // maxIndex 0 = first question: she stays silent
        tipAutoHideMs={phase === 'reveal' ? 0 : 20000} onTipDismiss={dismissCoach}
      />}
    </div>
  )
}

/* // tSections may throw for an unmapped key; fall back to the raw section name.
function safe(fn: () => string, fallback: string): string {
  try {
    return fn()
  } catch {
    return fallback
  }
} */

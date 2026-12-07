'use client'

// AssessmentGate: the "create an account and pay to continue" step shown inside the assessment, right after the
// Interests & Personality chapter. Step 1 is a free account (skipped when already signed in), step 2 saves the answers so
// far to that account and asks for payment. Once the account has paid access (bought, company seat, admin) it calls
// onUnlocked and the assessment carries on with the Values chapter. `confirming` is the same screen after coming back from
// the payment page: it waits for the payment to be confirmed instead of asking again.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { supabase } from '@/lib/supabase'
import {
  apiGet, apiAuthGet, apiAuthPost, startCheckout, previewDiscount, getGift, redeemGift, joinFriendInvite, getParentLinkEligibility, createParentLink,
  type DiscountPreview, type PlanCode,
} from '@/lib/api'
import { track, trackOnce } from '@/lib/analytics'
import { gateVariantFor } from '@/lib/gateVariant'
import { getAttribution } from '@/lib/attribution'
import { pushTelemetry, flush as flushTelemetry } from '@/lib/telemetry'
import { formatPrice } from '@/lib/pricing'
import { useDisplayCurrency } from '@/lib/useDisplayCurrency'
import { useLaunchActive } from '@/lib/launchPricing'
import { computeRanked } from '@/data/revealScoring'   // buildReveal no longer used here (old teaser replaced by ProfileSoFar)
import { gateHeadline, loadScriptOverrides, firstName, type GateCoachEvent } from '@/data/coachScript'
import ProfileSoFar from '@/components/ProfileSoFar'
import Logomark from '@/components/brand/Logomark'
import FriendInvitePanel from '@/components/FriendInvitePanel'
import { friendInviteOn, FRIEND_KEY, FRIEND_CONSENT_KEY } from '@/lib/friendInvite'
import GoogleButton from '@/components/GoogleButton'

type GateStatus = {
  has_access: boolean
  org_granted: boolean
  org_status: string | null
  response_id: string | null
  answers: Record<string, unknown> | null
  slots_left: number | null
  latest_completed_id: string | null
}

// The six interest types, named for a first-time reader (the reveal messages use the same dimensions).
const TYPE_INFO: Record<string, { en: [string, string]; ar: [string, string] }> = {
  realistic:    { en: ['Hands-on', 'You like practical work and making things work.'], ar: ['عملي', 'تفضّل العمل التطبيقي وجعل الأشياء تعمل.'] },
  investigative:{ en: ['Analytical', 'You like figuring things out and solving problems.'], ar: ['تحليلي', 'تحب فهم الأمور وحل المشكلات.'] },
  artistic:     { en: ['Creative', 'You like original ideas and expressing yourself.'], ar: ['إبداعي', 'تحب الأفكار الأصيلة والتعبير عن نفسك.'] },
  social:       { en: ['People-focused', 'You like helping, teaching and working with people.'], ar: ['اجتماعي', 'تحب المساعدة والتعليم والعمل مع الناس.'] },
  enterprising: { en: ['Leading', 'You like taking charge and persuading others.'], ar: ['قيادي', 'تحب المبادرة وإقناع الآخرين.'] },
  conventional: { en: ['Organised', 'You like clear structure, order and detail.'], ar: ['منظّم', 'تحب البنية الواضحة والنظام والتفاصيل.'] },
}

// The five personality traits (Big Five), in plain words.
const TRAIT_INFO: Record<string, { en: [string, string]; ar: [string, string] }> = {
  openness:          { en: ['Curious', 'You enjoy new ideas and experiences.'], ar: ['فضولي', 'تستمتع بالأفكار والتجارب الجديدة.'] },
  conscientiousness: { en: ['Dependable', 'You plan ahead and follow things through.'], ar: ['منضبط', 'تخطّط مسبقاً وتُتمّ ما تبدأه.'] },
  extraversion:      { en: ['Outgoing', 'You get energy from being around people.'], ar: ['منفتح', 'تستمد طاقتك من الناس حولك.'] },
  agreeableness:     { en: ['Cooperative', 'You value harmony and working together.'], ar: ['متعاون', 'تقدّر الانسجام والعمل المشترك.'] },
  stability:         { en: ['Steady', 'You stay calm when things get stressful.'], ar: ['متزن', 'تحافظ على هدوئك عند الضغط.'] },
}

// The real end of the launch price. Leave null until a date is decided: nothing is shown, so no false deadline appears.
// Set an ISO date to show "Launch price ends <date>", e.g. '2026-12-31T20:59:00Z'.
// (Now set in Admin > Pay to Continue; the constant below is no longer used.)
// const LAUNCH_PRICE_ENDS_AT: string | null = null

type GatePlan = Extract<PlanCode, 'pathfinder' | 'launchpad_monthly'>

const STR = {
  en: {
    checking: 'One moment…',
    accountHead: 'Save your progress',
    accountBody: 'Create a free account so your answers are kept safe. Next you unlock the rest of the assessment and your full report.',
    signupTab: 'Create account', loginTab: 'Sign in',
    name: 'Full name', email: 'Email', password: 'Password (8+ characters)',
    createBtn: 'Create account and continue', loginBtn: 'Sign in and continue',
    existing: 'You already have an account with this email. Enter your password below to log in.',
    autoHead: 'Save your progress',
    autoBody: 'We will create your free account with this email, so your answers are kept safe. After you pay we email you a link to set a password, so you can log in later.',
    autoBtn: 'Continue to payment', haveAccount: 'I already have an account', google: 'Continue with Google', or: 'or',
    payHead: 'Get your full career report: best-fit careers, AI impact and a 90-day plan',
    payBody: 'Your first chapter is saved. One payment finishes the assessment and unlocks everything below.',
    teaser: 'Your first result',
    topHead: 'Your top interests so far',
    personalityHead: 'Your personality so far',
    lockedLine: 'Your values, strengths, work style and career matches are next.',
    included: 'What is in your report',
    featured: [
      { icon: '🤖', title: 'AI impact on your paths', line: 'How AI is affecting each path.' },
      { icon: '🗓️', title: 'Your 90-day plan', line: 'Clear steps for your first three months, so you know what to do next.' },
    ],
    bullets: ['Your values, strengths and work style', 'Career matches ranked by fit', 'Your full personal report (PDF)'],
    priceNow: 'now', timeLeft: 'About 10 minutes to finish.', offerEnds: 'Launch price ends',
    exitQ: 'Not buying right now? Tell us why, one tap:', exitThanks: 'Thank you, this helps us improve.',
    exitReasons: [['too_expensive', 'Too expensive'], ['need_parents', 'Need to ask my parents'], ['not_sure_useful', 'Not sure it’s useful'], ['later', 'Will do it later']] as [string, string][],
    securePay: 'Secure payment', payMethods: ['mada', 'Apple Pay', 'STC Pay', 'Visa', 'Mastercard'],
    pathfinder: 'Pathfinder', pathfinderLine: 'Full report, yours for life',
    launchpad: 'Launchpad', launchpadLine: 'Full report + a 1:1 coaching session',
    code: 'Discount code', apply: 'Apply', codeOk: 'Code applied',
    codeSaved: 'Code saved. Your discount is applied when you continue to payment.',
    codeErrors: {
      discount_invalid: "This code isn't valid.", discount_expired: 'This code has expired.', discount_not_started: "This code isn't active yet.",
      discount_used_up: 'This code has reached its limit.', discount_already_used: "You've already used this code.",
      discount_wrong_plan: "This code doesn't apply to this plan.", discount_rate_limited: 'Too many attempts. Please try again later.',
      discount_unavailable: 'Codes are unavailable right now. Please try again.',
    } as Record<string, string>,
    agree: 'By continuing you agree to the', terms: 'terms', and: 'and', privacy: 'privacy policy',
    payBtn: 'Unlock my full report',
    giftHead: 'Your parent has already paid for your full report',
    giftBody: 'There is nothing to pay. Create your account below and your full report unlocks.',
    giftConsent: 'I understand my parent will be able to read my report through a private link.',
    giftConsentNeeded: 'Please tick the box to continue.',
    giftBtn: 'Unlock my report',
    giftWorking: 'Setting up your report…',
    parentHint: 'Under 18? Send a payment link to your parent. Your answers stay saved.',
    parentBtn: 'Ask a parent to pay', parentDone: 'Link ready. Send it to your parent. This page continues by itself once they pay.',
    confirming: 'Confirming your payment…',
    slow: 'This is taking longer than usual. If you have paid, press the button to check again.',
    checkAgain: 'Check again',
    orgUnverified: 'Your company gives you free access. Please confirm your email first, then come back to this page.',
    retake: 'Your account already holds its full report, so a new assessment is not included.',
    failedNote: "The payment didn't go through, and you haven't been charged. You can try again.",
    existingHead: 'You already have a result',
    existingBody: 'Your account already has a finished assessment. Open it to unlock your full report. No need to answer the questions again.',
    existingBtn: 'Open my result',
    error: 'Something went wrong. Please try again.',
    fillAccount: 'Please fill in your account details above.',
  },
  ar: {
    checking: 'لحظة…',
    accountHead: 'احفظ تقدّمك',
    accountBody: 'أنشئ حساباً مجانياً لنحفظ إجاباتك. بعدها تفتح بقية التقييم وتقريرك الكامل.',
    signupTab: 'إنشاء حساب', loginTab: 'تسجيل الدخول',
    name: 'الاسم الكامل', email: 'البريد الإلكتروني', password: 'كلمة المرور (8 أحرف أو أكثر)',
    createBtn: 'أنشئ الحساب وتابع', loginBtn: 'سجّل الدخول وتابع',
    existing: 'لديك حساب بهذا البريد. أدخل كلمة المرور لتسجيل الدخول.',
    autoHead: 'احفظ تقدّمك',
    autoBody: 'سننشئ لك حساباً مجانياً بهذا البريد لنحفظ إجاباتك. بعد الدفع نرسل لك رابطاً لتعيين كلمة مرور لتسجّل الدخول لاحقاً.',
    autoBtn: 'تابع إلى الدفع', haveAccount: 'لدي حساب بالفعل', google: 'المتابعة عبر Google', or: 'أو',
    payHead: 'تقريرك المهني الكامل: المسارات الأنسب لك، وتأثير الذكاء الاصطناعي عليها، وخطة 90 يوم',
    payBody: 'حفظنا إجاباتك في الفصل الأول. بدفعة واحدة تكمل التقييم ويصلك تقريرك كاملاً.',
    teaser: 'نتيجتك الأولى',
    topHead: 'أبرز ميولك إلى الآن',
    personalityHead: 'شخصيتك إلى الآن',
    lockedLine: 'قيمك ونقاط قوتك وأسلوبك في العمل والمسارات المناسبة لك تجدها في التقرير الكامل.',
    included: 'ماذا يتضمن تقريرك',
    featured: [
      { icon: '🤖', title: 'تأثير الذكاء الاصطناعي على مساراتك', line: 'كيف يؤثر الذكاء الاصطناعي على كل مسار.' },
      { icon: '🗓️', title: 'خطتك لـ 90 يوم', line: 'خطوات واضحة لأول ثلاثة أشهر، تعرف منها ماذا تفعل بعد التقرير.' },
    ],
    bullets: ['قيمك ونقاط قوتك وأسلوبك في العمل', 'المسارات المهنية الأنسب لك، مرتبة حسب التوافق', 'تقريرك الكامل بصيغة PDF تحتفظ به'],
    priceNow: 'الآن', timeLeft: 'يبقى نحو 10 دقائق لإنهاء التقييم.', offerEnds: 'ينتهي سعر الإطلاق في',
    exitQ: 'لن تشتري الآن؟ أخبرنا لماذا بنقرة واحدة:', exitThanks: 'شكراً لك، هذا يساعدنا على التحسين.',
    exitReasons: [['too_expensive', 'السعر مرتفع'], ['need_parents', 'أحتاج إلى سؤال والديّ'], ['not_sure_useful', 'لست متأكداً من فائدته'], ['later', 'سأكمل لاحقاً']] as [string, string][],
    securePay: 'دفع آمن', payMethods: ['mada', 'Apple Pay', 'STC Pay', 'Visa', 'Mastercard'],
    pathfinder: 'مرشد المسار', pathfinderLine: 'التقرير الكامل، يبقى لك دائماً',
    launchpad: 'منصة الانطلاق', launchpadLine: 'التقرير الكامل + جلسة تدريب فردية معك',
    code: 'كود الخصم', apply: 'تفعيل', codeOk: 'تم تفعيل الكود',
    codeSaved: 'تم حفظ الكود. سيتم تطبيق الخصم عند المتابعة إلى الدفع.',
    codeErrors: {
      discount_invalid: 'هذا الكود غير صالح.', discount_expired: 'انتهت صلاحية هذا الكود.', discount_not_started: 'هذا الكود غير مفعّل بعد.',
      discount_used_up: 'تم استنفاد عدد مرات استخدام هذا الكود.', discount_already_used: 'لقد استخدمت هذا الكود من قبل.',
      discount_wrong_plan: 'هذا الكود لا ينطبق على هذه الباقة.', discount_rate_limited: 'محاولات كثيرة. حاول لاحقاً.',
      discount_unavailable: 'الأكواد غير متاحة حالياً. حاول مرة أخرى.',
    } as Record<string, string>,
    agree: 'بمتابعتك فأنت توافق على', terms: 'الشروط والأحكام', and: 'و', privacy: 'سياسة الخصوصية',
    payBtn: 'افتح تقريري الكامل',
    giftHead: 'والدك دفع لك تقريرك الكامل',
    giftBody: 'لا يوجد شيء تدفعه. أنشئ حسابك أدناه ويُفتح تقريرك الكامل.',
    giftConsent: 'أفهم أن والدي سيستطيع قراءة تقريري عبر رابط خاص.',
    giftConsentNeeded: 'يرجى تحديد المربع للمتابعة.',
    giftBtn: 'افتح تقريري',
    giftWorking: 'نجهّز تقريرك…',
    parentHint: 'عمرك أقل من 18؟ أرسل رابط الدفع لولي أمرك، وإجاباتك تبقى محفوظة.',
    parentBtn: 'أرسل رابط الدفع لولي أمرك', parentDone: 'الرابط جاهز، أرسله لولي أمرك. وتكمل هذه الصفحة تلقائياً بمجرد أن يدفع.',
    confirming: 'جارٍ التأكد من الدفع…',
    slow: 'تأخر الأمر أكثر من المعتاد. إذا كنت قد دفعت، اضغط الزر للتحقق مرة أخرى.',
    checkAgain: 'تحقق مرة أخرى',
    orgUnverified: 'شركتك تمنحك وصولاً مجانياً. يرجى تأكيد بريدك الإلكتروني أولاً ثم العودة إلى هذه الصفحة.',
    retake: 'حسابك يحتوي بالفعل على تقريره الكامل، لذا لا يشمل تقييماً جديداً.',
    failedNote: 'لم تكتمل عملية الدفع ولم يُخصم أي مبلغ. يمكنك المحاولة مرة أخرى.',
    existingHead: 'لديك نتيجة بالفعل',
    existingBody: 'حسابك يحتوي على تقييم مكتمل. افتحه لتفتح تقريرك الكامل، ولا حاجة لإعادة الإجابة عن الأسئلة.',
    existingBtn: 'افتح نتيجتي',
    error: 'حدث خطأ. حاول مرة أخرى.',
    fillAccount: 'يرجى إكمال بيانات حسابك أعلاه.',
  },
} as const

const POLL_MS = 3000
const PARENT_POLL_MS = 8000   // waiting for a parent to pay
const POLL_MAX = 20   // about a minute, then offer a manual "check again"

// An account made here has a random password nobody sees. Once the payment goes through we email a "set your password"
// link (the same one as Forgot password). The address is kept in this browser until then, because the person leaves for the
// payment page and the gate is mounted again when they come back.
const AUTO_ACCOUNT_KEY = 'assessment:autoAccount'

// Paid orders confirmed within this window count as "the purchase the buyer just came back from" (same rule as the dashboard).
const RECENT_PURCHASE_MS = 60 * 60 * 1000
const PAID_STATUSES = ['paid', 'captured', 'succeeded', 'success', 'completed']
type GateTransaction = { order_ref: string; amount: number; currency: string; status: string; created_at: string }

function randomPassword(): string {
  const bytes = new Uint8Array(24)
  crypto.getRandomValues(bytes)
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

// Pay-screen wording for adults (see gateVariantFor): about finding the right next role, not choosing a major.
// Only the lines listed here differ from STR; everything else is shared.
const ADULT_STR = {
  en: {
    payHead: 'Find the right next role: your full career report with best-fit roles, AI impact and a 90-day plan',
    payBody: 'Your first chapter is saved. One payment finishes the assessment and shows you where to go next.',
    lockedLine: 'Your values, strengths, work style and best-fit roles are next.',
    bullets: ['Your values, strengths and work style', 'Roles that suit you, ranked by fit', 'Your full personal report (PDF)'],
  },
  ar: {
    payHead: 'اعثر على وظيفتك القادمة المناسبة: تقريرك المهني الكامل بأنسب الوظائف لك، وتأثير الذكاء الاصطناعي عليها، وخطة 90 يوم',
    payBody: 'حفظنا إجاباتك في الفصل الأول. بدفعة واحدة تكمل التقييم وتعرف وجهتك المهنية القادمة.',
    lockedLine: 'قيمك ونقاط قوتك وأسلوبك في العمل والوظائف الأنسب لك تجدها في التقرير الكامل.',
    bullets: ['قيمك ونقاط قوتك وأسلوبك في العمل', 'الوظائف الأنسب لك، مرتبة حسب التوافق', 'تقريرك الكامل بصيغة PDF تحتفظ به'],
  },
}

export default function AssessmentGate({ locale, answers, confirming = false, paymentFailed = false, onUnlocked, onCoachEvent }: {
  locale: string
  answers: Record<string, unknown>
  confirming?: boolean   // back from the payment page: wait for the payment to be confirmed
  paymentFailed?: boolean   // back from the payment page and it did not go through
  onUnlocked: (serverAnswers: Record<string, unknown> | null) => void
  // Lets the coach react to what the person does here (exit reason chosen, or 20 seconds with no action)
  onCoachEvent?: (e: GateCoachEvent) => void
}) {
  const strLang = locale === 'ar' ? 'ar' : 'en'
  const gateVariant = gateVariantFor(answers)
  const base = STR[strLang]
  // Memoised: a fresh object every render would re-create the callbacks below that depend on `s`.
  const s = useMemo(() => gateVariant === 'adult'
    ? { ...base, ...ADULT_STR[strLang], exitReasons: base.exitReasons.filter(([k]) => k !== 'need_parents') }   // adults have no parents to ask
    : base, [gateVariant, base, strLang])
  const dir = locale === 'ar' ? 'rtl' : 'ltr'
  const headline = gateHeadline(answers['QO4'], answers['QO3'], locale === 'ar' ? 'ar' : 'en')
  const currency = useDisplayCurrency()
  const launchOn = useLaunchActive()

  const [step, setStep] = useState<'checking' | 'account' | 'pay' | 'existing'>('checking')
  const [mode, setMode] = useState<'signup' | 'login'>(confirming ? 'login' : 'signup')   // someone who already paid has an account
  const [existingId, setExistingId] = useState<string | null>(null)
  const [name, setName] = useState(String(answers.QD1 ?? ''))
  const [email, setEmail] = useState(String(answers.QD2 ?? ''))
  const [password, setPassword] = useState('')
  // New people with a name and email already given skip the password form: one tap creates the account (see submitAuto).
  const [auto, setAuto] = useState(!confirming && String(answers.QD1 ?? '').trim().length > 0 && /\S+@\S+\.\S+/.test(String(answers.QD2 ?? '')))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [orgUnverified, setOrgUnverified] = useState(false)

  const [plan, setPlan] = useState<GatePlan>('pathfinder')
  const [codeInput, setCodeInput] = useState('')
  const [applied, setApplied] = useState<{ code: string; preview: DiscountPreview } | null>(null)
  const [codeError, setCodeError] = useState('')
  const [codeSaved, setCodeSaved] = useState(false)   // guest typed a code: it is checked after the account is made, in pay()
  // Terms are now accepted by continuing (notice under the button), so the pay button is active from the start.
  const [agreed] = useState(true)
  // const [agreed, setAgreed] = useState(false)
  const [canAskParent, setCanAskParent] = useState(false)
  const [parentLink, setParentLink] = useState('')
  const [slow, setSlow] = useState(false)
  // The coach lines and the pay headline can be edited in Admin: read them once, then draw again.
  const [, setScriptLoaded] = useState(false)
  useEffect(() => { loadScriptOverrides().then(() => setScriptLoaded(true)) }, [])
  // A parent already paid (the child opened the link the parent sent): nothing to buy, the child agrees and unlocks.
  const [gift, setGift] = useState<string | null>(null)
  const [giftConsent, setGiftConsent] = useState(false)
  // 'pending' = consent given on the link page, waiting for the gate to be ready; 'running' = hiding the gate while it works; 'off' = show the normal screen.
  const [friendOn, setFriendOn] = useState(false)
  // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the switch and the URL once on the client
  useEffect(() => { setFriendOn(friendInviteOn()) }, [])
  const [giftAuto, setGiftAuto] = useState<'off' | 'pending' | 'running'>('off')
  useEffect(() => {
    let token: string | null = null
    try { token = window.localStorage.getItem('etijahi:gift') } catch { /* no storage: normal gate */ }
    if (!token) return
    getGift(token).then(g => {
      if (g.status === 'paid') {
        setGift(token)
        // The child already agreed on the link page: no gate screen, the account and the unlock happen on their own.
        let agreed = false
        try { agreed = window.localStorage.getItem('etijahi:gift-consent') === token } catch { /* ignore */ }
        if (agreed) { setGiftConsent(true); setGiftAuto('pending') }
      } else { try { window.localStorage.removeItem('etijahi:gift') } catch { /* ignore */ } }
    }).catch(() => { try { window.localStorage.removeItem('etijahi:gift') } catch { /* ignore */ } })
  }, [])

  // Latest props kept in refs so the polling below is not restarted every time the form re-renders.
  const unlockedRef = useRef(false)
  const scrollRef = useRef<HTMLDivElement>(null)
  const answersRef = useRef(answers)
  const onUnlockedRef = useRef(onUnlocked)
  useEffect(() => { answersRef.current = answers; onUnlockedRef.current = onUnlocked })

  const unlock = useCallback((serverAnswers: Record<string, unknown> | null) => {
    if (unlockedRef.current) return
    unlockedRef.current = true
    track('assessment_gate_unlocked', { lang: locale })
    // Paid from the gate: tell Tag Manager with the same `report_purchase` event (and once-per-order key) the dashboard uses,
    // so a buyer who comes back here instead of to the dashboard is still counted, and nobody is counted twice.
    apiAuthGet<GateTransaction[]>('/billing/transaction').then(rows => {
      const att = getAttribution() ?? {}
      rows
        .filter(txn => PAID_STATUSES.includes(txn.status.toLowerCase()) && Date.now() - new Date(txn.created_at).getTime() < RECENT_PURCHASE_MS)
        .forEach(txn => trackOnce(`purchase:${txn.order_ref}`, 'report_purchase', {
          value: txn.amount, currency: txn.currency, transaction_id: txn.order_ref, event_id: txn.order_ref,
          utm_source: att.utm_source, utm_medium: att.utm_medium, utm_campaign: att.utm_campaign, utm_term: att.utm_term, gclid: att.gclid,
        }, 'local'))
    }).catch(() => { /* tracking must never block the unlock */ })
    // An account made here (random password) gets its "set your password" email now that the payment is confirmed.
    try {
      const made = window.localStorage.getItem(AUTO_ACCOUNT_KEY)
      if (made) {
        window.localStorage.removeItem(AUTO_ACCOUNT_KEY)
        // only for the account that was made here: someone else's account unlocking in this browser gets nothing
        supabase.auth.getSession().then(({ data: { session } }) => {
          if (session?.user.email?.toLowerCase() === made.toLowerCase()) {
            return supabase.auth.resetPasswordForEmail(made, { redirectTo: `https://myetijahi.com/${locale}/reset-password` })
          }
        }).catch(() => {})
      }
    } catch { /* storage unavailable: they can still use Forgot password */ }
    onUnlockedRef.current(serverAnswers)
  }, [locale])

  // Is the account allowed to go on? Unlocks and returns the status when it is, otherwise returns null.
  const checkAccess = useCallback(async (): Promise<GateStatus | null> => {
    const status = await apiAuthGet<GateStatus>('/assessment/gate')
    setOrgUnverified(status.org_status === 'unverified')
    if (status.has_access) { unlock(status.answers); return null }
    return status
  }, [unlock])

  // Saves the answers so far to the account (checkout needs a saved assessment), then asks whether it may go on.
  const afterSignedIn = useCallback(async (): Promise<boolean> => {
    setError('')
    const a = answersRef.current
    // A friend who opened an invite and agreed on its page joins it now that they have an account (best-effort, never blocks the gate).
    try {
      const ft = window.localStorage.getItem(FRIEND_KEY)
      if (ft && window.localStorage.getItem(FRIEND_CONSENT_KEY) === ft) {
        joinFriendInvite(ft, true).then(() => track('friend_completed', { lang: locale })).catch(() => {})
        window.localStorage.removeItem(FRIEND_KEY); window.localStorage.removeItem(FRIEND_CONSENT_KEY)
      }
    } catch { /* storage unavailable: no comparison */ }
    try {
      // Ask first: someone who can already go on (paid, company seat, admin) needs nothing saved here.
      // A child holding a parent's paid link: use that link first (pay() redeems it and then checks access), so the parent's
      // payment is the one applied and the parent gets the report link, rather than a company seat or earlier access.
      // Only a link the server still calls paid (not used, not expired) counts, so a stale one never holds back someone with access.
      let giftWaiting = false
      try {
        const gt = window.localStorage.getItem('etijahi:gift')
        if (gt) giftWaiting = (await getGift(gt)).status === 'paid'
      } catch { /* no storage, or the link is gone: normal gate */ }
      // previous: const status = await checkAccess()
      const status = giftWaiting ? null : await checkAccess()
      if (unlockedRef.current) return false
      // A finished result already on the account is unlocked by paying for it: point there rather than selling a second one.
      if (!confirming && status?.latest_completed_id) {
        setExistingId(status.latest_completed_id)
        setStep('existing')
        return false
      }
      // Coming back from the payment page the answers may not be loaded yet: never overwrite the saved copy with nothing.
      if (!confirming && Object.keys(a).length > 0) {
        await apiAuthPost('/assessment/partial', {
          full_name: a.QD1 ?? null,
          email: String(a.QD2 ?? email).trim(),
          country: a.QO1 ?? null,
          nationality: a.QO2 ?? null,
          age: Number.isFinite(Number(a.QO3)) && Number(a.QO3) >= 10 ? Number(a.QO3) : null,
          current_stage: a.QO4 ?? null,
          answers: a,
          locale,
        })
      }
      setStep('pay')
      trackOnce(`assessment_gate_viewed:${confirming ? 'back' : 'first'}`, 'assessment_gate_viewed', { lang: locale })
      return true
    } catch (e: unknown) {
      setError(e instanceof Error && e.message === 'retake_not_included' ? s.retake : s.error)
      if (!unlockedRef.current) setStep('pay')
      return false
    }
  }, [confirming, checkAccess, email, locale, s])

  // On open: already signed in -> straight to saving and checking; otherwise ask for an account first.
  useEffect(() => {
    let cancelled = false
    supabase.auth.getSession().then(({ data: { session } }) => {
      if (cancelled) return
      if (session) afterSignedIn()
      else {
        setStep('account')
        if (!confirming) trackOnce('assessment_gate_viewed:first', 'assessment_gate_viewed', { lang: locale })   // the pay page is what they see now
      }
    }).catch(() => { if (!cancelled) setStep('account') })
    return () => { cancelled = true }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- runs once on open
  }, [])

  // On a phone the account form is taller than the screen: start each step at the top, not wherever the last one was scrolled to.
  useEffect(() => { scrollRef.current?.scrollTo({ top: 0 }) }, [step])

  // Can this account get a payment link for a parent to pay (under-18 buyers)?
  useEffect(() => {
    if (step !== 'pay') return
    getParentLinkEligibility().then(r => setCanAskParent(r.eligible)).catch(() => {})
  }, [step])

  // While waiting for a payment (coming back from the shop, or a parent paying), check every few seconds.
  useEffect(() => {
    if (step !== 'pay' || !(confirming || parentLink)) return
    let tries = 0
    // A parent can take hours to pay: keep checking (slowly) for as long as this page stays open, instead of giving up after a minute.
    const waitingForParent = !confirming
    const id = window.setInterval(async () => {
      tries += 1
      try { await checkAccess(); if (unlockedRef.current) window.clearInterval(id) } catch { /* try again on the next tick */ }
      if (!waitingForParent && tries >= POLL_MAX) { window.clearInterval(id); setSlow(true) }
    }, waitingForParent ? PARENT_POLL_MS : POLL_MS)
    return () => window.clearInterval(id)
  }, [step, confirming, parentLink, checkAccess])

//   // (replaced by createAccount below: the account is now made when they press the pay button)
//   // One tap: create the account with a random password and go straight to payment.
//   async function submitAuto(e: React.FormEvent) {
//     e.preventDefault()
//     if (busy) return
//     setBusy(true); setError('')
//     try {
//       const { data, error: err } = await supabase.auth.signUp({
//         email: email.trim(), password: randomPassword(),
//         options: { data: { full_name: name.trim() }, emailRedirectTo: `https://myetijahi.com/${locale}/assessment` },
//       })
//       if (err) { setError(err.message); return }
//       // No session back means the address already has an account: send them to sign in instead.
//       if (!data.session) { setError(s.existing); setAuto(false); setMode('login'); return }
//       try { window.localStorage.setItem(AUTO_ACCOUNT_KEY, email.trim()) } catch { /* ignore */ }
//       track('assessment_account_created', { lang: locale, auto: true })
//       await afterSignedIn()
//     } catch {
//       setError(s.error)
//     } finally {
//       setBusy(false)
//     }
//   }

  // Google instead of an email account. It leaves the page and comes back to the assessment, where the saved draft puts
  // the person on the gate again (assessment:atGate) and the signed-in session carries on to payment.
  async function withGoogle() {
    setError('')
    try { window.localStorage.setItem('assessment:atGate', '1') } catch { /* best-effort */ }
    const { error: err } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: { redirectTo: `${window.location.origin}/${locale}/assessment` },
    })
    if (err) setError(err.message)
  }

  // Makes (or signs in to) the account from the details on the page, saves the answers, and says whether checkout may go on.
  async function createAccount(): Promise<boolean> {
    if (auto) {
      const { data, error: err } = await supabase.auth.signUp({
        email: email.trim(), password: randomPassword(),
        options: { data: { full_name: name.trim() }, emailRedirectTo: `https://myetijahi.com/${locale}/assessment` },
      })
      if (err) { setError(err.message); return false }
      // No session back means the address already has an account: send them to sign in instead.
      if (!data.session) { setError(s.existing); setAuto(false); setMode('login'); return false }
      try { window.localStorage.setItem(AUTO_ACCOUNT_KEY, email.trim()) } catch { /* ignore */ }
      track('assessment_account_created', { lang: locale, auto: true })
    } else if (mode === 'signup') {
      const { data, error: err } = await supabase.auth.signUp({
        email: email.trim(), password,
        options: { data: { full_name: name.trim() }, emailRedirectTo: `https://myetijahi.com/${locale}/assessment` },
      })
      // The email already has an account: sign in with the password typed instead of refusing.
      const exists = (err && /already|registered|exists/i.test(err.message)) || (!err && !data.session && data.user?.identities?.length === 0)
      if (exists) {
        const { error: inErr } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
        if (inErr) { setError(s.existing); setMode('login'); return false }
        await apiAuthPost('/assessment/link-by-email', {}).catch(() => {})
        return afterSignedIn()
      }
      if (err) { setError(err.message); return false }
      // No session back means the address already has an account: send them to sign in instead.
      if (!data.session) { setError(s.existing); setMode('login'); return false }
      track('assessment_account_created', { lang: locale })
    } else {
      const { error: err } = await supabase.auth.signInWithPassword({ email: email.trim(), password })
      if (err) { setError(err.message); return false }
      await apiAuthPost('/assessment/link-by-email', {}).catch(() => {})
    }
    return afterSignedIn()
  }

  const accountReady = () =>
    /\S+@\S+\.\S+/.test(email) && (auto || (password.length >= 8 && (mode === 'login' || name.trim().length > 0)))

  // Only the "back from the payment page" sign-in form still submits on its own.
  async function submitAccount(e: React.FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true); setError('')
    try { await createAccount() } catch { setError(s.error) } finally { setBusy(false) }
  }

  function choosePlan(p: GatePlan) {
    setPlan(p); setApplied(null); setCodeError('')
  }

  async function applyCode() {
    if (!codeInput.trim()) return
    // Not signed in yet: the preview needs a login, so don't call it (that used to show 'isn't valid'). pay() checks the code after account creation.
    if (step === 'account') { setApplied(null); setCodeError(''); setCodeSaved(true); return }
    setBusy(true); setCodeError(''); setCodeSaved(false)
    try {
      const code = codeInput.trim().toUpperCase()
      setApplied({ code, preview: await previewDiscount(plan, code) })
    } catch (e: unknown) {
      setApplied(null)
      setCodeError(s.codeErrors[e instanceof Error ? e.message : ''] ?? s.codeErrors.discount_invalid)
    } finally { setBusy(false) }
  }

  async function pay(consented = false) {
    if (!agreed || busy) return
    if (gift && !giftConsent && !consented) { setError(s.giftConsentNeeded); return }   // before anything is created
    if (step === 'account' && !accountReady()) { setError(s.fillAccount); return }
    setBusy(true); setError('')
    track('report_checkout_click', { plan_code: plan, discount_code: applied?.code ?? undefined, from: 'assessment_gate' })
    pushTelemetry({ event_type: 'gate_pay_click', payload: { plan_code: plan, gate_variant: gateVariant } }); flushTelemetry()
    try {
      // Not signed in yet: make the account first (this also saves the answers), then go straight on to payment.
      if (step === 'account' && !(await createAccount())) { setBusy(false); return }
      if (gift) {
        await redeemGift(gift, true)
        try { window.localStorage.removeItem('etijahi:gift') } catch { /* ignore */ }
        track('parent_gift_redeemed', { lang: locale })
        await checkAccess()
        if (!unlockedRef.current) { setBusy(false); setError(s.error) }
        return
      }
      // A code typed but never applied is checked now, so a wrong one stops here instead of being dropped silently.
      let code = applied?.code
      const typed = codeInput.trim().toUpperCase()
      if (typed && typed !== code) {
        try {
          setApplied({ code: typed, preview: await previewDiscount(plan, typed) })
          code = typed
        } catch (e: unknown) {
          setApplied(null); setBusy(false)
          setCodeError(s.codeErrors[e instanceof Error ? e.message : ''] ?? s.codeErrors.discount_invalid)
          return
        }
      } else if (!typed) code = undefined
      const { checkout_url } = await startCheckout(plan, code, 'assessment')
      // Remember the buyer left from the gate, so coming back by any route lands on the gate and not mid-assessment.
      try { window.localStorage.setItem('assessment:atGate', '1') } catch { /* best-effort */ }
      window.location.href = checkout_url
    } catch (e: unknown) {
      setBusy(false)
      setError(e instanceof Error && s.codeErrors[e.message] ? s.codeErrors[e.message] : s.error)
    }
  }

  // Parent already paid and the child already has a finished assessment: redeem it here, then open the report.
  async function redeemOnExisting() {
    if (!gift || busy) return
    if (!giftConsent) { setError(s.giftConsentNeeded); return }
    setBusy(true); setError('')
    try {
      await redeemGift(gift, true)
      try { window.localStorage.removeItem('etijahi:gift') } catch { /* ignore */ }
      track('parent_gift_redeemed', { lang: locale, existing: true })
      window.location.href = `/${locale}/results/${existingId}`
    } catch { setBusy(false); setError(s.error) }
  }

  // The coach's buttons ("Unlock the full report", "Send to my parents") ask this screen to act (see CoachWidget.gateAction).
  const askParentRef = useRef<() => void>(() => {})
  useEffect(() => {
    const onAction = (e: Event) => {
      const action = (e as CustomEvent<string>).detail
      if (action === 'unlock') document.querySelector('[data-track=assessment_gate_pay]')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      else if (action === 'parents') askParentRef.current()
    }
    window.addEventListener('etijahi:gate-action', onAction)
    return () => window.removeEventListener('etijahi:gate-action', onAction)
  }, [])

  // The invite needs an account: someone still on the account form gets theirs made first, exactly as the parent button does.
  async function ensureAccountForFriend(): Promise<boolean> {
    if (step !== 'account') return true
    if (!accountReady()) { setError(s.fillAccount); return false }
    return createAccount()
  }

  async function askParent() {
    track('parent_button_click', { from: 'assessment_gate', plan_code: plan })   // brief event list
    if (step === 'account' && !accountReady()) { setError(s.fillAccount); return }
    setBusy(true); setError('')
    try {
      if (step === 'account' && !(await createAccount())) return
      const { url } = await createParentLink(plan)
      setParentLink(url)
      if (typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        try { await navigator.share({ url, title: 'Etijahi' }) } catch { /* cancelled: the link is still shown below */ }
      } else {
        try { await navigator.clipboard.writeText(url) } catch { /* shown below to copy by hand */ }
      }
    } catch { setError(s.error) }
    finally { setBusy(false) }
  }
  useEffect(() => { askParentRef.current = askParent })

  async function checkAgain() {
    setSlow(false)
    try { await checkAccess(); if (!unlockedRef.current) setSlow(true) } catch { setSlow(true) }
  }

  // const reveal = buildReveal(answers, 'riasec', locale)   // was used by the old teaser
  // The three strongest interest types from chapter 1 (scores run 1 to 6), shown as bars.
  const topTypes = computeRanked(answers, 'riasec').filter(r => TYPE_INFO[r.dimension]).slice(0, 3)
  const traits = computeRanked(answers, 'big_five').filter(r => TRAIT_INFO[r.dimension]).slice(0, 2)
  const lang = locale === 'ar' ? 'ar' : 'en'
  const price = (key: 'pathfinder' | 'launchpad') => formatPrice(key, currency, locale)
  const standardPrice = (key: 'pathfinder' | 'launchpad') => formatPrice(key === 'pathfinder' ? 'pathfinder_standard' : 'launchpad_standard', currency, locale)
  // Evaluated once on mount (not during render); an end date that has already passed shows nothing.
  // const [launchEndsDate] = useState(() => (LAUNCH_PRICE_ENDS_AT && new Date(LAUNCH_PRICE_ENDS_AT).getTime() > Date.now() ? new Date(LAUNCH_PRICE_ENDS_AT) : null))
  // The end date now comes from Admin (Pay to Continue tab); nothing shows until one is saved.
  const [launchEndsAt, setLaunchEndsAt] = useState<string | null>(null)
  useEffect(() => {
    // a date that has already passed is treated as no date, so nothing is shown
    apiGet<{ ends_at: string | null }>('/launch-offer-config')
      .then(r => setLaunchEndsAt(r.ends_at && new Date(r.ends_at).getTime() > Date.now() ? r.ends_at : null))
      .catch(() => {})
  }, [])
  const launchEndsDate = launchEndsAt ? new Date(launchEndsAt) : null
  const launchEndsLabel = launchEndsDate ? launchEndsDate.toLocaleDateString(locale === 'ar' ? 'ar' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) : null
  // One-tap "why not now?" answer (latest answer per browser session counts). Also offered when the mouse leaves the page on desktop.
  const onCoachEventRef = useRef(onCoachEvent)
  useEffect(() => { onCoachEventRef.current = onCoachEvent })
  // 2-B6: 20 seconds on the pay screen with no action (a tap, key press, scroll or touch) -> the coach asks once.
  useEffect(() => {
    if ((step !== 'pay' && step !== 'account') || confirming) return
    const fire = () => onCoachEventRef.current?.({ type: 'idle' })
    const t = window.setTimeout(() => { stop(); fire() }, 20000)
    const stop = () => { window.clearTimeout(t); ['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => window.removeEventListener(ev, stop, true)) }
    ;['pointerdown', 'keydown', 'scroll', 'touchstart'].forEach(ev => window.addEventListener(ev, stop, true))
    return stop
  }, [step, confirming])
  const [exitAnswered, setExitAnswered] = useState(false)
  const [exitOpen, setExitOpen] = useState(false)
  const exitShown = useRef(false)
  const sendExitReason = (reason: string) => {
    pushTelemetry({ event_type: 'gate_exit_reason', payload: { reason } }); flushTelemetry()
    setExitAnswered(true)
    onCoachEventRef.current?.({ type: 'exit_reason', reason })
    setTimeout(() => setExitOpen(false), 1200)
  }
  useEffect(() => {
    if ((step !== 'pay' && step !== 'account') || confirming || exitAnswered) return
    const onLeave = (e: MouseEvent) => {
      if (e.clientY > 0 || exitShown.current || window.innerWidth < 900) return
      exitShown.current = true; setExitOpen(true)
    }
    document.addEventListener('mouseleave', onLeave)
    return () => document.removeEventListener('mouseleave', onLeave)
  }, [step, confirming, exitAnswered])
  const exitChips = (
    exitAnswered ? <p className="text-xs text-green-700">{s.exitThanks}</p> : (
      <div className="space-y-2">
        <p className="text-xs text-charcoal/70">{s.exitQ}</p>
        <div className="flex flex-wrap gap-2">
          {s.exitReasons.map(([k, label]) => (
            <button key={k} type="button" onClick={() => sendExitReason(k)} data-track="assessment_gate_exit_reason"
              className="min-h-[40px] px-3 rounded-full border border-[var(--line-strong)] text-xs font-medium text-charcoal hover:border-primary">{label}</button>
          ))}
        </div>
      </div>
    )
  )
  // Consent given on the link page: run the unlock as soon as the gate is ready, and only show the normal screen if it needs the child.
  useEffect(() => {
    if (giftAuto !== 'pending' || !gift || busy || (step !== 'account' && step !== 'pay')) return
    // eslint-disable-next-line react-hooks/set-state-in-effect -- starts the one-time automatic unlock
    setGiftAuto('running')
    pay(true).finally(() => { if (!unlockedRef.current) setGiftAuto('off') })
    // eslint-disable-next-line react-hooks/exhaustive-deps -- starts once, when the gate has decided what step it is on
  }, [giftAuto, gift, step, busy])

  // 16px text: below that iPhones zoom the page in when a field is tapped.
  const inputCls = 'w-full min-w-0 rounded-xl border border-[var(--line-strong)] px-3 py-3 text-base text-charcoal bg-white'

  // The pay screen uses the whole width on a laptop (profile on one side, payment on the other) and stacks on a phone.
  // The other steps (sign-in, "already have a result", waiting for payment) stay as a narrow centred card.
  const wide = giftAuto === 'off' && (step === 'pay' || (step === 'account' && !confirming))

  return (
    <div ref={scrollRef} className="fixed inset-0 z-50 brand-surface overflow-y-auto overscroll-contain" dir={dir} lang={locale}>
      <div className={`min-h-full flex justify-center px-4 pt-8 pb-[max(2rem,env(safe-area-inset-bottom))] ${wide ? 'items-start lg:px-10 lg:pt-10' : 'items-center'}`}>
        <div className={`card p-5 sm:p-6 w-full max-w-md ${wide ? 'lg:max-w-6xl lg:p-8' : ''}`}>
          <div className="mb-5 flex items-center gap-3">
            <Logomark size={34} />
            <p className="text-xs text-charcoal/40">Etijahi · إتجاهي</p>
          </div>

          {(step === 'checking' || giftAuto === 'pending' || giftAuto === 'running') && <p className="text-sm text-charcoal/60">{giftAuto === 'off' ? s.checking : s.giftWorking}</p>}

          {/* Old one-tap account page (now part of the pay page, see createAccount):
          {step === 'account' && auto && (
            <form onSubmit={submitAuto} className="space-y-4">
              <div>
                <h2 className="text-xl font-extrabold text-charcoal">{s.autoHead}</h2>
                <p className="mt-1 text-sm text-charcoal/60">{s.autoBody}</p>
              </div>
              <div>
                <label className="block text-sm font-medium text-charcoal/70 mb-1">{s.email}</label>
                <input type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" dir="ltr" />
              </div>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <button type="submit" disabled={busy} data-track="assessment_gate_account_auto"
                className="w-full px-4 py-3 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-50">
                {busy ? '…' : s.autoBtn}
              </button>
              <div className="flex items-center gap-3 text-xs text-charcoal/40"><span className="flex-1 h-px bg-[var(--line)]" />{s.or}<span className="flex-1 h-px bg-[var(--line)]" /></div>
              {/* was: <button onClick={withGoogle}> {s.google} </button> (redirect via supabase.co) * /}
              <GoogleButton onDone={afterSignedIn} onError={setError} tracking="assessment_gate_google" />
              <button type="button" onClick={() => { setAuto(false); setMode('login'); setError('') }}
                className="w-full min-h-[44px] text-sm text-primary underline">
                {s.haveAccount}
              </button>
            </form>
          )}

          */}

          {giftAuto === 'off' && step === 'account' && confirming && (
            <form onSubmit={submitAccount} className="space-y-4">
              <div>
                <h2 className="text-xl font-extrabold text-charcoal">{s.accountHead}</h2>
                <p className="mt-1 text-sm text-charcoal/60">{s.accountBody}</p>
              </div>
              <div className="flex gap-2 text-sm">
                {(['signup', 'login'] as const).map(m => (
                  <button key={m} type="button" onClick={() => { setMode(m); setError('') }}
                    className={`flex-1 min-h-[44px] px-3 rounded-lg border ${mode === m ? 'bg-primary text-white border-primary' : 'border-[var(--line-strong)] text-charcoal/70'}`}>
                    {m === 'signup' ? s.signupTab : s.loginTab}
                  </button>
                ))}
              </div>
              {mode === 'signup' && (
                <div>
                  <label className="block text-sm font-medium text-charcoal/70 mb-1">{s.name}</label>
                  <input className={inputCls} value={name} onChange={e => setName(e.target.value)} required autoComplete="name" />
                </div>
              )}
              <div>
                <label className="block text-sm font-medium text-charcoal/70 mb-1">{s.email}</label>
                <input type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)} required autoComplete="email" dir="ltr" />
              </div>
              <div>
                <label className="block text-sm font-medium text-charcoal/70 mb-1">{s.password}</label>
                <input type="password" className={inputCls} value={password} onChange={e => setPassword(e.target.value)} required minLength={8}
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} dir="ltr" />
              </div>
              {error && <p className="text-sm text-red-600">{error}</p>}
              <button type="submit" disabled={busy} data-track="assessment_gate_account"
                className="w-full px-4 py-3 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-50">
                {busy ? '…' : mode === 'signup' ? s.createBtn : s.loginBtn}
              </button>
              <div className="flex items-center gap-3 text-xs text-charcoal/40"><span className="flex-1 h-px bg-[var(--line)]" />{s.or}<span className="flex-1 h-px bg-[var(--line)]" /></div>
              {/* was: <button onClick={withGoogle}> {s.google} </button> (redirect via supabase.co) */}
              <GoogleButton onDone={afterSignedIn} onError={setError} tracking="assessment_gate_google" />
            </form>
          )}

          {giftAuto === 'off' && step === 'existing' && (
            <div className="space-y-4">
              <h2 className="text-xl font-extrabold text-charcoal">{s.existingHead}</h2>
              <p className="text-sm text-charcoal/60">{s.existingBody}</p>
              {gift ? (
                // A parent already paid, and this account already has a finished assessment: unlock it right here.
                <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 space-y-2">
                  <p className="text-sm font-bold text-charcoal">{s.giftHead}</p>
                  <p className="text-xs text-charcoal/70">{s.giftBody}</p>
                  <label className="flex items-start gap-2 text-xs text-charcoal/80 cursor-pointer">
                    <input type="checkbox" checked={giftConsent} onChange={e => setGiftConsent(e.target.checked)} className="mt-0.5 w-4 h-4 shrink-0" />
                    <span>{s.giftConsent}</span>
                  </label>
                  {error && <p className="text-sm text-red-600">{error}</p>}
                  <button onClick={redeemOnExisting} disabled={busy} data-track="assessment_gate_gift_existing"
                    className="w-full px-4 py-3 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-50">{busy ? '…' : s.giftBtn}</button>
                </div>
              ) : (
                <button onClick={() => { window.location.href = `/${locale}/results/${existingId}` }} data-track="assessment_gate_existing"
                  className="w-full px-4 py-3 rounded-xl bg-primary text-white text-sm font-semibold">{s.existingBtn}</button>
              )}
            </div>
          )}

          {giftAuto === 'off' && (step === 'pay' || (step === 'account' && !confirming)) && (
            <div className="space-y-4 lg:space-y-0 lg:grid lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)] lg:gap-10 lg:items-start">
              <div className="lg:sticky lg:top-6">
              <ProfileSoFar
                locale={locale}
                name={firstName(answers['QD1'])}
                interests={topTypes.slice(0, 2).map(t => TYPE_INFO[t.dimension][lang] as [string, string])}
                personality={traits.slice(0, 1).map(t => TRAIT_INFO[t.dimension][lang] as [string, string])}
              />
              </div>
              <div className="space-y-4 min-w-0">
              <div>
                <h2 className="text-xl font-extrabold text-charcoal">{headline}</h2>
                <p className="mt-1 text-sm text-charcoal/60">{s.payBody}</p>
              </div>

              {orgUnverified && <p className="text-sm rounded-xl bg-amber-50 text-amber-800 px-3 py-2">{s.orgUnverified}</p>}
              {paymentFailed && <p className="text-sm rounded-xl bg-amber-50 text-amber-800 px-3 py-2">{s.failedNote}</p>}

              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-charcoal/50">{s.included}</p>
                <div className="mt-2 grid gap-2">
                  {s.featured.map(f => (
                    <div key={f.title} className="flex items-start gap-3 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2.5">
                      <span className="text-xl leading-none" aria-hidden="true">{f.icon}</span>
                      <span>
                        <span className="block text-sm font-bold text-charcoal">{f.title}</span>
                        <span className="block text-xs text-charcoal/70">{f.line}</span>
                      </span>
                    </div>
                  ))}
                </div>
                <ul className="mt-2 space-y-1 text-sm text-charcoal/80">
                  {s.bullets.map(b => <li key={b}>✓ {b}</li>)}
                </ul>
              </div>

              {/* Old "Your first result" teaser, replaced by the "Your profile so far" section at the top of this page:
              <div className="rounded-2xl border border-primary/30 bg-white px-4 py-4 shadow-sm">
                <p className="text-xs font-semibold uppercase tracking-wide text-charcoal/50">{s.teaser}</p>
                <p className="mt-1 text-lg font-extrabold text-charcoal">{reveal.head}</p>
                <p className="text-sm text-charcoal/70">{reveal.body}</p>
                {topTypes.length > 0 && (
                  <div className="mt-4">
                    <p className="text-xs font-semibold uppercase tracking-wide text-charcoal/50">{s.topHead}</p>
                    <ul className="mt-2 space-y-3">
                      {topTypes.map(t => {
                        const [name, line] = TYPE_INFO[t.dimension][lang]
                        const pct = Math.max(8, Math.min(100, Math.round((t.score / 6) * 100)))
                        return (
                          <li key={t.dimension}>
                            <div className="flex items-center justify-between gap-2 text-sm">
                              <span className="font-bold text-charcoal">{name}</span>
                              <span className="text-xs font-semibold text-charcoal/60" dir="ltr">{pct}%</span>
                            </div>
                            <div className="mt-1 h-2 rounded-full bg-white overflow-hidden" aria-hidden="true">
                              <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
                            </div>
                            <p className="mt-1 text-xs text-charcoal/60">{line}</p>
                          </li>
                        )
                      })}
                    </ul>
                    {traits.length > 0 && (
                      <div className="mt-4">
                        <p className="text-xs font-semibold uppercase tracking-wide text-charcoal/50">{s.personalityHead}</p>
                        <ul className="mt-2 space-y-2">
                          {traits.map(t => {
                            const [name, line] = TRAIT_INFO[t.dimension][lang]
                            return (
                              <li key={t.dimension} className="text-sm">
                                <span className="font-bold text-charcoal">{name}</span>
                                <span className="text-charcoal/60"> · {line}</span>
                              </li>
                            )
                          })}
                        </ul>
                      </div>
                    )}
                    <p className="mt-4 rounded-lg bg-[var(--surface-2,#f5f7f8)] px-3 py-2 text-xs text-charcoal/70">🔒 {s.lockedLine}</p>
                  </div>
                )}
              </div>
              */}


              {confirming ? (
                <div className="text-sm text-charcoal/70">
                  <p>{s.confirming}</p>
                  {error && <p className="mt-2 text-red-600">{error}</p>}
                  {slow && (
                    <div className="mt-3 space-y-2">
                      <p>{s.slow}</p>
                      <button onClick={checkAgain} className="px-4 py-2 rounded-xl border border-[var(--line-strong)] text-sm font-medium">{s.checkAgain}</button>
                    </div>
                  )}
                </div>
              ) : (
                <>
                  {gift && (
                    <div className="rounded-xl border border-primary/30 bg-primary/5 p-3 space-y-2">
                      <p className="text-sm font-bold text-charcoal">{s.giftHead}</p>
                      <p className="text-xs text-charcoal/70">{s.giftBody}</p>
                      <label className="flex items-start gap-2 text-xs text-charcoal/80 cursor-pointer">
                        <input type="checkbox" checked={giftConsent} onChange={e => setGiftConsent(e.target.checked)} className="mt-0.5 w-4 h-4 shrink-0" />
                        <span>{s.giftConsent}</span>
                      </label>
                    </div>
                  )}
                  <div className={gift ? 'hidden' : 'space-y-4'}>
                  <div className="grid gap-2">
                    {([['pathfinder', s.pathfinder, s.pathfinderLine, 'pathfinder'], ['launchpad_monthly', s.launchpad, s.launchpadLine, 'launchpad']] as const).map(([code, label, line, key]) => (
                      <button key={code} type="button" onClick={() => choosePlan(code)}
                        className={`text-start rounded-xl border px-3 py-2.5 ${plan === code ? 'border-primary ring-1 ring-primary' : 'border-[var(--line-strong)]'}`}>
                        <span className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold text-charcoal">{label}</span>
                          <span className="text-sm font-semibold text-charcoal">
                            {plan === code && applied ? `${applied.preview.final} ${applied.preview.currency}` : (
                              <>
                                {launchOn && <>
                                  <span className="me-1.5 font-normal text-charcoal/50 line-through" dir="ltr">{standardPrice(key)}</span>
                                  <span className="text-xs font-normal text-charcoal/60">{s.priceNow} </span>
                                </>}
                                <span>{price(key)}</span>
                              </>
                            )}
                          </span>
                        </span>
                        <span className="block text-xs text-charcoal/60">{line}</span>
                      </button>
                    ))}
                  </div>

                  <p className="text-xs text-charcoal/70 text-center">
                    {launchEndsLabel && <span className="font-semibold text-charcoal">{s.offerEnds} {launchEndsLabel}. </span>}{s.timeLeft}
                  </p>

                  <div>
                    <div className="flex gap-2">
                      <input className={inputCls} placeholder={s.code} value={codeInput} onChange={e => { setCodeInput(e.target.value); setApplied(null); setCodeError(''); setCodeSaved(false) }} dir="ltr" />
                      <button type="button" onClick={applyCode} disabled={busy || !codeInput.trim()}
                        className="shrink-0 min-h-[44px] px-4 rounded-xl border border-[var(--line-strong)] text-sm font-medium disabled:opacity-40">{s.apply}</button>
                    </div>
                    {applied && <p className="mt-1 text-xs text-green-700">{s.codeOk}</p>}
                    {codeSaved && !applied && !codeError && <p className="mt-1 text-xs text-green-700">{s.codeSaved}</p>}
                    {codeError && <p className="mt-1 text-xs text-red-600">{codeError}</p>}
                  </div>
                  </div>

                  {step === 'account' && (
                    <div className="rounded-xl border border-[var(--line-strong)] bg-white/60 p-3 space-y-3">
                      <p className="text-sm font-bold text-charcoal">{s.accountHead}</p>
                      {auto ? (
                        <>
                          <p className="text-xs text-charcoal/70">{s.autoBody}</p>
                          <input type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)}
                            autoComplete="email" dir="ltr" placeholder={s.email} aria-label={s.email} />
                          <button type="button" onClick={() => { setAuto(false); setMode('login'); setError('') }}
                            className="min-h-[44px] text-sm text-primary underline">{s.haveAccount}</button>
                        </>
                      ) : (
                        <>
                          <div className="flex gap-2 text-sm">
                            {(['signup', 'login'] as const).map(m => (
                              <button key={m} type="button" onClick={() => { setMode(m); setError('') }}
                                className={`flex-1 min-h-[44px] px-3 rounded-lg border ${mode === m ? 'bg-primary text-white border-primary' : 'border-[var(--line-strong)] text-charcoal/70'}`}>
                                {m === 'signup' ? s.signupTab : s.loginTab}
                              </button>
                            ))}
                          </div>
                          {mode === 'signup' && (
                            <input className={inputCls} value={name} onChange={e => setName(e.target.value)} autoComplete="name" placeholder={s.name} aria-label={s.name} />
                          )}
                          <input type="email" className={inputCls} value={email} onChange={e => setEmail(e.target.value)}
                            autoComplete="email" dir="ltr" placeholder={s.email} aria-label={s.email} />
                          <input type="password" className={inputCls} value={password} onChange={e => setPassword(e.target.value)}
                            autoComplete={mode === 'signup' ? 'new-password' : 'current-password'} dir="ltr" placeholder={s.password} aria-label={s.password} />
                        </>
                      )}
                      <div className="flex items-center gap-3 text-xs text-charcoal/40"><span className="flex-1 h-px bg-[var(--line)]" />{s.or}<span className="flex-1 h-px bg-[var(--line)]" /></div>
                      <GoogleButton onDone={afterSignedIn} onError={setError} tracking="assessment_gate_google" />
                    </div>
                  )}

                  <p className="text-xs text-charcoal/60">
                    {s.agree}{' '}
                    <a href="https://shop.etijahcoaching.com/terms" target="_blank" rel="noopener noreferrer" className="text-primary underline">{s.terms}</a>
                    {' '}{s.and}{' '}
                    <a href="https://shop.etijahcoaching.com/privacy" target="_blank" rel="noopener noreferrer" className="text-primary underline">{s.privacy}</a>.
                  </p>
                  {/* Old: a checkbox that kept the pay button disabled until ticked.
                  <label className="flex items-start gap-3 py-1 text-sm text-charcoal/70">
                    <input type="checkbox" checked={agreed} onChange={e => setAgreed(e.target.checked)} className="mt-0.5 w-5 h-5 shrink-0" />
                    <span>
                      {s.agree}{' '}
                      <a href="https://shop.etijahcoaching.com/terms" target="_blank" rel="noopener noreferrer" className="text-primary underline">{s.terms}</a>
                      {' '}{s.and}{' '}
                      <a href="https://shop.etijahcoaching.com/privacy" target="_blank" rel="noopener noreferrer" className="text-primary underline">{s.privacy}</a>.
                    </span>
                  </label>
                  */}

                  {error && <p className="text-sm text-red-600">{error}</p>}

                  <button onClick={() => pay()} disabled={busy} data-track="assessment_gate_pay"
                    className="w-full px-4 py-3 rounded-xl bg-primary text-white text-sm font-semibold disabled:opacity-40">
                    {busy ? '…' : gift ? s.giftBtn : s.payBtn}
                  </button>

                  <div className="flex flex-wrap items-center justify-center gap-1.5">
                    <span className="text-xs text-charcoal/60">🔒 {s.securePay}</span>
                    {s.payMethods.map(m => <span key={m} className="chip !text-[11px] !py-0.5" dir="ltr">{m}</span>)}
                  </div>

                  {!gift && (canAskParent || (step === 'account' && Number(answers.QO3) < 18)) && gateVariant !== 'adult' && (
                    <div className="rounded-xl border border-[var(--line-strong)] bg-white/60 p-3 text-center space-y-2">
                      {parentLink ? (
                        <div className="text-xs text-charcoal/70 space-y-1">
                          <p>{s.parentDone}</p>
                          <p className="break-all" dir="ltr">{parentLink}</p>
                        </div>
                      ) : (
                        <>
                          <p className="text-xs text-charcoal/70">{s.parentHint}</p>
                          <button onClick={askParent} disabled={busy} data-track="assessment_gate_parent_link"
                            className="w-full min-h-[44px] px-4 rounded-xl border border-primary text-primary text-sm font-semibold disabled:opacity-50">{s.parentBtn}</button>
                          {/* Old version: a small underlined text link that most under-18s did not notice.
                          <button onClick={askParent} disabled={busy} className="min-h-[44px] px-2 text-sm text-primary underline disabled:opacity-50">{s.parentBtn}</button> */}
                        </>
                      )}
                    </div>
                  )}

                  {!gift && friendOn && (step === 'pay' || step === 'account') && !confirming && <FriendInvitePanel locale={locale} signedIn={step === 'pay'} ensureAccount={ensureAccountForFriend} />}

                  {!gift && <div className="rounded-xl bg-[var(--surface-2,#f5f7f8)] p-3">{exitChips}</div>}
                </>
              )}
              </div>
            </div>
          )}
        </div>
      </div>
      {exitOpen && !confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" role="dialog" aria-modal="true" onClick={() => setExitOpen(false)}>
          <div className="w-full max-w-sm rounded-2xl bg-white p-5 shadow-xl" onClick={e => e.stopPropagation()}>
            {exitChips}
            <button type="button" onClick={() => setExitOpen(false)} className="mt-3 text-xs text-charcoal/60 underline">{locale === 'ar' ? 'إغلاق' : 'Close'}</button>
          </div>
        </div>
      )}
    </div>
  )
}

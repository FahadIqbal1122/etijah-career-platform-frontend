'use client'

// Landing — Etijahi marketing home. Full bilingual copy from src/data/landing.ts,
// rendered in the brand design language (ported from Design/src/landing-*.jsx).
// CTAs route to /assessment.

import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useLocale } from 'next-intl'
import { Link, useRouter, usePathname } from '@/i18n/navigation'
import { L } from '@/data/landing'
import Logomark, { Wordmark } from '@/components/brand/Logomark'
import LandingConstellation from '@/components/brand/LandingConstellation'
import WallOfDirection from '@/components/landing/WallOfDirection'
import HeroStories from '@/components/landing/HeroStories'
import HeroField from '@/components/landing/HeroField'
import CountUp from '@/components/landing/CountUp'
import { supabase } from '@/lib/supabase'
import { startCheckout, apiGet, apiAuthGet, apiAuthPost, type PlanCode } from '@/lib/api'
import PartnerModal from '@/components/shared/PartnerModal'
import ParentBuyForm from '@/components/landing/ParentBuyForm'
import DemoReportsButton from '@/components/shared/DemoReportsButton'
import EmailLink from '@/components/shared/EmailLink'
import { LANDING_VARIANTS, type VariantSlug } from '@/data/landingVariants'
import { setLandingVariant } from '@/lib/analytics'
import CoachWidget from '@/components/CoachWidget'
import { LANDING_SUGGESTIONS, LANDING_ROAM, PLAN_CHOICES } from '@/data/coachMessages'
import CoachSummon from '@/components/CoachSummon'
import { useCoachRoam, useCoachHidden, useCoachDock } from '@/components/useCoachRoam'
import { useCoachSwitches } from '@/lib/useCoachEnabled'
import { getTelemetrySessionId } from '@/lib/telemetry'
import { formatPrice } from '@/lib/pricing'
import { useDisplayCurrency } from '@/lib/useDisplayCurrency'
import { useLaunchActive } from '@/lib/launchPricing'

// Render a headline, tealing the `hl` phrase inside it. Uses indexOf so text
// after a repeated phrase is never dropped.
// How many people have taken the assessment: the real number from the backend, rounded down to the nearest 10 with a "+".
// Nothing is shown while it loads, if the request fails, or below 50 (a small number reads worse than none).
function AssessmentCount({ locale }: { locale: string }) {
  const [n, setN] = useState<number | null>(null)
  useEffect(() => {
    let off = false
    apiGet<{ count: number }>('/stats/assessment-total').then(r => { if (!off && r.count >= 50) setN(Math.floor(r.count / 10) * 10) }).catch(() => {})
    return () => { off = true }
  }, [])
  if (n === null) return null
  const num = n.toLocaleString(locale === 'ar' ? 'ar-SA' : 'en-US')
  return (
    <p className="mt-3 inline-flex items-center gap-2 rounded-full bg-white/70 px-3 py-1.5 text-sm font-semibold text-charcoal" data-track="landing_assessment_count">
      <span className="text-teal">✦</span>
      {locale === 'ar' ? `أكثر من ${num} شخص أجروا التقييم بالفعل` : `${num}+ people have already taken the assessment`}
    </p>
  )
}

function Highlight({ text, hl }: { text: string; hl?: string }) {
  const i = hl ? text.indexOf(hl) : -1
  if (!hl || i === -1) return <>{text}</>
  return (
    <>
      {text.slice(0, i)}
      <span className="text-teal">{hl}</span>
      {text.slice(i + hl.length)}
    </>
  )
}

// Fade-up on scroll into view — reveals immediately if already near the
// viewport on mount so above-the-fold content never flashes blank.
function useReveal() {
  const ref = useRef<HTMLElement | null>(null)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    if (!('IntersectionObserver' in window)) {
      el.classList.add('in')
      return
    }
    const r = el.getBoundingClientRect()
    if (r.top < (window.innerHeight || 800) * 0.95) {
      el.classList.add('in')
      return
    }
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((e) => {
          if (e.isIntersecting) {
            e.target.classList.add('in')
            io.unobserve(e.target)
          }
        })
      },
      { threshold: 0.12, rootMargin: '0px 0px -8% 0px' }
    )
    io.observe(el)
    return () => io.disconnect()
  }, [])
  return ref as React.RefObject<HTMLDivElement>
}

function Reveal({ children, className = '', style }: { children: ReactNode; className?: string; style?: React.CSSProperties }) {
  const ref = useReveal()
  return (
    <div ref={ref} className={`reveal-up ${className}`} style={style}>
      {children}
    </div>
  )
}

// ── tiny geometric step icons (Electric Teal, simple shapes only) ──────────
const IconWho = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="8" r="3.4" /><path d="M5.5 19c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" />
  </svg>
)
const IconBuild = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M12 3l8 4.5-8 4.5-8-4.5L12 3z" /><path d="M4 12l8 4.5 8-4.5" /><path d="M4 16.5l8 4.5 8-4.5" />
  </svg>
)
const IconAct = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <circle cx="12" cy="12" r="9" /><path d="M15.5 8.5l-2 5-2-1-3 1.5 2-5 2 1 3-1.5z" />
  </svg>
)
const STEP_ICONS = [IconWho, IconBuild, IconAct]

const svgp = { viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', strokeWidth: 2, strokeLinecap: 'round', strokeLinejoin: 'round' } as const
const GulfIcons = [
  () => <svg {...svgp}><path d="M12 21s7-6.2 7-11.5A7 7 0 005 9.5C5 14.8 12 21 12 21z" /><circle cx="12" cy="9.5" r="2.4" /></svg>,
  () => <svg {...svgp}><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></svg>,
  () => <svg {...svgp}><path d="M5 21V4" /><path d="M5 4h12l-2 4 2 4H5" /></svg>,
  () => <svg {...svgp}><circle cx="12" cy="12" r="9" /><path d="M3 12h18" /><path d="M12 3c2.6 2.6 3.9 5.6 3.9 9S14.6 18.4 12 21c-2.6-2.6-3.9-5.6-3.9-9S9.4 5.6 12 3z" /></svg>,
]
const WhoIcons = [
  () => <svg {...svgp}><path d="M2 9l10-5 10 5-10 5L2 9z" /><path d="M6 11.5V16c0 1.4 2.7 3 6 3s6-1.6 6-3v-4.5" /></svg>,
  () => <svg {...svgp}><path d="M16 3h5v5" /><path d="M4 20L21 3" /><path d="M21 16v5h-5" /><path d="M15 15l6 6" /><path d="M4 4l5 5" /></svg>,
  () => <svg {...svgp}><path d="M4 5a2 2 0 012-2h13v16H6a2 2 0 00-2 2V5z" /><path d="M8 7h7" /></svg>,
  () => <svg {...svgp}><path d="M12 3l9 5-9 5-9-5 9-5z" /><path d="M7 12v5c0 1.4 2.2 2.5 5 2.5s5-1.1 5-2.5v-5" /></svg>,
]
const WHO_ACCENTS = ['#00C9A7', '#0770BA', '#075288', '#414142']

const Chevron = () => (
  <svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
    <path d="M6 9l6 6 6-6" />
  </svg>
)

// a slower pace than the results page: this is a first impression, not a tour
// The free Explorer card in the pricing section is hidden: the landing pages only offer Pathfinder and Launchpad.
const SHOW_FREE_PLAN = false

const LANDING_GAP: [number, number] = [20000, 32000]


export default function Landing({ variant }: { variant?: VariantSlug } = {}) {
  const locale = useLocale()
  const dir = locale === 'ar' ? 'rtl' : 'ltr'
  const router = useRouter()
  const pathname = usePathname()
  const base = (L as any)[locale] ?? L.en
  // Campaign variants (/students, /parents, /career-changer, /coach) override only the hero text.
  const heroOverride = variant ? LANDING_VARIANTS[variant]?.[locale === 'ar' ? 'ar' : 'en'] ?? {} : {}
  const c = variant ? { ...base, hero: { ...base.hero, ...Object.fromEntries(Object.entries(heroOverride).filter(([, v]) => v !== undefined)) } } : base
  useEffect(() => { if (variant) setLandingVariant(variant) }, [variant])
  const arrow = dir === 'rtl' ? '←' : '→'
  const [checkingOut, setCheckingOut] = useState<PlanCode | null>(null)
  const [showPartnerModal, setShowPartnerModal] = useState(false)
  // Parents page (/parents): besides starting the assessment now, a parent can pay and get a link to send to their child.
  // The form (ParentBuyForm) collects their email and the child's name, then goes to payment; the flow continues on
  // /parent/[token] (parent) and /start/[token] (child).
  const isParents = variant === 'parents'
  const [giftOpen, setGiftOpen] = useState(false)
  const gift = locale === 'ar'
    ? { cta: 'ادفع وأرسل الرابط لابنك أو ابنتك', note: 'أو ادفع الآن ونرسل لك رابطاً تعطيه لابنك أو ابنتك ليبدأ التقييم في وقته.', card: 'تشتريه لابنك أو ابنتك؟ ادفع وأرسل له الرابط' }
    : { cta: 'Pay and send it to my child', note: 'Or pay now and we email you a link to give your child, so they can take it in their own time.', card: 'Buying for your child? Pay and send them the link' }
  // Display currency comes from the proxy's geo cookie; read after mount to avoid a hydration mismatch.
  // Unknown -> SAR (the billing currency).
  const currency = useDisplayCurrency()
  const launchOn = useLaunchActive()   // false once the launch price has ended
  // The launch price in the visitor's currency, filled into copy that says {price}.
  const launchPrice = formatPrice('pathfinder', currency, locale)
  const fillPrice = (x: string) => x.replace(/\{price\}/g, launchPrice)
  // Sarah moves down the page, a short line per section (random order and wording); at the plans she offers to
  // help choose one. The cross sends her away for good (remembered in this browser).
  const { coach: coachEnabled } = useCoachSwitches()   // admin Coach switch: off = no coach on the landing page
  const [coachHidden, hideCoach, showCoach] = useCoachHidden()
  const [coachDock, setCoachDock] = useCoachDock()
  // nav highlights the section being read; a thin bar shows how far down the page you are
  const [activeSec, setActiveSec] = useState('')
  const progressRef = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    const els = ['how', 'report', 'who', 'pricing', 'about'].map((id) => document.getElementById(id)).filter(Boolean) as HTMLElement[]
    const io = new IntersectionObserver(
      (entries) => entries.forEach((e) => { if (e.isIntersecting) setActiveSec(e.target.id) }),
      { rootMargin: '-40% 0px -55% 0px' }
    )
    els.forEach((el) => io.observe(el))
    const onScroll = () => {
      const h = document.documentElement
      const p = h.scrollTop / Math.max(1, h.scrollHeight - h.clientHeight)
      if (progressRef.current) progressRef.current.style.transform = `scaleX(${Math.min(1, Math.max(0, p))})`
    }
    window.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => { io.disconnect(); window.removeEventListener('scroll', onScroll) }
  }, [])
  // soft teal spotlight that follows the pointer over any card
  const onCardPointer = (e: React.PointerEvent<HTMLDivElement>) => {
    const t = (e.target as HTMLElement).closest?.('.card') as HTMLElement | null
    if (!t) return
    const b = t.getBoundingClientRect()
    t.style.setProperty('--mx', `${e.clientX - b.left}px`)
    t.style.setProperty('--my', `${e.clientY - b.top}px`)
  }
  const roam = useCoachRoam({ pool: LANDING_ROAM, enabled: coachEnabled && !coachHidden && !coachDock, paused: false, firstDelay: 6000, gap: LANDING_GAP })

  async function handlePlanCta(planCode: PlanCode) {
    // Re-check the session fresh at click time rather than trusting `loggedIn`
    // — in the brief window right after mount before getSession() resolves,
    // the stale `false` default would wrongly send an actually-logged-in user
    // to /login instead of starting checkout.
    const { data: { session } } = await supabase.auth.getSession()
    if (!session) {
      router.push(`/login?next=${encodeURIComponent(`/dashboard?buy=${planCode}`)}`)
      return
    }
    // Logged-in buyers go to the dashboard, which asks them to agree to the terms and privacy policy before the payment
    // page (and sends people who have not taken the assessment to take it first).
    router.push(`/dashboard?buy=${planCode}`)
    return
    /* previous direct checkout, replaced by the dashboard confirmation step:
    setCheckingOut(planCode)
    try {
      // The paid report is built from an assessment, so someone who has not taken one goes there first.
      try {
        await apiAuthPost('/assessment/link-by-email', {}).catch(() => {})
        const mine = await apiAuthGet<unknown[]>('/assessment/my-assessments')
        if (!mine.length) { router.push('/assessment'); return }
      } catch {}
      const { checkout_url } = await startCheckout(planCode)
      window.location.href = checkout_url
    } catch (e) {
      if (e instanceof Error && e.message === 'assessment_required') { router.push('/assessment'); return }
      setCheckingOut(null)
    }
  }
    */
  }

  return (
    <div className="brand-surface landing-root text-charcoal" dir={dir} onPointerMove={onCardPointer}>
      <div ref={progressRef} className="scroll-progress" aria-hidden="true" />

      {/* beta announcement bar removed for launch
      { /* ── BETA ANNOUNCEMENT BAR ───────────────────────────────────── * /}
      <div className="sticky top-0 z-40 bg-charcoal text-white overflow-hidden">
        <div className="beta-marquee-track py-2 text-xs font-semibold tracking-wide">
          {Array.from({ length: 6 }).map((_, i) => (
            <span key={i}>{c.betaBanner}</span>
          ))}
        </div>
      </div>

      */}

      {/* ── NAV ──────────────────────────────────────────────────────── */}
      <nav className="sticky top-0 z-30 bg-white border-b border-[var(--line)]">
        <div className="site-wrap h-16 flex items-center justify-between gap-4">
          <Wordmark size={30} />
          <div className="hidden md:flex items-center gap-7 text-sm font-medium text-charcoal/80">
            {c.nav.links.map((l: string, i: number) => {
              const href = ['#how', '#report', '#who', '#pricing', '#about'][i] ?? '#'
              const on = href === `#${activeSec}`
              return href.startsWith('/')
                ? <Link key={l} href={href} className="hover:text-teal">{l}</Link>
                : <a key={l} href={href} className={`nav-link hover:text-teal ${on ? 'on' : ''}`}>{l}</a>
            })}
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => router.replace(pathname, { locale: locale === 'en' ? 'ar' : 'en' })}
              className="text-xs font-medium text-charcoal/60 hover:text-teal border border-[var(--line-strong)] rounded-full px-3 py-1.5"
            >
              {locale === 'en' ? 'العربية' : 'English'}
            </button>
            <Link href="/assessment" data-track="landing_header_start" className="cta cta-teal" style={{ padding: '9px 16px', fontSize: 14, borderRadius: 999 }}>
              {c.nav.cta}
            </Link>
          </div>
        </div>
      </nav>

      {/* ── HERO ─────────────────────────────────────────────────────── */}
      <header className="relative overflow-hidden" data-coach="hero">
        {/* constellation removed from the hero banner: <HeroField /> */}
        <div className="site-wrap relative z-10 pt-12 pb-14">
          <Reveal>
            <HeroStories
              copy={c.hero.stories}
              dir={dir}
              eyebrow={c.hero.eyebrow}
              headline={<>{c.hero.headline[0]}<br /><Highlight text={c.hero.headline[1]} hl={c.hero.hl} /></>}
              about={variant ? c.hero.sub : c.hero.about}
            >
              <div className="flex flex-wrap items-center gap-4">
                <Link href="/assessment" data-track="landing_hero_start" className="cta">
                  <span>{c.hero.cta}</span>
                  <span className="cta-arrow">{arrow}</span>
                </Link>
                {isParents && (
                  <button type="button" data-track="parents_gift_open_hero" onClick={() => setGiftOpen(true)} className="cta cta-teal">
                    <span>{gift.cta}</span>
                  </button>
                )}
                <DemoReportsButton locale={locale} source="landing_hero" track="landing_hero_sample_report" className="cta cta-outline cta-sm">{c.hero.secondary}</DemoReportsButton>
                {/* on the parents page the two choices above replace "view packages" */}
                {!isParents && <a href="#pricing" data-track="landing_hero_view_packages" className="cta cta-teal cta-sm">{c.hero.viewPackages}</a>}
              </div>
              <p className="mt-3 text-sm text-charcoal/80">{fillPrice(c.hero.microcopy)}</p>
              {isParents && <p className="mt-1 text-sm text-charcoal/70">{gift.note}</p>}
              <AssessmentCount locale={locale} />
            </HeroStories>
          </Reveal>
        </div>

        {/* previous hero (headline, paragraph, "discovering you" preview card): replaced by the hero above, not rendered. */}
        {false && (
        <div className="site-wrap pt-16 pb-14 grid lg:grid-cols-2 gap-12 items-center">
          <Reveal>
            <p className="eyebrow landing-eyebrow mb-4">{c.hero.eyebrow}</p>
            <h1 className="text-4xl sm:text-5xl font-extrabold leading-[1.1] tracking-tight text-charcoal">
              {c.hero.headline[0]}<br />
              <Highlight text={c.hero.headline[1]} hl={c.hero.hl} />
            </h1>
            {/* previous layout (CTA below the trust line):
            <p className="mt-6 text-lg text-charcoal/80 leading-relaxed max-w-xl">{c.hero.sub}</p>
            <h2 className="mt-4 text-sm font-normal text-charcoal/70 flex items-center gap-2">
              <span className="text-teal">✦</span>{c.hero.trust}
            </h2>
            <div className="mt-8 flex flex-wrap items-center gap-4">
              <Link href="/assessment" data-track="landing_hero_start" className="cta">
                <span>{c.hero.cta}</span>
                <span className="cta-arrow">{arrow}</span>
              </Link>
              {/* <a href="#report" className="text-sm font-semibold text-charcoal hover:text-teal">{c.hero.secondary}</a> * /}
              <a href="#report" className="cta cta-outline cta-sm">{c.hero.secondary}</a>
              {/* <a href="#pricing" data-track="landing_hero_view_packages" className="text-sm font-semibold text-charcoal hover:text-teal">{c.hero.viewPackages}</a> * /}
              <a href="#pricing" data-track="landing_hero_view_packages" className="cta cta-outline cta-sm">{c.hero.viewPackages}</a>
            </div>
            <p className="mt-3 text-sm text-charcoal/80">{fillPrice(c.hero.microcopy)}</p>
            */}
            <div className="mt-6">
              <Link href="/assessment" data-track="landing_hero_start" className="cta">
                <span>{c.hero.cta}</span>
                <span className="cta-arrow">{arrow}</span>
              </Link>
              <p className="mt-3 text-sm text-charcoal/80">{fillPrice(c.hero.microcopy)}</p>
            </div>
            <p className="mt-6 text-lg text-charcoal/80 leading-relaxed max-w-xl">{c.hero.sub}</p>
            <h2 className="mt-4 text-sm font-normal text-charcoal/70 flex items-center gap-2">
              <span className="text-teal">✦</span>{c.hero.trust}
            </h2>
            <div className="mt-6 flex flex-wrap items-center gap-4">
              {/* opens the real sample report (a PDF, in the page language) in a new tab; it used to only scroll down the page */}
              {/* <a href={locale === 'ar' ? '/demo-report-ar.pdf' : '/demo-report-en.pdf'} target="_blank" rel="noopener noreferrer"
                data-track="landing_hero_sample_report" className="cta cta-outline cta-sm">{c.hero.secondary}</a> */}
              <DemoReportsButton locale={locale} source="landing_hero" track="landing_hero_sample_report" className="cta cta-outline cta-sm">{c.hero.secondary}</DemoReportsButton>
              <a href="#pricing" data-track="landing_hero_view_packages" className="cta cta-teal cta-sm">{c.hero.viewPackages}</a>
            </div>
          </Reveal>

          {/* live "discovering you" preview card */}
          <Reveal className="relative">
            <div className="absolute inset-[-8%] -z-10 opacity-90 pointer-events-none">
              <LandingConstellation lit={0.55} theme="light" accent="#00C9A7" />
            </div>
            <div className="hero-product-float card p-6 max-w-sm mx-auto relative z-10">
              <div className="flex items-center justify-between gap-3 mb-3.5">
                <span className="eyebrow !mb-0">{c.hero.preview.eyebrow}</span>
                <span className="font-mono text-[11px] text-charcoal/65 whitespace-nowrap">{c.hero.preview.progress}</span>
              </div>
              <div className="hp-bar"><div className="hp-bar-fill" /></div>
              <div className="qcard !mb-4 !p-5"><p className="qtext !text-lg">{c.hero.preview.question}</p></div>
              <div className="flex flex-col gap-2">
                {c.hero.preview.options.map((o: string, i: number) => (
                  <div key={o} className={`pill ${i === c.hero.preview.selected ? 'sel' : ''}`}>
                    <span className="pill-dot" />
                    <span className="pill-label">{o}</span>
                  </div>
                ))}
              </div>
            </div>
          </Reveal>
        </div>
        )}

        {/* hero stats — flat divided strip */}
        <Reveal className="site-wrap relative z-10 pb-14">
          <div className="hero-stats-strip grid grid-cols-1 sm:grid-cols-3">
            {c.hero.stats.map((s: any) => (
              <div key={s.label} className="hero-stat text-center px-3">
                <p className={`font-extrabold text-teal leading-none ${s.num.length > 5 ? 'text-2xl' : 'text-3xl'}`}><CountUp value={s.num} /></p>
                <p className="text-sm text-charcoal/60 mt-2.5">{s.label}</p>
              </div>
            ))}
          </div>
        </Reveal>
      </header>

      {/* ── CHOOSE YOUR PATH: students / adults ──────────────────────── */}
      <Section id="paths" eyebrow={c.audiences.label}>
        <Reveal><h2 className="section-h"><Highlight text={c.audiences.headline} hl={c.audiences.hl} /></h2></Reveal>
        <div className="mt-10 grid md:grid-cols-2 gap-6 text-start">

          {/* Students: light card, teal accent */}
          <Reveal className="card card-hover relative overflow-hidden p-8 flex flex-col">
            <div className="absolute -top-16 -end-16 w-48 h-48 rounded-full bg-teal/10 pointer-events-none" />
            <div className="relative flex items-center gap-3">
              <span className="w-12 h-12 rounded-2xl bg-teal/10 text-teal flex items-center justify-center [&_svg]:w-6 [&_svg]:h-6">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M2 9l10-5 10 5-10 5L2 9z" /><path d="M6 11.5V16c0 1.4 2.7 3 6 3s6-1.6 6-3v-4.5" /><path d="M22 9v6" />
                </svg>
              </span>
              <span className="chip chip-teal">{c.audiences.students.tag}</span>
            </div>
            <h3 className="relative mt-5 text-2xl font-extrabold text-charcoal leading-snug">{c.audiences.students.head}</h3>
            <p className="relative mt-3 text-sm text-charcoal/80 leading-relaxed">{c.audiences.students.body}</p>
            <ul className="relative mt-6 space-y-3 flex-1">
              {c.audiences.students.bullets.map((b: string) => (
                <li key={b} className="flex items-start gap-2.5 text-sm text-charcoal">
                  <span className="flex-none w-5 h-5 rounded-full bg-teal/15 text-teal text-[11px] font-black flex items-center justify-center mt-0.5">✓</span>{b}
                </li>
              ))}
            </ul>
            <div className="relative mt-8 flex items-center justify-between gap-3 flex-wrap">
              <Link href="/assessment" data-track="landing_path_students" className="cta">
                <span>{c.audiences.students.cta}</span><span className="cta-arrow">{arrow}</span>
              </Link>
              <span className="font-mono text-xs text-charcoal/65">{c.audiences.students.meta}</span>
            </div>
          </Reveal>

          {/* Adults: deep blue card for contrast */}
          <Reveal
            className="relative overflow-hidden rounded-[26px] p-8 flex flex-col text-white shadow-[0_24px_60px_-24px_rgba(7,82,136,0.6)] transition-transform duration-300 hover:-translate-y-1 bg-[radial-gradient(120%_80%_at_50%_-10%,#188BDC_0%,var(--primary)_45%,var(--primary-deep)_100%)]"
            style={{ transitionDelay: '90ms' }}
          >
            <div className="absolute -bottom-20 -start-16 w-56 h-56 rounded-full bg-teal/20 blur-2xl pointer-events-none" />
            <div className="relative flex items-center gap-3">
              <span className="w-12 h-12 rounded-2xl bg-white/15 text-teal flex items-center justify-center [&_svg]:w-6 [&_svg]:h-6">
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="3" y="7" width="18" height="13" rx="2" /><path d="M9 7V5a2 2 0 012-2h2a2 2 0 012 2v2" /><path d="M3 13h18" />
                </svg>
              </span>
              <span className="chip chip-onteal">{c.audiences.adults.tag}</span>
            </div>
            <h3 className="relative mt-5 text-2xl font-extrabold leading-snug">{c.audiences.adults.head}</h3>
            <p className="relative mt-3 text-sm text-white/80 leading-relaxed">{c.audiences.adults.body}</p>
            <ul className="relative mt-6 space-y-3 flex-1">
              {c.audiences.adults.bullets.map((b: string) => (
                <li key={b} className="flex items-start gap-2.5 text-sm text-white/90">
                  <span className="flex-none w-5 h-5 rounded-full bg-teal/25 text-teal text-[11px] font-black flex items-center justify-center mt-0.5">✓</span>{b}
                </li>
              ))}
            </ul>
            <div className="relative mt-8 flex items-center justify-between gap-3 flex-wrap">
              <Link href="/assessment" data-track="landing_path_adults" className="cta cta-teal">
                <span>{c.audiences.adults.cta}</span><span className="cta-arrow">{arrow}</span>
              </Link>
              <span className="font-mono text-xs text-white/60">{c.audiences.adults.meta}</span>
            </div>
          </Reveal>
        </div>
      </Section>

      {/* ── WHAT IS ETIJAHI? ─────────────────────────────────────────── */}
      <Section id="what" eyebrow={c.whatIsIt.label}>
        <div className="grid md:grid-cols-3 gap-5">
          {c.whatIsIt.blocks.map((b: any, i: number) => (
            <Reveal key={b.head} className="card p-6" style={{ transitionDelay: `${i * 90}ms` }}>
              <h3 className="font-extrabold text-charcoal text-lg">{b.head}</h3>
              <p className="mt-2 text-sm text-charcoal/80 leading-relaxed">{b.body}</p>
            </Reveal>
          ))}
        </div>
      </Section>

      {/* ── NOT JUST WHAT PAYS ───────────────────────────────────────── */}
      <section className="bg-white border-y border-[var(--line)]">
        <div className="site-wrap py-16 sm:py-20 split">
          <Reveal>
            <h2 className="section-h split-h">
              {c.notJustWhatPays.headline[0]}<br />
              <Highlight text={c.notJustWhatPays.headline[1]} hl={c.notJustWhatPays.hl} />
            </h2>
          </Reveal>
          <Reveal style={{ transitionDelay: '120ms' }}>
            <p className="split-lead text-charcoal/80">{c.notJustWhatPays.body}</p>
          </Reveal>
        </div>
      </section>

      {/* ── PROBLEM ──────────────────────────────────────────────────── */}
      <Section eyebrow={c.problem.label}>
        <div className="split">
          <Reveal>
            <h2 className="section-h split-h">
              {c.problem.headline[0]}<br />
              <Highlight text={c.problem.headline[1]} hl={c.problem.hl} />
            </h2>
          </Reveal>
          <Reveal className="flex flex-col gap-5" style={{ transitionDelay: '120ms' }}>
            <p className="text-lg font-bold text-charcoal">{c.problem.body[0]}</p>
            <p className="text-charcoal/80 leading-relaxed">{c.problem.body[1]}</p>
            <p className="payoff font-semibold text-charcoal leading-relaxed">{c.problem.body[2]}</p>
          </Reveal>
        </div>
      </Section>

      {/* ── HOW IT WORKS ─────────────────────────────────────────────── */}
      <Section id="how" eyebrow={c.how.label} tint>
        <Reveal><h2 className="section-h"><Highlight text={c.how.headline} hl={c.how.hl} /></h2></Reveal>
        <div className="mt-8 grid md:grid-cols-3 gap-5">
          {c.how.steps.map((st: any, i: number) => {
            const Icon = STEP_ICONS[i]
            return (
              <Reveal key={st.n} className="card how-step p-6" style={{ transitionDelay: `${i * 90}ms`, ['--d' as any]: `${0.3 + i * 0.5}s` }}>
                <span className="how-bar" />
                <div className="w-12 h-12 rounded-2xl bg-teal/10 text-teal flex items-center justify-center mb-4 [&_svg]:w-6 [&_svg]:h-6">
                  <Icon />
                </div>
                <div className="text-teal font-mono font-medium text-xs tracking-[0.2em] mb-2">{st.n}</div>
                <h3 className="font-extrabold text-charcoal text-lg">{st.title}</h3>
                <p className="mt-2 text-sm text-charcoal/80 leading-relaxed">{st.body}</p>
              </Reveal>
            )
          })}
        </div>
        <Reveal className="mt-9 flex justify-start">
          <Link href="/assessment" data-track="landing_how_start" className="cta cta-outline">{c.how.cta}</Link>
        </Reveal>
      </Section>

      {/* ── INSIDE YOUR REPORT ───────────────────────────────────────── */}
      <Section id="report" eyebrow={c.insideReport.label} tint>
        <div className="report-split">
          <div>
            <Reveal>
              <h2 className="section-h">
                <Highlight text={c.insideReport.headline} hl={c.insideReport.hl} />
              </h2>
              <p className="mt-4 text-charcoal/80 leading-relaxed">{c.insideReport.intro}</p>
            </Reveal>
            <Reveal>
              <ul className="mt-8 grid sm:grid-cols-2 gap-x-6 gap-y-3.5">
                {c.insideReport.items.map((it: string) => (
                  <li key={it} className="flex items-start gap-2.5 text-sm text-charcoal">
                    <span className="flex-none w-5 h-5 rounded-full bg-teal/15 text-teal text-[11px] font-black flex items-center justify-center mt-0.5">✓</span>
                    {it}
                  </li>
                ))}
              </ul>
            </Reveal>
            <Reveal className="mt-8 flex justify-start">
              <DemoReportsButton locale={locale} source="landing_inside_report" className="cta cta-outline">{c.insideReport.cta}</DemoReportsButton>
            </Reveal>
          </div>
          {/* fanned report pages: built from the real list of what the report contains (no sample data) */}
          <Reveal className="rp-stage" aria-hidden="true">
            {c.insideReport.items.slice(0, 3).map((it: string, i: number) => (
              <div key={it} className={`rp-page rp-${i}`}>
                <div className="rp-head"><Logomark size={22} /><span>{it}</span></div>
                <div className="rp-bars"><i /><i /><i /><i /></div>
                <div className="rp-chips"><b /><b /><b /></div>
              </div>
            ))}
          </Reveal>
        </div>
      </Section>

      {/* ── BUILT FOR THE GULF ───────────────────────────────────────── */}
      <Section id="gulf" eyebrow={c.builtForGulf.label} tint>
        <Reveal>
          <h2 className="section-h">{c.builtForGulf.headline}</h2>
          <p className="mt-3 text-charcoal/80 leading-relaxed">{c.builtForGulf.localisationLine}</p>
        </Reveal>
        <div className="mt-8 grid sm:grid-cols-2 xl:grid-cols-4 gap-5">
          {c.builtForGulf.pillars.map((p: any, i: number) => {
            const GIcon = GulfIcons[i % GulfIcons.length]
            return (
            <Reveal key={p.title} className="card card-hover p-6" style={{ transitionDelay: `${i * 90}ms` }}>
              <span className="w-11 h-11 rounded-2xl bg-teal/10 text-teal flex items-center justify-center mb-4 [&_svg]:w-5 [&_svg]:h-5"><GIcon /></span>
              <h3 className="font-extrabold text-charcoal text-base">{p.title}</h3>
              <p className="mt-2 text-sm text-charcoal/80 leading-relaxed">{p.body}</p>
            </Reveal>
            )
          })}
        </div>
      </Section>

      {/* ── WHO IT'S FOR ─────────────────────────────────────────────── */}
      <Section id="who" eyebrow={c.who.label}>
        <Reveal><h2 className="section-h"><Highlight text={c.who.headline} hl={c.who.hl} /></h2></Reveal>
        <div className="mt-8 grid md:grid-cols-2 gap-5">
          {c.who.cards.map((card: any, i: number) => {
            const WIcon = WhoIcons[i % WhoIcons.length]
            const accent = WHO_ACCENTS[i % WHO_ACCENTS.length]
            return (
            <Reveal key={card.tag} className="card card-hover who-card p-6" style={{ transitionDelay: `${(i % 2) * 90}ms`, ['--accent' as any]: accent }}>
              <span className="who-ico [&_svg]:w-5 [&_svg]:h-5"><WIcon /></span>
              <span className="chip chip-teal">{card.tag}</span>
              <h3 className="mt-4 font-extrabold text-charcoal text-lg leading-snug">{card.head}</h3>
              <p className="mt-2 text-sm text-charcoal/80 leading-relaxed">{card.body}</p>
            </Reveal>
            )
          })}
        </div>
      </Section>

      {/* ── HERITAGE / PROOF (dark charcoal) ─────────────────────────── */}
      <section id="about" className="sec-charcoal scroll-mt-20">
        <div className="site-wrap py-16 sm:py-20 split">
          <div>
            <Reveal>
              <p className="eyebrow landing-eyebrow !text-white/70">{c.heritage.label}</p>
              <h2 className="mt-3 text-3xl sm:text-4xl font-extrabold leading-tight">
                {c.heritage.headline[0]}<br />
                <span className="text-teal">{c.heritage.headline[1]}</span>
              </h2>
            </Reveal>
            {/* the 15+ / 88,500+ figures already sit under the hero, so only the new ones are listed here */}
            <Reveal className="mt-8 grid grid-cols-2 gap-6">
              {c.heritage.stats.filter((s: any) => !['15+', '88,500+', '+15', '+88,500'].includes(s.num)).map((s: any) => (
                <div key={s.label}>
                  <p className="text-3xl sm:text-4xl font-extrabold text-teal"><CountUp value={s.num} /></p>
                  <p className="text-xs text-white/70 mt-1.5">{s.label}</p>
                </div>
              ))}
            </Reveal>
          </div>
          <div>
            <div className="space-y-4 text-white/85 leading-relaxed text-[1.05rem]">
              {c.heritage.body.map((p: string) => <p key={p.slice(0, 24)}>{p}</p>)}
            </div>
          {c.heritage.founder?.credentials && (
            <Reveal className="mt-8 flex flex-wrap gap-2.5">
              {c.heritage.founder.credentials.map((cr: string) => (
                <span key={cr} className="chip chip-onteal">{cr}</span>
              ))}
            </Reveal>
          )}
          {/* Testimonials hidden for now — placeholder content
          <div className="mt-8 grid md:grid-cols-2 gap-5">
            {c.heritage.testimonials.map((t: any, i: number) => (
              <Reveal key={t.role} className="bg-white/10 border border-white/15 rounded-2xl p-6 backdrop-blur-sm" style={{ transitionDelay: `${i * 90}ms` }}>
                <p className="text-white/90 leading-relaxed">&ldquo;{t.quote}&rdquo;</p>
                <div className="mt-4 flex items-center gap-3">
                  <span className="w-9 h-9 rounded-full bg-teal text-charcoal font-bold grid place-items-center flex-none">{t.initials}</span>
                  <div>
                    <div className="text-sm font-bold text-white">{t.name}</div>
                    <div className="text-xs text-white/60">{t.role}</div>
                  </div>
                </div>
              </Reveal>
            ))}
          </div>
          */}
          </div>
        </div>
      </section>

      {/* ── PRICING ──────────────────────────────────────────────────── */}
      <Section id="pricing" eyebrow={c.pricing.label} tint center>
        <Reveal><h2 className="section-h max-w-3xl mx-auto text-center">{<Highlight text={c.pricing.headline} hl={c.pricing.hl} />}</h2></Reveal>
        {/* previous (three plans): <div className="mt-10 grid md:grid-cols-3 gap-6 max-w-6xl mx-auto items-start text-start"> */}
        <div className={`mt-10 grid gap-6 items-start text-start ${SHOW_FREE_PLAN ? 'md:grid-cols-3' : 'md:grid-cols-2 max-w-5xl'} mx-auto`}>
          {SHOW_FREE_PLAN && (
          <Reveal className="card p-7 relative">
            <p className="font-mono text-xs uppercase tracking-widest text-teal">{c.pricing.free.label}</p>
            {/*
            <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-extrabold text-charcoal">{c.pricing.free.price}</span>
              <span className="text-xs text-charcoal/65">{c.pricing.free.priceSub}</span>
            </div>
            */}
            <p className="mt-3 text-lg font-bold text-charcoal">{c.pricing.free.priceNote}</p>
            <p className="mt-3 text-sm text-charcoal/80 leading-relaxed">{c.pricing.free.for}</p>
            <div className="h-px bg-[var(--line)] my-6" />
            <ul className="space-y-3.5 flex-1">
              {c.pricing.free.bullets.map((b: string) => (
                <li key={b} className="flex items-start gap-2.5 text-sm text-charcoal">
                  <span className="flex-none w-5 h-5 rounded-full bg-teal/15 text-teal text-[11px] font-black flex items-center justify-center mt-0.5">✓</span>
                  {b}
                </li>
              ))}
            </ul>
            <Link href="/assessment" data-track="landing_pricing_free" className="cta cta-outline mt-7 w-full">{c.pricing.free.cta}</Link>
          </Reveal>
          )}
          <Reveal className="pcard-paid rounded-[26px] p-7 relative" style={{ transitionDelay: '90ms' }}>
            <span className="pcard-badge absolute -top-3.5 start-1/2 -translate-x-1/2 rtl:translate-x-1/2">{c.pricing.paid.badge}</span>
            <p className="font-mono text-xs uppercase tracking-widest text-teal">{c.pricing.paid.label}</p>
            {/* <div className="mt-3 flex items-baseline gap-2">
              <span className="text-3xl font-extrabold text-white">{c.pricing.paid.price}</span>
              <span className="text-xs text-white/70">{c.pricing.paid.priceSub}</span>
            </div> */}
            {/* <div className="mt-3 flex items-baseline gap-2 flex-wrap">
              <span className="text-3xl font-extrabold text-white">{formatPrice('pathfinder', currency, locale)}</span>
              <span className="text-xs text-white/70">
                {locale === 'ar' ? 'سعر تعريفي · ثم ' : 'Introductory price · then '}{formatPrice('pathfinder_standard', currency, locale)}
              </span>
            </div> */}
            {/* offer price: crossed-out standard price + big introductory price */}
            <div className="mt-3 flex items-center gap-3 flex-wrap">
              {launchOn && <span className="text-xl font-semibold text-white/60 line-through decoration-2 decoration-white/70">{formatPrice('pathfinder_standard', currency, locale)}</span>}
              <span className="text-4xl font-extrabold text-white leading-none">{formatPrice('pathfinder', currency, locale)}</span>
            </div>
            {launchOn && <span className="mt-3 inline-block rounded-full bg-white/15 border border-white/40 px-3 py-1 text-xs font-bold text-white">
              {locale === 'ar' ? 'سعر الإطلاق' : 'Launch price'}
            </span>}
            <p className="mt-3 text-lg font-bold text-white">{c.pricing.paid.priceNote}</p>
            <p className="mt-3 text-sm text-white/80 leading-relaxed">{c.pricing.paid.for}</p>
            <div className="h-px bg-white/16 my-6" />
            <ul className="space-y-3.5 flex-1">
              {c.pricing.paid.bullets.map((b: string) => (
                <li key={b} className="flex items-start gap-2.5 text-sm text-white/90">
                  <span className="flex-none w-5 h-5 rounded-full bg-teal/25 text-teal text-[11px] font-black flex items-center justify-center mt-0.5">✓</span>
                  {b}
                </li>
              ))}
            </ul>
            <button
              data-track="landing_pricing_pathfinder"
              onClick={() => handlePlanCta(c.pricing.paid.code)}
              disabled={checkingOut === c.pricing.paid.code}
              className="cta mt-7 w-full !bg-white !text-primary !shadow-[0_16px_40px_-14px_rgba(0,0,0,0.4)]"
            >
              {checkingOut === c.pricing.paid.code ? '…' : `${c.pricing.paid.cta} — ${launchPrice}`}
            </button>
            <p className="mt-4 text-xs text-white/75 leading-relaxed text-center">{c.pricing.paid.note}</p>
            {isParents && (
              <button type="button" data-track="parents_gift_open_pricing" onClick={() => setGiftOpen(true)}
                className="mt-3 w-full text-sm font-bold text-white underline underline-offset-4 hover:text-white/85">{gift.card}</button>
            )}
          </Reveal>
          {/* Launchpad (enabled 4 Oct 2026): Pathfinder plus a 1:1 coaching session */}
          <Reveal className="card p-7 relative" style={{ transitionDelay: '180ms' }}>
            <p className="font-mono text-xs uppercase tracking-widest text-teal">{c.pricing.subscription.label}</p>
            {/* <div className="mt-3 flex items-baseline gap-2 flex-wrap">
              <span className="text-3xl font-extrabold text-charcoal">{formatPrice('launchpad', currency, locale)}</span>
              <span className="text-xs text-charcoal/65">{c.pricing.subscription.priceSub}</span>
            </div> */}
            {/* offer price: crossed-out standard price + launch price */}
            <div className="mt-3 flex items-center gap-3 flex-wrap">
              {launchOn && <span className="text-xl font-semibold text-charcoal/65 line-through decoration-2 decoration-charcoal/50">{formatPrice('launchpad_standard', currency, locale)}</span>}
              <span className="text-4xl font-extrabold text-charcoal leading-none">{formatPrice('launchpad', currency, locale)}</span>
            </div>
            {launchOn && <span className="mt-3 inline-block rounded-full bg-teal/10 border border-teal/40 px-3 py-1 text-xs font-bold text-teal">
              {locale === 'ar' ? 'سعر الإطلاق' : 'Launch price'}
            </span>}
            {launchOn && <p className="mt-3 text-xs text-charcoal/65">{c.pricing.subscription.priceSub}</p>}
            {/* package price vs adding coaching later to Pathfinder */}
            {launchOn && <p className="mt-3 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs leading-relaxed text-charcoal/75">
              {locale === 'ar'
                ? `سعر الإطلاق هو سعر الباقة عند شراء التقرير والتدريب معاً. إذا اشتريت مرشد المسار أولاً ثم أضفت منصة الانطلاق لاحقاً، يكون السعر ${formatPrice('launchpad_upgrade', currency, locale)}.`
                : `The launch price is the package price, for buying the report and coaching together. If you buy Pathfinder first and add Launchpad later, it costs ${formatPrice('launchpad_upgrade', currency, locale)}.`}
            </p>}
            <p className="mt-3 text-sm text-charcoal/80 leading-relaxed">{c.pricing.subscription.for}</p>
            <div className="h-px bg-[var(--line)] my-6" />
            <ul className="space-y-3.5 flex-1">
              {c.pricing.subscription.bullets.map((b: string) => (
                <li key={b} className="flex items-start gap-2.5 text-sm text-charcoal">
                  <span className="flex-none w-5 h-5 rounded-full bg-teal/15 text-teal text-[11px] font-black flex items-center justify-center mt-0.5">✓</span>
                  {b}
                </li>
              ))}
            </ul>
            <button
              data-track="landing_pricing_launchpad"
              onClick={() => handlePlanCta(c.pricing.subscription.code)}
              disabled={checkingOut === c.pricing.subscription.code}
              className="cta cta-outline mt-7 w-full"
            >
              {checkingOut === c.pricing.subscription.code ? '…' : c.pricing.subscription.cta}
            </button>
          </Reveal>
        </div>
        <Reveal className="mt-8 max-w-2xl mx-auto text-center card p-6">
          <p className="font-bold text-charcoal">{c.pricing.addOn.title}</p>
          <p className="mt-2 text-sm text-charcoal/80 leading-relaxed">{c.pricing.addOn.body}</p>
        </Reveal>
        <Reveal className="mt-8 text-sm text-charcoal/70 max-w-xl mx-auto text-center">{c.pricing.reassure}</Reveal>
      </Section>

      {/* ── FOR INSTITUTIONS (compact band) ──────────────────────────── */}
      <section className="bg-white border-y border-[var(--line)]">
        <div className="site-wrap py-16 sm:py-20 split">
          <Reveal>
            <p className="eyebrow landing-eyebrow mb-3">{c.institutions.label}</p>
            <h2 className="section-h split-h">{c.institutions.headline}</h2>
          </Reveal>
          <Reveal style={{ transitionDelay: '120ms' }}>
            <p className="text-charcoal/80 leading-relaxed text-[1.05rem]">{c.institutions.body}</p>
            <button data-track="landing_institutions_partner" onClick={() => setShowPartnerModal(true)} className="cta cta-outline mt-7 inline-flex">{c.institutions.cta}</button>
          </Reveal>
        </div>
      </section>

      {/* ── WALL OF DIRECTION: the stories again, for visitors who skipped the hero ─────────── */}
      <section id="stories" className="wd-section scroll-mt-20">
        <div className="py-16 sm:py-20">
          <WallOfDirection copy={c.wall} dir={dir} />
        </div>
      </section>

      <PartnerModal open={showPartnerModal} onClose={() => setShowPartnerModal(false)} locale={locale} source="landing_page" />

      {/* ── FAQ ──────────────────────────────────────────────────────── */}
      <section id="faq" className="bg-white border-y border-[var(--line)] scroll-mt-20">
        <div className="site-wrap py-16 sm:py-20 faq-split">
          <div className="faq-side">
            <Reveal>
              <p className="eyebrow landing-eyebrow mb-3">{locale === 'ar' ? 'الأسئلة الشائعة' : 'FAQ'}</p>
              <h2 className="section-h"><Highlight text={c.faq.headline} hl={c.faq.hl} /></h2>
              <p className="mt-5 text-charcoal/80 leading-relaxed">{locale === 'ar' ? 'ما زال لديك سؤال؟ اكتب لنا وسنرد عليك.' : 'Still have a question? Message us and a real person will reply.'}</p>
              <a href={c.footer.social[2]?.href} target="_blank" rel="noopener noreferrer" data-track="landing_faq_whatsapp" className="cta cta-teal cta-sm mt-6 inline-flex">
                {locale === 'ar' ? 'راسلنا على واتساب' : 'Chat on WhatsApp'}
              </a>
            </Reveal>
          </div>
          <Reveal className="border-t border-[var(--line)]">
            <FaqList items={c.faq.items.map((it: { q: string; a: string }) => ({ ...it, q: fillPrice(it.q), a: fillPrice(it.a) }))} />
          </Reveal>
        </div>
      </section>

      {/* ── FINAL CTA (teal, glowing constellation) ───────────────────── */}
      <section className="sec-teal relative overflow-hidden text-center py-20 sm:py-28">
        <HeroField tone="onteal" fadeMode="center" />
        {/* previous static constellation:
        <div className="absolute inset-0 z-0 opacity-50 pointer-events-none flex items-center justify-center">
          <div className="w-[min(900px,120%)] h-full">
            <LandingConstellation lit={1} theme="onblue" pulse />
          </div>
        </div> */}
        <div className="relative z-10 max-w-2xl mx-auto px-5">
          <Reveal className="flex justify-center mb-6"><Logomark size={48} tone="dark" glow /></Reveal>
          <Reveal><h2 className="text-3xl sm:text-4xl font-extrabold leading-tight">{c.finalCta.headline}</h2></Reveal>
          <Reveal><p className="mt-4 text-white/85 text-lg max-w-[30ch] mx-auto">{fillPrice(c.finalCta.sub)}</p></Reveal>
          <Reveal className="mt-8 flex flex-wrap justify-center gap-4">
            <Link href="/assessment" data-track="landing_bottom_start" className="cta cta-onteal">
              <span>{c.finalCta.cta}</span>
              <span className="cta-arrow">{arrow}</span>
            </Link>
            {isParents && (
              <button type="button" data-track="parents_gift_open_bottom" onClick={() => setGiftOpen(true)} className="cta cta-outline !text-white !border-white/70">
                <span>{gift.cta}</span>
              </button>
            )}
          </Reveal>
          <Reveal><p className="mt-6 text-xs text-white/65 max-w-[50ch] mx-auto">{c.finalCta.trust}</p></Reveal>
        </div>
      </section>

      {/* ── FOOTER (dark charcoal) ──────────────────────────────────── */}
      <footer className="bg-charcoal text-white/70">
        <div className="site-wrap py-14 grid sm:grid-cols-2 md:grid-cols-4 gap-10">
          <div>
            <Wordmark size={30} tone="dark" />
            <p className="mt-3 text-xs text-white/60 leading-relaxed">{c.footer.brandTagline}</p>
            <p className="mt-3 text-xs text-white/45">{c.footer.brandPowered}</p>
            <div className="mt-5">
              <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-teal mb-2">{c.footer.contactHead}</p>
              <a href="tel:+966550770711" dir="ltr" className="block text-sm text-white/80 hover:text-white w-fit">{c.footer.phone}</a>
              <EmailLink className="block text-sm text-white/80 hover:text-white w-fit" />
            </div>
          </div>
          <FooterCol head={c.footer.colPlatform.head} links={c.footer.colPlatform.links} hrefs={['/assessment', '#how', '#report', '#pricing']} />
          {/* <FooterCol head={c.footer.colCompany.head} links={c.footer.colCompany.links} hrefs={['#about']} /> */}
          <FooterCol head={c.footer.colCompany.head} links={c.footer.colCompany.links} hrefs={['#about', 'https://etijahcoaching.com', 'mailto:info@myetijahi.com']} />
          <div>
            <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-teal mb-2">{c.footer.colLegal.head}</p>
            {/* <p className="text-sm text-white/85 font-semibold mb-2">{c.footer.copyright}</p> (duplicate of the bottom bar) */}
            {/* <p className="text-xs text-white/55 leading-relaxed mb-2">{c.footer.legalLinks}</p> */}
            <div className="flex flex-wrap gap-x-3 gap-y-1 mb-2">
              {c.footer.legal.map((l: { label: string; href: string }) => (
                <a key={l.label} href={l.href} target="_blank" rel="noopener noreferrer" className="text-xs text-white/55 hover:text-white/80 underline">{l.label}</a>
              ))}
            </div>
            <p className="text-xs text-white/55 mb-3">{c.footer.registered}</p>
            <div className="space-y-1">
              {c.footer.social.map((s: { label: string; href: string }) => (
                <a key={s.label} href={s.href} target="_blank" rel="noopener noreferrer" className="block text-xs text-white/55 hover:text-white/80">{s.label}</a>
              ))}
            </div>
          </div>
        </div>
        <div className="border-t border-white/10">
          <div className="site-wrap py-4 text-xs text-white/45">{c.footer.copyright}</div>
        </div>
      </footer>
      {giftOpen && <ParentBuyForm plan="pathfinder" lang={locale === 'ar' ? 'ar' : 'en'} onClose={() => setGiftOpen(false)} />}
      {coachEnabled && coachHidden && <CoachSummon locale={locale as 'en' | 'ar'} onShow={showCoach} />}
      {coachEnabled && !coachHidden && (roam.target || coachDock) && (
        <CoachWidget
          locale={locale as 'en' | 'ar'} mode="landing" sessionId={getTelemetrySessionId}
          spots={roam.target ? { wide: [roam.target], narrow: [roam.target] } : undefined} onHide={hideCoach} dock={coachDock} onDock={setCoachDock}
          suggestions={LANDING_SUGGESTIONS} tip={roam.tip} onTipDismiss={roam.dismiss}
          tipChoices={roam.key === 'pricing' ? PLAN_CHOICES : undefined}
          tipAutoHideMs={roam.key === 'pricing' ? 20000 : 10000}
        />
      )}
    </div>
  )
}

function Section({
  id,
  eyebrow,
  tint,
  center,
  children,
}: {
  id?: string
  eyebrow: string
  tint?: boolean
  center?: boolean
  children: ReactNode
}) {
  return (
    <section id={id} data-coach={id} className={`scroll-mt-20 ${tint ? 'bg-white' : ''}`}>
      <div className="site-wrap py-16 sm:py-20">
        <div className={center ? 'text-center' : ''}>
          <p className="eyebrow landing-eyebrow mb-3">{eyebrow}</p>
        </div>
        {children}
      </div>
    </section>
  )
}

function FaqList({ items }: { items: { q: string; a: string }[] }) {
  const [open, setOpen] = useState(-1)
  return (
    <>
      {items.map((it, i) => (
        <div key={it.q} className={`faq-item border-b border-[var(--line)] ${open === i ? 'open' : ''}`}>
          <button
            className="w-full flex items-center gap-4 text-start py-5 font-extrabold text-charcoal hover:text-teal transition-colors"
            onClick={() => setOpen(open === i ? -1 : i)}
            aria-expanded={open === i}
          >
            <span className="flex-1">{it.q}</span>
            <span className="faq-chev flex-none w-7 h-7 rounded-full bg-teal/12 text-teal flex items-center justify-center">
              <Chevron />
            </span>
          </button>
          <div className="faq-a-wrap">
            <div className="faq-a-inner">
              <p className="pb-5 text-sm text-charcoal/80 leading-relaxed">{it.a}</p>
            </div>
          </div>
        </div>
      ))}
    </>
  )
}

function FooterCol({ head, links, hrefs }: { head: string; links: string[]; hrefs?: string[] }) {
  return (
    <div>
      <p className="font-mono text-[11px] tracking-[0.2em] uppercase text-teal mb-2">{head}</p>
      <ul className="space-y-2.5">
        {links.map((l, i) => {
          const href = hrefs?.[i]
          return (
            <li key={l} className="text-sm text-white/75">
              {href
                ? href.startsWith('/')
                  ? <Link href={href} className="hover:text-white">{l}</Link>
                  : href.startsWith('mailto:')
                    ? <EmailLink className="hover:text-white">{l}</EmailLink>
                    : <a href={href} className="hover:text-white">{l}</a>
                : <span className="cursor-default">{l}</span>}
            </li>
          )
        })}
      </ul>
    </div>
  )
}

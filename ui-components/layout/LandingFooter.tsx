'use client'

import Image from 'next/image'
import Link from 'next/link'
import { useState, type ComponentType } from 'react'
import { CURRENT_APP, getAppConfig } from '../../auth-core/config'
import type { AppName } from '../../auth-core/types'

export interface FooterLink {
  label: string
  href: string
}

/**
 * A third-party attestation badge (an auditor's SOC 2 badge, for example). The
 * app serves the image file itself and passes its intrinsic size, so the badge
 * is scaled as a whole and never cropped, recoloured or restyled: issuers'
 * usage terms generally forbid altering one.
 */
export interface FooterAttestation {
  /** Path or URL of the badge image, as issued. */
  src: string
  /** Intrinsic pixel width of the image file. */
  width: number
  /** Intrinsic pixel height of the image file. */
  height: number
  /** Alt text naming the issuer and what the badge is for. */
  alt: string
  /** One line stating what the attestation covers, shown beside the badge. */
  caption: string
  /** Where the badge and caption link. Omitted, they are not a link. */
  href?: string
}

export interface LandingFooterProps {
  /** Marketing blurb shown under the wordmark — app-specific. */
  tagline: string
  /** Links for the "Product" column — app-specific routes/anchors. */
  productLinks: FooterLink[]
  /**
   * The app's own ContactModal. When provided, a "Contact" entry appears in the
   * Company column and opens this modal; omit it to hide Contact. Kept per-app
   * (rather than shared) so each product keeps its own contact copy.
   */
  contactModal?: ComponentType<{ isOpen: boolean; onClose: () => void }>
  /**
   * Where the Company column's Blog link goes. Defaults to the platform blog on
   * robosystems.ai; an app with its own blog lane (roboledger.ai/blog since
   * 2026-09-02) passes its own path so the footer sends readers to that lane.
   */
  blogHref?: string
  /**
   * An attestation badge shown under the social row, with its caption. Omitted,
   * nothing is rendered. An external `href` opens in a new tab.
   */
  attestation?: FooterAttestation
}

/** Fixed cross-app ordering for the Applications column. */
const APP_ORDER: AppName[] = ['robosystems', 'roboledger', 'roboinvestor']

const linkClass = 'text-gray-400 transition-colors hover:text-white'
const headingClass =
  'mb-4 text-sm font-semibold tracking-wider text-gray-400 uppercase'

/**
 * The shared marketing-site footer for all three apps. The brand column, social
 * row, the Applications cross-links (the three apps, then xbrlkit), the Company
 * column and copyright are derived from CURRENT_APP + APP_CONFIGS so each app
 * reskins automatically;
 * only the tagline and Product links vary and are passed in. Contact stays
 * per-app via the `contactModal` prop.
 */
export function LandingFooter({
  tagline,
  productLinks,
  contactModal: ContactModal,
  blogHref,
  attestation,
}: LandingFooterProps) {
  const [showContact, setShowContact] = useState(false)
  const current = getAppConfig(CURRENT_APP)
  const isRoboSystems = CURRENT_APP === 'robosystems'
  // RoboSystems serves About, the platform blog, Privacy and Terms itself; the other
  // apps link out to it.
  const companyBase = isRoboSystems ? '' : getAppConfig('robosystems').url
  const companyLinkProps = isRoboSystems
    ? {}
    : { target: '_blank', rel: 'noopener noreferrer' }
  // Research lives on roboinvestor.ai (robosystems.ai redirects there since
  // 2026-09-02), so it resolves against that app, not the platform site.
  const isRoboInvestor = CURRENT_APP === 'roboinvestor'
  const researchHref = isRoboInvestor
    ? '/research'
    : `${getAppConfig('roboinvestor').url}/research`
  const researchLinkProps = isRoboInvestor
    ? {}
    : { target: '_blank', rel: 'noopener noreferrer' }
  const resolvedBlogHref = blogHref ?? `${companyBase}/blog`
  // A same-site path opens in the same tab; an external site opens in a new one.
  const blogLinkProps = resolvedBlogHref.startsWith('/') ? {} : companyLinkProps
  const attestationBody = attestation && (
    <>
      <Image
        src={attestation.src}
        alt={attestation.alt}
        width={attestation.width}
        height={attestation.height}
        className="h-10 w-auto shrink-0"
      />
      <span className="text-xs text-gray-400">{attestation.caption}</span>
    </>
  )

  return (
    <footer className="border-t border-gray-800 bg-zinc-950">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-4 md:grid-cols-5 lg:gap-6">
          <div className="md:col-span-2">
            <div className="mb-4 flex items-center gap-2">
              <Image
                src={`/images/logos/${CURRENT_APP}.png`}
                alt={current.displayName}
                width={32}
                height={32}
                className="rounded-lg"
              />
              <span className="font-heading text-xl font-semibold text-white">
                {current.displayName}
              </span>
            </div>
            <p className="mb-4 max-w-md text-sm text-gray-400">{tagline}</p>
            <div className="flex gap-4">
              <Link
                href="https://github.com/RoboFinSystems"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="RoboSystems on GitHub"
                className={linkClass}
              >
                <svg
                  className="h-6 w-6"
                  fill="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path d="M12 0c-6.626 0-12 5.373-12 12 0 5.302 3.438 9.8 8.207 11.387.599.111.793-.261.793-.577v-2.234c-3.338.726-4.033-1.416-4.033-1.416-.546-1.387-1.333-1.756-1.333-1.756-1.089-.745.083-.729.083-.729 1.205.084 1.839 1.237 1.839 1.237 1.07 1.834 2.807 1.304 3.492.997.107-.775.418-1.305.762-1.604-2.665-.305-5.467-1.334-5.467-5.931 0-1.311.469-2.381 1.236-3.221-.124-.303-.535-1.524.117-3.176 0 0 1.008-.322 3.301 1.23.957-.266 1.983-.399 3.003-.404 1.02.005 2.047.138 3.006.404 2.291-1.552 3.297-1.23 3.297-1.23.653 1.653.242 2.874.118 3.176.77.84 1.235 1.911 1.235 3.221 0 4.609-2.807 5.624-5.479 5.921.43.372.823 1.102.823 2.222v3.293c0 .319.192.694.801.576 4.765-1.589 8.199-6.086 8.199-11.386 0-6.627-5.373-12-12-12z" />
                </svg>
              </Link>
              <Link
                href="https://x.com/robofinsystems"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="RoboSystems on X"
                className={linkClass}
              >
                <svg
                  className="h-6 w-6"
                  fill="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
                </svg>
              </Link>
              <Link
                href="https://www.linkedin.com/company/robosystems"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="RoboSystems on LinkedIn"
                className={linkClass}
              >
                <svg
                  className="h-6 w-6"
                  fill="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                </svg>
              </Link>
              <Link
                href="https://www.youtube.com/@RoboSystems"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="RoboSystems on YouTube"
                className={linkClass}
              >
                <svg
                  className="h-6 w-6"
                  fill="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path d="M23.498 6.186a3.016 3.016 0 0 0-2.122-2.136C19.505 3.545 12 3.545 12 3.545s-7.505 0-9.377.505A3.017 3.017 0 0 0 .502 6.186C0 8.07 0 12 0 12s0 3.93.502 5.814a3.016 3.016 0 0 0 2.122 2.136c1.871.505 9.376.505 9.376.505s7.505 0 9.377-.505a3.015 3.015 0 0 0 2.122-2.136C24 15.93 24 12 24 12s0-3.93-.502-5.814zM9.545 15.568V8.432L15.818 12l-6.273 3.568z" />
                </svg>
              </Link>
              <Link
                href="https://robosystems.substack.com"
                target="_blank"
                rel="noopener noreferrer"
                aria-label="RoboSystems on Substack"
                className={linkClass}
              >
                <svg
                  className="h-6 w-6"
                  fill="currentColor"
                  viewBox="0 0 24 24"
                >
                  <path d="M22.539 8.242H1.46V5.406h21.08v2.836zM1.46 10.812V24L12 18.11 22.54 24V10.812H1.46zM22.54 0H1.46v2.836h21.08V0z" />
                </svg>
              </Link>
            </div>
            {attestation &&
              (attestation.href ? (
                <Link
                  href={attestation.href}
                  {...(attestation.href.startsWith('/')
                    ? {}
                    : { target: '_blank', rel: 'noopener noreferrer' })}
                  className="mt-6 flex max-w-md items-center gap-3 transition-opacity hover:opacity-80"
                >
                  {attestationBody}
                </Link>
              ) : (
                <div className="mt-6 flex max-w-md items-center gap-3">
                  {attestationBody}
                </div>
              ))}
          </div>

          <div>
            <h3 className={headingClass}>Product</h3>
            <ul className="space-y-2 text-sm">
              {productLinks.map((link) => (
                <li key={link.href}>
                  <Link href={link.href} className={linkClass}>
                    {link.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div>
            <h3 className={headingClass}>Applications</h3>
            <ul className="space-y-2 text-sm">
              {APP_ORDER.map((app) => {
                const cfg = getAppConfig(app)
                const isCurrent = app === CURRENT_APP
                return (
                  <li key={app}>
                    <Link
                      href={cfg.url}
                      {...(isCurrent
                        ? {}
                        : { target: '_blank', rel: 'noopener noreferrer' })}
                      className={linkClass}
                    >
                      {cfg.displayName}
                    </Link>
                  </li>
                )
              })}
              <li>
                {/* xbrlkit, the free report viewer with its MCP server, is an
                    application in its own right, listed after the three apps. It
                    is a standalone site on its own domain, not an app config, so it
                    is always an external link (absolute URL, new tab) from every
                    app. Named the way the site names itself: "viewer" left its
                    wordmark when /mcp made it a second function. */}
                <Link
                  href="https://xbrlkit.com"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  xbrlkit
                </Link>
              </li>
            </ul>
          </div>

          <div>
            <h3 className={headingClass}>Company</h3>
            <ul className="space-y-2 text-sm">
              <li>
                <Link
                  href={`${companyBase}/about`}
                  {...companyLinkProps}
                  className={linkClass}
                >
                  About
                </Link>
              </li>
              <li>
                <Link
                  href={researchHref}
                  {...researchLinkProps}
                  className={linkClass}
                >
                  Research
                </Link>
              </li>
              <li>
                <Link
                  href={resolvedBlogHref}
                  {...blogLinkProps}
                  className={linkClass}
                >
                  Blog
                </Link>
              </li>
              <li>
                <Link
                  href={`${companyBase}/pages/privacy`}
                  {...companyLinkProps}
                  className={linkClass}
                >
                  Privacy
                </Link>
              </li>
              <li>
                <Link
                  href={`${companyBase}/pages/terms`}
                  {...companyLinkProps}
                  className={linkClass}
                >
                  Terms
                </Link>
              </li>
              <li>
                {/* Compliance portal on its own subdomain — always an external
                    link (absolute URL, new tab) from every app. */}
                <Link
                  href="https://trust.robosystems.ai"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  Trust Center
                </Link>
              </li>
              <li>
                {/* Uptime + incident history on its own subdomain, hosted
                    independently of the platform so it stays up during an
                    outage — always an external link (absolute URL, new tab)
                    from every app. */}
                <Link
                  href="https://status.robosystems.ai"
                  target="_blank"
                  rel="noopener noreferrer"
                  className={linkClass}
                >
                  Status
                </Link>
              </li>
              {ContactModal && (
                <li>
                  <button
                    onClick={() => setShowContact(true)}
                    className={linkClass}
                  >
                    Contact
                  </button>
                </li>
              )}
            </ul>
          </div>
        </div>

        <div className="mt-8 border-t border-gray-800 pt-8 text-center text-sm text-gray-400">
          <p>&copy; {new Date().getFullYear()} RFS LLC. All rights reserved.</p>
          {/* Harbinger FinLab is a separate company (a forward-deployed
              engineer for finance; its entry scope is the Finance AI
              Deployment), so it is credited here rather than listed in the
              Company column. */}
          <p className="mt-2">
            A forward-deployed engineer for finance:{' '}
            <Link
              href="https://harbinger.finance"
              target="_blank"
              rel="noopener noreferrer"
              className="text-gray-300 transition-colors hover:text-white"
            >
              Harbinger FinLab
            </Link>
          </p>
        </div>
      </div>

      {ContactModal && (
        <ContactModal
          isOpen={showContact}
          onClose={() => setShowContact(false)}
        />
      )}
    </footer>
  )
}

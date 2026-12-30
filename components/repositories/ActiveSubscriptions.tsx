'use client'

import * as SDK from '@robosystems/client'
import { useCallback, useEffect, useState } from 'react'
import { GoRepo } from 'react-icons/go'
import {
  HiBookOpen,
  HiCheckCircle,
  HiCloudDownload,
  HiCreditCard,
  HiExclamationCircle,
  HiGlobeAlt,
  HiLightningBolt,
  HiRefresh,
  HiSwitchHorizontal,
  HiTerminal,
  HiXCircle,
} from 'react-icons/hi'
import { useGraphContext } from '../../contexts/graph-context'
import { useOrg } from '../../contexts/org-context'
import { useServiceOfferings } from '../../contexts/service-offerings-context'
import { useToast } from '../../hooks/use-toast'
import { useUser } from '../../hooks/use-user'
import { unwrapSdk } from '../../lib/sdk-errors'
import { utcDate } from '../../lib/utc-date'
import { Alert, Badge, Button, Card, Spinner } from '../../ui'
import { heldSeats, seatDate, seatEndsAt, seatState } from './seat-status'

// The id field contains the subscription ID. `trial_ends_at` arrived in
// @robosystems/client 2.37; the peer range starts below it, so the field is
// named here rather than read off the SDK type.
type SubscriptionInfo = SDK.GraphSubscriptionResponse & {
  trial_ends_at?: string | null
}

export interface ActiveSubscriptionsProps {
  /** Called when user clicks "Open Console" for a repository */
  onOpenConsole?: (repositoryId: string) => void
  /** Called when user clicks "Credits & Usage" for a repository */
  onOpenUsage?: (repositoryId: string) => void
  /** Called when user clicks "Getting Started" for a repository */
  onGettingStarted?: (repositoryId: string) => void
  /** Called when user clicks "Backups" for a repository */
  onBackups?: (repositoryId: string) => void
  /** Called when user clicks "Billing Details" */
  onBilling?: () => void
  /** Called when user clicks "Browse Repositories" */
  onBrowse?: () => void
  /**
   * Called when user clicks "Cancel Subscription" for a repository.
   * Receives the full subscription object so the parent can drive a
   * cancel modal with both period-end and immediate modes.
   */
  onCancel?: (subscription: SubscriptionInfo) => void
  /**
   * Called when user clicks "Keep Subscription" on a seat cancelled for the
   * end of its period. Without it the seat shows only when it ends.
   */
  onKeep?: (subscription: SubscriptionInfo) => void
  /** Fallback component to render when there are no active subscriptions */
  emptyState?: React.ReactNode
  /** Shown under the page header, above the subscriptions (e.g. a trial notice) */
  banner?: React.ReactNode
}

export function ActiveSubscriptions({
  onOpenConsole,
  onOpenUsage,
  onGettingStarted,
  onBackups,
  onBilling,
  onBrowse,
  onCancel,
  onKeep,
  emptyState,
  banner,
}: ActiveSubscriptionsProps) {
  const [userSubscriptions, setUserSubscriptions] = useState<
    SubscriptionInfo[]
  >([])
  const [loading, setLoading] = useState(true)
  // A failed subscription read must not render as "no subscriptions": that
  // offers Subscribe on repositories the org already holds.
  const [loadError, setLoadError] = useState<string | null>(null)
  const { showError, ToastContainer } = useToast()
  const { currentOrg } = useOrg()
  const { user } = useUser()
  const { offerings, isLoading: offeringsLoading } = useServiceOfferings()
  const { setCurrentGraph } = useGraphContext()

  const loadData = useCallback(async () => {
    if (!currentOrg?.id) {
      setLoading(false)
      return
    }

    try {
      setLoading(true)
      setLoadError(null)

      const subscriptions = unwrapSdk(
        await SDK.listOrgSubscriptions({
          path: { org_id: currentOrg.id },
        })
      )

      if (subscriptions) {
        // An owner or admin is listed every member's seat; the viewer's
        // subscription is only their own (or an org seat with no owner).
        const repositorySubscriptions = (subscriptions || []).filter(
          (sub: SDK.GraphSubscriptionResponse) =>
            sub.resource_type === 'repository' &&
            (!sub.user_id || sub.user_id === user?.id)
        )
        setUserSubscriptions(repositorySubscriptions as SubscriptionInfo[])
      } else {
        setUserSubscriptions([])
      }
    } catch (error) {
      console.error('Failed to load user subscriptions:', error)
      const message =
        error instanceof Error && error.message
          ? `Failed to load subscriptions: ${error.message}`
          : 'Failed to load subscriptions'
      setLoadError(message)
      showError(message)
    } finally {
      setLoading(false)
    }
  }, [currentOrg?.id, user?.id, showError])

  useEffect(() => {
    loadData()
  }, [loadData])

  if (loading || offeringsLoading) {
    return (
      <div className="flex min-h-[400px] items-center justify-center">
        <Spinner size="xl" />
      </div>
    )
  }

  if (loadError) {
    return (
      <div className="space-y-6">
        <ToastContainer />
        <Card>
          <div className="flex flex-col items-center gap-4 py-8 text-center">
            <p className="text-zinc-700 dark:text-zinc-300">{loadError}</p>
            <Button color="gray" onClick={() => loadData()}>
              Try again
            </Button>
          </div>
        </Card>
      </div>
    )
  }

  // A failed payment or a cancellation that has not run out is still a seat:
  // dropping it would offer Subscribe, which the API refuses.
  const activeSubscriptions = heldSeats(userSubscriptions)

  if (activeSubscriptions.length === 0) {
    return <>{emptyState}</>
  }

  const handleOpenConsole = async (repositoryId: string) => {
    try {
      await setCurrentGraph(repositoryId)
    } catch (error) {
      console.warn('Failed to set graph, navigating anyway:', error)
    }
    onOpenConsole?.(repositoryId)
  }

  const handleOpenUsage = async (repositoryId: string) => {
    try {
      await setCurrentGraph(repositoryId)
    } catch (error) {
      console.warn('Failed to set graph, navigating anyway:', error)
    }
    onOpenUsage?.(repositoryId)
  }

  const handleOpenBackups = async (repositoryId: string) => {
    try {
      await setCurrentGraph(repositoryId)
    } catch (error) {
      console.warn('Failed to set graph, navigating anyway:', error)
    }
    onBackups?.(repositoryId)
  }

  return (
    <div className="space-y-6">
      <ToastContainer />

      {/* Header */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 items-center gap-3 sm:gap-4">
          <div className="from-primary-500 to-secondary-600 shrink-0 rounded-lg bg-gradient-to-br p-2.5 sm:p-3">
            <HiGlobeAlt className="h-6 w-6 text-white sm:h-8 sm:w-8" />
          </div>
          <div className="min-w-0">
            <h1 className="font-heading text-2xl font-bold break-words text-zinc-900 sm:text-3xl dark:text-zinc-100">
              Repository Subscriptions
            </h1>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              Browse shared public datasets
            </p>
          </div>
        </div>
        {onBrowse && (
          <Button onClick={onBrowse} color="purple">
            <HiGlobeAlt className="mr-2 h-4 w-4" />
            Browse Repositories
          </Button>
        )}
      </div>

      {banner}

      {/* Active Subscriptions */}
      {activeSubscriptions.map((subscription) => {
        const repoOffering =
          offerings?.repositoryPlans?.[subscription.resource_id]

        const planFeatures = repoOffering?.plans?.find(
          (p: any) =>
            p.plan.toLowerCase() === subscription.plan_name.toLowerCase()
        )?.features

        const state = seatState(subscription)
        const endsAt = seatEndsAt(subscription)
        const hasAccess = state !== 'suspended' && state !== 'setting_up'

        return (
          <Card key={subscription.resource_id}>
            <div className="space-y-6">
              {/* Repository Header with Status */}
              <div className="flex items-start justify-between">
                <div className="flex items-start gap-4">
                  <div className="from-primary-500 to-secondary-600 rounded-lg bg-gradient-to-br p-3">
                    <GoRepo className="h-8 w-8 text-white" />
                  </div>
                  <div>
                    <h2 className="font-heading text-2xl font-bold text-zinc-900 dark:text-zinc-100">
                      {repoOffering?.name ||
                        subscription.resource_id.toUpperCase()}
                    </h2>
                    <p className="mt-1 text-zinc-600 dark:text-zinc-400">
                      {repoOffering?.description ||
                        'Shared repository subscription'}
                    </p>
                    <div className="mt-2 flex">
                      <Badge color="purple">
                        {subscription.plan_name.charAt(0).toUpperCase() +
                          subscription.plan_name.slice(1)}{' '}
                        Plan
                      </Badge>
                    </div>
                  </div>
                </div>
                {state === 'trial' && subscription.trial_ends_at ? (
                  <Badge color="info" icon={HiCheckCircle}>
                    Free trial, ends{' '}
                    {utcDate(subscription.trial_ends_at).toLocaleDateString(
                      undefined,
                      { month: 'short', day: 'numeric' }
                    )}
                  </Badge>
                ) : state === 'ending' && endsAt ? (
                  <Badge color="warning" icon={HiExclamationCircle}>
                    Cancelled, ends {seatDate(endsAt)}
                  </Badge>
                ) : state === 'payment_failed' ? (
                  <Badge color="failure" icon={HiExclamationCircle}>
                    Payment failed
                  </Badge>
                ) : state === 'suspended' ? (
                  <Badge color="failure" icon={HiExclamationCircle}>
                    Suspended
                  </Badge>
                ) : state === 'paused' ? (
                  <Badge color="warning" icon={HiExclamationCircle}>
                    Paused
                  </Badge>
                ) : state === 'setting_up' ? (
                  <Badge color="info">Setting up</Badge>
                ) : (
                  <Badge color="success" icon={HiCheckCircle}>
                    {state === 'upgrading' ? 'Changing plan' : 'Active'}
                  </Badge>
                )}
              </div>

              {(state === 'payment_failed' || state === 'suspended') && (
                <Alert color="failure" icon={HiExclamationCircle}>
                  <p className="text-sm">
                    {state === 'payment_failed'
                      ? 'The last payment for this subscription failed. You still have access while it is retried.'
                      : 'Access is suspended until this subscription is paid.'}{' '}
                    An owner of your organization can update the card.
                  </p>
                </Alert>
              )}

              {state === 'paused' && (
                <Alert color="warning" icon={HiExclamationCircle}>
                  <p className="text-sm">
                    This subscription is paused. Contact support to resume it.
                  </p>
                </Alert>
              )}

              {/* Management Actions */}
              <div className="border-t border-zinc-200 pt-6 dark:border-zinc-700">
                <h4 className="font-heading mb-4 text-sm font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                  Quick Actions
                </h4>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                  {onGettingStarted && (
                    <Button
                      color="gray"
                      onClick={() => onGettingStarted(subscription.resource_id)}
                      className="justify-start"
                    >
                      <HiBookOpen className="mr-2 h-4 w-4" />
                      Getting Started
                    </Button>
                  )}

                  {onOpenConsole && hasAccess && (
                    <Button
                      color="gray"
                      onClick={() =>
                        handleOpenConsole(subscription.resource_id)
                      }
                      className="justify-start"
                    >
                      <HiTerminal className="mr-2 h-4 w-4" />
                      Console
                    </Button>
                  )}

                  {onOpenUsage && hasAccess && (
                    <Button
                      color="gray"
                      onClick={() => handleOpenUsage(subscription.resource_id)}
                      className="justify-start"
                    >
                      <HiLightningBolt className="mr-2 h-4 w-4" />
                      Credits & Usage
                    </Button>
                  )}

                  {onBackups && hasAccess && (
                    <Button
                      color="gray"
                      onClick={() =>
                        handleOpenBackups(subscription.resource_id)
                      }
                      className="justify-start"
                    >
                      <HiCloudDownload className="mr-2 h-4 w-4" />
                      Backups
                    </Button>
                  )}

                  {onBrowse && (state === 'active' || state === 'trial') && (
                    <Button
                      color="gray"
                      onClick={onBrowse}
                      className="justify-start"
                    >
                      <HiSwitchHorizontal className="mr-2 h-4 w-4" />
                      Change Plan
                    </Button>
                  )}

                  {onBilling && (
                    <Button
                      color="gray"
                      onClick={onBilling}
                      className="justify-start"
                    >
                      <HiCreditCard className="mr-2 h-4 w-4" />
                      Billing Details
                    </Button>
                  )}

                  {onKeep && state === 'ending' && (
                    <Button
                      color="gray"
                      onClick={() => onKeep(subscription)}
                      className="justify-start"
                    >
                      <HiRefresh className="mr-2 h-4 w-4" />
                      Keep Subscription
                    </Button>
                  )}

                  {onCancel &&
                    state !== 'ending' &&
                    state !== 'upgrading' &&
                    state !== 'setting_up' && (
                      <Button
                        color="failure"
                        outline
                        onClick={() => onCancel(subscription)}
                        className="justify-start"
                      >
                        <HiXCircle className="mr-2 h-4 w-4" />
                        Cancel Subscription
                      </Button>
                    )}
                </div>
              </div>

              {/* Plan Details */}
              {planFeatures && planFeatures.length > 0 && (
                <div className="border-t border-zinc-200 pt-6 dark:border-zinc-700">
                  <h4 className="font-heading mb-4 text-sm font-semibold tracking-wide text-zinc-500 uppercase dark:text-zinc-400">
                    Plan Features
                  </h4>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                    {planFeatures.map((feature: string, idx: number) => (
                      <div key={idx} className="flex items-start gap-2">
                        <HiCheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
                        <span className="text-sm text-zinc-600 dark:text-zinc-400">
                          {feature}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </Card>
        )
      })}
    </div>
  )
}

'use client'

import * as SDK from '@robosystems/client'
import { useCallback, useEffect, useState } from 'react'
import { GoRepo } from 'react-icons/go'
import {
  HiArrowDown,
  HiArrowUp,
  HiCheckCircle,
  HiDatabase,
  HiGlobeAlt,
  HiInformationCircle,
} from 'react-icons/hi'
import { useGraphContext } from '../../contexts/graph-context'
import { useOrg } from '../../contexts/org-context'
import { useServiceOfferings } from '../../contexts/service-offerings-context'
import { useToast } from '../../hooks/use-toast'
import { useUser } from '../../hooks/use-user'
import { unwrapSdk } from '../../lib/sdk-errors'
import { utcDate } from '../../lib/utc-date'
import { useRepositorySubscription } from '../../task-monitoring/operationHooks'
import {
  Alert,
  Badge,
  Button,
  Card,
  Modal,
  ModalBody,
  ModalFooter,
  ModalHeader,
  Spinner,
} from '../../ui'
import {
  heldSeats,
  isSettingUp,
  seatDate,
  seatEndsAt,
  seatState,
} from './seat-status'

// The id field contains the subscription ID.
// `trial_ends_at` arrived in @robosystems/client 2.37; the peer range starts
// below it, so the field is named here rather than read off the SDK type.
type SubscriptionInfo = SDK.GraphSubscriptionResponse & {
  trial_ends_at?: string | null
}

// Type for repository plan from offerings
type RepositoryPlan = {
  enabled: boolean
  comingSoon?: boolean
  trialDays?: number
  name: string
  description: string
  plans: Array<{
    plan: string
    name: string
    price: number
    monthlyPrice: number
    credits: number
    monthlyCredits: number
    features: string[]
  }>
}

export interface BrowseRepositoriesProps {
  /** Called after successful subscription with the repository type */
  onSubscribed?: (repositoryType: string) => void
  /** Called when user wants to view their subscriptions */
  onViewSubscriptions?: () => void
  /** Whether to show the header section */
  showHeader?: boolean
  /** Whether to show the "How it Works" info card */
  showInfoCard?: boolean
}

export function BrowseRepositories({
  onSubscribed,
  onViewSubscriptions,
  showHeader = true,
  showInfoCard = true,
}: BrowseRepositoriesProps) {
  const [userSubscriptions, setUserSubscriptions] = useState<
    SubscriptionInfo[]
  >([])
  // Repositories anyone in the org has already subscribed to: the free trial
  // is one per subscriber and per org, so those open on the paid plan.
  const [trialSpent, setTrialSpent] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  // A failed subscription read must not render as "no subscriptions": that
  // offers Subscribe on repositories the org already holds.
  const [loadError, setLoadError] = useState<string | null>(null)
  const [subscribing, setSubscribing] = useState<string | null>(null)
  const [changingPlan, setChangingPlan] = useState(false)
  const [planChangeModal, setPlanChangeModal] = useState<{
    repoType: string
    repoName: string
    currentPlan: string
    currentPlanName: string
    currentPrice: number
    newPlan: string
    newPlanName: string
    newPrice: number
    isUpgrade: boolean
    /** Set while the seat is on its free trial: when that trial ends. */
    trialEndsAt?: string
  } | null>(null)
  const { showSuccess, showError, ToastContainer } = useToast()
  // A refused subscribe stays on the page: a toast fades before an
  // unverified user has read where to verify.
  const [subscribeError, setSubscribeError] = useState<string | null>(null)
  const { currentOrg } = useOrg()
  const { user } = useUser()
  const { offerings, isLoading: offeringsLoading } = useServiceOfferings()
  const repositorySubscription = useRepositorySubscription()
  const { setCurrentGraph, refreshGraphs } = useGraphContext()

  const loadData = useCallback(async () => {
    if (!currentOrg?.id) {
      setLoading(false)
      return
    }

    try {
      setLoading(true)
      setLoadError(null)

      // Load org subscriptions and filter for repositories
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
        setTrialSpent(
          new Set(
            (subscriptions || [])
              .filter(
                (sub: SDK.GraphSubscriptionResponse) =>
                  sub.resource_type === 'repository' &&
                  sub.resource_id &&
                  sub.status !== 'failed'
              )
              .map((sub: SDK.GraphSubscriptionResponse) => sub.resource_id)
          )
        )
      } else {
        setUserSubscriptions([])
        setTrialSpent(new Set())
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

  const handleSubscribe = async (repositoryType: string, tier: string) => {
    if (!currentOrg?.id) {
      showError('No organization found')
      return
    }

    try {
      setSubscribeError(null)
      setSubscribing(`${repositoryType}-${tier}`)

      const result = await repositorySubscription.subscribe({
        repository_name: repositoryType,
        plan_name: tier,
        org_id: currentOrg.id,
      })

      // If result indicates checkout is required, the hook will have already redirected
      if (result && 'requires_checkout' in result) {
        return
      }

      const trialDays = trialSpent.has(repositoryType)
        ? 0
        : ((offerings?.repositoryPlans?.[repositoryType] as RepositoryPlan)
            ?.trialDays ?? 0)
      showSuccess(
        trialDays > 0
          ? `Your ${trialDays}-day free trial has started. Your card is charged when it ends.`
          : 'Successfully subscribed to repository!'
      )

      // Reload subscriptions
      await loadData()

      // Refresh the graphs list to include the new repository
      await refreshGraphs()

      // Set the repository as the current graph context
      await setCurrentGraph(repositoryType)

      // Notify parent
      onSubscribed?.(repositoryType)
    } catch (error) {
      console.error('Failed to subscribe:', error)
      setSubscribeError(
        error instanceof Error
          ? error.message
          : 'Failed to subscribe to repository'
      )
    } finally {
      setSubscribing(null)
    }
  }

  // Failed payments and cancellations that have not run out included: a second
  // seat beside the first would be refused, or charged for twice.
  const seats = heldSeats(userSubscriptions)
  // An order being set up may not name its repository yet, so it holds back
  // Subscribe on every one that is not already held.
  const settingUp = isSettingUp(userSubscriptions)
  const getUserSubscription = (repositoryName: string) =>
    seats.find((sub) => sub.resource_id === repositoryName)

  const handleChangePlan = (
    repoType: string,
    repoName: string,
    currentPlan: string,
    currentPlanName: string,
    currentPrice: number,
    newPlan: string,
    newPlanName: string,
    newPrice: number,
    trialEndsAt?: string
  ) => {
    setPlanChangeModal({
      repoType,
      repoName,
      currentPlan,
      currentPlanName,
      currentPrice,
      newPlan,
      newPlanName,
      newPrice,
      isUpgrade: newPrice > currentPrice,
      trialEndsAt,
    })
  }

  const handleChangePlanConfirm = async () => {
    if (!planChangeModal) return

    try {
      setChangingPlan(true)

      await repositorySubscription.changePlan({
        repository_name: planChangeModal.repoType,
        new_plan_name: planChangeModal.newPlan,
      })

      showSuccess(
        `Successfully ${planChangeModal.isUpgrade ? 'upgraded' : 'downgraded'} to ${planChangeModal.newPlanName}`
      )

      setPlanChangeModal(null)
      await loadData()
    } catch (error) {
      console.error('Failed to change plan:', error)
      showError(
        error instanceof Error ? error.message : 'Failed to change plan'
      )
    } finally {
      setChangingPlan(false)
    }
  }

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

  const hasActiveSubscriptions = seats.length > 0

  return (
    <div className="space-y-6">
      <ToastContainer />

      {/* Header */}
      {showHeader && (
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <div className="from-primary-500 to-secondary-600 shrink-0 rounded-lg bg-gradient-to-br p-2.5 sm:p-3">
              <HiGlobeAlt className="h-6 w-6 text-white sm:h-8 sm:w-8" />
            </div>
            <div className="min-w-0">
              <h1 className="font-heading text-2xl font-bold break-words text-zinc-900 sm:text-3xl dark:text-zinc-100">
                Browse Repositories
              </h1>
              <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
                Subscribe to read-only graph databases containing curated data
              </p>
            </div>
          </div>
          {hasActiveSubscriptions && onViewSubscriptions && (
            <Button onClick={onViewSubscriptions} color="gray">
              View My Subscriptions
            </Button>
          )}
        </div>
      )}

      {/* How it Works Card */}
      {showInfoCard && (
        <Card>
          <div className="flex items-start gap-4">
            <div className="bg-primary-100 dark:bg-primary-900/30 rounded-lg p-3">
              <HiInformationCircle className="text-primary-600 dark:text-primary-400 h-6 w-6" />
            </div>
            <div className="flex-1">
              <h3 className="font-heading mb-3 text-lg font-semibold text-zinc-900 dark:text-white">
                How Shared Repositories Work
              </h3>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div className="flex items-start gap-2">
                  <div className="bg-primary-500 mt-1 h-2 w-2 rounded-full"></div>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">
                    Subscribe to gain read-only access to curated graph
                    databases
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <div className="bg-primary-500 mt-1 h-2 w-2 rounded-full"></div>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">
                    Queries and MCP tools are included. Credits are for AI only.
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <div className="bg-primary-500 mt-1 h-2 w-2 rounded-full"></div>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">
                    Generate API keys to access repositories via MCP tools in AI
                    apps
                  </span>
                </div>
                <div className="flex items-start gap-2">
                  <div className="bg-primary-500 mt-1 h-2 w-2 rounded-full"></div>
                  <span className="text-sm text-zinc-600 dark:text-zinc-400">
                    Different tiers offer varying credit limits and features
                  </span>
                </div>
              </div>
            </div>
          </div>
        </Card>
      )}

      {/* Available Repositories */}
      {offerings?.repositoryPlans &&
        Object.entries(offerings.repositoryPlans)
          .filter(([_, repo]) => {
            const repoData = repo as RepositoryPlan
            return repoData.enabled && !repoData.comingSoon
          })
          .map(([repoType, repo]) => {
            const repoData = repo as RepositoryPlan
            const userSub = getUserSubscription(repoType)
            const trialDays =
              !userSub && !trialSpent.has(repoType)
                ? (repoData.trialDays ?? 0)
                : 0
            const trialEndsAt = userSub?.trial_ends_at
            const state = userSub ? seatState(userSub) : null
            const onTrial = state === 'trial'
            const endsAt = userSub ? seatEndsAt(userSub) : null
            // The API changes the plan of an active seat only.
            const planLocked =
              state !== null && state !== 'active' && state !== 'trial'
            const badge =
              state === 'trial'
                ? { color: 'info', label: 'Free trial' }
                : state === 'ending' && endsAt
                  ? {
                      color: 'warning',
                      label: `Cancelled, ends ${seatDate(endsAt)}`,
                    }
                  : state === 'payment_failed'
                    ? { color: 'failure', label: 'Payment failed' }
                    : state === 'suspended'
                      ? { color: 'failure', label: 'Suspended' }
                      : state === 'paused'
                        ? { color: 'warning', label: 'Paused' }
                        : state === 'setting_up'
                          ? { color: 'info', label: 'Setting up' }
                          : state === 'upgrading'
                            ? { color: 'info', label: 'Changing plan' }
                            : { color: 'success', label: 'Active' }

            return (
              <Card key={repoType} className="overflow-hidden">
                <div className="space-y-6">
                  {/* Repository Header */}
                  <div className="flex items-start justify-between">
                    <div className="flex items-start gap-4">
                      <div className="from-primary-500 to-secondary-600 rounded-lg bg-gradient-to-br p-3">
                        <GoRepo className="h-8 w-8 text-white" />
                      </div>
                      <div>
                        <h2 className="font-heading text-2xl font-bold text-zinc-900 dark:text-zinc-100">
                          {repoData.name}
                        </h2>
                        <p className="mt-1 text-zinc-600 dark:text-zinc-400">
                          {repoData.description}
                        </p>
                      </div>
                    </div>
                    {userSub && (
                      <Badge
                        color={badge.color}
                        icon={
                          state === 'active' || state === 'trial'
                            ? HiCheckCircle
                            : HiInformationCircle
                        }
                        size="lg"
                      >
                        {badge.label} -{' '}
                        {userSub.plan_name.charAt(0).toUpperCase() +
                          userSub.plan_name.slice(1)}
                      </Badge>
                    )}
                  </div>

                  {trialDays > 0 && (
                    <Alert color="info" icon={HiInformationCircle}>
                      <p className="text-sm">
                        <span className="font-semibold">
                          Start with a {trialDays}-day free trial on either
                          plan.
                        </span>{' '}
                        The trial opens the analysis tools over MCP and the API,
                        at lower rate limits than the plan. Raw Cypher queries,
                        the AI analyst and your monthly credits open with the
                        first payment. No card is needed to start: add one
                        before the trial ends and your plan starts when it does,
                        or start it sooner from your organization&apos;s
                        Subscriptions tab. Without a card the trial ends and
                        nothing is charged.
                      </p>
                    </Alert>
                  )}

                  {planLocked && (
                    <Alert color="info" icon={HiInformationCircle}>
                      <p className="text-sm">
                        {state === 'ending'
                          ? 'This subscription is cancelled. Its plan can be changed only if the cancellation is taken back first.'
                          : state === 'upgrading'
                            ? 'A plan change is being applied.'
                            : state === 'paused'
                              ? 'This subscription is paused. Contact support to resume it.'
                              : state === 'setting_up'
                                ? 'This subscription is being set up.'
                                : 'The last payment failed. The plan can be changed once it is paid.'}
                      </p>
                    </Alert>
                  )}

                  {settingUp && !userSub && (
                    <Alert color="info" icon={HiInformationCircle}>
                      <p className="text-sm">
                        An order is being set up. It appears here when it is
                        ready.
                      </p>
                    </Alert>
                  )}

                  {subscribeError && (
                    <Alert
                      color="failure"
                      onDismiss={() => setSubscribeError(null)}
                      data-testid="subscribe-error"
                    >
                      <p className="text-sm">{subscribeError}</p>
                      {/^verify your email/i.test(subscribeError) && (
                        <a
                          href="/settings"
                          className="mt-2 inline-block text-sm font-medium underline underline-offset-4"
                        >
                          Send a new verification email
                        </a>
                      )}
                    </Alert>
                  )}

                  {/* Pricing Plans */}
                  <div
                    className={`grid gap-6 ${
                      repoData.plans.length === 2
                        ? 'mx-auto max-w-3xl lg:grid-cols-2'
                        : 'lg:grid-cols-3'
                    }`}
                  >
                    {repoData.plans.map((plan, index) => {
                      const subPlan = userSub?.plan_name.toLowerCase() ?? ''
                      const planKey = plan.plan.toLowerCase()
                      const isCurrentPlan =
                        subPlan === planKey ||
                        subPlan === `${repoType}-${planKey}`
                      const isPopular = index === 1
                      const currentPlanData = userSub
                        ? repoData.plans.find((p) => {
                            const key = p.plan.toLowerCase()
                            return (
                              subPlan === key ||
                              subPlan === `${repoType}-${key}`
                            )
                          })
                        : null
                      const isUpgrade =
                        userSub &&
                        plan.monthlyPrice > (currentPlanData?.monthlyPrice ?? 0)

                      return (
                        <div
                          key={plan.plan}
                          className={`relative flex flex-col rounded-xl border-2 p-6 transition-all hover:shadow-lg ${
                            isCurrentPlan
                              ? 'border-primary-500 bg-primary-50 dark:bg-primary-900/20 shadow-lg'
                              : isPopular
                                ? 'border-secondary-500 from-secondary-50 dark:from-secondary-900/20 bg-gradient-to-b to-white shadow-md dark:to-zinc-800'
                                : 'border-zinc-200 bg-white hover:border-zinc-300 dark:border-zinc-700 dark:bg-zinc-800'
                          }`}
                        >
                          <div className="flex-1">
                            <div className="text-center">
                              <h3 className="font-heading mb-2 text-xl font-bold text-zinc-900 dark:text-zinc-100">
                                {plan.name}
                              </h3>
                              <div className="mb-1">
                                <span className="text-3xl font-bold text-zinc-900 dark:text-zinc-100">
                                  ${plan.monthlyPrice}
                                </span>
                                <span className="text-zinc-500 dark:text-zinc-400">
                                  /month
                                </span>
                              </div>
                              {trialDays > 0 && (
                                <p className="text-primary-600 dark:text-primary-400 mb-1 text-sm font-medium">
                                  after a {trialDays}-day free trial
                                </p>
                              )}
                              <p className="mb-6 text-sm font-medium text-zinc-600 dark:text-zinc-400">
                                {plan.monthlyCredits.toLocaleString()}{' '}
                                credits/month
                              </p>
                            </div>

                            {plan.features && (
                              <ul className="mb-6 space-y-2 text-sm">
                                {plan.features.map((feature, idx) => (
                                  <li
                                    key={idx}
                                    className="flex items-start gap-2"
                                  >
                                    <HiCheckCircle className="mt-0.5 h-4 w-4 shrink-0 text-green-500" />
                                    <span className="text-zinc-600 dark:text-zinc-400">
                                      {feature}
                                    </span>
                                  </li>
                                ))}
                              </ul>
                            )}
                          </div>

                          <div className="mt-6">
                            {isCurrentPlan ? (
                              <Button
                                color="gray"
                                disabled
                                className="w-full"
                                size="lg"
                              >
                                <HiCheckCircle className="mr-2 h-4 w-4" />
                                Current Plan
                              </Button>
                            ) : userSub ? (
                              <Button
                                onClick={() =>
                                  handleChangePlan(
                                    repoType,
                                    repoData.name,
                                    userSub.plan_name,
                                    userSub.plan_display_name,
                                    currentPlanData?.monthlyPrice ?? 0,
                                    plan.plan,
                                    plan.name,
                                    plan.monthlyPrice,
                                    onTrial
                                      ? (trialEndsAt ?? undefined)
                                      : undefined
                                  )
                                }
                                disabled={planLocked}
                                className="w-full"
                                size="lg"
                                color={isUpgrade ? 'purple' : 'blue'}
                              >
                                {isUpgrade ? (
                                  <>
                                    <HiArrowUp className="mr-2 h-4 w-4" />
                                    Upgrade to {plan.name}
                                  </>
                                ) : (
                                  <>
                                    <HiArrowDown className="mr-2 h-4 w-4" />
                                    Downgrade to {plan.name}
                                  </>
                                )}
                              </Button>
                            ) : (
                              <Button
                                onClick={() =>
                                  handleSubscribe(repoType, plan.plan)
                                }
                                disabled={
                                  settingUp ||
                                  subscribing === `${repoType}-${plan.plan}`
                                }
                                className="w-full"
                                size="lg"
                                color={isPopular ? 'purple' : 'blue'}
                              >
                                {subscribing === `${repoType}-${plan.plan}`
                                  ? 'Subscribing...'
                                  : trialDays > 0
                                    ? `Start ${plan.name} free trial`
                                    : `Subscribe to ${plan.name}`}
                              </Button>
                            )}
                          </div>
                        </div>
                      )
                    })}
                  </div>
                </div>
              </Card>
            )
          })}

      {(!offerings?.repositoryPlans ||
        Object.keys(offerings.repositoryPlans).filter(
          (key) =>
            offerings.repositoryPlans![key].enabled &&
            !offerings.repositoryPlans![key].comingSoon
        ).length === 0) && (
        <Card>
          <div className="py-8 text-center">
            <HiDatabase className="mx-auto mb-4 h-12 w-12 text-zinc-400" />
            <p className="text-zinc-600 dark:text-zinc-400">
              No shared repositories available at this time
            </p>
          </div>
        </Card>
      )}

      {/* Plan Change Confirmation Modal */}
      <Modal
        show={!!planChangeModal}
        onClose={() => !changingPlan && setPlanChangeModal(null)}
        size="md"
      >
        <ModalHeader>
          {planChangeModal?.isUpgrade ? 'Upgrade' : 'Downgrade'} Plan
        </ModalHeader>
        <ModalBody>
          {planChangeModal && (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <div
                  className={`rounded-full p-3 ${
                    planChangeModal.isUpgrade
                      ? 'bg-secondary-100 dark:bg-secondary-900/30'
                      : 'bg-primary-100 dark:bg-primary-900/30'
                  }`}
                >
                  {planChangeModal.isUpgrade ? (
                    <HiArrowUp className="text-secondary-600 dark:text-secondary-400 h-6 w-6" />
                  ) : (
                    <HiArrowDown className="text-primary-600 dark:text-primary-400 h-6 w-6" />
                  )}
                </div>
                <div className="flex-1">
                  <h3 className="font-semibold text-gray-900 dark:text-white">
                    {planChangeModal.isUpgrade ? 'Upgrade' : 'Downgrade'}{' '}
                    {planChangeModal.repoName}?
                  </h3>
                  <div className="mt-2 text-sm text-gray-600 dark:text-gray-400">
                    <p>
                      {planChangeModal.currentPlanName} ($
                      {planChangeModal.currentPrice}/mo) &rarr;{' '}
                      {planChangeModal.newPlanName} ($
                      {planChangeModal.newPrice}/mo)
                    </p>
                  </div>
                </div>
              </div>
              <Alert
                color={planChangeModal.isUpgrade ? 'info' : 'warning'}
                icon={HiInformationCircle}
              >
                <p className="text-sm">
                  {planChangeModal.trialEndsAt
                    ? `Your free trial carries on, now for ${planChangeModal.newPlanName}. Nothing is charged today, and the trial's limits stay as they are. The first charge is $${planChangeModal.newPrice} when the trial ends on ${utcDate(planChangeModal.trialEndsAt).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}.`
                    : planChangeModal.isUpgrade
                      ? 'Your new plan will take effect immediately. You will be charged a prorated amount for the remainder of this billing period.'
                      : 'Your plan will be downgraded immediately. You will receive a prorated credit for the remainder of this billing period.'}
                </p>
              </Alert>
            </div>
          )}
        </ModalBody>
        <ModalFooter>
          <div className="flex w-full gap-3">
            <Button
              onClick={() => setPlanChangeModal(null)}
              disabled={changingPlan}
              color="gray"
              className="flex-1"
            >
              Cancel
            </Button>
            <Button
              onClick={handleChangePlanConfirm}
              disabled={changingPlan}
              color={planChangeModal?.isUpgrade ? 'purple' : 'blue'}
              className="flex-1"
            >
              {changingPlan
                ? 'Processing...'
                : `Confirm ${planChangeModal?.isUpgrade ? 'Upgrade' : 'Downgrade'}`}
            </Button>
          </div>
        </ModalFooter>
      </Modal>
    </div>
  )
}

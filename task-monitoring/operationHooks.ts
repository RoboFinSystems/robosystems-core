'use client'

import {
  changeSubscriptionPlan,
  client,
  createCheckoutSession,
  createGraph as createGraphAPI,
  createRepositorySubscription,
  getOrgBillingCustomer,
} from '@robosystems/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { toApiError } from '../lib/sdk-errors'
import type {
  OperationProgress,
  OperationResult,
  OperationStatus,
} from './operationMonitor'
import {
  isOutcomeUnknown,
  MONITORING_STOPPED,
  operationMonitor,
} from './operationMonitor'

/**
 * Thrown by `startMonitoring` (and so by `createGraph`) when an operation
 * ends in any state but `completed`. `status` is the terminal state;
 * `'cancelled'` with `stopped: true` means monitoring was stopped locally
 * and the operation may still be running. `'unknown'` means contact with it
 * was lost: it may still be running or have finished, and is not a failure.
 */
export class OperationOutcomeError extends Error {
  readonly status: OperationStatus
  readonly operationId: string
  readonly stopped: boolean
  constructor(result: OperationResult) {
    const stopped = result.error === MONITORING_STOPPED
    super(
      stopped
        ? STOPPED_MESSAGE
        : result.error ||
            (result.status === 'cancelled'
              ? 'Operation was cancelled'
              : 'Operation failed')
    )
    this.name = 'OperationOutcomeError'
    this.status = result.status
    this.operationId = result.operation_id
    this.stopped = stopped
  }
}

const STOPPED_MESSAGE =
  'Stopped monitoring. The operation continues on the server.'

/** What a user is told when contact with an operation was lost. */
const outcomeUnknownMessage = (whereToLook = 'Reload this page') =>
  `We lost contact with this task, and it may still be running. ${whereToLook} to see whether it finished before starting it again.`

/** An outcome the SDK could not learn, as its own error; any other as it is. */
function toOutcomeError(
  error: unknown,
  operationId: string,
  whereToLook?: string
): unknown {
  if (!isOutcomeUnknown(error)) return error
  return new OperationOutcomeError({
    operation_id: operationId,
    status: 'unknown',
    error: outcomeUnknownMessage(whereToLook),
  })
}

export interface OperationMonitorState {
  isLoading: boolean
  isMonitoring: boolean // Alias for isLoading for consistency
  progress: number | null
  currentStep: string | null
  /**
   * Null when `status` is `'unknown'`: nothing is known to have failed. The
   * message to show is on the `OperationOutcomeError` the call rejects with.
   */
  error: string | null
  operationId: string | null
  result: any | null
  status: OperationStatus | null
}

export interface StartMonitoringOptions {
  timeout?: number
  /**
   * Where the user can see the operation's result, as the start of a
   * sentence: `Check your list of graphs`. Defaults to `Reload this page`.
   */
  whereToLook?: string
}

export interface UseOperationMonitoringResult extends OperationMonitorState {
  startMonitoring: (
    operationId: string,
    options?: StartMonitoringOptions
  ) => Promise<any>
  cancelOperation: () => Promise<void>
  reset: () => void
  cancelMonitoring: () => Promise<void> // Alias for cancelOperation
}

/**
 * Hook for monitoring operations using SSE
 */
export function useOperationMonitoring(): UseOperationMonitoringResult {
  const [state, setState] = useState<OperationMonitorState>({
    isLoading: false,
    isMonitoring: false, // Alias for isLoading
    progress: null,
    currentStep: null,
    error: null,
    operationId: null,
    result: null,
    status: null,
  })

  const currentOperationId = useRef<string | null>(null)

  const reset = useCallback(() => {
    setState({
      isLoading: false,
      isMonitoring: false, // Alias for isLoading
      progress: null,
      currentStep: null,
      error: null,
      operationId: null,
      result: null,
      status: null,
    })
    currentOperationId.current = null
  }, [])

  // Stops watching; the server-side operation is not cancelled (graph
  // creation, for one, cannot be cancelled mid-provision).
  const cancelOperation = useCallback(async () => {
    if (currentOperationId.current) {
      try {
        operationMonitor.cancelOperation(currentOperationId.current)
        setState((prev) => ({
          ...prev,
          isLoading: false,
          isMonitoring: false,
          status: 'cancelled',
          error: STOPPED_MESSAGE,
          result: null,
        }))
      } catch (error) {
        console.error('Failed to cancel operation:', error)
        setState((prev) => ({
          ...prev,
          error: 'Failed to cancel operation',
          result: null,
        }))
      }
    }
  }, [])

  const startMonitoring = useCallback(
    async (operationId: string, options?: StartMonitoringOptions) => {
      if (
        currentOperationId.current &&
        currentOperationId.current !== operationId
      ) {
        operationMonitor.cancelOperation(currentOperationId.current)
      }
      currentOperationId.current = operationId
      setState({
        isLoading: true,
        isMonitoring: true,
        progress: 0,
        currentStep: 'Starting...',
        error: null,
        operationId,
        result: null,
        status: 'pending',
      })

      try {
        const result = await operationMonitor.monitorOperation({
          operationId,
          timeout: options?.timeout,
          onProgress: (progress: OperationProgress) => {
            setState((prev) => ({
              ...prev,
              progress: progress.percent,
              currentStep: progress.message ?? null,
              status: 'running',
            }))
          },
          onComplete: (result) => {
            setState((prev) => ({
              ...prev,
              isLoading: false,
              isMonitoring: false,
              progress: 100,
              currentStep: 'Completed',
              result: result,
              status: 'completed',
            }))
          },
          onError: (errorMsg) => {
            setState((prev) => ({
              ...prev,
              isLoading: false,
              isMonitoring: false,
              error: errorMsg,
              result: null,
              status: 'failed',
            }))
          },
        })

        if (result.status !== 'completed') {
          throw new OperationOutcomeError(result)
        }
        return result.result || result
      } catch (caught) {
        const error = toOutcomeError(caught, operationId, options?.whereToLook)
        const status =
          error instanceof OperationOutcomeError ? error.status : 'failed'
        const errorMessage =
          status === 'unknown'
            ? null
            : error instanceof Error
              ? error.message
              : 'Unknown error'
        setState((prev) => ({
          ...prev,
          isLoading: false,
          isMonitoring: false,
          error: errorMessage,
          result: null,
          status,
        }))
        throw error
      } finally {
        // A newer run may have started meanwhile; leave its id in place.
        if (currentOperationId.current === operationId)
          currentOperationId.current = null
      }
    },
    []
  )

  // Cleanup on unmount
  useEffect(() => {
    return () => {
      if (currentOperationId.current) {
        operationMonitor.cancelOperation(currentOperationId.current)
      }
    }
  }, [])

  return {
    ...state,
    startMonitoring,
    cancelOperation,
    cancelMonitoring: cancelOperation, // Alias for consistency
    reset,
  }
}

/**
 * The schema of a generic graph. A graph cannot be provisioned without a node
 * table, so the API's rule is applied before any request: a schema defines at
 * least one node, or extends `base`, which brings the base tables with it.
 */
function genericSchema(graphData: {
  custom_schema?: Record<string, unknown>
}): Record<string, unknown> {
  const schema = graphData.custom_schema
  const nodes = schema?.nodes
  const hasNodes = Array.isArray(nodes) && nodes.length > 0
  if (!schema || (!hasNodes && schema.extends !== 'base')) {
    throw new Error(
      "A generic graph needs a schema that defines at least one node, or extends 'base'."
    )
  }
  return schema
}

/**
 * Hook for graph creation using the new unified endpoint
 */
export function useGraphCreation() {
  const operationMonitoring = useOperationMonitoring()
  const [isCreating, setIsCreating] = useState(false)

  const createGraph = useCallback(
    async (graphData: {
      graph_type: 'generic' | 'company' | 'entity'
      graph_name: string
      description?: string
      tags?: string[]
      instance_tier?: string
      schema_extensions?: string[]
      /**
       * Generic graphs only, and required for them: the node/relationship
       * schema to apply, with at least one node unless it extends `base`.
       */
      custom_schema?: Record<string, unknown>
      create_entity?: boolean
      // Legacy company fields (deprecated)
      company_name?: string
      company_identifier?: string
      company_identifier_type?: 'ein' | 'name'
      // New entity fields
      entity_name?: string
      entity_identifier?: string
      entity_identifier_type?: 'ein' | 'name'
      // Billing
      org_id?: string
    }) => {
      setIsCreating(true)
      try {
        const customSchema =
          graphData.graph_type === 'generic'
            ? genericSchema(graphData)
            : undefined

        // Check if billing is enabled and user needs to complete checkout
        let billingData = null
        if (graphData.org_id) {
          const billingResponse = await getOrgBillingCustomer({
            client,
            path: { org_id: graphData.org_id },
          })
          // Only set billingData if we got a successful response
          // If billing disabled, getOrgBillingCustomer will return 404 and we skip checkout
          if (!billingResponse.error) {
            billingData = billingResponse.data
          }
        }

        if (
          billingData &&
          !billingData.has_payment_method &&
          !billingData.invoice_billing_enabled
        ) {
          // User needs to add payment method - create checkout session
          const checkoutResponse = await createCheckoutSession({
            client,
            body: {
              resource_type: 'graph',
              plan_name: graphData.instance_tier || 'ladybug-standard',
              resource_config: {
                graph_type: graphData.graph_type,
                graph_name: graphData.graph_name,
                description: graphData.description,
                tags: graphData.tags,
                schema_extensions: graphData.schema_extensions,
                custom_schema: customSchema,
                create_entity: graphData.create_entity,
                entity_name: graphData.entity_name,
                entity_identifier: graphData.entity_identifier,
                entity_identifier_type: graphData.entity_identifier_type,
                company_name: graphData.company_name,
                company_identifier: graphData.company_identifier,
                company_identifier_type: graphData.company_identifier_type,
              },
            },
          })

          if (checkoutResponse.error) {
            throw toApiError(checkoutResponse.error, checkoutResponse.response)
          }

          // Check if billing is disabled on the backend
          // @ts-ignore - billing_disabled field will be in next SDK release
          if (checkoutResponse.data?.billing_disabled) {
            // Billing disabled - proceed with normal graph creation without payment
            // Fall through to the graph creation logic below
          } else if (checkoutResponse.data?.checkout_url) {
            // Redirect to Stripe checkout (leave isCreating=true since we're redirecting)
            window.location.href = checkoutResponse.data.checkout_url
            // Return a pending state to prevent further processing
            return {
              requires_checkout: true,
              checkout_url: checkoutResponse.data.checkout_url,
              session_id: checkoutResponse.data.session_id,
              subscription_id: checkoutResponse.data.subscription_id,
            }
          }
        }

        // User has payment method or invoice billing - proceed with normal graph creation
        // Prepare the request in the correct format for CreateGraphRequest
        const requestBody: any = {
          metadata: {
            graph_name: graphData.graph_name,
            description: graphData.description,
            tags: graphData.tags,
            schema_extensions: graphData.schema_extensions || [],
          },
          // The API files tags from the top-level field; `metadata.tags` is
          // kept for older servers.
          tags: graphData.tags ?? [],
          instance_tier: graphData.instance_tier || 'ladybug-standard',
          create_entity:
            graphData.graph_type === 'generic'
              ? false
              : (graphData.create_entity ?? true),
        }

        // A generic graph is defined by its schema; the API requires either
        // a custom_schema or an initial_entity.
        if (customSchema) {
          requestBody.custom_schema = customSchema
        }

        // Add initial_entity for entity or company graphs
        if (graphData.graph_type === 'entity' && graphData.entity_name) {
          requestBody.initial_entity = {
            name: graphData.entity_name,
            uri: graphData.entity_name.toLowerCase().replace(/\s+/g, '-'),
            ein:
              graphData.entity_identifier_type === 'ein'
                ? graphData.entity_identifier
                : undefined,
          }
        } else if (
          graphData.graph_type === 'company' &&
          graphData.company_name
        ) {
          // Legacy support for company type
          requestBody.initial_entity = {
            name: graphData.company_name,
            uri: graphData.company_name.toLowerCase().replace(/\s+/g, '-'),
            ein:
              graphData.company_identifier_type === 'ein'
                ? graphData.company_identifier
                : undefined,
          }
        }

        // Call the new unified graph creation endpoint
        const response = await createGraphAPI({
          client,
          body: requestBody,
        })

        // Check for error in response
        const apiError = (response as any).error
        if (apiError) {
          setIsCreating(false)

          // Format validation error message
          let errorMessage = 'Graph creation failed'
          if (Array.isArray(apiError.detail)) {
            errorMessage = apiError.detail
              .map((err: any) => {
                if (typeof err === 'string') return err
                if (err.msg)
                  return `${err.loc?.join('.') || 'field'}: ${err.msg}`
                return JSON.stringify(err)
              })
              .join(', ')
          } else if (typeof apiError.detail === 'string') {
            errorMessage = apiError.detail
          } else if (apiError.message) {
            errorMessage = apiError.message
          }

          throw new Error(errorMessage)
        }

        // Check if response contains operation_id (async) or direct result
        const responseData = response.data as any

        if (responseData?.operationId) {
          // Async operation - monitor it
          const result = await operationMonitoring.startMonitoring(
            responseData.operationId,
            { whereToLook: 'Check your list of graphs' }
          )
          setIsCreating(false)
          return result
        } else if (responseData?.graph_id || responseData?.graphId) {
          // Synchronous result - return directly
          // Handle both snake_case and camelCase, normalize initial_entity
          setIsCreating(false)
          return {
            graph_id: responseData.graph_id || responseData.graphId,
            initial_entity:
              responseData.initial_entity || responseData.initialEntity,
            ...responseData,
          }
        } else {
          setIsCreating(false)
          throw new Error('Invalid response from graph creation')
        }
      } catch (error) {
        setIsCreating(false)
        throw error
      }
    },
    [operationMonitoring]
  )

  const createEntityGraph = useCallback(
    async (entityData: {
      entity_name: string
      entity_identifier?: string
      entity_identifier_type?: 'ein' | 'name'
      instance_tier?: string
      schema_extensions?: string[]
      create_entity?: boolean
      description?: string
      tags?: string[]
      org_id?: string
    }) => {
      return createGraph({
        graph_type: 'entity',
        graph_name: entityData.entity_name,
        entity_name: entityData.entity_name,
        entity_identifier: entityData.entity_identifier,
        entity_identifier_type: entityData.entity_identifier_type,
        instance_tier: entityData.instance_tier,
        schema_extensions: entityData.schema_extensions,
        create_entity: entityData.create_entity,
        description: entityData.description,
        tags: entityData.tags,
        org_id: entityData.org_id,
      })
    },
    [createGraph]
  )

  const createGenericGraph = useCallback(
    async (graphData: {
      graph_name: string
      description?: string
      tags?: string[]
      instance_tier?: string
      schema_extensions?: string[]
      custom_schema: Record<string, unknown>
      org_id?: string
    }) => {
      return createGraph({
        graph_type: 'generic',
        ...graphData,
      })
    },
    [createGraph]
  )

  return {
    ...operationMonitoring,
    isLoading: isCreating || operationMonitoring.isLoading,
    createGraph,
    createEntityGraph,
    createGenericGraph,
  }
}

/**
 * Hook for creating repository subscriptions with billing integration
 * Mirrors the graph creation pattern for consistency
 */
export function useRepositorySubscription() {
  const [isSubscribing, setIsSubscribing] = useState(false)

  const subscribe = useCallback(
    async (subscriptionData: {
      repository_name: string
      plan_name: string
      org_id: string
    }) => {
      setIsSubscribing(true)

      try {
        // Check if billing is enabled and user needs to complete checkout
        const billingResponse = await getOrgBillingCustomer({
          client,
          path: { org_id: subscriptionData.org_id },
        })

        const billingData = billingResponse.data

        // Only check payment if billing is enabled (response exists without error)
        // If billing disabled, getOrgBillingCustomer will return 404 and we skip checkout
        if (
          !billingResponse.error &&
          billingData &&
          !billingData.has_payment_method &&
          !billingData.invoice_billing_enabled
        ) {
          // User needs to add payment method - create checkout session
          const checkoutResponse = await createCheckoutSession({
            client,
            body: {
              resource_type: 'repository',
              plan_name: subscriptionData.plan_name,
              resource_config: {
                repository_name: subscriptionData.repository_name,
              },
            },
          })

          if (checkoutResponse.error) {
            throw toApiError(checkoutResponse.error, checkoutResponse.response)
          }

          // Check if billing is disabled on the backend
          // @ts-ignore - billing_disabled field will be in next SDK release
          if (checkoutResponse.data?.billing_disabled) {
            // Billing disabled - proceed with direct subscription creation
            // Fall through to the subscription creation logic below
          } else if (checkoutResponse.data?.checkout_url) {
            // Redirect to Stripe checkout
            window.location.href = checkoutResponse.data.checkout_url
            // Return a pending state to prevent further processing
            return {
              requires_checkout: true,
              checkout_url: checkoutResponse.data.checkout_url,
              session_id: checkoutResponse.data.session_id,
              subscription_id: checkoutResponse.data.subscription_id,
            }
          }
        }

        // User has payment method, invoice billing, or billing is disabled
        // Proceed with direct subscription creation
        const response = await createRepositorySubscription({
          client,
          path: { graph_id: subscriptionData.repository_name },
          body: {
            plan_name: subscriptionData.plan_name,
          },
        })

        if (response.error) {
          const errorMsg =
            typeof response.error === 'object' && 'detail' in response.error
              ? String(response.error.detail)
              : 'Failed to create repository subscription'
          throw new Error(errorMsg)
        }

        return response.data
      } catch (error) {
        console.error('Repository subscription failed:', error)
        throw error
      } finally {
        setIsSubscribing(false)
      }
    },
    []
  )

  const changePlan = useCallback(
    async (data: { repository_name: string; new_plan_name: string }) => {
      setIsSubscribing(true)

      try {
        const response = await changeSubscriptionPlan({
          client,
          path: { graph_id: data.repository_name },
          body: { new_plan_name: data.new_plan_name },
        })

        if (response.error) {
          const errorMsg =
            typeof response.error === 'object' && 'detail' in response.error
              ? String(response.error.detail)
              : 'Failed to change plan'
          throw new Error(errorMsg)
        }

        return response.data
      } catch (error) {
        console.error('Plan change failed:', error)
        throw error
      } finally {
        setIsSubscribing(false)
      }
    },
    []
  )

  return {
    isSubscribing,
    subscribe,
    changePlan,
  }
}

/**
 * Hook for monitoring multiple operations simultaneously
 */
export function useMultipleOperations() {
  const [operations, setOperations] = useState<
    Map<string, OperationMonitorState>
  >(new Map())

  // Keep a ref to the latest operations for cleanup without triggering effect re-runs
  const operationsRef = useRef(operations)

  // Update ref whenever operations change
  useEffect(() => {
    operationsRef.current = operations
  }, [operations])

  const addOperation = useCallback(
    async (operationId: string, options?: StartMonitoringOptions) => {
      // Initialize state for this operation
      setOperations((prev) => {
        const newMap = new Map(prev)
        newMap.set(operationId, {
          isLoading: true,
          isMonitoring: true,
          progress: 0,
          currentStep: 'Starting...',
          error: null,
          operationId,
          result: null,
          status: 'pending',
        })
        return newMap
      })

      try {
        const result = await operationMonitor.monitorOperation({
          operationId,
          timeout: options?.timeout,
          onProgress: (progress) => {
            setOperations((prev) => {
              const newMap = new Map(prev)
              const current = newMap.get(operationId)
              if (current) {
                newMap.set(operationId, {
                  ...current,
                  progress: progress.percent,
                  currentStep: progress.message ?? null,
                  status: 'running',
                })
              }
              return newMap
            })
          },
          onComplete: (result) => {
            setOperations((prev) => {
              const newMap = new Map(prev)
              const current = newMap.get(operationId)
              if (current) {
                newMap.set(operationId, {
                  ...current,
                  isLoading: false,
                  isMonitoring: false,
                  progress: 100,
                  currentStep: 'Completed',
                  result: result,
                  status: 'completed',
                })
              }
              return newMap
            })
          },
          onError: (errorMsg) => {
            setOperations((prev) => {
              const newMap = new Map(prev)
              const current = newMap.get(operationId)
              if (current) {
                newMap.set(operationId, {
                  ...current,
                  isLoading: false,
                  isMonitoring: false,
                  error: errorMsg,
                  result: null,
                  status: 'failed',
                })
              }
              return newMap
            })
          },
        })

        return result
      } catch (caught) {
        const error = toOutcomeError(caught, operationId, options?.whereToLook)
        const status =
          error instanceof OperationOutcomeError ? error.status : 'failed'
        const errorMessage =
          status === 'unknown'
            ? null
            : error instanceof Error
              ? error.message
              : 'Unknown error'
        setOperations((prev) => {
          const newMap = new Map(prev)
          const current = newMap.get(operationId)
          if (current) {
            newMap.set(operationId, {
              ...current,
              isLoading: false,
              isMonitoring: false,
              error: errorMessage,
              result: null,
              status,
            })
          }
          return newMap
        })
        throw error
      }
    },
    []
  )

  const cancelOperation = useCallback(async (operationId: string) => {
    await operationMonitor.cancelOperation(operationId)
    setOperations((prev) => {
      const newMap = new Map(prev)
      const current = newMap.get(operationId)
      if (current) {
        newMap.set(operationId, {
          ...current,
          isLoading: false,
          isMonitoring: false,
          status: 'cancelled',
          error: 'Operation was cancelled',
        })
      }
      return newMap
    })
  }, [])

  const removeOperation = useCallback((operationId: string) => {
    setOperations((prev) => {
      const newMap = new Map(prev)
      newMap.delete(operationId)
      return newMap
    })
  }, [])

  const clearAll = useCallback(() => {
    // Cancel all active operations
    for (const [operationId, state] of operations) {
      if (state.isLoading) {
        operationMonitor.cancelOperation(operationId)
      }
    }
    setOperations(new Map())
  }, [operations])

  // Cleanup on unmount - use ref to avoid stale closures
  useEffect(() => {
    return () => {
      for (const [operationId, state] of operationsRef.current) {
        if (state.isLoading) {
          operationMonitor.cancelOperation(operationId)
        }
      }
    }
  }, [])

  return {
    operations: Array.from(operations.values()),
    addOperation,
    cancelOperation,
    removeOperation,
    clearAll,
  }
}

/**
 * Helper to determine if an operation is still active
 */
export function isOperationActive(status: OperationStatus | null): boolean {
  return status === 'pending' || status === 'running'
}

/**
 * Helper to get progress color based on status
 */
export function getProgressColor(status: OperationStatus | null): string {
  switch (status) {
    case 'completed':
      return 'text-green-600'
    case 'failed':
      return 'text-red-600'
    case 'cancelled':
      return 'text-yellow-600'
    case 'running':
      return 'text-blue-600'
    default:
      return 'text-gray-600'
  }
}

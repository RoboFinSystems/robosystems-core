'use client'

import type { SearchHit, SearchResponse } from '@robosystems/client'
import * as SDK from '@robosystems/client'
import { useCallback, useEffect, useRef, useState } from 'react'
import { HiTerminal } from 'react-icons/hi'
import { Card } from '../../ui'

import { useGraphContext } from '../../contexts'
import { useStreamingQuery } from '../../hooks'
import {
  emitGraphWrites,
  readGraphWrites,
  type GraphWrite,
} from '../../lib/graph-writes'
import { runStopNotice } from '../../lib/operator-run'
import { ConsoleMarkdown } from './ConsoleMarkdown'
import { ProgressiveText } from './ProgressiveText'
import type { ConsoleConfig, TerminalMessage } from './types'

// A conversation's id, minted here and sent with every question in it; the
// server records each run under it. Any URL-safe token under 64 characters.
function mintThreadId(): string {
  if (
    typeof crypto !== 'undefined' &&
    typeof crypto.randomUUID === 'function'
  ) {
    return crypto.randomUUID()
  }
  return `thr_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
}

function generateMessageId() {
  return `${Date.now()}-${Math.random().toString(36).substring(2, 11)}`
}

// Cap rendered rows so a large result set can't bloat the DOM; the full set
// is always available via the CSV export.
const MAX_TABLE_ROWS = 200

function isNumericValue(value: any): boolean {
  return typeof value === 'number' && Number.isFinite(value)
}

// Columns that name a calendar or fiscal year: `r.fiscal_year_focus`, `year`,
// `fiscalYear`. Only the name decides: 2024 in any other column is a quantity,
// and an amount in a column like `prior_year` keeps its separators.
const YEAR_COLUMN =
  /^((fiscal|calendar|filing|report|reporting|tax|start|end)_?)?year(_?focus)?$/i

function formatNumber(value: number, column: string): string {
  if (Number.isInteger(value)) {
    const name = column.slice(column.lastIndexOf('.') + 1)
    return value.toLocaleString(undefined, {
      useGrouping: !YEAR_COLUMN.test(name),
    })
  }
  // Two places suit an amount, but would turn a rate of 0.0725 into 0.07.
  const size = Math.abs(value)
  if (size < 1) {
    // Six places at most: a balance that nets to zero in floating point is
    // 0, not the residue.
    return value.toLocaleString(undefined, {
      maximumSignificantDigits: 4,
      maximumFractionDigits: 6,
      roundingPriority: 'lessPrecision',
      signDisplay: 'negative',
    })
  }
  return value.toLocaleString(undefined, {
    maximumFractionDigits: size < 100 ? 4 : 2,
  })
}

/** One result cell as the console table shows it. The CSV keeps raw values. */
export function formatCell(value: any, column: string): string {
  if (value === null || value === undefined) return '—'
  if (typeof value === 'number') return formatNumber(value, column)
  if (typeof value === 'object') return JSON.stringify(value)
  return String(value)
}

const NUMERIC_TEXT = /^[+-]?(\d+\.?\d*|\.\d+)([eE][+-]?\d+)?$/

export function rowsToCsv(rows: any[]): string {
  const cols = Object.keys(rows[0])
  const escape = (v: any) => {
    const s =
      v === null || v === undefined
        ? ''
        : typeof v === 'object'
          ? JSON.stringify(v)
          : String(v)
    // Text that starts like a formula is neutralised: these values come from
    // the graph, and a spreadsheet would run them. Numbers stay numbers,
    // including the decimals the graph returns as strings.
    const guarded =
      typeof v === 'number' || NUMERIC_TEXT.test(s) || !/^[=+\-@\t\r]/.test(s)
        ? s
        : `'${s}`
    return /[",\n\r]/.test(guarded)
      ? `"${guarded.replace(/"/g, '""')}"`
      : guarded
  }
  return [
    cols.map(escape).join(','),
    ...rows.map((row) => cols.map((c) => escape(row[c])).join(',')),
  ].join('\n')
}

function downloadText(filename: string, text: string, mime: string): void {
  const blob = new Blob([text], { type: mime })
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  anchor.click()
  URL.revokeObjectURL(url)
}

const WRITE_LABELS: Record<string, string> = {
  'create-taxonomy-block': 'Created taxonomy block',
  'create-information-block': 'Created block',
  'update-information-block': 'Updated block',
  'assert-metrics': 'Asserted metrics',
  'compute-metrics': 'Computed metrics',
  'compute-forecast': 'Computed forecast',
  'create-agent': 'Created counterparty',
  'update-agent': 'Updated counterparty',
  remember: 'Saved memory',
  'create-report': 'Created report',
  'update-event-block': 'Classified inbox line',
  // The sweep reports counts, not objects, and may find nothing due.
  'promote-obligations': 'Swept due schedule obligations',
}

// The worker gives an operator run 600s. A lock older than this is a stream
// that dropped without settling, not a run, so it stops refusing requests.
const RUN_LOCK_MS = 11 * 60 * 1000

function describeWrite(write: GraphWrite): string {
  const label = WRITE_LABELS[write.operation] ?? write.operation
  const subject = write.name ?? write.id
  return subject ? `${label}: ${subject}` : label
}

function copyRowsJson(rows: any[]): void {
  navigator.clipboard?.writeText(JSON.stringify(rows, null, 2))
}

export function ConsoleContent({
  config,
  variant = 'page',
}: {
  config: ConsoleConfig
  /** `panel` drops the page header and fills its container (the drawer). */
  variant?: 'page' | 'panel'
}) {
  const { state: graphState } = useGraphContext()
  const graphId = graphState.currentGraphId
  const streamingQuery = useStreamingQuery()
  // The graph the console is on right now, readable after an await: an
  // answer for a graph the user has since left must not be printed (or
  // recorded as history) under the new graph.
  const currentGraphRef = useRef(graphId)
  currentGraphRef.current = graphId
  // Moves on at every graph switch, so a switch away and back (A → B → A)
  // still retires a request made before it.
  const graphEpochRef = useRef(0)
  // The scope a request made now belongs to; true once the console has left it.
  const leftScope = () => {
    const requestGraphId = graphId
    const requestEpoch = graphEpochRef.current
    return () =>
      currentGraphRef.current !== requestGraphId ||
      graphEpochRef.current !== requestEpoch
  }

  // Terminal state
  const [terminalMessages, setTerminalMessages] = useState<TerminalMessage[]>(
    []
  )
  const [commandInput, setCommandInput] = useState('')
  const [commandHistory, setCommandHistory] = useState<string[]>([])
  const [historyIndex, setHistoryIndex] = useState(-1)
  const terminalEndRef = useRef<HTMLDivElement>(null)
  const terminalScrollRef = useRef<HTMLDivElement>(null)
  // The conversation the operator questions belong to. Minted on the first
  // question, sent with every one after it, so a follow-up like "and for
  // June?" resolves against the previous answers: the server seeds the run
  // from the thread's own record. Null until a question is asked, and reset
  // by /clear and by a graph switch.
  const threadRef = useRef<string | null>(null)
  // The threads /history last listed, so /resume <n> can name one.
  const listedThreadsRef = useRef<SDK.OperatorThreadSummary[]>([])
  const [currentQueryStartTime, setCurrentQueryStartTime] = useState<
    number | null
  >(null)

  const [apiVersion, setApiVersion] = useState<string | null>(null)
  const [operatorProgress, setOperatorProgress] = useState<{
    isRunning: boolean
    message: string
    percentage?: number
  }>({ isRunning: false, message: '' })

  // Track if we've initialized and the previous graph ID
  const hasInitialized = useRef(false)
  const previousGraphId = useRef<string | null>(null)
  const operatorProgressMessageId = useRef<string | null>(null)
  // Graphs with an operator run in flight, by when it started. A second
  // request to the same graph is refused: two /do runs writing at once would
  // race each other.
  const runningGraphsRef = useRef<Map<string, number>>(new Map())

  // ── Helpers ──────────────────────────────────────────────────────────

  const getWelcomeMessage = useCallback((): string => {
    const { welcome } = config

    const nlExamples = welcome.naturalLanguageExamples
      .map((ex) => `    "${ex}"`)
      .join('\n')

    const queryExamples = welcome.directQueryExamples
      .map((ex) => `    /query ${ex}`)
      .join('\n')

    const builtInCommands =
      `  /query      - Execute a Cypher query\n` +
      `  /search     - Search documents\n` +
      (config.enableRecall
        ? `  /recall     - Recall semantic memories\n`
        : '') +
      (config.enableAuthor
        ? `  /do         - Make a change (a block, a counterparty, a memory)\n`
        : '') +
      `  /mcp        - Connect an MCP client (sign in — no key)\n` +
      `  /mcp key    - Mint a graph-scoped API key for header-only clients\n` +
      `  /help       - Show this help message\n` +
      `  /history    - List your recent conversations on this graph\n` +
      `  /resume <n> - Continue a listed conversation\n` +
      `  /clear      - Clear the console and start a new conversation\n` +
      `  /examples   - Show example queries`

    const extraLines = (config.extraCommands ?? [])
      .map((ec) => `  ${ec.command.padEnd(12)}- Custom command`)
      .join('\n')

    const commandsBlock = extraLines
      ? `${builtInCommands}\n${extraLines}`
      : builtInCommands

    return (
      `${welcome.consoleName} v${apiVersion} - ${welcome.contextLabel}: ${graphId || 'Not selected'}\n` +
      `═══════════════════════════════════════════════════════════════\n\n` +
      `${welcome.description}\n\n` +
      `USAGE:\n` +
      `  Natural Language (default):\n` +
      `${nlExamples}\n\n` +
      `  Direct Cypher Queries:\n` +
      `${queryExamples}\n\n` +
      `COMMANDS:\n` +
      `${commandsBlock}\n\n` +
      `${welcome.closingMessage}`
    )
  }, [config, apiVersion, graphId])

  const addSystemMessage = useCallback((content: string, animate = false) => {
    const message: TerminalMessage = {
      id: generateMessageId(),
      type: 'system',
      content,
      timestamp: new Date(),
      isAnimating: animate,
    }
    setTerminalMessages((prev) => [...prev, message])
  }, [])

  const addUserMessage = useCallback((content: string) => {
    const message: TerminalMessage = {
      id: generateMessageId(),
      type: 'user',
      content,
      timestamp: new Date(),
    }
    setTerminalMessages((prev) => [...prev, message])
  }, [])

  const addResultMessage = useCallback(
    (
      content: string,
      data?: any,
      cypher?: string,
      opts?: { markdown?: boolean; footer?: string; writes?: GraphWrite[] }
    ) => {
      const message: TerminalMessage = {
        id: generateMessageId(),
        type: 'system',
        content,
        timestamp: new Date(),
        data,
        cypher,
        markdown: opts?.markdown,
        footer: opts?.footer,
        writes: opts?.writes?.length ? opts.writes : undefined,
      }
      setTerminalMessages((prev) => [...prev, message])
    },
    []
  )

  const addErrorMessage = useCallback((content: string) => {
    const message: TerminalMessage = {
      id: generateMessageId(),
      type: 'error',
      content,
      timestamp: new Date(),
    }
    setTerminalMessages((prev) => [...prev, message])
  }, [])

  const handleAnimationComplete = (messageId: string) => {
    setTerminalMessages((prev) =>
      prev.map((msg) =>
        msg.id === messageId ? { ...msg, isAnimating: false } : msg
      )
    )
  }

  // ── Effects ─────────────────────────────────────────────────────────

  // Fetch API version from status endpoint
  useEffect(() => {
    const fetchApiVersion = async () => {
      try {
        const apiUrl =
          process.env.NEXT_PUBLIC_ROBOSYSTEMS_API_URL ||
          'https://api.robosystems.ai'
        const response = await fetch(`${apiUrl}/v1/status`)
        const data = await response.json()
        if (data?.details?.version) {
          setApiVersion(data.details.version)
        } else {
          setApiVersion('1.0.0')
        }
      } catch (err) {
        console.error('Failed to fetch API version:', err)
        setApiVersion('1.0.0')
      }
    }
    fetchApiVersion()
  }, [])

  // Detect graph context changes and reset console
  useEffect(() => {
    if (!graphId) return

    if (previousGraphId.current && previousGraphId.current !== graphId) {
      const fromGraphId = previousGraphId.current
      previousGraphId.current = graphId
      graphEpochRef.current++

      // Stop any stream still running for the previous graph; its rows must
      // not land under the new graph's banner.
      streamingQuery.cancelQuery()
      operatorProgressMessageId.current = null
      setOperatorProgress({ isRunning: false, message: '' })

      setTerminalMessages([])
      // A follow-up on the new graph must not resolve against the previous
      // graph's answers.
      threadRef.current = null
      setCurrentQueryStartTime(null)
      addSystemMessage(
        `═══════════════════════════════════════════════════════════════\n` +
          `${config.welcome.contextLabel} context changed: ${fromGraphId} → ${graphId}\n` +
          `═══════════════════════════════════════════════════════════════\n\n` +
          `Console has been reset for the new ${config.welcome.contextLabel.toLowerCase()} context.\n` +
          `All queries will now execute against: ${graphId}\n\n` +
          `Type /help to see available commands.`,
        true
      )

      const timer = setTimeout(() => {
        addSystemMessage(getWelcomeMessage(), true)
      }, 500)

      return () => clearTimeout(timer)
    }

    previousGraphId.current = graphId
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphId])

  // Initialize terminal with welcome message
  useEffect(() => {
    const isValidGraph =
      graphId && graphState.graphs.some((g) => g.graphId === graphId)
    if (
      !hasInitialized.current &&
      !graphState.isLoading &&
      apiVersion !== null
    ) {
      if (!graphId || isValidGraph) {
        addSystemMessage(getWelcomeMessage(), true)
        hasInitialized.current = true
        previousGraphId.current = graphId
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [graphState.isLoading, graphId, graphState.graphs, apiVersion])

  // Auto-scroll terminal to bottom
  useEffect(() => {
    terminalEndRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [terminalMessages])

  // Scroll handler for progressive text updates
  const scrollToBottom = useCallback(() => {
    terminalEndRef.current?.scrollIntoView({
      behavior: 'auto',
      block: 'nearest',
    })
  }, [])

  // Monitor streaming query status
  useEffect(() => {
    if (!currentQueryStartTime) return

    if (streamingQuery.status === 'completed') {
      const duration = Date.now() - currentQueryStartTime
      let resultText = `Query completed in ${duration}ms\nRows returned: ${streamingQuery.results.length}`
      if (streamingQuery.cached) {
        resultText += `\nCached - Free`
      } else if (streamingQuery.creditsUsed && streamingQuery.creditsUsed > 0) {
        resultText += `\nCredits used: ${streamingQuery.creditsUsed.toFixed(1)}`
      }

      if (streamingQuery.results.length > 0) {
        addResultMessage(resultText, streamingQuery.results)
      } else {
        addResultMessage(resultText)
      }
      setCurrentQueryStartTime(null)
    } else if (streamingQuery.status === 'error') {
      addErrorMessage(streamingQuery.error || 'Query execution failed')
      setCurrentQueryStartTime(null)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    streamingQuery.status,
    streamingQuery.results,
    streamingQuery.error,
    currentQueryStartTime,
  ])

  // Monitor agent progress
  useEffect(() => {
    if (operatorProgress.isRunning && operatorProgress.message) {
      if (operatorProgressMessageId.current) {
        setTerminalMessages((prev) =>
          prev.map((msg) =>
            msg.id === operatorProgressMessageId.current
              ? {
                  ...msg,
                  content: `${operatorProgress.message}${operatorProgress.percentage !== undefined ? ` (${operatorProgress.percentage}%)` : ''}`,
                }
              : msg
          )
        )
      } else {
        const id = generateMessageId()
        operatorProgressMessageId.current = id
        setTerminalMessages((prev) => [
          ...prev,
          {
            id,
            type: 'system',
            content: `${operatorProgress.message}${operatorProgress.percentage !== undefined ? ` (${operatorProgress.percentage}%)` : ''}`,
            timestamp: new Date(),
          },
        ])
      }
    } else if (
      !operatorProgress.isRunning &&
      operatorProgressMessageId.current
    ) {
      operatorProgressMessageId.current = null
    }
  }, [operatorProgress])

  // ── Command handling ────────────────────────────────────────────────

  const executeCypherQuery = async (cypherQuery: string) => {
    if (!graphId) {
      addErrorMessage(config.noSelectionError)
      return
    }

    // Reset streaming state before starting a new query to prevent the
    // status effect from firing with stale 'completed' results
    streamingQuery.reset()
    setCurrentQueryStartTime(Date.now())

    try {
      await streamingQuery.executeQuery(graphId, cypherQuery)
    } catch (err: any) {
      addErrorMessage(err.message || 'Failed to execute query')
      setCurrentQueryStartTime(null)
    }
  }

  // `operatorType` names an operator (`author` for /do); unset, the API
  // chooses one for a question.
  const executeOperatorQuery = async (
    userQuery: string,
    operatorType?: string
  ) => {
    if (!graphId) {
      addErrorMessage(config.noSelectionError)
      return
    }

    const runningSince = runningGraphsRef.current.get(graphId)
    if (runningSince !== undefined && Date.now() - runningSince < RUN_LOCK_MS) {
      addErrorMessage(
        'A request is still running on this graph. Wait for it to finish before sending another.'
      )
      return
    }

    const startTime = Date.now()
    const requestGraphId = graphId
    runningGraphsRef.current.set(requestGraphId, startTime)
    const requestEpoch = graphEpochRef.current
    const isStale = () =>
      currentGraphRef.current !== requestGraphId ||
      graphEpochRef.current !== requestEpoch

    try {
      const { clients } = await import('@robosystems/client/clients')

      const threadId = threadRef.current ?? mintThreadId()
      threadRef.current = threadId
      const request = {
        message: userQuery,
        // `standard` gives the operator loop six tool turns; `quick` (three)
        // was exhausted by schema + examples before the first query ran.
        mode: 'standard' as const,
        threadId,
      }
      const options = {
        mode: 'auto' as const,
        onProgress: (message: string, percentage?: number) => {
          if (isStale()) return
          setOperatorProgress({
            isRunning: true,
            message,
            percentage,
          })
        },
      }
      const result = operatorType
        ? await clients.operator.executeOperator(
            graphId,
            operatorType,
            request,
            options
          )
        : await clients.operator.executeQuery(graphId, request, options)

      // The user switched graphs while the operator ran: the reset already
      // cleared the console, so drop the answer rather than print it (and
      // record it as history) under the new graph. Its writes still landed
      // on the first graph, so say so.
      if (isStale()) {
        reportStaleWrites(
          requestGraphId,
          readGraphWrites((result.metadata || {}) as Record<string, any>)
        )
        return
      }

      setOperatorProgress({ isRunning: false, message: '' })

      // The API reports operator failures (credit pre-flight, timeouts,
      // unbilled calls) as HTTP 200 with `error_details` set and an
      // explanatory `content`. Render those as errors, not as answers.
      const errorDetails = (
        result as { error_details?: Record<string, unknown> | null }
      ).error_details
      if (errorDetails) {
        const detail = [
          errorDetails.message,
          errorDetails.error,
          errorDetails.detail,
        ].find((v) => typeof v === 'string' && v.length > 0) as
          string | undefined
        addErrorMessage(
          `Operator error: ${detail || result.content || 'The operator could not complete this request.'}`
        )
        reportStoppedWrites(
          requestGraphId,
          readGraphWrites((result.metadata || {}) as Record<string, any>)
        )
        return
      }

      const duration = Date.now() - startTime
      const metadata = (result.metadata || {}) as Record<string, any>

      const writes = readGraphWrites(metadata)
      // Pages showing this graph reload what the console just changed.
      emitGraphWrites(requestGraphId, writes)

      const creditsUsed = metadata.credits_consumed as number | undefined
      const resultCount = metadata.result_count as number | undefined

      // Prefer the structured outputs the operator loop now returns
      // (metadata.rows + metadata.cypher). Fall back to scraping the prose
      // for backends that don't emit them yet, so this stays compatible
      // during the rollout.
      let rows: any[] | undefined =
        Array.isArray(metadata.rows) &&
        metadata.rows.length > 0 &&
        typeof metadata.rows[0] === 'object'
          ? (metadata.rows as any[])
          : undefined
      let cypher: string | undefined =
        typeof metadata.cypher === 'string' ? metadata.cypher : undefined
      let narrative = result.content

      if (!rows) {
        const jsonBlockMatch = narrative.match(
          /```(?:json)?\s*\n(\[[\s\S]*?\])\s*\n```/
        )
        if (jsonBlockMatch) {
          try {
            const parsed = JSON.parse(jsonBlockMatch[1])
            if (
              Array.isArray(parsed) &&
              parsed.length > 0 &&
              typeof parsed[0] === 'object'
            ) {
              rows = parsed
              narrative = narrative.replace(jsonBlockMatch[0], '').trim()
            }
          } catch {
            // Not valid JSON, keep as text
          }
        }
      }
      if (!cypher) {
        const cypherMatch = narrative.match(/```cypher\s*\n([\s\S]*?)```/)
        if (cypherMatch) {
          cypher = cypherMatch[1].trim()
          narrative = narrative.replace(cypherMatch[0], '').trim()
        }
      }

      // Compact status footer matching the direct-query style.
      let footer = `Query completed in ${duration}ms`
      const count = resultCount ?? rows?.length
      if (count !== undefined) {
        footer += `\nRows returned: ${count}`
      }
      if (creditsUsed != null && Number(creditsUsed) > 0) {
        footer += `\nCredits used: ${Number(creditsUsed).toFixed(1)}`
      }
      // A run cut short still answers, so say it stopped early.
      const stopNotice = runStopNotice(metadata)
      if (stopNotice) footer += `\n${stopNotice}`

      // Natural-language answers come back as enriched markdown, so render them
      // as such and keep the query-stats footer separate (its line breaks would
      // otherwise collapse under markdown). With no narrative, fall back to the
      // plain footer, matching the direct-query result style.
      if (narrative) {
        addResultMessage(narrative, rows, cypher, {
          markdown: true,
          footer,
          writes,
        })
      } else {
        addResultMessage(footer, rows, cypher, { writes })
      }
    } catch (error: any) {
      // A run that stopped after writing reports what it changed, so a
      // retry doesn't repeat it.
      const landed = readGraphWrites(error)
      if (isStale()) {
        reportStaleWrites(requestGraphId, landed)
        return
      }
      setOperatorProgress({ isRunning: false, message: '' })

      const errorMessage =
        error.message ||
        error.data?.detail ||
        'Failed to process natural language query'

      if (error.status === 402) {
        addErrorMessage(
          `Insufficient credits to process query.\n\nPlease upgrade your subscription or wait for credits to reset.`
        )
      } else if (error.status === 429) {
        addErrorMessage(
          `Rate limit exceeded.\n\nPlease wait a moment before trying again.`
        )
      } else {
        addErrorMessage(`Operator error: ${errorMessage}`)
      }
      reportStoppedWrites(requestGraphId, landed)
    } finally {
      // Only this run's own entry: a later run may hold the lock by now.
      if (runningGraphsRef.current.get(requestGraphId) === startTime) {
        runningGraphsRef.current.delete(requestGraphId)
      }
    }
  }

  const reportStoppedWrites = (
    writtenGraphId: string,
    writes: GraphWrite[]
  ) => {
    if (writes.length === 0) return
    emitGraphWrites(writtenGraphId, writes)
    addResultMessage(
      'The run stopped after making these changes. Check them before asking again.',
      undefined,
      undefined,
      { writes }
    )
  }

  const reportStaleWrites = (writtenGraphId: string, writes: GraphWrite[]) => {
    if (writes.length === 0) return
    emitGraphWrites(writtenGraphId, writes)
    addResultMessage(
      `A request you started on ${writtenGraphId} finished after you switched graphs, and changed that graph:`,
      undefined,
      undefined,
      { writes }
    )
  }

  const showMcpSetup = async (mode: string) => {
    const apiUrl =
      process.env.NEXT_PUBLIC_ROBOSYSTEMS_API_URL ||
      'https://api.robosystems.ai'
    const { mcp } = config
    const contextId = graphId || mcp.contextIdFallback
    const endpoint = `${apiUrl}/v1/graphs/${contextId}/mcp`
    const connectorName = `${mcp.serverName}-${contextId}`
    const exampleLines = mcp.exampleQuestions
      .map((q) => `  • "${q}"`)
      .join('\n')

    // The graph id lives in the URL path and never becomes a tool argument,
    // so one connection is anchored to exactly one graph. OAuth on the
    // per-graph URL shows this graph preselected on the consent screen; no
    // key is minted unless asked for, so a sign-in user never leaves an
    // unused credential behind in Settings → API Keys.
    if (mode !== 'key') {
      addSystemMessage(
        `MCP — connect ${contextId}\n` +
          `═══════════════════════════════════════════════════════════════\n\n` +
          `Sign in to connect (recommended). Paste the URL; the client sends\n` +
          `you to sign in, and this graph is already selected on the consent\n` +
          `screen. Nothing to copy, store, or rotate.\n\n` +
          `Claude (claude.ai / Desktop)\n` +
          `  Settings → Connectors → Add custom connector\n` +
          `  ${endpoint}\n\n` +
          `Claude Code (then /mcp to sign in)\n` +
          `  claude mcp add --transport http ${connectorName} ${endpoint}\n\n` +
          `Cursor / VS Code (mcp.json)\n` +
          `  "${connectorName}": { "url": "${endpoint}" }\n\n` +
          `Any graph from one address: ${apiUrl}/v1/mcp — pick the graph at\n` +
          `sign-in.\n\n` +
          `Scripts, CI, or a client that can't sign in? Type /mcp key to mint\n` +
          `an API key scoped to this graph, with the header snippets filled in.\n\n` +
          `Once connected, ask questions like:\n` +
          `${exampleLines}\n\n` +
          `Every graph you can reach, in one connection (Claude Code, Cursor,\n` +
          `VS Code): ${apiUrl}/v1/mcp/graphs, with an account-wide API key\n` +
          `from Settings → API Keys in the X-API-Key header.`,
        true
      )
      return
    }

    addSystemMessage('Creating graph-scoped API key...', true)
    try {
      const { createMcpConnectorUrl } = await import('../../lib/mcp-connector')
      // Graph-scoped: valid only for this graph and its subgraphs, rejected on
      // every account-level surface, revocable in Settings → API Keys.
      const connector = await createMcpConnectorUrl(contextId, { apiUrl })

      addSystemMessage(
        `API key for ${contextId}\n` +
          `═══════════════════════════════════════════════════════════════\n\n` +
          `Scoped to this graph only; revoke it anytime in Settings → API Keys.\n` +
          `It goes in the X-API-Key header — never in the URL.\n\n` +
          `Claude Code\n` +
          `  claude mcp add --transport http ${connectorName} \\\n` +
          `    ${connector.endpoint} \\\n` +
          `    --header "X-API-Key: ${connector.apiKey}"\n\n` +
          `Cursor / VS Code (mcp.json)\n` +
          `  "${connectorName}": {\n` +
          `    "url": "${connector.endpoint}",\n` +
          `    "headers": { "X-API-Key": "${connector.apiKey}" }\n` +
          `  }\n\n` +
          `Treat the key like a password. Shown once.`,
        true
      )
    } catch (error: any) {
      addErrorMessage(
        `Failed to create API key: ${error.message || 'Unknown error'}\n\n` +
          `You can create a key in Settings and connect with:\n` +
          `  URL:    ${endpoint}\n` +
          `  Header: X-API-Key: <your key>`
      )
    }
  }

  // `/history`: the user's own conversations on this graph, newest first.
  const showThreads = async () => {
    if (!graphId) {
      addErrorMessage(config.noSelectionError)
      return
    }
    const stale = leftScope()
    try {
      const res = await SDK.listOperatorThreads({
        path: { graph_id: graphId },
        query: { limit: 10 },
      })
      if (stale()) return
      const threads = res.data?.threads ?? []
      listedThreadsRef.current = threads
      if (threads.length === 0) {
        addSystemMessage(
          'No conversations recorded on this graph yet. Ask a question to start one.',
          true
        )
        return
      }
      const lines = threads.map((t, idx) => {
        const when = new Date(t.last_run_at).toLocaleString()
        const runs = `${t.run_count} ${t.run_count === 1 ? 'question' : 'questions'}`
        const current = t.thread_id === threadRef.current ? ' (current)' : ''
        return `${idx + 1}. ${t.title}\n   ${runs} · last ${when}${current}`
      })
      addSystemMessage(
        `Recent conversations:\n\n${lines.join('\n\n')}\n\nUse: /resume <n> to continue one`,
        true
      )
    } catch (err: any) {
      if (stale()) return
      addErrorMessage(err?.message || 'Could not load conversations.')
    }
  }

  // `/resume <n>`: replay a listed conversation and continue it — the next
  // question carries its thread id.
  const resumeThread = async (arg: string) => {
    if (!graphId) {
      addErrorMessage(config.noSelectionError)
      return
    }
    const index = Number.parseInt(arg, 10)
    const thread = listedThreadsRef.current[index - 1]
    if (!arg || Number.isNaN(index) || !thread) {
      addErrorMessage(
        listedThreadsRef.current.length === 0
          ? 'Run /history first, then /resume <n> with a number from the list.'
          : `Pick a number from 1 to ${listedThreadsRef.current.length}.`
      )
      return
    }
    const stale = leftScope()
    try {
      const res = await SDK.listOperatorRuns({
        path: { graph_id: graphId },
        query: { thread_id: thread.thread_id, limit: 50 },
      })
      if (stale()) return
      // Newest first on the wire; the console reads top to bottom.
      const runs = [...(res.data?.runs ?? [])].reverse()
      setTerminalMessages([])
      threadRef.current = thread.thread_id
      addSystemMessage(
        `Resumed conversation from ${new Date(thread.first_run_at).toLocaleString()}. Follow-up questions continue it.`,
        true
      )
      for (const run of runs) {
        addUserMessage(run.question)
        replayRun(run)
      }
    } catch (err: any) {
      if (stale()) return
      addErrorMessage(err?.message || 'Could not load the conversation.')
    }
  }

  // A recorded run, rendered the way its answer was first printed: the
  // Cypher keeps its Run button, the receipt its writes. Rows are not kept.
  const replayRun = (run: SDK.OperatorRunSummary) => {
    if (run.status === 'failed') {
      addErrorMessage(`Operator error: ${run.error || 'The run failed.'}`)
      return
    }
    if (run.status === 'cancelled' || !run.answer) {
      addSystemMessage('Cancelled before an answer was reached.')
      return
    }
    const seconds = (run.duration_ms / 1000).toFixed(1)
    let footer = `Answered by ${run.operator_type} in ${seconds}s · ${new Date(run.finished_at).toLocaleString()}`
    const credits = run.credits_consumed ?? 0
    if (credits > 0) {
      footer += `\nCredits used: ${credits.toFixed(1)}`
    }
    addResultMessage(run.answer, undefined, undefined, {
      markdown: true,
      footer,
    })
  }

  const handleCommand = async (command: string) => {
    if (!command.trim()) return

    addUserMessage(command)
    setCommandHistory((prev) => [...prev, command])
    setHistoryIndex(-1)
    setCommandInput('')

    // Handle /query command
    if (command.toLowerCase().startsWith('/query ')) {
      const cypherQuery = command.slice(7).trim()
      if (cypherQuery) {
        await executeCypherQuery(cypherQuery)
      } else {
        addErrorMessage('Usage: /query <cypher-query>')
      }
      return
    }

    // Handle /search command
    if (command.toLowerCase().startsWith('/search')) {
      const searchQuery = command.slice(7).trim()
      if (!searchQuery) {
        addErrorMessage(
          'Usage: /search <query>\n\nExamples:\n  /search revenue recognition\n  /search month end close procedures'
        )
        return
      }
      if (!graphId) {
        addErrorMessage('No graph selected. Please select a graph first.')
        return
      }
      addSystemMessage(`Searching for "${searchQuery}"...`)
      const stale = leftScope()
      try {
        const body: Record<string, unknown> = {
          query: searchQuery,
          size: 10,
        }
        const res = await SDK.searchDocuments({
          path: { graph_id: graphId },
          body: body as SDK.SearchRequest,
        })
        if (stale()) return
        if (res.data) {
          const data = res.data as SearchResponse
          if (data.hits.length === 0) {
            addSystemMessage(`No results found for "${searchQuery}".`)
          } else {
            const lines = data.hits.map((hit: SearchHit, idx: number) => {
              const title =
                hit.document_title || hit.section_label || 'Untitled'
              const section =
                hit.section_label && hit.document_title
                  ? ` > ${hit.section_label}`
                  : ''
              const tags = hit.tags?.length ? `  [${hit.tags.join(', ')}]` : ''
              const snippet = hit.snippet
                ? `\n     ${hit.snippet.slice(0, 150)}${hit.snippet.length > 150 ? '...' : ''}`
                : ''
              return `  ${idx + 1}. [${hit.score.toFixed(2)}] ${title}${section}${tags}${snippet}`
            })
            addSystemMessage(
              `Found ${data.total} results for "${searchQuery}" (showing ${data.hits.length}):\n\n${lines.join('\n\n')}`,
              true
            )
          }
        } else {
          addErrorMessage('Search failed. Please try again.')
        }
      } catch {
        if (stale()) return
        addErrorMessage('An error occurred while searching.')
      }
      return
    }

    // Handle /do — the author operator, which may change the graph. Writes
    // are never inferred from a question; they need this command.
    if (config.enableAuthor && /^\/do(\s|$)/i.test(command)) {
      const request = command.slice(3).trim()
      if (!request) {
        addErrorMessage(
          'Usage: /do <change>\n\nExamples:\n  /do add Notion Labs as a vendor\n  /do remember that we report ARPC on subscription revenue only'
        )
        return
      }
      await executeOperatorQuery(request, 'author')
      return
    }

    // Handle /recall command — built-in only when the target supports
    // semantic memory (user graphs; shared repositories reject it). When
    // disabled it falls through to the unknown-command branch below.
    if (config.enableRecall && command.toLowerCase().startsWith('/recall')) {
      const recallQuery = command.slice(7).trim()
      if (!recallQuery) {
        addErrorMessage(
          'Usage: /recall <query>\n\nExamples:\n  /recall payment terms for Acme\n  /recall quarter close checklist'
        )
        return
      }
      if (!graphId) {
        addErrorMessage(config.noSelectionError)
        return
      }
      addSystemMessage(`Recalling memories for "${recallQuery}"...`)
      const stale = leftScope()
      try {
        const res = await SDK.recallMemory({
          path: { graph_id: graphId },
          body: { query: recallQuery, k: 10 },
        })
        if (stale()) return
        if (res.data) {
          const data = res.data as SearchResponse
          if (data.hits.length === 0) {
            addSystemMessage(`No memories found for "${recallQuery}".`)
          } else {
            const lines = data.hits.map((hit: SearchHit, idx: number) => {
              const tags = hit.tags?.length ? ` [${hit.tags.join(', ')}]` : ''
              const text = hit.snippet
                ? `\n     ${hit.snippet.slice(0, 150)}${hit.snippet.length > 150 ? '...' : ''}`
                : ''
              return `  ${idx + 1}. [${hit.score.toFixed(2)}]${tags}${text}`
            })
            addSystemMessage(
              `Recalled ${data.total} memor${data.total === 1 ? 'y' : 'ies'} for "${recallQuery}" (showing ${data.hits.length}):\n\n${lines.join('\n\n')}`,
              true
            )
          }
        } else {
          const status = res.response?.status
          if (status === 403) {
            addErrorMessage(
              'Memory recall is not available for shared repositories.'
            )
          } else if (status === 404 || status === 503) {
            addErrorMessage(
              'Semantic memory is not enabled in this environment.'
            )
          } else {
            addErrorMessage('Recall failed. Please try again.')
          }
        }
      } catch {
        if (stale()) return
        addErrorMessage('An error occurred while recalling memories.')
      }
      return
    }

    // Handle slash commands
    if (command.startsWith('/')) {
      const cmd = command.toLowerCase().split(' ')[0]

      // Check extra commands first
      const extra = config.extraCommands?.find(
        (ec) => ec.command.toLowerCase() === cmd
      )
      if (extra) {
        await extra.handler({ addSystemMessage, addErrorMessage, graphId })
        return
      }

      switch (cmd) {
        case '/help':
          addSystemMessage(getWelcomeMessage(), true)
          return
        case '/clear':
          setTerminalMessages([])
          threadRef.current = null
          addSystemMessage('Console cleared.', true)
          return
        case '/history':
          await showThreads()
          return
        case '/resume':
          await resumeThread(command.slice(cmd.length).trim())
          return
        case '/examples': {
          const examples = config.sampleQueries
            .map((q, idx) => `${idx + 1}. ${q.name}\n/query ${q.query}`)
            .join('\n\n')
          addSystemMessage(
            `${config.examplesLabel}\n\n${examples}\n\nUse: /query <cypher> to execute`,
            true
          )
          return
        }
        case '/mcp':
          await showMcpSetup(command.slice(cmd.length).trim().toLowerCase())
          return
        default:
          addErrorMessage(
            `Unknown command: ${cmd}\n\nType /help for available commands.`
          )
          return
      }
    }

    // Default: treat as natural language query
    await executeOperatorQuery(command)
  }

  const cancelQuery = () => {
    streamingQuery.cancelQuery()
  }

  // ── Render ──────────────────────────────────────────────────────────

  const { header } = config
  const isPanel = variant === 'panel'

  return (
    <div
      className={isPanel ? 'h-full' : 'mx-auto max-w-7xl space-y-6 p-4 sm:p-6'}
    >
      {/* Header — the same shape as `PageHeader`, and it gives ground the same
          way: the status readout drops below the title on a narrow screen
          rather than competing with it for one line. The drawer has its own
          bar, so the panel variant has none. */}
      {!isPanel && (
        <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
          <div className="flex min-w-0 items-center gap-3 sm:gap-4">
            <div
              className={`shrink-0 rounded-lg bg-gradient-to-br ${header.gradientFrom} ${header.gradientTo} p-2.5 sm:p-3`}
            >
              <HiTerminal className="h-6 w-6 text-white sm:h-8 sm:w-8" />
            </div>
            <div className="min-w-0">
              <h1 className="font-heading text-2xl font-bold break-words text-gray-900 sm:text-3xl dark:text-white">
                {header.title}
              </h1>
              <p className="mt-1 text-sm break-words text-gray-500 dark:text-gray-400">
                {header.subtitle}
              </p>
            </div>
          </div>
          {(streamingQuery.isStreaming || operatorProgress.isRunning) && (
            <div className="flex items-center gap-2 text-sm text-gray-600 dark:text-gray-400">
              <span className="inline-block h-2 w-2 animate-pulse rounded-full bg-green-500"></span>
              {operatorProgress.isRunning && operatorProgress.message
                ? operatorProgress.message
                : 'Processing...'}
              {operatorProgress.percentage !== undefined &&
                ` (${operatorProgress.percentage}%)`}
            </div>
          )}
        </div>
      )}

      {/* Terminal Interface */}
      <Card
        className={`overflow-hidden bg-gray-950 !p-0 [&>div]:!p-0 ${
          isPanel ? 'h-full rounded-none border-0 [&>div]:h-full' : ''
        }`}
      >
        <div
          className="flex flex-col bg-gray-950"
          style={{ height: isPanel ? '100%' : 'calc(100vh - 280px)' }}
        >
          {/* Terminal Output - Scrollable */}
          <div
            ref={terminalScrollRef}
            className="flex-1 overflow-y-auto p-4 font-mono text-sm"
          >
            {terminalMessages.map((message) => (
              <div key={message.id} className="mb-4">
                <div className="mb-1 flex items-center gap-2 text-xs text-gray-700">
                  <span>{message.timestamp.toLocaleTimeString()}</span>
                  <span>-</span>
                  <span className="tracking-wider uppercase">
                    {message.type}
                  </span>
                </div>
                <div
                  className={`leading-relaxed break-words ${
                    message.markdown && !message.isAnimating
                      ? ''
                      : 'whitespace-pre-wrap'
                  } ${
                    message.type === 'system'
                      ? 'text-cyan-400'
                      : message.type === 'user'
                        ? 'text-green-400'
                        : message.type === 'error'
                          ? 'text-red-400'
                          : 'text-gray-300'
                  }`}
                >
                  {message.type === 'user' && (
                    <span className="mr-2 text-green-500">$</span>
                  )}
                  {message.isAnimating ? (
                    <ProgressiveText
                      text={message.content}
                      onComplete={() => handleAnimationComplete(message.id)}
                      onUpdate={scrollToBottom}
                    />
                  ) : message.markdown ? (
                    <ConsoleMarkdown content={message.content} />
                  ) : (
                    message.content
                  )}
                </div>

                {/* Query-stats footer for markdown answers, kept separate so
                    its line breaks survive markdown rendering. */}
                {message.writes && (
                  <div className="mt-3 rounded border border-emerald-900/60 bg-emerald-950/30 px-3 py-2">
                    <div className="text-xs tracking-wider text-emerald-400 uppercase">
                      Changes made
                    </div>
                    <ul className="mt-1 space-y-0.5 text-sm text-emerald-200">
                      {message.writes.map((write, idx) => (
                        <li key={`${write.operation}-${write.id ?? idx}`}>
                          ✓ {describeWrite(write)}
                        </li>
                      ))}
                    </ul>
                  </div>
                )}

                {message.footer && (
                  <div className="mt-3 text-xs whitespace-pre-wrap text-gray-500">
                    {message.footer}
                  </div>
                )}

                {/* Generated Cypher with a one-click re-run */}
                {message.cypher && (
                  <div className="mt-3 overflow-hidden rounded border border-gray-800 bg-gray-900/40">
                    <div className="flex items-center justify-between border-b border-gray-800 px-3 py-1.5">
                      <span className="text-xs tracking-wider text-gray-500 uppercase">
                        Generated Cypher
                      </span>
                      <button
                        onClick={() =>
                          handleCommand(`/query ${message.cypher ?? ''}`)
                        }
                        className="rounded bg-cyan-600/90 px-2 py-0.5 text-xs font-medium text-white transition-colors hover:bg-cyan-600"
                      >
                        Run
                      </button>
                    </div>
                    <pre className="overflow-x-auto px-3 py-2 font-mono text-xs whitespace-pre-wrap text-cyan-300">
                      {message.cypher}
                    </pre>
                  </div>
                )}

                {/* Render data table if present */}
                {message.data && message.data.length > 0 && (
                  <div className="mt-3 overflow-hidden rounded border border-gray-800">
                    <div className="flex items-center justify-between border-b border-gray-800 bg-gray-900 px-4 py-2">
                      <span className="text-xs text-gray-500">
                        {message.data.length} row
                        {message.data.length === 1 ? '' : 's'}
                      </span>
                      <div className="flex gap-2">
                        <button
                          onClick={() => copyRowsJson(message.data)}
                          className="rounded border border-gray-700 px-2 py-0.5 text-xs text-gray-300 transition-colors hover:bg-gray-800"
                        >
                          Copy JSON
                        </button>
                        <button
                          onClick={() =>
                            downloadText(
                              'results.csv',
                              rowsToCsv(message.data),
                              'text/csv'
                            )
                          }
                          className="rounded border border-gray-700 px-2 py-0.5 text-xs text-gray-300 transition-colors hover:bg-gray-800"
                        >
                          Download CSV
                        </button>
                      </div>
                    </div>
                    <div className="max-h-96 overflow-auto">
                      <table className="w-full border-collapse text-xs">
                        <thead className="sticky top-0">
                          <tr className="border-b border-gray-800 bg-gray-900">
                            {Object.keys(message.data[0]).map((key) => (
                              <th
                                key={key}
                                className="px-4 py-2 text-left font-semibold whitespace-nowrap text-cyan-400"
                              >
                                {key}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody>
                          {message.data
                            .slice(0, MAX_TABLE_ROWS)
                            .map((row: any, idx: number) => (
                              <tr
                                key={idx}
                                className="border-b border-gray-900 hover:bg-gray-900/50"
                              >
                                {Object.keys(message.data[0]).map(
                                  (key: string) => {
                                    const value = row[key]
                                    const numeric = isNumericValue(value)
                                    const isNull =
                                      value === null || value === undefined
                                    return (
                                      <td
                                        key={key}
                                        className={`px-4 py-2 ${
                                          numeric
                                            ? 'text-right text-gray-300 tabular-nums'
                                            : 'text-gray-400'
                                        } ${isNull ? 'text-gray-600' : ''}`}
                                      >
                                        {formatCell(value, key)}
                                      </td>
                                    )
                                  }
                                )}
                              </tr>
                            ))}
                        </tbody>
                      </table>
                    </div>
                    {message.data.length > MAX_TABLE_ROWS && (
                      <div className="border-t border-gray-800 bg-gray-900/50 px-4 py-2 text-xs text-gray-600">
                        Showing {MAX_TABLE_ROWS} of {message.data.length} rows —
                        download CSV for the full set
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}
            <div ref={terminalEndRef} />
          </div>

          {/* Command Input - Fixed at Bottom */}
          <div className="flex items-center gap-3 border-t border-gray-700 bg-gray-950 px-4 py-3">
            <span className="font-mono text-sm text-green-500">$</span>
            <input
              type="text"
              value={commandInput}
              onChange={(e) => setCommandInput(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  handleCommand(commandInput)
                } else if (e.key === 'ArrowUp') {
                  e.preventDefault()
                  if (commandHistory.length > 0) {
                    const newIndex =
                      historyIndex === -1
                        ? commandHistory.length - 1
                        : Math.max(0, historyIndex - 1)
                    setHistoryIndex(newIndex)
                    setCommandInput(commandHistory[newIndex])
                  }
                } else if (e.key === 'ArrowDown') {
                  e.preventDefault()
                  if (historyIndex !== -1) {
                    const newIndex = historyIndex + 1
                    if (newIndex >= commandHistory.length) {
                      setHistoryIndex(-1)
                      setCommandInput('')
                    } else {
                      setHistoryIndex(newIndex)
                      setCommandInput(commandHistory[newIndex])
                    }
                  }
                }
              }}
              placeholder="Type a question, /query <cypher>, or /help..."
              className="terminal-input flex-1 border-none bg-transparent font-mono text-sm text-gray-300 outline-none placeholder:text-gray-700"
              disabled={!graphId}
            />
            {streamingQuery.isStreaming && (
              <button
                onClick={cancelQuery}
                className="rounded bg-red-600/90 px-3 py-1.5 text-xs font-medium text-white transition-colors hover:bg-red-600"
              >
                Cancel
              </button>
            )}
          </div>
        </div>
      </Card>
    </div>
  )
}

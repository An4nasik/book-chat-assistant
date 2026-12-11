import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'

import { EVAL_QUESTIONS } from './dataset.js'
import { computeRetrievalMetrics, findFirstGoldRank, hasFullGoldCoverage } from './metrics.js'
import { answerFromCandidates, answerQuestion, createBook, indexBook, retrieveFragments } from '../books/service.js'
import { config } from '../config.js'
import { NOT_FOUND } from '../llm/answer.js'

import type { EvalQuestion, QuestionCategory, RetrievalMetrics } from './metrics.js'
import type { SearchMode } from '../books/service.js'
import type { Book, Fragment, Source } from '../types.js'

type BookKey = 'ionych' | 'futlyar'

interface ChunkConfig {
  maxChars: number
  overlap: number
}

interface BookInput {
  fileName: string
  buffer: Buffer
}

interface IndexedSet {
  config: ChunkConfig
  books: Record<BookKey, Book>
  stats: Record<BookKey, { fragmentsCount: number, indexMs: number }>
  totalIndexMs: number
}

interface QuestionRetrievalResult {
  id: string
  category: QuestionCategory
  rank: number | null
  fullCoverage?: boolean
  ms: number
  topIds: string[]
}

interface CachedCandidates {
  ms: number
  candidates: Awaited<ReturnType<typeof retrieveFragments>>
}

interface ModeEvaluation {
  mode: SearchMode
  metrics: RetrievalMetrics
  avgRetrievalMs: number
  multiFullCoverageRate: number
  perQuestion: QuestionRetrievalResult[]
}

interface ChunkingEvaluation {
  config: ChunkConfig
  books: Record<BookKey, { fragmentsCount: number, indexMs: number }>
  totalIndexMs: number
  metrics: RetrievalMetrics
  avgRetrievalMs: number
  multiFullCoverageRate: number
}

interface GenerationEvaluation {
  id: string
  bookKey: BookKey
  category: QuestionCategory
  question: string
  totalMs: number
  answerText: string
  isNotFound: boolean
  sourcesCount: number
  sources: { fragmentId: string, chapter: string, relevance: number }[]
  citedGoldHit?: boolean
  fullCoverage?: boolean
}

interface KotikModeResult {
  totalMs: number
  answerText: string
  citedGoldHit: boolean
  sources: Source[]
}

const EVAL_RETRIEVAL_LIMIT = 8

const CHUNK_CONFIGS: ChunkConfig[] = [
  { maxChars: 400, overlap: 0 },
  { maxChars: 600, overlap: 0 },
  { maxChars: 600, overlap: 1 },
  { maxChars: 1000, overlap: 0 },
]

const SEARCH_MODES: SearchMode[] = ['bm25', 'vector', 'hybrid', 'hybrid-rerank']
const GENERATION_SAMPLE_IDS = new Set([
  'q01',
  'q04',
  'q06',
  'q07',
  'q10',
  'q12',
  'q13',
  'q14',
  'q15',
  'q19',
  'q21',
  'q22',
  'q23',
  'q24',
])

function round2(value: number): number {
  return Number(value.toFixed(2))
}

function round4(value: number): number {
  return Number(value.toFixed(4))
}

function resolveBooksDir(): string {
  if (process.env.EVAL_BOOKS_DIR) {
    return process.env.EVAL_BOOKS_DIR
  }

  return existsSync('/sample-books') ? '/sample-books' : path.resolve(process.cwd(), '../../sample-books')
}

// При нехватке памяти в Docker VM Ollama перезапускает runner; один повтор после короткой паузы завершает запрос на чистом кэше.
async function withRetry<T>(task: () => Promise<T>): Promise<T> {
  try {
    return await task()
  } catch (error) {
    console.warn('  повтор запроса после перезапуска runner Ollama:', error instanceof Error ? error.message : String(error))
    await new Promise((resolve) => setTimeout(resolve, 2500))

    return task()
  }
}

function sourcesToFragments(sources: Source[]): Fragment[] {
  return sources.map((source: Source, index: number) => ({
    id: source.fragmentId,
    index,
    chapter: source.chapter,
    text: source.text,
  }))
}

async function prepareBook(input: BookInput, chunkConfig: ChunkConfig): Promise<{ book: Book, indexMs: number }> {
  const created = createBook(input.fileName, input.buffer, chunkConfig.maxChars, chunkConfig.overlap)
  const start = Date.now()
  const indexed = await indexBook(created)
  const indexMs = Date.now() - start

  if (indexed.status !== 'ready') {
    throw new Error(`Ошибка индексации ${input.fileName}: ${indexed.error ?? 'неизвестная ошибка'}`)
  }

  return { book: indexed, indexMs }
}

async function prepareBookSet(inputs: Record<BookKey, BookInput>, chunkConfig: ChunkConfig): Promise<IndexedSet> {
  const ionych = await prepareBook(inputs.ionych, chunkConfig)
  const futlyar = await prepareBook(inputs.futlyar, chunkConfig)

  return {
    config: chunkConfig,
    books: { ionych: ionych.book, futlyar: futlyar.book },
    stats: {
      ionych: { fragmentsCount: ionych.book.fragments.length, indexMs: ionych.indexMs },
      futlyar: { fragmentsCount: futlyar.book.fragments.length, indexMs: futlyar.indexMs },
    },
    totalIndexMs: ionych.indexMs + futlyar.indexMs,
  }
}

async function evaluateMode(
  books: Record<BookKey, Book>,
  questions: EvalQuestion[],
  mode: SearchMode,
  cache?: Map<string, CachedCandidates>,
): Promise<ModeEvaluation> {
  const perQuestion: QuestionRetrievalResult[] = []
  let totalMs = 0

  for (const q of questions) {
    if (mode === 'hybrid-rerank') {
      console.log(`    rerank [${q.id}]...`)
    }

    const start = Date.now()
    const candidates = await retrieveFragments(books[q.bookKey], q.question, mode, EVAL_RETRIEVAL_LIMIT)
    const ms = Date.now() - start
    const fragments = candidates.map((candidate) => candidate.fragment)
    const rank = findFirstGoldRank(fragments, q.goldSnippets)
    const fullCoverage = q.matchAll ? hasFullGoldCoverage(fragments, q.goldSnippets) : undefined

    if (cache) {
      cache.set(q.id, { ms, candidates })
    }

    totalMs += ms
    perQuestion.push({
      id: q.id,
      category: q.category,
      rank,
      ...(fullCoverage !== undefined ? { fullCoverage } : {}),
      ms,
      topIds: fragments.map((fragment: Fragment) => fragment.id),
    })
  }

  const metrics = computeRetrievalMetrics(perQuestion.map((item) => item.rank))
  const multiResults = perQuestion.filter((item) => item.fullCoverage !== undefined)
  const multiHits = multiResults.filter((item) => item.fullCoverage).length
  const multiFullCoverageRate = multiResults.length === 0 ? 0 : round4(multiHits / multiResults.length)

  return {
    mode,
    metrics,
    avgRetrievalMs: questions.length === 0 ? 0 : round2(totalMs / questions.length),
    multiFullCoverageRate,
    perQuestion,
  }
}

async function runModeComparison(
  books: Record<BookKey, Book>,
  questions: EvalQuestion[],
  modes: SearchMode[] = SEARCH_MODES,
  rerankCache?: Map<string, CachedCandidates>,
): Promise<ModeEvaluation[]> {
  const results: ModeEvaluation[] = []

  for (const mode of modes) {
    console.log(`  режим поиска: ${mode}...`)
    results.push(await evaluateMode(books, questions, mode, mode === 'hybrid-rerank' ? rerankCache : undefined))
  }

  return results
}

async function main(): Promise<void> {
  const booksDir = resolveBooksDir()
  const outPath = process.env.EVAL_OUT_PATH ?? '/tmp/eval-results.json'
  const tempDataDir = await mkdtemp(path.join(tmpdir(), 'book-chat-eval-'))
  const prevDataDir = config.dataDir

  config.dataDir = tempDataDir

  try {
    const inputs: Record<BookKey, BookInput> = {
      ionych: { fileName: 'ionych.fb2', buffer: await readFile(path.join(booksDir, 'ionych.fb2')) },
      futlyar: { fileName: 'chelovek-v-futlyare.txt', buffer: await readFile(path.join(booksDir, 'chelovek-v-futlyare.txt')) },
    }
    const answerable = EVAL_QUESTIONS.filter((q: EvalQuestion) => q.goldSnippets.length > 0)
    const indexedSets: IndexedSet[] = []
    const chunkingExperiment: ChunkingEvaluation[] = []

    console.log('Эксперимент 1: сравнение параметров чанкинга...')

    for (const chunkConfig of CHUNK_CONFIGS) {
      console.log(`  maxChars=${chunkConfig.maxChars}, overlap=${chunkConfig.overlap}...`)
      const set = await prepareBookSet(inputs, chunkConfig)
      const evalHybrid = await evaluateMode(set.books, answerable, 'hybrid')

      indexedSets.push(set)
      chunkingExperiment.push({
        config: chunkConfig,
        books: set.stats,
        totalIndexMs: set.totalIndexMs,
        metrics: evalHybrid.metrics,
        avgRetrievalMs: evalHybrid.avgRetrievalMs,
        multiFullCoverageRate: evalHybrid.multiFullCoverageRate,
      })
    }

    const baseSet = indexedSets.find((set) => set.config.maxChars === 600 && set.config.overlap === 0) ?? indexedSets[0]
    const overlapSet = indexedSets.find((set) => set.config.maxChars === 600 && set.config.overlap === 1)

    console.log('Эксперимент 2: сравнение 4 режимов поиска (базовая конфигурация 600/0)...')
    const rerankCache = new Map<string, CachedCandidates>()
    const modesBaseline = await runModeComparison(baseSet.books, answerable, SEARCH_MODES, rerankCache)
    let modesOverlap: ModeEvaluation[] = []

    if (overlapSet) {
      console.log('Эксперимент 2 (дополнительно): режимы без LLM на конфигурации 600/1...')
      modesOverlap = await runModeComparison(overlapSet.books, answerable, ['bm25', 'vector', 'hybrid'])
    }

    console.log('Эксперимент 3: генерация ответов и проверка источников (стратифицированная выборка 14 вопросов)...')
    const generationResults: GenerationEvaluation[] = []
    const generationQuestions = EVAL_QUESTIONS.filter((q: EvalQuestion) => GENERATION_SAMPLE_IDS.has(q.id))

    for (const q of generationQuestions) {
      console.log(`  генерация ответа [${q.id}] (${q.category})...`)
      const cached = rerankCache.get(q.id)
      let answer
      let totalMs

      if (cached) {
        const start = Date.now()
        const contextSlice = cached.candidates.slice(0, config.contextLimit)

        answer = await withRetry(() => answerFromCandidates(q.question, contextSlice))
        totalMs = cached.ms + (Date.now() - start)
      } else {
        const start = Date.now()

        answer = await withRetry(() => answerQuestion(baseSet.books[q.bookKey], q.question, 'hybrid-rerank'))
        totalMs = Date.now() - start
      }

      const sourceFragments = sourcesToFragments(answer.sources)
      const isAnswerable = q.goldSnippets.length > 0
      const citedGoldHit = isAnswerable ? findFirstGoldRank(sourceFragments, q.goldSnippets) !== null : undefined
      const fullCoverage = isAnswerable && q.matchAll ? hasFullGoldCoverage(sourceFragments, q.goldSnippets) : undefined

      generationResults.push({
        id: q.id,
        bookKey: q.bookKey,
        category: q.category,
        question: q.question,
        totalMs,
        answerText: answer.text,
        isNotFound: answer.text.trim() === NOT_FOUND,
        sourcesCount: answer.sources.length,
        sources: answer.sources.map((source: Source) => ({
          fragmentId: source.fragmentId,
          chapter: source.chapter,
          relevance: source.relevance,
        })),
        ...(citedGoldHit !== undefined ? { citedGoldHit } : {}),
        ...(fullCoverage !== undefined ? { fullCoverage } : {}),
      })
    }

    const kotikQuestion = EVAL_QUESTIONS.find((q: EvalQuestion) => q.id === 'q07') ?? EVAL_QUESTIONS[0]
    const kotikComparison: Partial<Record<SearchMode, KotikModeResult>> = {}

    for (const mode of ['hybrid', 'hybrid-rerank'] as SearchMode[]) {
      const start = Date.now()
      const answer = await withRetry(() => answerQuestion(baseSet.books[kotikQuestion.bookKey], kotikQuestion.question, mode))
      const totalMs = Date.now() - start
      const sourceFragments = sourcesToFragments(answer.sources)

      kotikComparison[mode] = {
        totalMs,
        answerText: answer.text,
        citedGoldHit: findFirstGoldRank(sourceFragments, kotikQuestion.goldSnippets) !== null,
        sources: answer.sources,
      }
    }

    const answerableGen = generationResults.filter((item) => item.citedGoldHit !== undefined)
    const unanswerableGen = generationResults.filter((item) => item.citedGoldHit === undefined)
    const report = {
      generatedAt: new Date().toISOString(),
      models: {
        chatModel: config.chatModel,
        embedModel: config.embedModel,
      },
      limits: {
        candidateLimit: config.candidateLimit,
        contextLimit: config.contextLimit,
        evalRetrievalLimit: EVAL_RETRIEVAL_LIMIT,
      },
      datasetSize: {
        total: EVAL_QUESTIONS.length,
        answerable: answerable.length,
        unanswerableOrFalse: EVAL_QUESTIONS.length - answerable.length,
      },
      experiment1Chunking: chunkingExperiment,
      experiment2SearchModes: {
        baseline600Overlap0: modesBaseline,
        overlap600Overlap1: modesOverlap,
      },
      experiment3Generation: {
        summary: {
          evaluatedCount: generationResults.length,
          answerableCount: answerableGen.length,
          citedGoldHitRate: answerableGen.length === 0 ? 0 : round4(answerableGen.filter((item) => item.citedGoldHit).length / answerableGen.length),
          unanswerableCount: unanswerableGen.length,
          notFoundRejectionRate: unanswerableGen.length === 0 ? 0 : round4(unanswerableGen.filter((item) => item.isNotFound).length / unanswerableGen.length),
          allCitationsWithinBounds: generationResults.every((item) => item.sourcesCount <= config.contextLimit),
        },
        questions: generationResults,
        kotikComparison,
      },
    }

    await writeFile(outPath, JSON.stringify(report, null, 2))
    console.log(`Готово! Результаты сохранены в ${outPath}`)
  } finally {
    config.dataDir = prevDataDir
    await rm(tempDataDir, { recursive: true, force: true })
  }
}

main().catch((error: unknown) => {
  console.error('Ошибка запуска оценки:', error)
  process.exitCode = 1
})

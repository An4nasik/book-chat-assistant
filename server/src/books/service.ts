import { randomUUID } from 'node:crypto'

import { chunkParagraphs } from './chunk.js'
import { decodeText, parseFb2, parseTxt } from './parse.js'
import { saveBook } from './store.js'
import { config } from '../config.js'
import { buildMessages, extractCitations, NOT_FOUND, renumberCitations } from '../llm/answer.js'
import { chat, embedQuery, embedTexts } from '../llm/ollama.js'
import { buildIndex, searchBm25 } from '../search/bm25.js'
import { fuseRanks } from '../search/hybrid.js'
import { rerankCandidates } from '../search/rerank.js'
import { saveVectors, searchVectors } from '../search/vectors.js'

import type { RankedFragment } from '../search/hybrid.js'
import type { CandidateFragment } from '../search/rerank.js'
import type { Book, Fragment, Source } from '../types.js'

export class BadFileError extends Error {}

export function createBook(fileName: string, content: Buffer, maxChars = 600, overlapParagraphs = 0): Book {
  const extension = fileName.toLowerCase().split('.').pop()

  if (extension !== 'txt' && extension !== 'fb2') {
    throw new BadFileError('Поддерживаются только файлы TXT и FB2')
  }

  const text = decodeText(content)
  const parsed = extension === 'fb2' ? parseFb2(text) : parseTxt(text, fileName)
  const fragments = chunkParagraphs(parsed.paragraphs, maxChars, overlapParagraphs)

  if (fragments.length === 0) {
    throw new BadFileError('В файле не найден текст')
  }

  return {
    id: randomUUID(),
    title: parsed.title,
    format: extension,
    status: 'indexing',
    createdAt: new Date().toISOString(),
    chapters: [...new Set(fragments.map((fragment: Fragment) => fragment.chapter))],
    fragments,
  }
}

export async function indexBook(book: Book): Promise<Book> {
  try {
    const vectors = await embedTexts(book.fragments.map((fragment: Fragment) => fragment.text))

    await saveVectors(book.id, book.fragments, vectors)
    buildIndex(book.id, book.fragments)
    book.status = 'ready'
  } catch (error) {
    book.status = 'error'
    book.error = error instanceof Error ? error.message : String(error)
  }

  await saveBook(book)

  return book
}

export type SearchMode = 'bm25' | 'vector' | 'hybrid' | 'hybrid-rerank'

export interface Answer {
  text: string
  sources: Source[]
}

const SEARCH_POOL_SIZE = 25
const NEIGHBOR_SEEDS = 4
const NEIGHBOR_RESERVE = 6
const NEIGHBOR_DECAY = 0.75

function toCandidates(book: Book, ranked: Pick<RankedFragment, 'id' | 'relevance'>[]): CandidateFragment[] {
  return ranked.flatMap((item) => {
    const fragment = book.fragments.find((each: Fragment) => each.id === item.id)

    return fragment ? [{ fragment, relevance: item.relevance }] : []
  })
}

function mapIdsToCandidates(book: Book, ids: string[]): CandidateFragment[] {
  return toCandidates(
    book,
    ids.map((id: string, index: number) => ({ id, relevance: Number((1 / (index + 1)).toFixed(4)) })),
  )
}

// Для лидеров выдачи добавляет соседние фрагменты той же главы, чтобы реранкер видел смежные реплики диалога.
function expandWithNeighbors(book: Book, candidates: CandidateFragment[], limit: number): CandidateFragment[] {
  const seen = new Set(candidates.map((item: CandidateFragment) => item.fragment.id))
  const expanded = [...candidates]

  for (const seed of candidates.slice(0, NEIGHBOR_SEEDS)) {
    for (const offset of [-1, 1]) {
      if (expanded.length >= limit) {
        return expanded.slice(0, limit)
      }

      const neighbor = book.fragments[seed.fragment.index + offset]

      if (neighbor && neighbor.chapter === seed.fragment.chapter && !seen.has(neighbor.id)) {
        seen.add(neighbor.id)
        expanded.push({ fragment: neighbor, relevance: Number((seed.relevance * NEIGHBOR_DECAY).toFixed(4)) })
      }
    }
  }

  return expanded.slice(0, limit)
}

export async function retrieveFragments(
  book: Book,
  question: string,
  mode?: SearchMode,
  limit = config.contextLimit,
): Promise<CandidateFragment[]> {
  const activeMode = mode ?? (config.rerankEnabled ? 'hybrid-rerank' : 'hybrid')

  if (activeMode === 'bm25') {
    return mapIdsToCandidates(book, searchBm25(book.id, book.fragments, question, limit))
  }

  const vector = await embedQuery(question)

  if (activeMode === 'vector') {
    const vectorIds = await searchVectors(book.id, vector, limit)

    return mapIdsToCandidates(book, vectorIds)
  }

  const poolSize = Math.max(SEARCH_POOL_SIZE, limit)
  const vectorIds = await searchVectors(book.id, vector, poolSize)
  const bm25Ids = searchBm25(book.id, book.fragments, question, poolSize)

  if (activeMode === 'hybrid') {
    return toCandidates(book, fuseRanks(vectorIds, bm25Ids, limit))
  }

  const candidatePoolLimit = Math.max(config.candidateLimit, limit)
  const allFused = toCandidates(book, fuseRanks(vectorIds, bm25Ids, candidatePoolLimit))
  const seedCount = Math.max(limit, candidatePoolLimit - NEIGHBOR_RESERVE)
  const expanded = expandWithNeighbors(book, allFused.slice(0, seedCount), candidatePoolLimit)

  return rerankCandidates(question, expanded, limit, allFused)
}

export async function answerFromCandidates(question: string, candidates: CandidateFragment[]): Promise<Answer> {
  if (candidates.length === 0) {
    return { text: NOT_FOUND, sources: [] }
  }

  const answer = await chat(buildMessages(question, candidates.map((candidate: CandidateFragment) => candidate.fragment)))
  const cited = extractCitations(answer, candidates.length)
  const sources = cited.map((number: number) => {
    const { fragment, relevance } = candidates[number - 1]

    return { fragmentId: fragment.id, chapter: fragment.chapter, text: fragment.text, relevance }
  })

  return { text: renumberCitations(answer, cited), sources }
}

export async function answerQuestion(book: Book, question: string, mode?: SearchMode): Promise<Answer> {
  const candidates = await retrieveFragments(book, question, mode)

  return answerFromCandidates(question, candidates)
}

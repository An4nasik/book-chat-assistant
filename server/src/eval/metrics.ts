import type { Fragment } from '../types.js'

export type QuestionCategory = 'character' | 'event' | 'quote' | 'multi' | 'unanswerable' | 'false_premise'

export interface EvalQuestion {
  id: string
  bookKey: 'ionych' | 'futlyar'
  category: QuestionCategory
  question: string
  /** Подстроки из эталонных фрагментов книги (для unanswerable / false_premise — пустой массив). */
  goldSnippets: string[]
  matchAll?: boolean
}

export interface RetrievalMetrics {
  count: number
  hitAt1: number
  hitAt3: number
  hitAt5: number
  hitAt8: number
  mrr: number
}

function normalizeText(text: string): string {
  return text.toLowerCase().replace(/ё/g, 'е')
}

function round4(value: number): number {
  return Number(value.toFixed(4))
}

// Возвращает 1-based позицию первого фрагмента, содержащего любую из эталонных подстрок.
export function findFirstGoldRank(fragments: Fragment[], goldSnippets: string[]): number | null {
  if (goldSnippets.length === 0) {
    return null
  }

  const needles = goldSnippets.map(normalizeText)

  for (let index = 0; index < fragments.length; index++) {
    const text = normalizeText(fragments[index].text)

    if (needles.some((needle: string) => text.includes(needle))) {
      return index + 1
    }
  }

  return null
}

// Проверяет, что среди найденных фрагментов покрыты все подстроки из goldSnippets.
export function hasFullGoldCoverage(fragments: Fragment[], goldSnippets: string[]): boolean {
  if (goldSnippets.length === 0) {
    return false
  }

  const normalizedFragments = fragments.map((fragment: Fragment) => normalizeText(fragment.text))

  return goldSnippets
    .map(normalizeText)
    .every((needle: string) => normalizedFragments.some((text: string) => text.includes(needle)))
}

export function computeRetrievalMetrics(ranks: (number | null)[]): RetrievalMetrics {
  const count = ranks.length

  if (count === 0) {
    return { count: 0, hitAt1: 0, hitAt3: 0, hitAt5: 0, hitAt8: 0, mrr: 0 }
  }

  const hitAt = (k: number): number => {
    const hits = ranks.filter((rank: number | null) => rank !== null && rank <= k).length

    return round4(hits / count)
  }
  const mrrSum = ranks.reduce((sum: number, rank: number | null) => sum + (rank === null ? 0 : 1 / rank), 0)

  return {
    count,
    hitAt1: hitAt(1),
    hitAt3: hitAt(3),
    hitAt5: hitAt(5),
    hitAt8: hitAt(8),
    mrr: round4(mrrSum / count),
  }
}

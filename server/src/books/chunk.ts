import type { Fragment, Paragraph } from '../types.js'

// Склеиваем соседние абзацы одной главы, пока фрагмент не превысит maxChars.
export function chunkParagraphs(paragraphs: Paragraph[], maxChars = 600, overlapParagraphs = 0): Fragment[] {
  const fragments: Fragment[] = []
  let chapter = ''
  let lines: string[] = []
  let overlapCount = 0

  function flush(keepOverlap: boolean, nextLength = 0): void {
    if (lines.length > overlapCount) {
      const index = fragments.length

      fragments.push({ id: `f${index}`, index, chapter, text: lines.join('\n') })
    }

    if (keepOverlap && overlapParagraphs > 0) {
      const candidates = lines.slice(-overlapParagraphs)
      const carried: string[] = []

      for (let idx = candidates.length - 1; idx >= 0; idx--) {
        const candidate = [candidates[idx], ...carried]

        if (candidate.join('\n').length + 1 + nextLength <= maxChars) {
          carried.unshift(candidates[idx])
        } else {
          break
        }
      }

      lines = carried
      overlapCount = lines.length
    } else {
      lines = []
      overlapCount = 0
    }
  }

  for (const paragraph of paragraphs) {
    if (paragraph.chapter !== chapter) {
      flush(false)
      chapter = paragraph.chapter
    } else if (lines.length > overlapCount && lines.join('\n').length + 1 + paragraph.text.length > maxChars) {
      flush(true, paragraph.text.length)
    }

    lines.push(paragraph.text)
  }

  flush(false)

  return fragments
}

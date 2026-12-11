import { chunkParagraphs } from './chunk'

test('склеивает абзацы одной главы до лимита и начинает новый фрагмент на новой главе', () => {
  const fragments = chunkParagraphs([
    { chapter: 'I', text: 'aaaa' },
    { chapter: 'I', text: 'bbbb' },
    { chapter: 'I', text: 'cccc' },
    { chapter: 'II', text: 'dddd' },
  ], 10)

  expect(fragments).toEqual([
    { id: 'f0', index: 0, chapter: 'I', text: 'aaaa\nbbbb' },
    { id: 'f1', index: 1, chapter: 'I', text: 'cccc' },
    { id: 'f2', index: 2, chapter: 'II', text: 'dddd' },
  ])
})

test('пустой список абзацев — нет фрагментов', () => {
  expect(chunkParagraphs([])).toEqual([])
})

test('перекрытие переносит последний абзац предыдущего фрагмента в следующий внутри одной главы', () => {
  const fragments = chunkParagraphs([
    { chapter: 'I', text: 'aaaa' },
    { chapter: 'I', text: 'bbbb' },
    { chapter: 'I', text: 'cccc' },
  ], 10, 1)

  expect(fragments).toEqual([
    { id: 'f0', index: 0, chapter: 'I', text: 'aaaa\nbbbb' },
    { id: 'f1', index: 1, chapter: 'I', text: 'bbbb\ncccc' },
  ])
})

test('перекрытие не переносится через границу глав', () => {
  const fragments = chunkParagraphs([
    { chapter: 'I', text: 'aaaa' },
    { chapter: 'I', text: 'bbbb' },
    { chapter: 'II', text: 'cccc' },
  ], 10, 1)

  expect(fragments).toEqual([
    { id: 'f0', index: 0, chapter: 'I', text: 'aaaa\nbbbb' },
    { id: 'f1', index: 1, chapter: 'II', text: 'cccc' },
  ])
})

test('абзац длиннее maxChars при перекрытии не дублируется и не вызывает лишних хвостов', () => {
  const long = 'x'.repeat(15)
  const fragments = chunkParagraphs([
    { chapter: 'I', text: long },
    { chapter: 'I', text: 'bbbb' },
  ], 10, 1)

  expect(fragments).toEqual([
    { id: 'f0', index: 0, chapter: 'I', text: long },
    { id: 'f1', index: 1, chapter: 'I', text: 'bbbb' },
  ])
})

test('учитывает символ перевода строки при проверке maxChars с перекрытием', () => {
  const fragments = chunkParagraphs([
    { chapter: 'I', text: 'aaaa' },
    { chapter: 'I', text: 'bbbbb' },
    { chapter: 'I', text: 'ccccc' },
  ], 10, 1)

  expect(fragments).toEqual([
    { id: 'f0', index: 0, chapter: 'I', text: 'aaaa\nbbbbb' },
    { id: 'f1', index: 1, chapter: 'I', text: 'ccccc' },
  ])
})

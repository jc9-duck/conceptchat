// What a search of the saved list (#61) holds: the words, and the message text
// read for it, which stays in memory until the list closes.
import { useEffect, useRef, useState } from 'react'
import type { ConversationsApi, Summary } from './api'
import { collect } from './export'
import { REASONS } from './messages'
import { matches, searchText, wordsOf } from './search'

type Text = { updatedAt: string; text: string }

export function useSavedSearch(api: ConversationsApi, items: Summary[] | null) {
  const [query, setQuery] = useState('')
  const [texts, setTexts] = useState<ReadonlyMap<string, Text>>(new Map())
  const [progress, setProgress] = useState('')
  const [error, setError] = useState('')
  const current = useRef<AbortController | null>(null)

  useEffect(() => () => current.current?.abort(), [])

  const saved = items?.filter((item) => item.state === 'saved') ?? []
  /** Not read yet, or saved again since. */
  const unread = saved.filter((item) => texts.get(item.id)?.updatedAt !== item.updatedAt)
  const textOfItem = (item: Summary) => {
    const held = texts.get(item.id)
    return held?.updatedAt === item.updatedAt ? held.text : undefined
  }
  const words = wordsOf(query)

  const read = async () => {
    const controller = new AbortController()
    current.current = controller
    setError('')
    setProgress('Reading saved conversations…')
    // As for an export: one at a time, with the same retries.
    const result = await collect(
      { list: async () => ({ ok: true, value: unread }), read: api.read },
      {
        signal: controller.signal,
        onProgress: (done, total) => {
          if (!controller.signal.aborted) setProgress(`Reading conversation ${done + 1} of ${total}…`)
        },
      },
    )
    // Cancelled, or the list is gone.
    if (!result || controller.signal.aborted) return
    setProgress('')
    if (!result.ok) return setError(`Couldn't read the message text. ${REASONS[result.code]}`)
    const { conversations, notExported } = result.value
    setTexts((held) => {
      const next = new Map(held)
      for (const { id, updatedAt, messages } of conversations) next.set(id, { updatedAt, text: searchText(messages) })
      return next
    })
    if (notExported.length) {
      const count = notExported.length
      setError(`${count} ${count === 1 ? 'conversation' : 'conversations'} could not be read.`)
    }
  }

  const cancel = () => {
    current.current?.abort()
    setProgress('')
  }

  return {
    query,
    setQuery,
    searching: words.length > 0,
    matching: (list: Summary[]) => list.filter((item) => matches(words, item.title, textOfItem(item))),
    read,
    cancel,
    progress,
    error,
    total: items?.length ?? 0,
    searched: saved.length - unread.length,
    unread: unread.length,
  }
}

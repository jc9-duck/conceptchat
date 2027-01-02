import { useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Tree } from './highlighter'

/**
 * A longer block stays plain. It is highlighted again with each piece of a
 * streaming reply, and some grammars slow down badly on odd input: the time can
 * grow with the square of the length.
 */
export const MAX_HIGHLIGHTED = 10_000
/** A block that takes this long once stays plain from then on. */
export const SLOW_MS = 100

type Highlighter = typeof import('./highlighter')
let loaded: Highlighter | undefined
let loading: Promise<Highlighter> | undefined

function load() {
  loading ??= import('./highlighter').then(
    (module) => (loaded = module),
    (error: unknown) => {
      // Offline, or a newer deployment removed this file: the code stays plain.
      // The next block asks again, though some browsers need a reload first.
      loading = undefined
      throw error
    },
  )
  return loading
}

/** React elements, so that the code is only ever text, whatever it holds. */
function elements(nodes: Tree['children']): ReactNode[] {
  return nodes.map((node, index) => {
    if (node.type === 'text') return node.value
    if (node.type !== 'element') return null
    const classes = node.properties.className
    return (
      <span key={index} className={Array.isArray(classes) ? classes.join(' ') : undefined}>
        {elements(node.children)}
      </span>
    )
  })
}

/** Colors the code, and marks the block if that was slow. */
function color(highlighter: Highlighter, language: string, code: string, block: { slow: boolean }) {
  const started = performance.now()
  try {
    const tree = highlighter.highlight(language, code)
    return tree && elements(tree.children)
  } catch {
    return null
  } finally {
    if (performance.now() - started > SLOW_MS) block.slow = true
  }
}

/** The highlighted code, or null to show it plain. */
export function useHighlighted(language: string, code: string): ReactNode[] | null {
  const wanted = language !== '' && code.length <= MAX_HIGHLIGHTED
  const [highlighter, setHighlighter] = useState(() => loaded)
  // One object for this block's life, so that a slow grammar stalls the page once
  // rather than with every later piece of the reply.
  const [block] = useState(() => ({ slow: false }))

  useEffect(() => {
    if (!wanted || highlighter) return
    let current = true
    load().then(
      (module) => current && setHighlighter(module),
      () => {},
    )
    return () => {
      current = false
    }
  }, [wanted, highlighter])

  return useMemo(
    () => (!wanted || !highlighter || block.slow ? null : color(highlighter, language, code, block)),
    [wanted, highlighter, language, code, block],
  )
}

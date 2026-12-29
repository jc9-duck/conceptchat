// What a reply shows until its text arrives (#188). A model can reason in
// silence for a long time, so something that changes says the app is not stuck.
// Screen readers get one plain status; the changing line is hidden from them.
import { useEffect, useState } from 'react'
import { FACTS, lineAt, PHRASES, ROTATE_MS } from '../chat/waiting'

const stillPreferred = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true

export function Waiting() {
  const [start] = useState(() => Math.floor(Math.random() * PHRASES.length * FACTS.length))
  const [turn, setTurn] = useState(0)

  // With reduced motion asked for, the first line stays.
  useEffect(() => {
    if (stillPreferred()) return
    const timer = setInterval(() => setTurn((value) => value + 1), ROTATE_MS)
    return () => clearInterval(timer)
  }, [])

  return (
    <p className="message-status waiting">
      <span className="visually-hidden">Waiting for the model…</span>
      <span aria-hidden="true">{lineAt(start, turn)}</span>
    </p>
  )
}

import { useState } from 'react'

/**
 * The signed-in user's picture over their initial (#202). The initial shows
 * while the picture loads, and stays if there is none or it fails, in a box of
 * the same size. Decorative: the name is beside it.
 */
export function Avatar({ name, src }: { name: string; src?: string }) {
  const [failed, setFailed] = useState<string>()
  return (
    <span className="avatar" aria-hidden="true">
      {Array.from(name.trim())[0]?.toUpperCase()}
      {src && src !== failed && (
        // referrerPolicy comes before src, so it applies to the first request.
        <img referrerPolicy="no-referrer" src={src} alt="" onError={() => setFailed(src)} />
      )}
    </span>
  )
}

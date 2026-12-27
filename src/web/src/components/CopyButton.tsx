import { useEffect, useState } from 'react'

/** Copies text to the clipboard and says whether that worked. */
export function CopyButton({ label, getText }: { label: string; getText: () => string }) {
  const [result, setResult] = useState('')

  useEffect(() => {
    if (!result) return
    const timer = setTimeout(() => setResult(''), 3000)
    return () => clearTimeout(timer)
  }, [result])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(getText())
      setResult('Copied')
    } catch {
      setResult('Copy failed')
    }
  }

  return (
    <span className="copy">
      <button type="button" className="button button-small" onClick={() => void copy()}>
        {label}
      </button>
      <span role="status" className="copy-result">
        {result}
      </span>
    </span>
  )
}

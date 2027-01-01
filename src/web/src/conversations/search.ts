// Search of the user's saved conversations (#61), done in this tab over what the
// user can already read. There is no index, here or on the server, and the words
// searched for are not sent anywhere.
import { textOf, type SavedMessage } from './api'

/** What the user and the model wrote. Tool calls, their results and sources are left out. */
export const searchText = (messages: SavedMessage[]) =>
  messages.map((message) => textOf(message)).join('\n').toLocaleLowerCase()

export const wordsOf = (query: string) => query.toLocaleLowerCase().split(/\s+/).filter(Boolean)

/** Every word, anywhere in the title or in the text, if that has been read. */
export function matches(words: string[], title: string | null, text = ''): boolean {
  const all = `${(title ?? '').toLocaleLowerCase()}\n${text}`
  return words.every((word) => all.includes(word))
}

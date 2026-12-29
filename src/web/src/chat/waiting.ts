// The lines a waiting reply shows (#188). Waiting.tsx renders them.

export const ROTATE_MS = 6_000

export const PHRASES = [
  'Herding tokens…',
  'Consulting the rubber duck…',
  'Untangling a thought…',
  'Warming up the neurons…',
  'Looking under the sofa cushions…',
  'Sharpening a very small pencil…',
  'Arguing with itself, politely…',
  'Putting the words in a sensible order…',
]

/** Check a fact before adding it: the app should not teach people wrong ones. */
export const FACTS = [
  'Octopuses have three hearts.',
  'A day on Venus is longer than its year.',
  'Botanically, a banana is a berry and a strawberry is not.',
  'Wombats leave cube-shaped droppings.',
  'Sharks have been around longer than trees.',
  'The unicorn is the national animal of Scotland.',
  'A group of flamingos is called a flamboyance.',
  'Butterflies taste with their feet.',
  'Nintendo began in 1889, making playing cards.',
  'Cleopatra lived closer in time to the Moon landing than to the building of the Great Pyramid.',
  'People were teaching at Oxford before the Aztec city of Tenochtitlan was founded.',
  'The Eiffel Tower gets a little taller on a hot day.',
]

const pick = (list: string[], turn: number) => list[turn % list.length]!

/** A phrase and a fact take turns, starting somewhere different each time. */
export const lineAt = (start: number, turn: number) =>
  turn % 2 === 0 ? pick(PHRASES, start + turn / 2) : `While you wait: ${pick(FACTS, start + (turn - 1) / 2)}`

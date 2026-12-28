import { screen, within } from '@testing-library/react'
import type { UserEvent } from '@testing-library/user-event'

export const modelButton = () => screen.getByRole('button', { name: /^Model: / })

/** Opens the model list, chooses the model, and lets the list close. */
export async function chooseModel(user: UserEvent, id: string) {
  await user.click(modelButton())
  const item = screen.getByRole('group', { name: 'Choose a model' }).querySelector<HTMLElement>(`[data-model="${id}"]`)!
  const group = item.closest('details')!
  if (!group.open) await user.click(group.querySelector('summary')!)
  await user.click(item)
}

/** The list as shown: each publisher, then its models. */
export async function listedModels(user: UserEvent) {
  await user.click(modelButton())
  const menu = screen.getByRole('group', { name: 'Choose a model' })
  const list = [...menu.querySelectorAll('details')].map((group) => [
    group.querySelector('summary')!.textContent,
    ...[...within(group).getByRole('list', { hidden: true }).querySelectorAll('button')].map((b) => b.textContent),
  ])
  await user.keyboard('{Escape}')
  return list
}

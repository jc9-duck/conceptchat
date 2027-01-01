# Projects: design (#284)

A project is a named group of chats with its own instructions, as in Claude and ChatGPT. This note says how the first version works. It builds on [memory](../src/api/README.md#memory) and [saved conversations](adr/0001-zero-data-retention.md), and adds no AWS resource that is billed while idle.

## Decisions for the owner

Each has a default, and the build uses the default. Changing one later is a small change.

| # | Question | Default | The other way |
| --- | --- | --- | --- |
| 1 | What happens to a project's chats when it is deleted? | **They are kept** and are no longer in a project. The confirmation says so | Also offer "delete its chats", which cannot be undone |
| 2 | With web search on, are the project's instructions sent to the model? | **No**, as for memory: a web page could steer the model into putting them in a query. The screen says so | Send them. Each query is still shown and approved |
| 3 | Where do the instructions fit in the size limit? | **Inside the limit that exists**: in a project, older messages are left out sooner. No model's price or availability changes | Add them on top. At 2,000 characters Gemma 3 27B would no longer pass the [price limit](../config/README.md#the-price-limit) unless the limit is raised |
| 4 | How many, and how long? | **20 projects, 2,000 characters** of instructions, 60 of name. The first two are deployment settings | Other numbers. Instructions cannot go above 2,500 without changing the size limit |
| 5 | Can an existing chat be moved into a project, or out of one? | **Added later** (#297): a saved chat can be moved into a project, to another, or out. An unsaved chat cannot | |
| 6 | Does starting a chat in a project turn saving on? | **No.** Zero Data Retention stays on until the user turns it off. An unsaved chat uses the instructions and is not listed in the project | Save project chats by default, which would change what Zero Data Retention means |

## Data model

One item per project in the conversations table, in the user's own partition, under the sort key `project#<uuid>`.

| Attribute | Holds |
| --- | --- |
| `sub`, `id` | The user, and `project#<uuid>` |
| `createdAt`, `updatedAt` | Times. `updatedAt` also refuses a stale edit |
| `sealed` | `{name, instructions}`, encrypted with the user's KMS key, with the user and sort key as encryption context |
| `mac` | The server's signature over the user, sort key, dates and `sealed`, with the memory signing key and a label of its own |
| `state` | Always `deleted`, so that code from before projects skips the item instead of failing on it after a rollback |

- A conversation's ID is always a UUID, so the saved list skips every item whose ID is not.
- A record that does not verify is listed as such, can only be deleted, and is never sent to a model, as with memory.
- No versions and no point-in-time recovery, so a delete removes every stored copy.
- **A chat's membership** is one plain attribute, `project`, on the conversation's entry, set when the chat is first saved, or by [moving it](#moving-a-chat-297). The value is a random ID. The name it points to stays encrypted.
- **Deleting a project deletes one item.** Its chats are not rewritten: an ID that names no project means "not in a project". So there is no half-done delete.
- The saved conversation document is unchanged, so no new format version.

## Moving a chat (#297)

**Move**, beside a chat in the saved list or in a project, puts it in another project or in none.

- Only the chat's entry changes: `project` is set or removed, and `moved` is set. No content is read or written, no key is used, and the chat's version and date stay, so a move causes no save conflict.
- The target must be one of the user's own projects. A deleted or deleting chat cannot be moved, and a move never creates one.
- **The next message** is sent with the new project's instructions, and the line above the message box names it. Earlier replies stay as they were. A reply waiting for a tool approval is finished in the project it was begun in.
- **A tab that already has the chat open** elsewhere, or another device, keeps asking in the old project until the chat is opened again.
- **Links.** A reopened chat that was ever moved has its links written out, as one in a project does, because what its replies were told is not saved.
- **Unsaved chats** are unchanged: they cannot be moved, and stay in the project they were started in.
- **Rolling back:** the older API ignores `moved` and refuses a move. The membership set by a move stays, and moved chats' links become live again if the chat is in no project.

## API

The conversations function serves these, with the same sign-in, `X-Id-Token` and per-user session as memory.

| Route | Does |
| --- | --- |
| `GET /projects` | `{projects: [{id, name, instructions, createdAt, updatedAt, verified}], limits: {maxProjects, maxInstructionChars}}` |
| `PUT /projects/{id}` | `{name, instructions}` creates; with `updatedAt` it edits |
| `DELETE /projects/{id}` | Removes the project. Needs no KMS, safe to repeat |
| `PUT /conversations/{id}` | A save also accepts `projectId`, used only by the first save. A body of `{projectId}` and nothing else [moves the chat](#moving-a-chat-297): an ID, or `null` for none. `404 project_not_found` for a project that is not there |
| `GET /conversations`, `GET /conversations/{id}` | Also return `projectId` if the chat has one, and `moved` if it was ever moved |

`POST /chat` also accepts `project`, an ID, with the `X-Id-Token` header. **The browser never sends the instructions.** The chat function reads them with the same session memory uses, narrowed to reading that table and decrypting with that user's key, checks the signature, and puts them in the system prompt. The reply says whether they were applied: `{"type":"project","applied":true|false}`. The ID is part of what a tool approval signs.

An account with no key mapped gets `403 saving_unavailable`, and the app says that projects are not available to it.

## Limits and cost

- `project_max_count` (20, at most 50) and `instruction_max_chars` (2,000, at most 2,500), which custom instructions (#285) share.
- Names and instructions refuse the hidden and blank characters that memory refuses.
- **Input size.** The conversation and the instructions together stay within the 32 KB a new message may send; the server leaves out the oldest exchanges to make room, the same way each time, so a continued tool reply sees the same ones. A continued reply also stays within 64 KB. So the largest request is no larger than before, and the price limit still counts it.
- **With [custom instructions](../src/api/README.md#custom-instructions) (#285)**, the user's own (About you, then the reply style, then How to reply) are told first and the project's after them, so where they differ the project's are followed. Both take room from the same limit.
- **Budget.** The instructions are part of the input the server counts before it takes from the tester's budget, and of the tokens Bedrock reports.
- **Added cost**: one KMS decrypt for each project when the app lists them, one for each chat in a project, and a read. No new resource, alarm or fixed charge.

## Threats

| Threat | What stops it | What does not |
| --- | --- | --- |
| One user reads or changes another's project | The user comes only from the validated token; IAM and the key policy allow only that `sub`'s partition and key; the signature covers the owner | Not tried live with two users (#145) |
| The browser slips instructions into a request | `POST /chat` takes an ID only; a system prompt or instructions field is refused | |
| A record written or altered with the user's own credentials reaches a model | The signature check | As with memory, a deleted or older copy put back is accepted |
| Instructions leave through a search, tool call or link | Not read while search is on; the model is told not to put them in a tool call; links are written out in replies given instructions while a tool was on, in reopened chats that are in a project or were moved, and from the first tool call on | A live reply with no tool on has ordinary links. Earlier replies may repeat the instructions |
| A stolen session changes a project's instructions, or moves chats into a project, steering later chats | The chat shows which project it is in; instructions are visible in the project | Nothing prevents it |
| A compromised chat function reaches more than it needs | Its own role reaches no data | The narrowing is its own code's, as for memory (#210) |
| Names or instructions reach logs or usage records | Neither has a field for them; logs hold fixed codes | |

## Zero Data Retention in a project

- **The chat** follows the switch as today. On: nothing of it is stored, and it does not appear under the project.
- **The project's name and instructions** are saved when the user saves them, whatever the switch says, as memories are. The form says so.
- A project's chat list shows only saved chats.
- Usage records are unchanged and hold nothing about projects.

## Not in this version

File uploads, sharing, project memory, moving unsaved chats, and per-project models or tools.

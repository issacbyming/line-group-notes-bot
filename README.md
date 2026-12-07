# LINE group notes bot

A LINE bot that turns a busy group chat into one tidy, shared note. When someone in the group mentions the bot, it replies right away; a few minutes later the note is updated and the bot tells the group it is done. Everyone reads the same note at one fixed link: who is bringing what, when, and where.

I built it in September 2026 for two real groups, a family Mid-Autumn gathering and a colleagues' potluck. Both events are over. This repository collects the de-identified code of both bots, the Worker from the potluck bot and the summarising workflow from the family bot: no database IDs, group IDs or secrets.

**How it was built.** I am a design-thinking coach, not a trained software engineer. I designed the behaviour, wrote the rules for what the note should and should not contain, and tested it in the groups. Claude Code wrote the code. The code comments are in Traditional Chinese.

## How it works

```
LINE group ──webhook──▶ Cloudflare Worker ──▶ D1 (messages, display-name cache)
                              │
                 bot mentioned? reply at once, then
                 repository_dispatch ──▶ GitHub Actions
                                            │  pulls new messages from the Worker
                                            │  Claude updates notebook.md
                                            │  builds a phone-friendly page
                                            ▼
                     Worker stores the page ◀── upload
                              │
             group members open an unguessable /note/... URL
```

- `worker/src/index.ts`: routes. Verifies the LINE signature first, stores every text message, resolves display names (cache, then the LINE API, then fall back to the user ID so a message is never lost), and returns the same 404 for a wrong path and an empty note.
- `worker/src/line.ts`: signature check with a constant-time comparison, reply API, and a small keyword check that decides whether a mention is a request or just chat.
- `worker/src/db.ts`, `worker/schema.sql`: prepared statements only.
- `worker/src/github.ts`: wakes the GitHub Actions workflow, because the summary is too slow to run inside the Worker.
- `github-actions/summarize.yml`: the summarising workflow. Skips the run when nobody mentioned the bot, and keeps confirmed facts instead of rewriting the note. It calls three helper scripts that are not included here (`keep_mentions_only.py`, `render_page.py`, `pick_target_groups.py`), so this repository is an excerpt, not a runnable copy.
- `scripts/`: set secrets from a local `.env` without printing them, find a group ID, and push to several groups while telling "the bot was removed from the group" apart from a real error.

## What I learned

- Summarising every message put jokes and side discussions into the note. From 15 September it only reads messages that mention the bot.
- LINE push messages are billed per recipient, so a note update to a 10-person group costs 10 messages. I first added a minimum gap between pushes and a "pending notice" to bundle updates; the final version sets the gap to 0 (`MIN_PUSH_GAP_HOURS: 0`) and simply replies once after each update, because updates only happen when someone asks.

## Setup notes

Secrets are set with `wrangler secret put` and never written into `wrangler.toml`. Create a D1 database and paste its ID where the placeholder says. The workflow file sits in `github-actions/` on purpose so it does not run in this repository.

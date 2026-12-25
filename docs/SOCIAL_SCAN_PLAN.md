# Plan — social scan (X and Reddit)

Status: approved by the user (2026-12-19). Branch: `feat/social-scan`.

**Implementer:** read `AGENTS.md` first. All output for the user (reports, commit messages,
the PR) must be in ASD-STE100 style.

## 1. Goal

The AI analysis gets only numbers from the bars, so its answer adds no new information. The
social scan adds the information that the chart does not have: catalysts and risks from X and
Reddit. The method comes from the user's Hermes agent skills (`twitter-stock-research`,
`reddit-stock-research`, `stock-research-parallel-pipeline`), which work well today.

1. The user clicks "Social search" in the AI panel. Nothing else starts a search.
2. The server searches X and Reddit, removes the noise, and sends the remaining posts to
   DeepSeek with the `social-scan` skill.
3. DeepSeek returns catalysts and risks as JSON. Each item names the posts that support it.
   The server rejects an item that names an unknown post.
4. The panel shows a brief report, like the Hermes reports. The next AI analysis gets it in
   `facts.social` and gives an "X and Reddit" section.

Change on 2026-12-19, after the first review by the user: no chart flags, no automatic read
of the cache in the panel, and a brief format (section 5).

No database. The result is kept in one JSON file.

## 2. Rule: the server finds the posts, the model sorts them

- The server makes every request, applies every filter, and keeps the URL of every post.
- The model gets each post with a short id (`x3`, `r7`), not with its URL.
- The model returns `postIds` for each note. The server takes the URL from its own list. A
  note with no known id is dropped and counted in `dropped`. So the model cannot invent a source.
- The notes are claims from social posts, not facts. The panel and the analysis show them
  under an "X and Reddit" title with their sources. The chart marks and the alerts never use
  them.
- Post text is untrusted. It goes into a data field of the JSON input. The skill tells the
  model to ignore instructions in post text.

## 3. Sources

### X (`server/social/x.ts`)

- `GET https://api.twitter.com/2/tweets/search/all` with `TWITTER_BEARER_TOKEN`. On 403 (no
  full-archive access), one retry with `/2/tweets/search/recent`.
- Window: the last 60 days (`SOCIAL_WINDOW_DAYS`). `end_time` is 20 s in the past (the API
  refuses a later one).
- Three calls, `max_results=100` each, no pagination. The results are merged by post id.
  Fields: `created_at`, `public_metrics`, `author_id`, and the author's `username` and
  `public_metrics`.
- Queries (the stock part is `$TICKER OR "Company"`; a bare cashtag, never quoted):
  - Broad: `($TICKER OR "Company") -is:retweet -WhatsApp -join lang:en`, plus the lesson queries.
  - Catalyst: `($TICKER OR "Company") (earnings OR guidance OR FDA OR upgrade OR ...)`.
  - Risk: `($TICKER OR "Company") (downgrade OR lawsuit OR recall OR weakness OR ...)`.
- A quoted `"$ABT"` matches the word "abt" (about). That put 68 off-topic posts in 100 for
  ABT. Do not quote the cashtag.
- If the full archive refuses a call (403), that call retries the recent search, which
  covers 7 days. `sources.x.days` shows the shortest window that answered.

### Reddit (`server/social/reddit.ts`)

- OAuth client credentials with HTTP Basic auth (`REDDIT_CLIENT_ID`, `REDDIT_CLIENT_SECRET`,
  `REDDIT_USER_AGENT`). The token is kept until it expires.
- `GET https://oauth.reddit.com/search.json`, `sort=relevance`, `limit=50`, without
  `restrict_sr` (it returns almost nothing).
- Queries: `$TICKER`, `"Company"`, `Company stock`. The results are merged by post id.
- Window: one search with `t=year`, then the posts of the last 60 days. Reddit has no
  date range, so the server filters by the post date. The month window alone missed the
  second month of the Hermes search.

### News (`server/social/news.ts`, FMP)

- Source: the FMP `/news/stock` articles of the symbol, read through the fundamentals
  provider. The window is the same 60 days.
- Each article is a `RawPost` with `source: 'news'`, label `News: <publisher>`, the article
  link, and the title and summary (at most 300 characters).
- Law-firm notices (shareholder-rights and class-action alerts) are removed.
- No relevance test: the feed is already for the symbol. Spam and template filters still apply.

### Analyst ratings (`server/social/analyst.ts`, FMP)

- Source: FMP `/grades` for the symbol, one call. The window is the same 60 days.
- Only rating changes are kept: upgrades, downgrades, and initiations. Each item has
  `source: 'analyst'`, label `Rating: <firm>`, and no link (`url: null`).
- The item date is the rating date at noon UTC, so the New York date does not move back a day.

### Company name

From the FMP profile (`getOverview`). The server removes the legal suffix ("Inc.",
"Corporation", "Holdings", "plc"). Without fundamentals, the scan uses the ticker only.

## 4. Filters (`server/social/filter.ts`, pure)

- **Relevance:** keep a post only when its text has the ticker in capitals as a word
  (`$NVDA` or `NVDA`) or the company name (any case).
- **Crypto spam:** drop a post with an Ethereum address (`0x` and 40 hex digits), or with
  `airdrop`, `presale`, `wagmi`, `gmgn`, `pump.fun`.
- **Cashtag baskets:** drop an X post with more than 5 cashtags.
- **Templates:** drop a post when its text, without numbers and links, equals the text of an
  earlier post (the follower-farm pattern).
- **Order:** X by `likes + retweets`, Reddit by `score + comments`. Keep the top 60 X posts
  and the top 20 Reddit posts.
- **Recency share:** one third of each cap goes to the newest posts. The rest go in engagement
  order (`selectPosts`). Without this, a high-volume window dropped the newest posts, such as
  the 12/24 recall.
- **Caps for news and ratings:** 15 news articles and 15 rating changes.
- **Filing bots:** a post from `r/SECWatch` or `r/MarketVibe` is marked `filing`. The skill
  treats it as filing data, not as crowd opinion.

## 5. Digest (`server/social/scan.ts`, skill `server/ai/skills/social-scan.md`)

- One DeepSeek call, thinking `off`. The input: symbol, company, today, the source counts and
  windows, and the posts.
- The output is one JSON object: `signalQuality` (one short comment on the sources),
  `strongest` (one line or null), `bottomLine` (`bull` and `bear`, one line each), and
  `notes` (at most 12): `{ kind: 'catalyst' | 'risk', date, claim, postIds }`. A claim is a
  headline of at most 20 words, with no "posts say" and no copied post text.
- The server calculates the source counts, not the model: real posts kept, X accounts,
  subreddits, off-topic posts, and bot or promo posts removed.
- The server parses it, checks it with zod, and maps `postIds` to URLs. A note keeps at most
  3 links.

## 6. Cache and limits

- `SOCIAL_CACHE_FILE` (default `data/social-cache.json`): the newest scan of each symbol, at
  most 200 symbols. A scan is fresh for 6 hours. `refresh: true` makes a new scan.
- `SOCIAL_DAILY_SCAN_LIMIT` (default 20): scans that reach X, Reddit, or DeepSeek, per New
  York day. A fresh cache hit costs nothing and does not count.
- The analysis reads the cache only. It never starts a search.

## 7. Use

- **AI panel:** an "X and Reddit" section at the top: the "Social search" button, then the
  age, the source counts, the comment, the strongest point, catalysts and risks as headlines
  with links, and the bottom line.
- **Analysis:** `facts.social` has the cached scan of the last 7 days (without URLs), with the
  server's `coverage` line. The `trade-check` skill gives an "X and Reddit" section and
  compares the notes with the chart.

## 8. Contract addition

See `docs/CONTRACT.md`, "Social scan", and `shared/types.ts`, "Social scan".

- `Capabilities.social`: true when DeepSeek is configured and X or Reddit is configured.
- `POST /api/social/scan`.
- `facts.social` in the `facts` event of `POST /api/ai/analyze`.

## 9. Not in this plan

- Yahoo Finance news. The app already has news from FMP in the facts.
- Chart flags for the notes. The user removed them.
- A scheduled scan of the watchlist. The user starts each scan.

## 10. Injection buffer (`server/social/guard.ts`)

Added on 2026-12-19. See `docs/AI_LEARNING_PLAN.md`, section 5, for the full list.

- Before the model: the server removes invisible and direction-control characters, and removes
  each post that looks like an instruction to a model. `sources.<x|reddit>.injection` counts them.
- After the model: a claim, the comment, the strongest point, and the bottom line must be plain
  text (no link, no markup, no instruction pattern). A bad claim is dropped and counted in
  `dropped`. A link must go to `https://x.com` or `https://www.reddit.com`.

## 11. Ticker lessons (`server/social/lessons.ts`)

Added on 2026-12-19.

- **Seeds:** search lessons from the user's Hermes skills, in git (`server/social/seedLessons.ts`).
- **Learned:** after a search, the model can propose up to 2 lessons about how to search the
  ticker. The server keeps a lesson only when it is plain text of at most 160 characters. A
  query must use plain characters and name the ticker or the company. At most 3 learned
  lessons for each ticker, each for 90 days, in `SOCIAL_LESSONS_FILE`.
- **Use:** the lesson queries (at most 2) go into the X and Reddit searches. The lesson texts go
  to the model as data.
- **Panel:** the panel does not show the lessons (user decision, 2026-12-19): they are an internal
  part of the search. `GET /api/social/lessons` and `DELETE /api/social/lessons/:id` stay for
  checks and for a cleanup.

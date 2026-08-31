# Data model and API

All ids are UUIDv7 (`uuid` column), except turn ids: uuid5 of (interview id, turn index), so re-running a graph node cannot duplicate a turn. All tables have `created_at`, `updated_at` (timestamptz). `EMBED_DIM` comes from config and must match the embedding model.

## Tables

| Table | Key columns |
|---|---|
| `users` | id, email (unique), password_hash, role (`candidate`/`reviewer`/`admin`), git_emails text[] |
| `refresh_tokens` | id, user_id, token_hash, expires_at, revoked_at. Deleted once expired |
| `resumes` | id, user_id, filename, text_encrypted bytea, parsed_json jsonb, status (`uploaded`/`parsing`/`parsed`/`failed`), error, prompt_version |
| `projects` | id, user_id, resume_id null, name, description, stack text[], confirmed bool (the repo is a row in `repos`) |
| `claims` | id, project_id, text, kind (`metric`/`feature`/`tech`), status (`supported`/`partial`/`unverified`), note text null (what was and was not found, in a sentence), evidence_chunk_ids uuid[], evidence jsonb (`path`, `start_line`, `end_line` per chunk) |
| `repos` | id, project_id (unique), url, commit_sha, status (`pending`/`queued`/`running`/`done`/`failed`), stage (progress text), error, stats jsonb, summary text, signals jsonb |
| `repo_jobs` | id, repo_id, arq_job_id, status, attempts, started_at, finished_at, error |
| `code_nodes` | id, repo_id, kind (`file`/`class`/`function`), path, name, start_line, end_line, language, authored_share real, centrality real, hotspot_rank int |
| `code_edges` | id, repo_id, src_node_id, dst_node_id, kind (`imports`/`calls`/`defines`) |
| `code_chunks` | id, repo_id, node_id null, path, start_line, end_line, content text (redacted), content_hash (of the text and the embedding model), authored_share, summary text, embedding vector(EMBED_DIM) |
| `summary_cache` | id, content_hash (starts with the owner's id; an owner's rows go when they delete a project or their data), prompt_version, model_tier, data jsonb (a `repo_summarize` result); unique (content_hash, prompt_version, model_tier) |
| `interviews` | id, candidate_id, mode (`interview`/`practice`), status (`created`/`active`/`scoring`/`done`/`failed`), error, time_limit_s, token_budget, project_ids uuid[], project_names text[], topic_plan jsonb, topics_covered int, started_at, ended_at |
| `turns` | id (uuid5), interview_id, idx, role (`interviewer`/`candidate`), text, remark text null (what the interviewer said before a question), topic_id, topic, difficulty, focus null (the rubric dimension a question was asked for), citations jsonb, expected_points jsonb, followup_json jsonb (how an answer was judged, and `action_taken`), spoken bool, stt_confidence real null |
| `scores` | id, interview_id, dimension, score int (1–4), confidence real, quote text, turn_id null, code_ref text null (`path:start-end`), rationale, flagged bool, source (`ai`/`human`), grader_id |
| `reports` | id, interview_id (unique), recommendation (`strong`/`mixed`/`weak`/`insufficient_evidence`), headline null, summary, strengths jsonb and improvements jsonb (`[{text, turn_id}]`), next_questions jsonb, not_assessed jsonb (`[{dimension, reason}]`), signals jsonb, decision (`advance`/`hold`/`reject`/null), decided_by, prompt_versions jsonb, models jsonb |
| `llm_calls` | id, interview_id null, repo_id null (not foreign keys), prompt_id, prompt_version, model, tokens_in, tokens_out, cost_usd numeric null, latency_ms, ok bool, error. Embedding requests are rows too, with prompt_id `embed`. The daily spending limit adds up the last 24 hours |
| `eval_labels` | id, item_type (`question`/`score`), item_id, grader_id, labels jsonb |

The interview engine's own state is not in these tables: LangGraph's `AsyncPostgresSaver` (`langgraph-checkpoint-postgres`) creates and owns `checkpoints`, `checkpoint_blobs`, `checkpoint_writes` and `checkpoint_migrations` on first use, keyed by thread id = interview id. Alembic does not manage them.

Indexes: `code_chunks USING hnsw (embedding vector_cosine_ops)`; `(repo_id, path)` on nodes and chunks; `(interview_id, idx)` unique on turns; `(interview_id, dimension, source, grader_id)` unique on scores, so a human grade sits beside the AI's instead of replacing it.

## REST endpoints (prefix `/api/v1`, except `/health`)

Any signed-in user can act as a candidate on their own data; `owner` is the user who created the item. Admins pass every role check.

| Method | Path | Role | Purpose |
|---|---|---|---|
| GET | `/health` (no prefix) | public | `{status, db, redis}`; 503 when degraded |
| GET | `/config` | public | `{demo_mode, voice_enabled, data_sent_to}` for the UI before sign-in; `data_sent_to` names the outside services that process candidates' data |
| POST | `/auth/register` | public | email, password → user |
| POST | `/auth/login` | public | → `{access_token, refresh_token}` |
| POST | `/auth/refresh` | public | rotate refresh token |
| POST | `/auth/logout` | public | `{refresh_token}`: ends that session (204, also when it is already over) |
| GET | `/auth/me` | any | current user |
| PATCH | `/auth/me` | any | update `git_emails` |
| POST | `/resumes` | any | multipart PDF upload (≤ 5 MB), queues parsing |
| GET | `/resumes` | any | own resumes |
| GET | `/resumes/{id}` | owner | status + skills |
| GET | `/projects` | any | own projects with claims and repo |
| POST | `/projects` | any | add by hand `{name, description, repo_url?}`; 409 at 30 projects per account |
| PATCH | `/projects/{id}` | owner | edit `name`, `description`, `stack`, `confirmed` |
| DELETE | `/projects/{id}` | owner | delete with its repo and analysis |
| POST | `/projects/{id}/repo` | owner | link or replace the repo `{url}` (public GitHub) → repo; a new one starts `pending` |
| POST | `/repos/{id}/analyze` | owner | enqueue analysis (202); 409 while another of the account's repos is being analysed |
| GET | `/repos/{id}` | owner/reviewer | status, stage, stats, signals, summary |
| POST | `/interviews` | any | create `{project_ids, mode, time_limit_s}`; every repo must be analysed |
| GET | `/interviews` | any | own interviews, the latest 100, each with `questions_answered`, `areas_assessed` and `overall` (mean AI score) |
| GET | `/interviews/{id}` | owner/reviewer (not practice) | state + turns |
| POST | `/interviews/{id}/end` | owner | end early → scoring; 409 if the AI is still busy with it after 45 s |
| POST | `/interviews/{id}/score` | owner/reviewer (not practice) | score a failed interview again (202); 409 before it has ended |
| GET | `/interviews/{id}/report` | owner (limited) / reviewer (full) | report, see below |
| PATCH | `/reports/{id}/scores/{score_id}` | reviewer | override score (stored beside the AI's as `source=human`) |
| PATCH | `/reports/{id}/decision` | reviewer | set decision |
| GET | `/reviewer/interviews?before=&limit=` | reviewer | newest first, up to 100 at a time; `before` is the last id of the previous page. No practice runs, and none that were never started. `overall` counts a reviewer's score instead of the AI's |
| POST | `/voice/transcribe` | any | multipart audio → `{text, confidence}`; `confidence` is null for Gnani; 404 when voice is off |
| POST | `/voice/synthesize` | any | `{text}` → audio bytes; 404 when voice is off. 60 voice requests a minute per user |
| DELETE | `/me/data` | any | delete own resumes, projects, repos, interviews, reports and checkpoints; the account stays |

The report has `scores`, a reason in `not_assessed` for every dimension without one, `overall` (the mean score to one decimal, null without scores; unverified scores count and stay flagged), `headline`, `summary`, `strengths`, `improvements`, and `questions`: each question with its answer, `outcome` (`answered`/`skipped`/`clarified`/`unanswered`), `level` and the points covered and missed. `questions` is built from the turns on every request, so older reports have it too. `duration_s` is never more than the time limit.

The candidate gets all of that, with the AI's scores only. `recommendation`, `signals`, `next_questions`, `models` and `prompt_versions` are null for them, except in practice mode. `decision`, `decided_by` and people's scores are for reviewers only, and for them the latest person's score replaces the AI's in `overall`.

Rate limits (fixed windows counted in Redis; 429 with `Retry-After`; 503 while Redis is down, because without it nothing would be limited): register and login 10/min per IP, refresh and logout 60/min per IP; per user, resume uploads 10/h, new interviews 10/h, analyses 20/h, ends 30/h, repeated scorings 10/h, voice requests 20/min. An IPv6 address counts as its /64 network. Behind a proxy set `CLIENT_IP_HEADER`, or every visitor counts as one.

Request bodies are refused with 413 beyond 64 KB, except resume uploads (6 MB with their form fields; the file itself 5 MB) and recordings (11 MB).

## WebSocket `/api/v1/interviews/{id}/ws`

First client message, within 10 s: `{"type":"auth","token":"<access>"}`. Only the candidate who owns the interview can connect.

Server → client (after each step: `feedback` in practice mode, then `status`, then the next `question`):
- `{"type":"question","turn_id","text","citations":[{"path","start_line","end_line"}],"topic","difficulty","focus","followup","remark","time_s"}`. `remark` is what the interviewer says first, or null. `time_s` is how long the question is meant to take. After a doubt, the same `text` comes again with a new `turn_id` and the answer to the doubt in `remark`. `focus` is the rubric dimension (null in older interviews); `followup` is true for follow-ups and clarifications, which are about the same lines as the question before. No audio: the UI reads it aloud through `POST /voice/synthesize`.
- `{"type":"remark","text"}`: what the interviewer says while the next question is still being written. The question repeats it in its `remark`. Not sent when the question follows at once.
- `{"type":"status","time_left_s","topics_covered","topics_total"}`
- `{"type":"feedback","turn_id","covered_points","missing_points"}` (practice mode only)
- `{"type":"ended","report_url","remark"}`. `remark` holds the closing words, or null if the interview had ended before.
- `{"type":"error","code","message"}` with `code` one of `unauthorized`, `not_found`, `bad_message`, `ai_unavailable`

Client → server:
- `{"type":"answer","turn_id","text","spoken?","stt_confidence?","out_of_time?"}`. `turn_id` is required; an answer to any question but the current one is ignored. `spoken` defaults to false, `stt_confidence` to null. `out_of_time` (default false) says that the time for the question is up: the interview moves on, and `text` may be empty.
- `{"type":"end"}` (the server also ends the interview when time runs out)

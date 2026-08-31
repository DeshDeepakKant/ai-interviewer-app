# Deploying

Everything runs from one image, `deploy/Dockerfile`. The API also serves the built web client, so
the browser talks to one origin. The image starts with `deploy/start.sh`: it applies the database
migrations, then starts the server.

`render.yaml` describes the whole app for [Render](https://render.com) on free plans: a web service,
Postgres and a Key Value queue (Redis). Render has no free plan for background workers, so the
worker runs inside the web service.

Status: live since 2026-12-29 at https://ai-interviewer-dpfz.onrender.com. The first
deployment took about three minutes, and the rate limit check below passed.

## What free means

Render charges $0 for this, within the limits below. Groq and Google have free tiers with
low limits, and charge for model calls above them.
Limits and prices are from Render's [free plan](https://render.com/docs/free) and
[pricing](https://render.com/pricing) pages, read on 2026-12-29.

| Limit | What you notice |
|---|---|
| The service sleeps after 15 minutes without a visitor | The next visit has to wait for Render to wake it and for the app to start. Count on one to two minutes. |
| The database stops after 30 days. Render deletes it 14 days later. | Accounts, resumes, interviews and reports are all lost, unless you move it to a paid plan in time. Render sends an email first. There are no backups. |
| 512 MB of memory and 0.1 CPU | One job runs at a time, and pages are slower meanwhile. See the measurements below. |
| The queue is only in memory | If Render restarts it, waiting jobs are gone. An analysis can be started again after 50 minutes, a resume can be uploaded again, and lost scoring starts by itself. |
| 750 instance hours a month | Enough for one service that never sleeps. |
| 5 GB of outgoing traffic a month, and a number of build minutes | With a payment method on file, Render bills what goes over. Without one, it stops the services or the builds until the next month. |
| One free database and one free Key Value per workspace | The Blueprint cannot create them if the workspace already has one. |

If the service sleeps, restarts or is deployed during a job, the job starts again once from the
beginning. An analysis is stopped after 45 minutes.

## Put it online

1. In the [Render dashboard](https://dashboard.render.com), choose **New > Blueprint** and connect
   this repository.
2. Render asks for four values. Leave them all empty for the demo mode, which uses canned replies
   and costs nothing. To start with real models, fill them in as described below.
3. Choose **Deploy Blueprint**. The first build takes a few minutes.
4. Open the address of the `ai-interviewer` service. Render may add a few letters to the names.
5. In the service's **Environment** page, copy `DATA_ENCRYPTION_KEY` to a safe place. Without it,
   stored resumes cannot be read.

If a deployment fails, the service's log says why, and the version before it keeps running.

## Switch on the real models

1. Get a key from [Groq](https://console.groq.com/keys) and one from
   [Google AI Studio](https://aistudio.google.com). The app uses Groq for text and Google for
   embeddings, so it needs both.
2. If you turn on billing for either, set a spending limit there.
3. In Render, open the `ai-interviewer` service, then **Environment**, and set:

   | Name | Value |
   |---|---|
   | `LLM_PROVIDER` | `groq` |
   | `GROQ_API_KEY` | the Groq key |
   | `GEMINI_API_KEY` | the Google key |
   | `VOICE_PROVIDER_API_KEY` | the Gnani key, for answering by voice ([VOICE_PROVIDER.md](VOICE_PROVIDER.md)) |

4. Choose **Save and deploy**. If a key is missing, the deployment fails and the log names it.
5. Analyse your repos again. Those analysed in demo mode have no usable search index.

To use DeepSeek instead, set `LLM_PROVIDER` to `deepseek` and `DEEPSEEK_API_KEY`, and change
`LLM_MODEL_FAST` and `LLM_MODEL_STRONG` in `render.yaml` to `deepseek-flash` and `deepseek-v4-pro`.

On 2026-12-30 Groq's free tier allowed 100 requests a day and 8,000 tokens a minute for each model.
The app waits when the minute's limit is reached. When the day's limit is reached it says so, and
works again later. That is enough for a demo, not for many people at once.

On the unpaid tier of the Gemini API, an app may not serve users in the European Economic Area,
Switzerland or the United Kingdom ([terms](https://aistudio.google.com/docs/terms)). Enable billing
for the Google key before you share the site with people there.

Change `LLM_PROVIDER` and the keys in the dashboard only. Render asks for them once and then
leaves them alone. All other values are set again from `render.yaml` on every sync, so change those
in the file.

`LLM_DAILY_BUDGET_USD` in `render.yaml` is `2`. Model calls stop once those of the last 24 hours have
cost that many dollars, whoever made them. It counts prompts and embeddings.

## Make the first admin

The free plan has no shell, so this works through a setting.

1. Register in the app with your own email address. Do this first: the app does not verify
   addresses, so whoever registers the address you name in step 2 becomes the admin.
2. In **Environment**, add `ADMIN_EMAIL` with that address, and choose **Save and deploy**.
3. The log now says that the address is an admin. Reload the app.
4. Remove `ADMIN_EMAIL` again. The role stays, and every start is about 10 seconds faster.

With a shell, `python -m app.cli set-role someone@example.com reviewer` does the same for any role.

## Check the rate limits

The app limits logins and registrations by the visitor's address. Behind a proxy it has to read that
from a header, which `CLIENT_IP_HEADER` names. The proxy must always set this header itself, or
visitors could make addresses up and guess passwords without a limit. On Render it is
`CF-Connecting-IP`.

Run this after the first deployment, with your own address:

```sh
URL=https://ai-interviewer-dpfz.onrender.com
login() {
  curl -s -o /dev/null -w '%{http_code}\n' "$URL/api/v1/auth/login" "$@" \
    -H 'Content-Type: application/json' -d '{"email":"nobody@example.com","password":"wrong password"}'
}
login -H 'CF-Connecting-IP: 203.0.113.9'
for i in $(seq 12); do login -H "X-Forwarded-For: 203.0.113.$i"; done
```

The first line should be `403`: Render's proxy refuses a made-up header. Then `401` should come ten
times, and `429` twice. If the first line is `401`, put
`-H "CF-Connecting-IP: 203.0.113.$i"` into the loop and run it again a minute later: the last two
must still be `429`. If they are not, take the site offline until the header is fixed.

## Measurements

Measured on a laptop on 2026-12-29, with the image limited to 512 MB and 0.1 CPU, and demo replies.
Render's processors may be slower. Real models add waiting time, but little memory.

| What the container did | Peak memory | Left of 512 MB | Time | Slowest `/health` |
|---|---|---|---|---|
| Start | | | 50 to 65 s | |
| Nothing | 130 MB | 382 MB | | |
| Analyse this repo | 157 MB | 355 MB | 52 s | 0.5 s |
| Analyse `pallets/flask` | 198 MB | 314 MB | 2 min 36 s | 2.3 s |
| Analyse `scrapy/scrapy` (636 code files) | 233 MB | 279 MB | 13 min | 4.9 s |
| The same, with constant logins and uploads (1 CPU) | 326 MB | 186 MB | | 2.3 s |

Render expects `/health` to answer within 5 seconds, and restarts the service after 60 seconds of
failures. One check out of 753 failed during the `scrapy` run.

The worker inside the web service takes one job at a time. In a test with two big analyses at once,
logins and uploads, the container ran out of memory. The limit on repo size was higher then.

## Paid plans, and a worker of its own

Each of these is a separate step. Change `render.yaml` and push it.

- **Keep the database:** `plan: 0.1c-256mb` for `ai-interviewer-db` ($6 a month, plus storage).
- **No sleeping:** `plan: 0.5c-512mb` for `ai-interviewer` ($7 a month).
- **A separate worker** ($7 a month): it has its own memory, so a repo that crashes the worker cannot
  take the site down. Set `WORKER_IN_API` to `"false"` and add this to `services`:

```yaml
  - type: worker
    name: ai-interviewer-worker
    runtime: docker
    dockerfilePath: ./deploy/Dockerfile
    dockerContext: .
    dockerCommand: arq app.workers.settings.WorkerSettings
    plan: 0.5c-512mb
    region: singapore
    envVars:
      - key: DATABASE_URL
        fromDatabase: {name: ai-interviewer-db, property: connectionString}
      - key: REDIS_URL
        fromService: {type: keyvalue, name: ai-interviewer-queue, property: connectionString}
      - key: JWT_SECRET
        fromService: {type: web, name: ai-interviewer, envVarKey: JWT_SECRET}
      - key: DATA_ENCRYPTION_KEY
        fromService: {type: web, name: ai-interviewer, envVarKey: DATA_ENCRYPTION_KEY}
      - key: LLM_PROVIDER
        fromService: {type: web, name: ai-interviewer, envVarKey: LLM_PROVIDER}
      - key: GROQ_API_KEY
        fromService: {type: web, name: ai-interviewer, envVarKey: GROQ_API_KEY}
      - key: GEMINI_API_KEY
        fromService: {type: web, name: ai-interviewer, envVarKey: GEMINI_API_KEY}
      - key: LLM_MODEL_FAST
        fromService: {type: web, name: ai-interviewer, envVarKey: LLM_MODEL_FAST}
      - key: LLM_MODEL_STRONG
        fromService: {type: web, name: ai-interviewer, envVarKey: LLM_MODEL_STRONG}
      - key: LLM_THINKING_LEVEL
        fromService: {type: web, name: ai-interviewer, envVarKey: LLM_THINKING_LEVEL}
      - key: EMBED_MODEL
        fromService: {type: web, name: ai-interviewer, envVarKey: EMBED_MODEL}
      - key: LLM_DAILY_BUDGET_USD
        fromService: {type: web, name: ai-interviewer, envVarKey: LLM_DAILY_BUDGET_USD}
```

Set `LLM_PROVIDER` on the web service before you add the worker. The worker needs a value there:
`groq`, or `fake` for the demo mode. The worker copies these values on every sync. After you
change a key on the web service, open the Blueprint and choose **Manual sync**.

## Other hosts

Any host that runs a container will do. It needs:

- Postgres 16 with pgvector, where `CREATE EXTENSION vector` is allowed. `DATABASE_URL` can be the
  connection string as the host shows it. With Neon or Supabase, take the direct or session
  connection, not the transaction pooler.
- Redis with `noeviction`, because it is a job queue.
- The settings in `render.yaml`. Make `JWT_SECRET` and `DATA_ENCRYPTION_KEY` with
  `openssl rand -hex 32`. Set `CLIENT_IP_HEADER` to the header of that host's proxy.

The container listens on `PORT`, or 8000. The health check is `/health`. For real candidates, keep `VOICE_PROVIDER` at
`off` until Gnani has said how long it keeps audio ([VOICE_PROVIDER.md](VOICE_PROVIDER.md)).

## Try the image locally

This runs the image with the limits of the free plan, in demo mode:

```sh
docker build -f deploy/Dockerfile -t ai-interviewer .
docker compose up -d db redis
docker run --rm -p 8000:8000 --network ai-interviewer_default \
  --memory=512m --memory-swap=512m --cpus=0.1 \
  -e DATABASE_URL=postgresql://interviewer:interviewer@db:5432/interviewer \
  -e REDIS_URL=redis://redis:6379/0 -e WORKER_IN_API=true \
  -e JWT_SECRET=local-development-only-secret-not-for-production \
  -e DATA_ENCRYPTION_KEY=local-development-only-key-not-for-production \
  ai-interviewer
```

It uses the development database and applies its migrations. After about a minute, open
http://localhost:8000.

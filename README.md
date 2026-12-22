# Wellfound Job Discovery (GitHub Actions)

This project checks Wellfound for backend/software-engineering roles and saves matching jobs as a GitHub Actions artifact. It does **not** submit applications automatically. Review each job and apply yourself on Wellfound.

## 1. Install and save a Wellfound session locally

Use Node.js 20 or newer.

```powershell
npm install
npx playwright install chromium
npm run save-auth
```

A visible Chromium window opens. Sign in to Wellfound manually and complete any verification. The script saves:

`playwright/.auth/wellfound.json`

This file contains session cookies and can let someone access your account. Never commit it or share it.

## 2. Add the session to GitHub Secrets

In PowerShell, from the project folder:

```powershell
$auth = Get-Content .\playwright\.auth\wellfound.json -Raw
$bytes = [System.Text.Encoding]::UTF8.GetBytes($auth)
$b64 = [Convert]::ToBase64String($bytes)
$b64 | Set-Clipboard
```

On GitHub:
1. Open your repository.
2. Go to **Settings → Secrets and variables → Actions**.
3. Choose **New repository secret**.
4. Name it `WELLFOUND_AUTH_STATE_B64`.
5. Paste the copied value and save.

Do not put the value in source code, `.env` committed to Git, or workflow YAML.

## 3. Push the project

```powershell
git add .
git commit -m "Add scheduled Wellfound job discovery"
git push
```

Make sure `.github/workflows/wellfound.yml` is on your repository's default branch. Enable Actions if GitHub asks.

## 4. Run and inspect

- The workflow is scheduled every 10 minutes at minutes 3, 13, 23, 33, 43 and 53 (UTC).
- You can also run it manually from **Actions → Wellfound Job Discovery → Run workflow**.
- Open a successful workflow run and download the `wellfound-matches-*` artifact.
- The artifact contains `latest-matches.json` and `seen-jobs.json`.

GitHub scheduled workflows are not guaranteed to start at the exact minute. GitHub documents that scheduled jobs can be delayed, and schedules run from the default branch.

## 5. Refresh an expired session

If the workflow reports that the session expired:
1. Run `npm run save-auth` locally again.
2. Recreate the Base64 value using the PowerShell commands above.
3. Replace the `WELLFOUND_AUTH_STATE_B64` GitHub Secret.

## Configuration

You can set repository variable `WELLFOUND_JOBS_URL` under **Settings → Secrets and variables → Actions → Variables** if you have a specific Wellfound jobs/search URL to check. Otherwise it starts from the Wellfound homepage.

The current role and skill filters are in `index.js`:
- Roles: backend engineer/developer, software engineer/developer, Java, Node.js, full-stack, SDE.
- Skills: Java, Spring Boot, Node.js, Express, JavaScript, REST, microservices, SQL, MongoDB, PostgreSQL, Kafka, Redis, RabbitMQ, Docker, AWS, Spring AI, LangChain and LangGraph.
- Location matching is a text heuristic and may need tuning against the job pages Wellfound serves to your account.

## Important limitations

- This is a best-effort browser workflow, not an official Wellfound API integration.
- Website layout, login checks, search results and anti-bot protections can change. Inspect the first few workflow artifacts before relying on the results.
- GitHub-hosted runners do not use your local Chrome profile. They use the saved Playwright browser state in the GitHub Secret.
- A saved browser session can expire or require verification again.
- The job-history cache reduces repeat reviews, but GitHub cache is not a transactional database.
- Do not commit `playwright/.auth/wellfound.json`, passwords, cookies, or session data.
- The script discovers and ranks jobs; it does not fill employer screening questions or submit applications.

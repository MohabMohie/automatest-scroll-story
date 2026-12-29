# Deploy plan (PREPARED ONLY - nothing below has been run)

Needs Mohab's explicit yes before step 1 (creates a public repo) and again before step 6 (public page) and step 8 (Squarespace edit).

1. Create the repo (public; Pages on a private repo is plan-dependent, so keep it public):
   `gh repo create MohabMohie/automatest-scroll-story --public --description "Scroll story: automation + AI + CI/CD (Automatest)"`
2. Local git: `cd /workspace/automatest-scroll-story && git init -b main && git remote add origin https://github.com/MohabMohie/automatest-scroll-story.git`
3. Work on a prefixed branch, never straight on main: `git switch -c ChaosEngine/scroll-story-initial` -> `git add -A` (the .gitignore drops node_modules, tools/_qc, screenshots/v1) -> run the ChaosEngine entry + secret guard -> commit -> `git push -u origin ChaosEngine/scroll-story-initial`.
   Repo size is about 3 MB WebP + 10 MB JPG fallback + screenshots, far under any Pages limit (1 GB site / 100 MB per file).
4. Open a PR `ChaosEngine/scroll-story-initial` -> `main`; Designer and Coach review per the site workflow; merge.
5. Enable Pages from main (root): `gh api -X POST repos/MohabMohie/automatest-scroll-story/pages -f "source[branch]=main" -f "source[path]=/"`
   URL: https://mohabmohie.github.io/automatest-scroll-story/  (no DNS; custom domain later is a separate decision).
6. Post-deploy check against the live URL: `BASE=https://mohabmohie.github.io/automatest-scroll-story/ node tools/test.js` (point the test base URL at it first), expect `ISSUES 0` (also enforced in GitHub Actions CI via `.github/workflows/ci.yml`: `python3 tools/qc.py`, `node tools/fault-test.js`, `node tools/test.js`). Cold-start & resilience budgets verified on every PR: first-frame paint `<= 400ms`, `CLS <= 0.05` across rapid scrubbing & slow-3G throttling, prioritized sliding-window WebP preload with per-frame JPEG fallback, and bounded exponential-backoff retry telemetry (`120ms..2000ms`, max 4 retries / 5 total attempts). Page ships with `noindex`; remove only when Mohab approves going searchable.
7. Rollback: Pages settings -> disable, or revert the merge commit. (Deleting the repo needs delete-check + Mohab's yes.)
8. Squarespace button (only after 1-7 and approval). Recommended spot:
   - Home page `/`, the "هتتعلم إيه في Leveling Up؟" section = code block `snippets/live/05b-am-learn.html` in MohabMohie/automatest-website. It already has two buttons ("المحتوى الكامل بالتفصيل" -> /leveling-up and "اسألنا على ماسنجر"). Add a third, secondary-style link: "شوف الرحلة وانت بتـ scroll" -> the Pages URL (target=_blank, rel=noopener). Plain HTML/CSS only, no JS, consistent with Personal-plan limits.
   - Optional second placement: the /leveling-up page, under the intro, same link.
   - Edit goes through the repo's normal live-snippet flow (branch ChaosEngine/..., PR, then paste into the Squarespace code block by Mohab or an approved run).

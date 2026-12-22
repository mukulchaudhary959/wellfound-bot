require("dotenv").config();

const { chromium } = require("playwright");
const fs = require("fs");
const path = require("path");

const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const SEEN_FILE = path.join(DATA_DIR, "seen-jobs.json");
const REPORT_FILE = path.join(DATA_DIR, "latest-matches.json");
const AUTH_FILE = path.join(ROOT, "playwright", ".auth", "wellfound.json");

const CONFIG = {
  jobsUrl: process.env.WELLFOUND_JOBS_URL || "https://wellfound.com/",
  maxJobsToInspect: Number(process.env.MAX_JOBS_TO_INSPECT || 35),
  maxMatchesPerRun: Number(process.env.MAX_MATCHES_PER_RUN || 15),
  minSkillMatches: Number(process.env.MIN_SKILL_MATCHES || 2),
  requireIndiaOrRemote: (process.env.REQUIRE_INDIA_OR_REMOTE || "true").toLowerCase() === "true"
};

// Tailored to the user's stated backend profile. Edit these lists as needed.
const ROLE_PATTERNS = [
  /\bbackend engineer\b/i,
  /\bbackend developer\b/i,
  /\bsoftware engineer\b/i,
  /\bsoftware developer\b/i,
  /\bjava developer\b/i,
  /\bjava engineer\b/i,
  /\bnode\.?js developer\b/i,
  /\bnode\.?js engineer\b/i,
  /\bfull[\s-]?stack (developer|engineer)\b/i,
  /\bsde\s*(i|ii|1|2)?\b/i,
  /\bsoftware development engineer\b/i
];

const EXCLUDED_TITLE_PATTERNS = [
  /\bfrontend\b/i, /\bfront-end\b/i, /\breact developer\b/i,
  /\bui\/ux\b/i, /\bdesigner\b/i, /\bproduct manager\b/i,
  /\bsales\b/i, /\bcustomer success\b/i, /\bmarketing\b/i,
  /\bwordpress\b/i, /\bphp developer\b/i
];

const SKILLS = [
  "Java", "Spring Boot", "Node.js", "Express.js", "JavaScript",
  "REST API", "microservices", "PostgreSQL", "MongoDB", "SQL",
  "Kafka", "Redis", "RabbitMQ", "Docker", "AWS", "Spring AI",
  "LangChain", "LangGraph"
];

const LOCATION_PATTERNS = [
  /\bremote\b/i, /\bindia\b/i, /\bnoida\b/i, /\bdelhi\b/i,
  /\bbengaluru\b/i, /\bbangalore\b/i, /\bhyderabad\b/i,
  /\bpune\b/i, /\bmumbai\b/i, /\bchennai\b/i, /\bindore\b/i
];

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(path.dirname(AUTH_FILE), { recursive: true });
}

function readJson(file, fallback) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return fallback;
  }
}

function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}

function decodeAuthSecret() {
  const encoded = process.env.WELLFOUND_AUTH_STATE_B64;
  if (!encoded) {
    throw new Error(
      "Missing WELLFOUND_AUTH_STATE_B64 secret. See README.md to create and add your login session."
    );
  }

  const raw = Buffer.from(encoded, "base64").toString("utf8");
  const parsed = JSON.parse(raw);
  if (!Array.isArray(parsed.cookies) || !Array.isArray(parsed.origins)) {
    throw new Error("WELLFOUND_AUTH_STATE_B64 does not look like a Playwright storageState JSON file.");
  }
  fs.writeFileSync(AUTH_FILE, raw, { mode: 0o600 });
}

function scoreJob(title, description) {
  const cleanTitle = (title || "").trim();
  const text = `${cleanTitle}\n${description || ""}`;

  if (!cleanTitle || EXCLUDED_TITLE_PATTERNS.some(pattern => pattern.test(cleanTitle))) {
    return { matched: false, reason: "Excluded or missing job title", score: 0, skills: [] };
  }

  if (!ROLE_PATTERNS.some(pattern => pattern.test(cleanTitle))) {
    return { matched: false, reason: "Title is not a target engineering role", score: 0, skills: [] };
  }

  const matchedSkills = SKILLS.filter(skill => {
    const escaped = skill.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(^|[^a-z0-9])${escaped}([^a-z0-9]|$)`, "i").test(text);
  });

  if (matchedSkills.length < CONFIG.minSkillMatches) {
    return {
      matched: false,
      reason: `Only ${matchedSkills.length} relevant skills found`,
      score: matchedSkills.length,
      skills: matchedSkills
    };
  }

  const locationMatch = LOCATION_PATTERNS.some(pattern => pattern.test(cleanTitle));
  const locationInText = LOCATION_PATTERNS.some(pattern => pattern.test(text));
  if (CONFIG.requireIndiaOrRemote && !locationMatch && !locationInText) {
    return {
      matched: false,
      reason: "India/remote location not detected",
      score: matchedSkills.length,
      skills: matchedSkills
    };
  }

  return {
    matched: true,
    reason: "Matched target role and skills",
    score: matchedSkills.length,
    skills: matchedSkills
  };
}

async function getJobLinks(page) {
  await page.goto(CONFIG.jobsUrl, {
    waitUntil: "domcontentloaded",
    timeout: 60000
  });
  await page.waitForTimeout(2500);

  // Scroll a few times to reveal additional listings in lazy-loaded pages.
  for (let i = 0; i < 4; i++) {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)).catch(() => {});
    await page.waitForTimeout(900);
  }

  const links = await page.locator("a[href*='/jobs/']").evaluateAll(anchors =>
    anchors.map(anchor => ({
      href: anchor.href,
      text: (anchor.innerText || "").trim()
    })).filter(item => item.href && /\/jobs\/\d+/.test(item.href))
  );

  const unique = new Map();
  for (const item of links) {
    const normalized = item.href.split("?")[0].replace(/\/$/, "");
    if (!unique.has(normalized)) unique.set(normalized, { ...item, href: normalized });
  }
  return [...unique.values()].slice(0, CONFIG.maxJobsToInspect);
}

async function inspectJob(context, jobLink) {
  const page = await context.newPage();
  try {
    await page.goto(jobLink.href, {
      waitUntil: "domcontentloaded",
      timeout: 45000
    });
    await page.waitForTimeout(1200);

    const title = await page.locator("h1").first().innerText().catch(async () => {
      return await page.title();
    });

    const description = await page.locator("body").innerText().catch(() => "");
    const score = scoreJob(title, description);

    return {
      id: (jobLink.href.match(/\/jobs\/(\d+)/) || [])[1] || jobLink.href,
      title: title.trim(),
      url: jobLink.href,
      score: score.score,
      matchedSkills: score.skills,
      matched: score.matched,
      reason: score.reason,
      discoveredAt: new Date().toISOString()
    };
  } finally {
    await page.close().catch(() => {});
  }
}

async function main() {
  ensureDirs();
  decodeAuthSecret();

  const seen = readJson(SEEN_FILE, {});
  const browser = await chromium.launch({ headless: true });
  let context;

  try {
    context = await browser.newContext({
      storageState: AUTH_FILE,
      viewport: { width: 1440, height: 1000 }
    });

    const page = await context.newPage();
    await page.goto("https://wellfound.com/", {
      waitUntil: "domcontentloaded",
      timeout: 60000
    });

    const currentUrl = page.url();
    const bodyText = await page.locator("body").innerText().catch(() => "");
    const looksLoggedOut =
      /\/(login|users\/sign_in)/i.test(currentUrl) ||
      (/log in/i.test(bodyText) && /create profile/i.test(bodyText));

    if (looksLoggedOut) {
      throw new Error(
        "The saved Wellfound session appears expired or unauthenticated. Recreate the auth state and update the GitHub Secret."
      );
    }

    const links = await getJobLinks(page);
    console.log(`Found ${links.length} job links.`);

    const newJobs = links.filter(job => {
      const id = (job.href.match(/\/jobs\/(\d+)/) || [])[1] || job.href;
      return !seen[id];
    });

    console.log(`${newJobs.length} jobs have not been reviewed before.`);

    const inspected = [];
    for (const link of newJobs) {
      if (inspected.length >= CONFIG.maxJobsToInspect) break;
      try {
        const result = await inspectJob(context, link);
        inspected.push(result);
        seen[result.id] = {
          title: result.title,
          url: result.url,
          reviewedAt: new Date().toISOString(),
          matched: result.matched
        };
        console.log(`${result.matched ? "MATCH" : "SKIP"}: ${result.title} — ${result.reason}`);
      } catch (error) {
        console.error(`Could not inspect ${link.href}: ${error.message}`);
      }
    }

    const matches = inspected
      .filter(job => job.matched)
      .sort((a, b) => b.score - a.score)
      .slice(0, CONFIG.maxMatchesPerRun);

    const report = {
      generatedAt: new Date().toISOString(),
      inspectedCount: inspected.length,
      matchCount: matches.length,
      matches
    };

    writeJson(SEEN_FILE, seen);
    writeJson(REPORT_FILE, report);

    console.log(`\nFinished. ${matches.length} matching jobs saved to ${REPORT_FILE}`);
    console.log(JSON.stringify(report, null, 2));
  } finally {
    if (context) await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

main().catch(error => {
  console.error("Automation failed:", error);
  process.exit(1);
});

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const cwd = fileURLToPath(new URL("..", import.meta.url));
const projectPattern = /^[a-z0-9][a-z0-9-]{0,57}$/;

function readDeployLocalProject(rootDir) {
  const localFile = join(rootDir, ".deploy.local");
  if (!existsSync(localFile)) return "";
  for (const rawLine of readFileSync(localFile, "utf8").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^PAGES_PROJECT\s*=\s*(.+)$/.exec(line);
    if (match) return match[1].trim().replace(/^(['"])(.*)\1$/, "$2").trim();
  }
  return "";
}

function readWranglerProject(rootDir) {
  const wranglerFile = join(rootDir, "wrangler.toml");
  if (!existsSync(wranglerFile)) return "";
  const match = /^\s*name\s*=\s*"([^"]+)"/m.exec(readFileSync(wranglerFile, "utf8"));
  return match ? match[1].trim() : "";
}

export function resolvePagesProject({ env = process.env, rootDir = cwd } = {}) {
  const project = env.PAGES_PROJECT?.trim() || readDeployLocalProject(rootDir) || readWranglerProject(rootDir) || "notion-lite";
  if (!projectPattern.test(project)) {
    throw new Error(`Invalid Cloudflare Pages project name: "${project}".`);
  }
  return { project, productionUrl: `https://${project}.pages.dev` };
}

export function selectDeploymentsToPrune(deployments, productionId) {
  if (!Array.isArray(deployments) || deployments.some((row) =>
    typeof row?.Id !== "string" || !row.Id || row.Id.startsWith("-") ||
    !["Production", "Preview"].includes(row.Environment))) {
    throw new Error("Unexpected Wrangler deployment list format.");
  }
  // Wrangler lists newest first and renders successful deploys as “just now” or “N units ago”.
  const successfulProduction = ({ Environment, Status }) => Environment === "Production" &&
    /^(?:Success|just now|\d+ (?:second|minute|hour|day|week|month|year)s? ago)$/.test(Status);
  if (!deployments.some((row) => row.Id === productionId && successfulProduction(row))) {
    throw new Error("The confirmed Production deployment is missing from the list.");
  }
  const newest = deployments.findIndex(successfulProduction);
  const keepId = deployments[newest].Id;
  const olderIds = deployments.slice(newest + 1).map(({ Id }) => Id);
  return { keepId, pruneIds: [...new Set(olderIds)].filter((id) => id !== keepId) };
}

function runNode(cli, args, { capture = false, env = process.env } = {}) {
  const result = spawnSync(process.execPath, [cli, ...args], {
    cwd, env, encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${args.join(" ")} exited with ${result.status ?? result.signal}.`);
  return result.stdout;
}

function pruneDeployments(wrangler, productionId, project) {
  const attempted = new Set();
  let keepId;
  let deleted = 0;
  while (true) {
    const output = wrangler(["pages", "deployment", "list", "--project-name", project, "--json"], { capture: true });
    const plan = selectDeploymentsToPrune(JSON.parse(output), keepId ?? productionId);
    if (plan.keepId !== keepId) console.log(`Keeping Production deployment ${plan.keepId}.`);
    keepId = plan.keepId;
    const pending = plan.pruneIds.filter((id) => !attempted.has(id));
    if (!pending.length) break;
    for (const id of pending) {
      attempted.add(id);
      try {
        wrangler(["pages", "deployment", "delete", id, "--project-name", project, "--force"]);
        deleted++;
      } catch (error) {
        console.warn(`Could not delete deployment ${id}. ${error.message}`);
      }
    }
    // Re-list after deletions to uncover any older deployments beyond Wrangler's first page.
  }
  console.log(`Pruned ${deleted} older deployment(s).`);
}

function main() {
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error("Run this script with npm run deploy:pages.");
  const { project, productionUrl } = resolvePagesProject();
  const npx = join(dirname(npm), "npx-cli.js");
  const wrangler = (args, options) => runNode(npx, ["--no-install", "wrangler", ...args], options);
  runNode(npm, ["run", "build"]);

  const outputDir = mkdtempSync(join(tmpdir(), "notion-lite-deploy-"));
  const outputPath = join(outputDir, "wrangler.jsonl");
  try {
    wrangler(["pages", "deploy", "dist", "--branch", "main", "--project-name", project], {
      env: { ...process.env, WRANGLER_OUTPUT_FILE_PATH: outputPath },
    });
    try {
      const record = readFileSync(outputPath, "utf8").trim().split(/\r?\n/)
        .map((line) => JSON.parse(line))
        .find(({ type }) => type === "pages-deploy-detailed");
      if (record?.pages_project !== project || record.environment !== "production" || !record.deployment_id) {
        throw new Error("Wrangler did not identify a new Production deployment.");
      }
      pruneDeployments(wrangler, record.deployment_id, project);
    } catch (error) {
      console.warn(`Deployment pruning could not finish. ${error.message}`);
    }
    console.log(`\nCanonical Production URL: ${productionUrl}`);
  } finally {
    rmSync(outputPath, { force: true });
    rmdirSync(outputDir);
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}

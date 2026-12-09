import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { match } from "ts-pattern";

export type PublishAssetsOptions = {
  readonly assetsDirectory: string;
  readonly branchName?: string;
  readonly commitMessage?: string;
  readonly baseReference?: string;
  readonly remoteName?: string;
  readonly shouldPush?: boolean;
};

export type PublishedAssetEntry = {
  readonly relativePath: string;
  readonly rawUrl: string;
};

export type PublishAssetsResult = {
  readonly featureBranchName: string;
  readonly assetBranchName: string;
  readonly assetReference: string;
  readonly commitHash: string;
  readonly pushedToRemote: boolean;
  readonly assets: readonly PublishedAssetEntry[];
  readonly markdownTable: string;
};

type ParsedCommandLine =
  | { readonly kind: "help" }
  | { readonly kind: "publish"; readonly options: PublishAssetsOptions };

type AuthorIdentity = {
  readonly name: string;
  readonly email: string;
};

type RemoteRepositoryInfo = {
  readonly owner: string;
  readonly repository: string;
};

type PairedTableRow = {
  readonly label: string;
  beforeAsset?: PublishedAssetEntry;
  afterAsset?: PublishedAssetEntry;
};

const ASSET_EXTENSIONS = new Set([".png", ".gif"]);
const PROTECTED_BRANCH_NAMES = new Set(["master", "main", "HEAD"]);

function runGit(
  argumentsList: readonly string[],
  options?: {
    readonly input?: string;
    readonly extraEnvironment?: Readonly<Record<string, string>>;
  },
): string {
  const result = spawnSync("git", [...argumentsList], {
    encoding: "utf8",
    input: options?.input,
    env: options?.extraEnvironment
      ? { ...process.env, ...options.extraEnvironment }
      : process.env,
  });
  if (result.error !== undefined) {
    throw new Error(`Failed to execute git ${argumentsList.join(" ")}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    const errorOutput = result.stderr.trim();
    throw new Error(
      `git ${argumentsList[0] ?? ""} failed (${result.status ?? "unknown"}): ${errorOutput.length > 0 ? errorOutput : result.stdout}`,
    );
  }
  return result.stdout.trim();
}

function tryGit(argumentsList: readonly string[]): string | undefined {
  const result = spawnSync("git", [...argumentsList], { encoding: "utf8" });
  if (result.status !== 0) {
    return undefined;
  }
  return result.stdout.trim();
}

function resolveAuthorIdentity(): AuthorIdentity {
  const configuredName = tryGit(["config", "--get", "user.name"]);
  const configuredEmail = tryGit(["config", "--get", "user.email"]);

  if (
    configuredName !== undefined &&
    configuredName.length > 0 &&
    configuredEmail !== undefined &&
    configuredEmail.length > 0
  ) {
    return { name: configuredName, email: configuredEmail };
  }

  const fallbackIdentity = tryGit(["log", "-1", "--format=%an%n%ae"]);
  if (fallbackIdentity !== undefined) {
    const [fallbackName, fallbackEmail] = fallbackIdentity.split("\n");
    const resolvedName =
      configuredName !== undefined && configuredName.length > 0
        ? configuredName
        : fallbackName;
    const resolvedEmail =
      configuredEmail !== undefined && configuredEmail.length > 0
        ? configuredEmail
        : fallbackEmail;
    if (
      resolvedName !== undefined &&
      resolvedName.length > 0 &&
      resolvedEmail !== undefined &&
      resolvedEmail.length > 0
    ) {
      return { name: resolvedName, email: resolvedEmail };
    }
  }

  throw new Error(
    "Could not determine git user.name and user.email from git config or recent git log history.",
  );
}

function parseGitHubRemote(remoteUrl: string): RemoteRepositoryInfo {
  const sshMatch = remoteUrl.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  const owner = sshMatch?.[1];
  const repository = sshMatch?.[2];
  if (owner === undefined || repository === undefined) {
    throw new Error(
      `Could not parse GitHub owner and repository from remote URL "${remoteUrl}"`,
    );
  }
  return { owner, repository };
}

function resolveBaseReference(explicitBase?: string): string {
  if (explicitBase !== undefined && explicitBase.length > 0) {
    return explicitBase;
  }
  for (const candidate of ["origin/master", "origin/main", "master", "main"]) {
    const resolved = tryGit(["rev-parse", "--verify", "--quiet", candidate]);
    if (resolved !== undefined) {
      return candidate;
    }
  }
  throw new Error(
    "Could not locate base reference (tried origin/master, origin/main, master, main). Pass --base explicitly.",
  );
}

function verifyNoImagesCommittedOnCodeBranch(baseReference: string): void {
  const committedDiffFiles = runGit(["diff", "--name-only", `${baseReference}..HEAD`])
    .split("\n")
    .filter((filePath) => filePath.length > 0);
  const stagedFiles = runGit(["diff", "--cached", "--name-only"])
    .split("\n")
    .filter((filePath) => filePath.length > 0);

  const offendingPaths = [...committedDiffFiles, ...stagedFiles].filter((filePath) =>
    ASSET_EXTENSIONS.has(path.extname(filePath).toLowerCase()),
  );

  if (offendingPaths.length > 0) {
    throw new Error(
      `Found screenshot or GIF files in code branch history or staging area (${baseReference}..HEAD). Remove them from the code branch first:\n  - ${offendingPaths.join("\n  - ")}`,
    );
  }
}

function collectAssetFiles(directoryPath: string): readonly string[] {
  const collected: string[] = [];

  function walkDirectory(currentDirectory: string): void {
    const entries = readdirSync(currentDirectory).sort((left, right) =>
      left.localeCompare(right, undefined, { numeric: true }),
    );
    for (const entryName of entries) {
      const fullPath = path.join(currentDirectory, entryName);
      const entryStatus = statSync(fullPath);
      if (entryStatus.isDirectory()) {
        walkDirectory(fullPath);
      } else if (
        entryStatus.isFile() &&
        ASSET_EXTENSIONS.has(path.extname(entryName).toLowerCase())
      ) {
        collected.push(path.relative(directoryPath, fullPath));
      }
    }
  }

  walkDirectory(directoryPath);
  return collected;
}

function buildGitTreeForDirectory(
  rootDirectory: string,
  relativeFiles: readonly string[],
): string {
  const topLevelFiles: string[] = [];
  const subDirectories = new Map<string, string[]>();

  for (const relativeFile of relativeFiles) {
    const posixPath = relativeFile.split(path.sep).join("/");
    const slashIndex = posixPath.indexOf("/");
    if (slashIndex === -1) {
      topLevelFiles.push(posixPath);
    } else {
      const directoryName = posixPath.slice(0, slashIndex);
      const remainder = posixPath.slice(slashIndex + 1);
      const existing = subDirectories.get(directoryName) ?? [];
      existing.push(remainder);
      subDirectories.set(directoryName, existing);
    }
  }

  const treeLines: Array<{ readonly sortKey: string; readonly line: string }> = [];

  for (const fileName of topLevelFiles) {
    const absolutePath = path.join(rootDirectory, fileName);
    const blobHash = runGit(["hash-object", "-w", absolutePath]);
    treeLines.push({
      sortKey: fileName,
      line: `100644 blob ${blobHash}\t${fileName}`,
    });
  }

  for (const [directoryName, nestedRelativeFiles] of subDirectories.entries()) {
    const subtreeHash = buildGitTreeForDirectory(
      path.join(rootDirectory, directoryName),
      nestedRelativeFiles,
    );
    treeLines.push({
      sortKey: `${directoryName}/`,
      line: `040000 tree ${subtreeHash}\t${directoryName}`,
    });
  }

  treeLines.sort((left, right) =>
    left.sortKey < right.sortKey ? -1 : left.sortKey > right.sortKey ? 1 : 0,
  );
  const treeInput = `${treeLines.map((entry) => entry.line).join("\n")}\n`;
  return runGit(["mktree"], { input: treeInput });
}

function classifyAssetRole(relativePath: string): {
  readonly role: "before" | "after" | "single";
  readonly label: string;
} {
  const normalized = relativePath.replace(/\.[^.]+$/, "");
  const segments = normalized.split("/");
  const baseName = segments[segments.length - 1] ?? normalized;
  const prefixFolder = segments.slice(0, -1).join("/");

  const folderRoleMatch = prefixFolder.match(/^(before|after)(?:\/(.*))?$/i);
  if (folderRoleMatch !== null) {
    const roleToken = folderRoleMatch[1]?.toLowerCase();
    const restFolder = folderRoleMatch[2];
    const labelParts = [restFolder, baseName].filter(
      (part): part is string => part !== undefined && part.length > 0,
    );
    return {
      role: roleToken === "before" ? "before" : "after",
      label: labelParts.join("/"),
    };
  }

  const prefixMatch = baseName.match(/^(before|after)[_-](.+)$/i);
  if (prefixMatch !== null) {
    const roleToken = prefixMatch[1]?.toLowerCase();
    const stem = prefixMatch[2] ?? baseName;
    const label = prefixFolder.length > 0 ? `${prefixFolder}/${stem}` : stem;
    return {
      role: roleToken === "before" ? "before" : "after",
      label,
    };
  }

  const suffixMatch = baseName.match(/^(.+)[_-](before|after)$/i);
  if (suffixMatch !== null) {
    const stem = suffixMatch[1] ?? baseName;
    const roleToken = suffixMatch[2]?.toLowerCase();
    const label = prefixFolder.length > 0 ? `${prefixFolder}/${stem}` : stem;
    return {
      role: roleToken === "before" ? "before" : "after",
      label,
    };
  }

  return { role: "single", label: normalized };
}

function buildMarkdownComparisonTable(assets: readonly PublishedAssetEntry[]): string {
  const rowMap = new Map<string, PairedTableRow>();

  for (const asset of assets) {
    const { role, label } = classifyAssetRole(asset.relativePath);
    const existingRow = rowMap.get(label) ?? { label };
    match(role)
      .with("before", () => {
        existingRow.beforeAsset = asset;
      })
      .with("after", () => {
        existingRow.afterAsset = asset;
      })
      .with("single", () => {
        existingRow.afterAsset = asset;
      })
      .exhaustive();
    rowMap.set(label, existingRow);
  }

  const tableLines = ["| Layout | Before | After |", "| --- | --- | --- |"];
  for (const row of rowMap.values()) {
    const beforeCell =
      row.beforeAsset !== undefined ? `![${row.label} before](${row.beforeAsset.rawUrl})` : "—";
    const afterCell =
      row.afterAsset !== undefined ? `![${row.label} after](${row.afterAsset.rawUrl})` : "—";
    tableLines.push(`| \`${row.label}\` | ${beforeCell} | ${afterCell} |`);
  }

  return tableLines.join("\n");
}

/**
 * Commits all `.png` and `.gif` files in `assetsDirectory` into an orphan `refs/heads/pr-assets/<branch>`
 * branch using git plumbing without altering the working tree or code branch, and optionally pushes it.
 */
export function publishPullRequestAssets(options: PublishAssetsOptions): PublishAssetsResult {
  const resolvedAssetsDirectory = path.resolve(options.assetsDirectory);
  if (!existsSync(resolvedAssetsDirectory) || !statSync(resolvedAssetsDirectory).isDirectory()) {
    throw new Error(`Assets directory does not exist: ${resolvedAssetsDirectory}`);
  }

  const currentBranch = runGit(["rev-parse", "--abbrev-ref", "HEAD"]);
  const explicitBranchName = options.branchName?.replace(/^pr-assets\//, "");

  if (explicitBranchName === undefined && PROTECTED_BRANCH_NAMES.has(currentBranch)) {
    throw new Error(
      `Current HEAD is "${currentBranch}". Switch to your feature branch or pass --branch <feature-branch-name>.`,
    );
  }

  const featureBranchName = explicitBranchName ?? currentBranch;
  if (featureBranchName.length === 0 || PROTECTED_BRANCH_NAMES.has(featureBranchName)) {
    throw new Error(`Invalid target feature branch name: "${featureBranchName}"`);
  }

  const baseReference = resolveBaseReference(options.baseReference);
  verifyNoImagesCommittedOnCodeBranch(baseReference);

  const relativeFiles = collectAssetFiles(resolvedAssetsDirectory);
  if (relativeFiles.length === 0) {
    throw new Error(`No .png or .gif files found inside ${resolvedAssetsDirectory}`);
  }

  const remoteName = options.remoteName ?? "origin";
  const remoteUrl = runGit(["remote", "get-url", remoteName]);
  const { owner, repository } = parseGitHubRemote(remoteUrl);
  const authorIdentity = resolveAuthorIdentity();

  const assetBranchName = `pr-assets/${featureBranchName}`;
  const assetReference = `refs/heads/${assetBranchName}`;
  const treeHash = buildGitTreeForDirectory(resolvedAssetsDirectory, relativeFiles);
  const commitMessage =
    options.commitMessage ?? `Add PR review assets for ${featureBranchName}`;

  const commitHash = runGit(
    [
      "-c",
      `user.name=${authorIdentity.name}`,
      "-c",
      `user.email=${authorIdentity.email}`,
      "commit-tree",
      treeHash,
      "-m",
      commitMessage,
    ],
    {
      extraEnvironment: {
        GIT_AUTHOR_NAME: authorIdentity.name,
        GIT_AUTHOR_EMAIL: authorIdentity.email,
        GIT_COMMITTER_NAME: authorIdentity.name,
        GIT_COMMITTER_EMAIL: authorIdentity.email,
      },
    },
  );

  runGit(["update-ref", assetReference, commitHash]);

  const verifiedTreeFiles = runGit(["ls-tree", "-r", "--name-only", assetReference])
    .split("\n")
    .filter((entry) => entry.length > 0);

  let pushedToRemote = false;
  if (options.shouldPush === true) {
    if (!assetBranchName.startsWith("pr-assets/")) {
      throw new Error(`Refusing to push non-asset branch "${assetBranchName}"`);
    }
    runGit(["push", "-u", "--force", remoteName, `${assetReference}:${assetReference}`]);
    pushedToRemote = true;
  }

  const assets: PublishedAssetEntry[] = verifiedTreeFiles.map((relativePath) => ({
    relativePath,
    rawUrl: `https://raw.githubusercontent.com/${owner}/${repository}/${commitHash}/${relativePath}`,
  }));

  return {
    featureBranchName,
    assetBranchName,
    assetReference,
    commitHash,
    pushedToRemote,
    assets,
    markdownTable: buildMarkdownComparisonTable(assets),
  };
}

function readFlagValue(argumentsList: readonly string[], index: number, flagName: string): string {
  const nextValue = argumentsList[index + 1];
  if (nextValue === undefined || nextValue.startsWith("--")) {
    throw new Error(`Missing value after ${flagName}`);
  }
  return nextValue;
}

function parseCommandLine(argumentsList: readonly string[]): ParsedCommandLine {
  if (argumentsList.length === 0 || argumentsList.includes("--help") || argumentsList.includes("-h")) {
    return { kind: "help" };
  }

  let assetsDirectory: string | undefined;
  let branchName: string | undefined;
  let commitMessage: string | undefined;
  let baseReference: string | undefined;
  let remoteName: string | undefined;
  let shouldPush = false;

  for (let index = 0; index < argumentsList.length; index += 1) {
    const flag = argumentsList[index];
    if (flag === undefined) {
      continue;
    }
    const consumedValue = match(flag)
      .with("--dir", "--directory", () => {
        assetsDirectory = readFlagValue(argumentsList, index, flag);
        return true;
      })
      .with("--branch", () => {
        branchName = readFlagValue(argumentsList, index, flag);
        return true;
      })
      .with("--message", () => {
        commitMessage = readFlagValue(argumentsList, index, flag);
        return true;
      })
      .with("--base", () => {
        baseReference = readFlagValue(argumentsList, index, flag);
        return true;
      })
      .with("--remote", () => {
        remoteName = readFlagValue(argumentsList, index, flag);
        return true;
      })
      .with("--push", () => {
        shouldPush = true;
        return false;
      })
      .otherwise(() => {
        throw new Error(`Unknown flag "${flag}". Run with --help to see supported options.`);
      });

    if (consumedValue) {
      index += 1;
    }
  }

  if (assetsDirectory === undefined) {
    throw new Error("--dir <assets-directory> is required.");
  }

  return {
    kind: "publish",
    options: {
      assetsDirectory,
      branchName,
      commitMessage,
      baseReference,
      remoteName,
      shouldPush,
    },
  };
}

function formatHelpText(): string {
  return [
    "Usage:",
    "  publish-pr-assets.ts --dir <assets-directory> [--branch <feature-branch>] [--message <msg>] [--base <origin/master>] [--remote origin] [--push]",
    "",
    "Behavior:",
    "  - Verifies the code branch has no .png or .gif files in git diff <base>..HEAD or the staging index.",
    "  - Commits all .png/.gif files under --dir to an orphan branch refs/heads/pr-assets/<feature-branch> via git plumbing.",
    "  - Prints raw.githubusercontent.com URLs and a ready-to-paste Before/After Markdown table.",
    "  - Only pushes refs/heads/pr-assets/<feature-branch> when --push is passed.",
  ].join("\n");
}

function runCommandLine(): void {
  const parsed = parseCommandLine(process.argv.slice(2));
  match(parsed)
    .with({ kind: "help" }, () => {
      console.log(formatHelpText());
    })
    .with({ kind: "publish" }, ({ options }) => {
      const result = publishPullRequestAssets(options);
      console.log(`Asset branch: ${result.assetBranchName} (${result.assetReference})`);
      console.log(`Commit hash:  ${result.commitHash}`);
      console.log(`Pushed:       ${result.pushedToRemote ? "yes" : "no (pass --push to push)"}`);
      console.log("");
      console.log("Raw URLs:");
      for (const asset of result.assets) {
        console.log(`  - ${asset.relativePath}: ${asset.rawUrl}`);
      }
      console.log("");
      console.log("Markdown comparison table:");
      console.log(result.markdownTable);
    })
    .exhaustive();
}

if (import.meta.main) {
  try {
    runCommandLine();
  } catch (error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`publish-pr-assets error: ${message}`);
    process.exitCode = 1;
  }
}

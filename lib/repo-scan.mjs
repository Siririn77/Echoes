import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const SKIP_DIRS = new Set([
  '.git', 'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.nuxt',
  '.cache', '.turbo', '.parcel-cache', 'vendor', 'target', '.venv', 'venv',
  '__pycache__', '.idea', '.pytest_cache', '.mypy_cache', '.ruff_cache',
]);

const LANGUAGE_BY_EXT = {
  '.js': 'JavaScript', '.mjs': 'JavaScript', '.cjs': 'JavaScript', '.jsx': 'JavaScript',
  '.ts': 'TypeScript', '.tsx': 'TypeScript',
  '.py': 'Python', '.go': 'Go', '.rs': 'Rust',
  '.java': 'Java', '.kt': 'Kotlin', '.kts': 'Kotlin',
  '.rb': 'Ruby', '.php': 'PHP', '.cs': 'C#',
  '.c': 'C/C++', '.h': 'C/C++', '.cc': 'C/C++', '.cpp': 'C/C++', '.hpp': 'C/C++',
  '.swift': 'Swift', '.scala': 'Scala',
  '.sh': 'Shell', '.bash': 'Shell', '.zsh': 'Shell',
  '.sql': 'SQL', '.graphql': 'GraphQL', '.gql': 'GraphQL', '.proto': 'Protobuf',
  '.md': 'Markdown', '.mdx': 'Markdown',
  '.json': 'Config', '.jsonc': 'Config', '.yaml': 'Config', '.yml': 'Config', '.toml': 'Config',
  '.html': 'Web', '.css': 'Web', '.scss': 'Web', '.sass': 'Web', '.vue': 'Web', '.svelte': 'Web',
};

const KEY_FILE_PATTERNS = [
  /^package\.json$/, /^package-lock\.json$/, /^pnpm-lock\.yaml$/, /^yarn\.lock$/, /^bun\.lockb$/,
  /^Cargo\.toml$/, /^go\.mod$/, /^pyproject\.toml$/, /^requirements.*\.txt$/, /^Gemfile$/,
  /^composer\.json$/, /^pom\.xml$/, /^build\.gradle(?:\.kts)?$/,
  /^Makefile$/, /^Dockerfile$/, /^docker-compose.*\.ya?ml$/,
  /^README(?:\.|$)/i, /^AGENTS\.md$/, /^SYSTEM\.md$/,
  /^tsconfig.*\.json$/, /^vite\.config\./, /^next\.config\./, /^webpack\.config\./,
  /^jest\.config\./, /^vitest\.config\./, /^pytest\.ini$/, /^tox\.ini$/, /^ruff\.toml$/,
  /^eslint\.config\./, /^\.eslintrc/, /^prettier\.config\./,
  /^\.gitlab-ci\.yml$/, /^\.github\/workflows\//,
  /^src\/(?:index|main|app|server|cli)\.[a-z0-9]+$/i,
  /^bin\//, /^scripts\//, /^test\//, /^tests\//, /^migrations?\//,
];

function git(cwd, args) {
  try {
    return execFileSync('git', ['-C', cwd, ...args], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

function walkFiles(root, maxFiles) {
  const files = [];
  const queue = [root];
  while (queue.length > 0 && files.length < maxFiles) {
    const dir = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (files.length >= maxFiles) break;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) queue.push(full);
      } else if (entry.isFile()) {
        files.push(path.relative(root, full));
      }
    }
  }
  return files;
}

function trackedFiles(root, maxFiles) {
  const raw = execFileSync('git', ['-C', root, 'ls-files', '-co', '--exclude-standard', '-z'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  const unique = [...new Set(raw.split('\0').filter(Boolean))];
  return unique.slice(0, maxFiles);
}

function fileList(root, maxFiles) {
  try {
    const files = trackedFiles(root, maxFiles);
    return { files, fromGit: true };
  } catch {
    return { files: walkFiles(root, maxFiles), fromGit: false };
  }
}

function countBy(items, keyFn) {
  const counts = new Map();
  for (const item of items) {
    const key = keyFn(item);
    if (!key) continue;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  return [...counts.entries()].sort((left, right) => right[1] - left[1]);
}

function topDirectories(files) {
  return countBy(files, (file) => {
    const parts = file.split('/');
    return parts.length > 1 ? parts[0] : null;
  }).slice(0, 12).map(([name, count]) => ({ name, count }));
}

function keyFiles(files) {
  const selected = [];
  for (const file of files) {
    const normalized = file.replaceAll('\\', '/');
    if (KEY_FILE_PATTERNS.some((pattern) => pattern.test(normalized))) {
      selected.push(normalized);
      if (selected.length >= 80) break;
    }
  }
  return selected;
}

function packageScripts(root) {
  try {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    return pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  } catch {
    return {};
  }
}

function readmeTitle(root, files) {
  const candidate = files.find((file) => /^readme(?:\.|$)/i.test(file));
  if (!candidate) return null;
  try {
    const text = fs.readFileSync(path.join(root, candidate), 'utf8').slice(0, 4000);
    const match = text.match(/^#\s+(.+)$/m);
    return match ? match[1].trim() : null;
  } catch {
    return null;
  }
}

function projectType(files) {
  const names = new Set(files.map((file) => path.basename(file)));
  if (names.has('package.json')) return 'node';
  if (names.has('pyproject.toml') || [...names].some((name) => /^requirements.*\.txt$/.test(name))) return 'python';
  if (names.has('Cargo.toml')) return 'rust';
  if (names.has('go.mod')) return 'go';
  if (names.has('pom.xml') || names.has('build.gradle') || names.has('build.gradle.kts')) return 'java';
  if (names.has('Gemfile')) return 'ruby';
  if (names.has('composer.json')) return 'php';
  return 'generic';
}

function gitInfo(root) {
  if (git(root, ['rev-parse', '--is-inside-work-tree']) !== 'true') {
    return { isRepo: false };
  }
  const gitRoot = git(root, ['rev-parse', '--show-toplevel']) || root;
  const status = git(gitRoot, ['status', '--porcelain']);
  const recent = git(gitRoot, ['log', '-20', '--format=%H%x09%an%x09%ad%x09%s', '--date=short']);
  const commits = recent
    ? recent.split('\n').filter(Boolean).map((line) => {
      const [hash, author, date, ...subject] = line.split('\t');
      return { hash, author, date, subject: subject.join('\t') };
    })
    : [];
  const contributors = git(gitRoot, ['shortlog', '-sn', '--all'])
    .split('\n')
    .filter(Boolean)
    .slice(0, 10)
    .map((line) => {
      const match = line.trim().match(/^(\d+)\s+(.+)$/);
      return match ? { commits: Number(match[1]), name: match[2] } : null;
    })
    .filter(Boolean);
  const hot = git(gitRoot, ['log', '-100', '--name-only', '--pretty=format:'])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !SKIP_DIRS.has(line.split('/')[0]));
  const hotFiles = countBy(hot, (file) => file).slice(0, 15).map(([file, changes]) => ({ file, changes }));

  return {
    isRepo: true,
    root: gitRoot,
    branch: git(gitRoot, ['branch', '--show-current']) || null,
    remote: git(gitRoot, ['remote', 'get-url', 'origin']) || null,
    clean: status === '',
    changedFiles: status ? status.split('\n').filter(Boolean).length : 0,
    commitCount: Number(git(gitRoot, ['rev-list', '--count', 'HEAD']) || 0) || null,
    lastCommit: commits[0] || null,
    recentCommits: commits,
    contributors,
    hotFiles,
    tags: git(gitRoot, ['tag', '--sort=-creatordate']).split('\n').filter(Boolean).slice(0, 10),
    branches: git(gitRoot, ['branch', '-a', '--format=%(refname:short)']).split('\n').filter(Boolean).slice(0, 20),
  };
}

export function scanRepository(target = process.cwd(), { maxFiles = 5000 } = {}) {
  const requested = path.resolve(target);
  const repoGit = gitInfo(requested);
  const root = repoGit.isRepo ? repoGit.root : requested;
  const limit = Math.min(20000, Math.max(100, Number(maxFiles) || 5000));
  const { files: listed, fromGit } = fileList(root, limit);
  const files = listed.slice(0, limit);
  const truncated = listed.length >= limit;

  const extensions = countBy(files, (file) => path.extname(file).toLowerCase() || '(none)')
    .slice(0, 15)
    .map(([extension, count]) => ({ extension, count }));
  const languages = countBy(files, (file) => LANGUAGE_BY_EXT[path.extname(file).toLowerCase()])
    .slice(0, 10)
    .map(([language, count]) => ({ language, count }));

  return {
    requested,
    root,
    projectType: projectType(files),
    files: {
      total: files.length,
      truncated,
      fromGit,
      key: keyFiles(files),
      extensions,
      languages,
      topDirectories: topDirectories(files),
    },
    readmeTitle: readmeTitle(root, files),
    scripts: packageScripts(root),
    git: repoGit,
    notes: [
      !repoGit.isRepo ? 'not a git repository; git history is unavailable' : null,
      repoGit.isRepo && !repoGit.clean ? `${repoGit.changedFiles} uncommitted change(s)` : null,
      truncated ? `file list truncated at ${limit}` : null,
    ].filter(Boolean),
  };
}

export function formatScan(brief) {
  const lines = [];
  lines.push(`root: ${brief.root}`);
  lines.push(`type: ${brief.projectType}${brief.readmeTitle ? ` — ${brief.readmeTitle}` : ''}`);
  if (brief.git.isRepo) {
    lines.push(`git: ${brief.git.branch || 'detached'}${brief.git.clean ? ', clean' : `, ${brief.git.changedFiles} changed`}${brief.git.commitCount ? `, ${brief.git.commitCount} commits` : ''}`);
    if (brief.git.remote) lines.push(`remote: ${brief.git.remote}`);
  } else {
    lines.push('git: not a repository');
  }
  lines.push(`files: ${brief.files.total}${brief.files.truncated ? ' (truncated)' : ''}`);
  if (brief.files.languages.length > 0) {
    lines.push(`languages: ${brief.files.languages.map((item) => `${item.language} ${item.count}`).join(', ')}`);
  }
  if (brief.files.topDirectories.length > 0) {
    lines.push(`directories: ${brief.files.topDirectories.map((item) => `${item.name}/ ${item.count}`).join(', ')}`);
  }
  if (brief.files.key.length > 0) lines.push(`key files: ${brief.files.key.slice(0, 30).join(', ')}`);
  if (Object.keys(brief.scripts).length > 0) {
    lines.push(`scripts: ${Object.entries(brief.scripts).map(([name, command]) => `${name}=${command}`).join(' | ')}`);
  }
  if (brief.git.lastCommit) {
    lines.push(`last commit: ${brief.git.lastCommit.hash.slice(0, 8)} ${brief.git.lastCommit.date} ${brief.git.lastCommit.subject}`);
  }
  if (brief.git.hotFiles?.length) {
    lines.push(`hot files: ${brief.git.hotFiles.slice(0, 8).map((item) => `${item.file} (${item.changes})`).join(', ')}`);
  }
  if (brief.git.tags?.length) lines.push(`tags: ${brief.git.tags.join(', ')}`);
  if (brief.notes.length > 0) lines.push(`notes: ${brief.notes.join('; ')}`);
  return lines.join('\n');
}

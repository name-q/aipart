// 归档内容检查：路径、排除项、敏感信息、未声明的执行步骤。
// 所有问题只返回「文件位置 + 原因」，不回显敏感原文。

/** 不允许进入归档的目录（任意层级）。 */
const EXCLUDED_DIRS = new Set([
  'node_modules', 'dist', 'build', 'coverage', 'reports', '.git', '.svn', '.hg',
  '.cache', '.turbo', '.vite', '.next', '.parcel-cache', '.idea', '.vscode', 'logs',
]);

/** 不允许进入归档的文件名。 */
const EXCLUDED_FILE_PATTERNS = [
  /^\.env(\..+)?$/, // 真实环境文件；.env.example 单独放行
  /\.log$/,
  /^\.DS_Store$/,
  /^Thumbs\.db$/,
  /\.tsbuildinfo$/,
  /^\.npmrc\.local$/,
];

/** 凭据类文件名。 */
const SECRET_FILE_PATTERNS = [
  /\.pem$/, /\.key$/, /\.p12$/, /\.pfx$/, /\.keystore$/, /\.jks$/,
  /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/, /^credentials(\.json)?$/, /^\.netrc$/, /^\.htpasswd$/,
];

const ALLOWED_DOTFILES = new Set(['.env.example', '.gitignore', '.npmrc', '.nvmrc', '.editorconfig', '.prettierrc', '.prettierignore']);

/** 敏感内容检测规则。只报告规则名，不输出匹配到的原文。 */
const SECRET_CONTENT_RULES = [
  { name: '私钥', re: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/ },
  { name: 'AWS 访问密钥', re: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: 'GitHub 令牌', re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/ },
  { name: 'GitLab 令牌', re: /\bglpat-[A-Za-z0-9_-]{20,}\b/ },
  { name: 'npm 令牌', re: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { name: 'Slack 令牌', re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/ },
  { name: '包管理器认证配置', re: /(?:_authToken|_auth|_password)\s*=/ },
  { name: '连接串内嵌口令', re: /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"]+@/i },
  { name: '口令或密钥赋值', re: /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\b\s*[:=]\s*['"][^'"\s]{8,}['"]/i },
];

/** 机器绝对路径（开发者本机目录）。 */
const ABSOLUTE_PATH_RULES = [
  { name: 'macOS 用户目录', re: /\/Users\/[A-Za-z0-9._-]+\// },
  { name: 'Linux 用户目录', re: /\/home\/[A-Za-z0-9._-]+\// },
  { name: 'Windows 用户目录', re: /[A-Za-z]:\\Users\\[^\\\s]+\\/ },
];

/** 安装期会自动执行的脚本，模板不得声明。 */
const LIFECYCLE_SCRIPTS = ['preinstall', 'install', 'postinstall', 'prepare', 'prepublish', 'preprepare', 'postprepare'];

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/**
 * 校验归档内相对路径：POSIX 分隔、无越界、无绝对路径、无保留名。
 * @returns {string | null} 不合法时返回原因
 */
export function checkRelativePath(path) {
  if (typeof path !== 'string' || path === '') return '路径为空';
  if (path.includes('\0')) return '路径含空字符';
  if (path.includes('\\')) return '路径含反斜杠';
  if (path.startsWith('/') || /^[A-Za-z]:/.test(path)) return '绝对路径';
  const segments = path.split('/');
  for (const seg of segments) {
    if (seg === '' ) return '路径含空段';
    if (seg === '.' || seg === '..') return '路径越界';
    if (WINDOWS_RESERVED.test(seg)) return `保留名 ${seg}`;
    if (/[<>:"|?*\x00-\x1f]/.test(seg)) return '路径含非法字符';
  }
  return null;
}

/** 归档内是否存在仅大小写不同的路径。 */
export function findCaseConflicts(paths) {
  const seen = new Map();
  const problems = [];
  for (const p of paths) {
    const key = p.toLowerCase();
    if (seen.has(key) && seen.get(key) !== p) {
      problems.push({ location: p, reason: `与 ${seen.get(key)} 仅大小写不同` });
    } else {
      seen.set(key, p);
    }
  }
  return problems;
}

/** 文件是否属于排除项。返回原因或 null。 */
export function excludedReason(path) {
  const segments = path.split('/');
  const base = segments[segments.length - 1];
  for (const seg of segments.slice(0, -1)) {
    if (EXCLUDED_DIRS.has(seg)) return `排除目录 ${seg}`;
  }
  if (ALLOWED_DOTFILES.has(base)) return null;
  for (const re of EXCLUDED_FILE_PATTERNS) if (re.test(base)) return '排除文件（环境、日志、缓存或构建信息）';
  for (const re of SECRET_FILE_PATTERNS) if (re.test(base)) return '凭据类文件';
  return null;
}

function isProbablyText(data) {
  const n = Math.min(data.length, 8000);
  for (let i = 0; i < n; i++) if (data[i] === 0) return false;
  return true;
}

/** 扫描文本内容：敏感信息与机器绝对路径。 */
export function scanContent(path, data) {
  if (!isProbablyText(data)) return [];
  const problems = [];
  const lines = data.toString('utf8').split('\n');
  lines.forEach((line, i) => {
    for (const rule of SECRET_CONTENT_RULES) {
      if (rule.re.test(line)) problems.push({ location: `${path}:${i + 1}`, reason: `疑似敏感信息（${rule.name}）` });
    }
    for (const rule of ABSOLUTE_PATH_RULES) {
      if (rule.re.test(line)) problems.push({ location: `${path}:${i + 1}`, reason: `含机器绝对路径（${rule.name}）` });
    }
  });
  return problems;
}

/**
 * package.json 的 scripts 只能是档案声明的步骤所需脚本或开发常用命令，且不得含安装期脚本。
 */
export function checkPackageScripts(pkg, declaredScripts) {
  const problems = [];
  const scripts = pkg.scripts ?? {};
  for (const name of LIFECYCLE_SCRIPTS) {
    if (name in scripts) problems.push({ location: `package.json#/scripts/${name}`, reason: '声明了安装期自动执行的脚本' });
  }
  for (const name of declaredScripts) {
    if (!(name in scripts)) problems.push({ location: `package.json#/scripts/${name}`, reason: '档案声明的步骤缺少对应脚本' });
  }
  return problems;
}

export const LIMITS = {
  maxFiles: 2000,
  maxFileBytes: 5 * 1024 * 1024,
  maxTotalBytes: 50 * 1024 * 1024,
};

export interface ParsedCandidateUploadRow {
  full_name: string;
  email: string;
  track: string;
  preferred_language: "python" | "javascript";
  github_url: string | null;
}

export interface ParsedEvaluatorUploadRow {
  full_name: string;
  email: string;
}

export interface RandomBulkAssignment {
  challengeIds: string[];
  evaluatorId: string | null;
}

/**
 * RFC-4180 aware delimited text parser supporting CSV, TSV, and semicolon-delimited exports
 * (including Google Forms / Excel exports with quoted commas and UTF-8 BOM).
 */
export function parseDelimitedRecords(rawText: string): Record<string, string>[] {
  const cleaned = rawText.replace(/^\uFEFF/, "").trim();
  if (!cleaned) return [];

  const firstNewline = cleaned.search(/\r?\n/);
  const headerLine = firstNewline === -1 ? cleaned : cleaned.slice(0, firstNewline);
  const tabCount = (headerLine.match(/\t/g) || []).length;
  const semiCount = (headerLine.match(/;/g) || []).length;
  const commaCount = (headerLine.match(/,/g) || []).length;
  const delimiter =
    tabCount > commaCount && tabCount >= semiCount
      ? "\t"
      : semiCount > commaCount
        ? ";"
        : ",";

  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = "";
  let inQuotes = false;

  for (let i = 0; i < cleaned.length; i++) {
    const ch = cleaned[i];
    if (inQuotes) {
      if (ch === '"') {
        if (cleaned[i + 1] === '"') {
          currentField += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        currentField += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === delimiter) {
      currentRow.push(currentField.trim());
      currentField = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && cleaned[i + 1] === "\n") i += 1;
      currentRow.push(currentField.trim());
      if (currentRow.some((cell) => cell.length > 0)) {
        rows.push(currentRow);
      }
      currentRow = [];
      currentField = "";
    } else {
      currentField += ch;
    }
  }
  currentRow.push(currentField.trim());
  if (currentRow.some((cell) => cell.length > 0)) {
    rows.push(currentRow);
  }

  if (rows.length < 2) return [];
  const headers = rows[0].map((h) => h.trim());
  const records: Record<string, string>[] = [];

  for (let r = 1; r < rows.length; r++) {
    const row = rows[r];
    const obj: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      if (!key) continue;
      obj[key] = (row[c] ?? "").trim();
    }
    records.push(obj);
  }

  return records;
}

function normalizeHeaderKey(key: string): string {
  return key.trim().toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "");
}

function readFieldByAliases(
  record: Record<string, unknown>,
  aliases: string[]
): string {
  const normalizedMap = new Map<string, string>();
  for (const [k, v] of Object.entries(record)) {
    if (v === null || v === undefined) continue;
    const str = String(v).trim();
    if (!str) continue;
    normalizedMap.set(normalizeHeaderKey(k), str);
  }

  for (const alias of aliases) {
    const val = normalizedMap.get(normalizeHeaderKey(alias));
    if (val) return val;
  }

  // Fallback substring match for verbose Google Forms questions (e.g. "Enter your Email Address")
  for (const alias of aliases) {
    const normAlias = normalizeHeaderKey(alias);
    for (const [key, val] of normalizedMap.entries()) {
      if (
        normAlias === "name" &&
        (key === "first_name" ||
          key === "firstname" ||
          key === "last_name" ||
          key === "lastname")
      ) {
        continue;
      }
      if (key.includes(normAlias)) return val;
    }
  }
  return "";
}

function deriveNameFromEmail(email: string): string {
  const local = email.split("@")[0] || "Candidate";
  return local
    .replace(/[._-]+/g, " ")
    .replace(/\b\w/g, (m) => m.toUpperCase())
    .trim();
}

function isValidEmail(email: string): boolean {
  const trimmed = email.trim();
  const at = trimmed.indexOf("@");
  return at > 0 && trimmed.indexOf(".", at) > at + 1 && !/\s/.test(trimmed);
}

export function normalizeCandidateRows(records: Record<string, unknown>[]): {
  rows: ParsedCandidateUploadRow[];
  skippedCount: number;
} {
  const seen = new Set<string>();
  const rows: ParsedCandidateUploadRow[] = [];
  let skippedCount = 0;

  for (const rec of records) {
    const email = readFieldByAliases(rec, [
      "email",
      "email_address",
      "candidate_email",
      "work_email",
      "mail",
      "e_mail",
    ]).toLowerCase();

    if (!isValidEmail(email)) {
      skippedCount += 1;
      continue;
    }
    if (seen.has(email)) {
      skippedCount += 1;
      continue;
    }
    seen.add(email);

    let fullName = readFieldByAliases(rec, [
      "full_name",
      "candidate_name",
      "student_name",
      "applicant_name",
      "name",
    ]);
    if (!fullName) {
      const first = readFieldByAliases(rec, ["first_name", "firstname", "given_name"]);
      const last = readFieldByAliases(rec, ["last_name", "lastname", "surname"]);
      fullName = `${first} ${last}`.trim();
    }
    if (!fullName) {
      fullName = deriveNameFromEmail(email);
    }

    const track =
      readFieldByAliases(rec, ["track", "role", "position", "stream", "department"]) ||
      "Full-Stack Engineer";

    const rawLang = readFieldByAliases(rec, [
      "preferred_language",
      "coding_language",
      "language",
      "lang",
    ]).toLowerCase();
    const preferred_language: "python" | "javascript" =
      rawLang.includes("js") ||
      rawLang.includes("javascript") ||
      rawLang.includes("node") ||
      rawLang.includes("ts")
        ? "javascript"
        : "python";

    const github = readFieldByAliases(rec, [
      "github_url",
      "github",
      "portfolio",
      "profile_url",
    ]);

    rows.push({
      full_name: fullName,
      email,
      track,
      preferred_language,
      github_url: github || null,
    });
  }

  return { rows, skippedCount };
}

export function normalizeEvaluatorRows(records: Record<string, unknown>[]): {
  rows: ParsedEvaluatorUploadRow[];
  skippedCount: number;
} {
  const seen = new Set<string>();
  const rows: ParsedEvaluatorUploadRow[] = [];
  let skippedCount = 0;

  for (const rec of records) {
    const email = readFieldByAliases(rec, [
      "email",
      "email_address",
      "evaluator_email",
      "work_email",
      "mail",
      "e_mail",
    ]).toLowerCase();

    if (!isValidEmail(email)) {
      skippedCount += 1;
      continue;
    }
    if (seen.has(email)) {
      skippedCount += 1;
      continue;
    }
    seen.add(email);

    let fullName = readFieldByAliases(rec, [
      "full_name",
      "evaluator_name",
      "reviewer_name",
      "name",
    ]);
    if (!fullName) {
      const first = readFieldByAliases(rec, ["first_name", "firstname"]);
      const last = readFieldByAliases(rec, ["last_name", "lastname"]);
      fullName = `${first} ${last}`.trim();
    }
    if (!fullName) {
      fullName = deriveNameFromEmail(email);
    }

    rows.push({
      full_name: fullName,
      email,
    });
  }

  return { rows, skippedCount };
}

function shuffleCopy<T>(items: T[], rng: () => number = Math.random): T[] {
  const copy = [...items];
  for (let i = copy.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
}

/**
 * Randomly assigns `k` distinct challenges from `challengePoolIds` and a balanced-random
 * evaluator from `evaluatorPoolIds` for each candidate in a bulk invitation batch.
 */
export function buildRandomBulkAssignments(params: {
  count: number;
  challengePoolIds: string[];
  problemsPerCandidate: number;
  evaluatorPoolIds: string[];
  rng?: () => number;
}): RandomBulkAssignment[] {
  const rng = params.rng ?? Math.random;
  const uniqueChallenges = Array.from(
    new Set(params.challengePoolIds.filter(Boolean))
  );
  const uniqueEvaluators = Array.from(
    new Set(params.evaluatorPoolIds.filter(Boolean))
  );

  if (uniqueChallenges.length === 0 || params.count <= 0) {
    return [];
  }

  const k = Math.max(
    1,
    Math.min(Math.floor(params.problemsPerCandidate), uniqueChallenges.length)
  );

  let evaluatorDeck: string[] = [];
  const assignments: RandomBulkAssignment[] = [];

  for (let i = 0; i < params.count; i++) {
    const challengeIds = shuffleCopy(uniqueChallenges, rng).slice(0, k);

    let evaluatorId: string | null = null;
    if (uniqueEvaluators.length > 0) {
      if (evaluatorDeck.length === 0) {
        evaluatorDeck = shuffleCopy(uniqueEvaluators, rng);
      }
      evaluatorId = evaluatorDeck.pop() ?? null;
    }

    assignments.push({ challengeIds, evaluatorId });
  }

  return assignments;
}

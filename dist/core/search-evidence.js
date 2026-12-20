/** Keep punctuation for ranking only. Word splitting conflates e.g. BUG-1
 * and BUG-12 and drops a one-digit suffix altogether. */
const REFERENCE = /\b(?:[\w.-]{1,80}\.[a-z]{1,12}:\d{1,9}(?:-\d{1,9})?|[a-z][a-z0-9]{0,23}-\d{1,10})\b/gi;
export function queryReferences(query) {
    return new Set((query.slice(0, 2048).match(REFERENCE) ?? []).slice(0, 8).map((s) => s.toLowerCase()));
}
export function matchesReference(text, refs) {
    if (!refs.size)
        return false;
    for (const [ref] of text.matchAll(REFERENCE)) {
        if (refs.has(ref.toLowerCase()))
            return true;
    }
    return false;
}
/** Compare distinct terms in one passage. Never pool unrelated weaker
 * matches from different lines to hide a complementary source. */
function covers(lead, other) {
    if (lead.matches.size < other.matches.size)
        return false;
    for (const term of other.matches.keys())
        if (!lead.matches.has(term))
            return false;
    return true;
}
const HISTORY = /历史|当时|曾经|原先|旧版|\b(?:historical|originally|previously)\b/i;
const CURRENT = /当前|最新|现在|是否已|已修|现行|\b(?:current|currently|latest|now|fixed)\b/i;
const QUESTION = /[?？]$/;
const ANSWER = /支持|可用|已确认|不兼容|\b(?:supports?|available|verified|confirmed)\b/i;
const TEST_FILE = /\b([\w-]{2,80})\.(?:test|spec)\.[a-z0-9]+\b([^。；;\n]{0,64})/gi;
const IMPLEMENTATION = /\b([\w-]{2,80})\.[a-z]{1,12}\b(?!\.)/gi;
const PASS = /全绿|测试通过|\b(?:passed|pass|green)\b/i;
const FAILED = /失败|未通过|\b(?:fail(?:ed|ure|s)?|not|never)\b/i;
const REVIEWED = /过期|已存在|实测|已验证|已移除|已删除|\b(?:verified|removed|obsolete|outdated|deprecated)\b/i;
const MISSING = /(?:缺少|没有|无|\b(?:no|missing|without)\s+)\s*([a-z][\w-]{1,63})\s+(api|cli|sdk|plugin|command|tool)\b/gi;
const VERSION = /\bv?\d+\.\d+\.\d+(?:-[a-z0-9]+(?:\.[a-z0-9]+)*)?\b/gi;
const ACTUAL = /(?:实际|实测|\bactual(?:ly)?\b)\s*([a-z][\w-]{1,63})\s*[=:：]\s*/i;
const PACKAGE_FIELD = /(@[\w.-]+\/[\w.*-]+)\s+([a-z][\w-]{1,63})\b/gi;
const ALTERNATIVE_WEIGHT = 0.1;
function fieldName(name) {
    return name.toLowerCase().replace(/dependenc(?:y|ies)$/, "deps");
}
/** A source reference in the query and a correction in that exact source
 * must agree on both the field and the displaced version. A larger version,
 * a filename order or a timestamp alone does not establish replacement. */
function recordCorrection(text, terms, query, replaced) {
    const assignment = ACTUAL.exec(text);
    if (!assignment?.[1])
        return;
    const field = fieldName(assignment[1]);
    if (!terms.some((term) => fieldName(term) === field))
        return;
    const value = text.slice(assignment.index + assignment[0].length);
    const current = value.match(VERSION)?.[0];
    if (!current || !value.startsWith(current))
        return;
    const old = new Set(text.slice(0, assignment.index).match(VERSION));
    if (old.size !== 1 || old.has(current))
        return;
    const version = [...old][0];
    // Only the query can bind a scoped package to the corrected field.
    let scoped = false;
    for (const [, pkg, key] of query.matchAll(PACKAGE_FIELD)) {
        if (!pkg || !key || fieldName(key) !== field)
            continue;
        replaced.add(pkg.toLowerCase() + "@" + version);
        scoped = true;
    }
    if (!scoped)
        replaced.add(field + "@" + version);
}
function matchesCorrection(text, replaced) {
    if (!replaced.size)
        return false;
    const versions = new Set(text.match(VERSION));
    if (versions.size !== 1)
        return false;
    const version = [...versions][0];
    for (const [word] of text.matchAll(/@[\w.-]+\/[\w.*-]+|\b[a-z][\w-]{1,63}\b/gi)) {
        if (replaced.has(fieldName(word) + "@" + version))
            return true;
    }
    return false;
}
/** Inferences affect only ranking for this query. A historical lookup can
 * still retrieve the original report and no inference mutates the store. */
export function rankEvidence(groups, query, terms, words) {
    const entries = [...groups];
    if (HISTORY.test(query))
        return entries;
    const currentOnly = CURRENT.test(query);
    if (entries.length < 2)
        return currentOnly ? entries.filter((entry) => !entry.archived) : entries;
    const tested = new Map();
    const replaced = new Set();
    const answered = new Set();
    const question = /是否|能否|可否|[?？]|\b(?:does|do|can|is|are)\b/i.test(query);
    const subjects = new Set(terms.filter((term) => /^[a-z][\w-]{3,}$/i.test(term) && !/^(?:does|supports?|available|with|this|that)$/i.test(term)));
    for (const entry of entries) {
        if (entry.archived || entry.pending || QUESTION.test(entry.text.trimEnd()))
            continue;
        if (entry.referenced) {
            recordCorrection(entry.text, terms, query.slice(0, 2048), replaced);
        }
        if ((question || subjects.size >= 2) && ANSWER.test(entry.text)) {
            for (const [word] of entry.text.toLowerCase().matchAll(/\b[a-z]\w+\b/g)) {
                if (subjects.has(word))
                    answered.add(word);
            }
        }
        if (!PASS.test(entry.text) || entry.text.match(MISSING))
            continue;
        // A generic suite for the same word is insufficient. Require either
        // an interface-specific suite or a matching implementation file.
        const files = new Set(Array.from(entry.text.matchAll(IMPLEMENTATION), (m) => m[1]?.toLowerCase()));
        for (const [, stem, result] of entry.text.matchAll(TEST_FILE)) {
            if (!result || !PASS.test(result) || FAILED.test(result))
                continue;
            const name = stem?.toLowerCase();
            if (!name || !(files.has(name) || /-(?:api|cli|sdk|plugin|command|tool)$/.test(name)))
                continue;
            if ((tested.get(name)?.score ?? 0) < entry.score)
                tested.set(name, entry);
        }
    }
    for (const entry of entries) {
        if (entry.archived || entry.pending)
            continue;
        if (QUESTION.test(entry.text.trimEnd())) {
            if (answered.size) {
                const shared = new Set(entry.text.toLowerCase().match(/\b[a-z]\w+\b/g)?.filter((word) => answered.has(word)));
                if (shared.size >= (question ? 1 : 2))
                    entry.score *= ALTERNATIVE_WEIGHT;
            }
            continue;
        }
        if (!entry.referenced && matchesCorrection(entry.text, replaced))
            entry.score *= ALTERNATIVE_WEIGHT;
        if (!tested.size || REVIEWED.test(entry.text))
            continue;
        for (const [, name, kind] of entry.text.toLowerCase().matchAll(MISSING)) {
            if (!name || !kind || !terms.includes(name))
                continue;
            const result = tested.get(name + "-" + kind) ?? tested.get(name);
            if (!result || result === entry)
                continue;
            result.score = Math.max(result.score, entry.score);
            entry.score *= ALTERNATIVE_WEIGHT;
            break;
        }
    }
    // Compare distinct IDF mass, so a repeated word cannot crowd other facts
    // out of a precise result. Use only live statements for the IDF cutoff.
    let strongest = 0;
    let lead;
    let handbook;
    const archive = new Map();
    for (const entry of entries) {
        if (!entry.pending && (!entry.archived || !currentOnly) && (!lead || entry.score > lead.score))
            lead = entry;
        if (entry.archived && !currentOnly) {
            // Neutral lookups can locate a pinned record. For the same query
            // coverage prefer a concise excerpt over repeated terms in a long one.
            const best = archive.get(entry.primary.rel);
            if (!best || entry.distinctScore > best.distinctScore ||
                (entry.distinctScore === best.distinctScore && entry.text.length < best.text.length)) {
                archive.set(entry.primary.rel, entry);
            }
        }
        if (!entry.archived && !entry.pending && entry.matches.size >= 3) {
            if (!QUESTION.test(entry.text.trimEnd())) {
                strongest = Math.max(strongest, Math.min(entry.distinctScore, entry.score));
            }
            if (entry.primary.rel === "MEMORY.md" && entry.matches.size * 2 >= terms.length &&
                (!handbook || entry.distinctScore > handbook.distinctScore))
                handbook = entry;
        }
    }
    // When one line covers a detailed lookup in full, avoid filling the
    // window with fragments matching less than half the distinct terms.
    // Keep close alternatives, explicit references and pending corrections.
    // Count independent words before CJK expansion. One long name alone
    // can yield many overlapping bigrams.
    const distinctWords = new Set(words.filter((word) => word.length >= 2).map((word) => word.toLowerCase())).size;
    // A pinned excerpt is already a fallback. When it covers a majority
    // of a detailed query require more than a stray overlap for additional
    // archive lines and unanswered questions, even after query rewriting.
    const fullMatch = lead?.matches.size === terms.length;
    const focused = lead && distinctWords >= 5 && (lead.archived
        ? lead.matches.size * 2 > terms.length && (lead.referenced || lead.distinctScore >= strongest / 2)
        : fullMatch);
    const tentative = lead && (lead.archived || QUESTION.test(lead.text.trimEnd()));
    return entries.filter((entry) => {
        // A prompt like "Does X support Y?" matches answer vocabulary but adds
        // no evidence when a more specific statement covers all its terms.
        // This also applies to a neutral lookup whose best passage is pinned.
        if (lead && distinctWords >= 3 && !entry.pending && !entry.referenced && entry.uncitedRecap &&
            QUESTION.test(entry.text.trimEnd()) && !QUESTION.test(lead.text.trimEnd()) &&
            entry.matches.size * 2 < lead.matches.size && covers(lead, entry))
            return false;
        if (focused && !entry.pending && !entry.referenced && entry.matches.size * 2 < terms.length &&
            (fullMatch || entry.archived || QUESTION.test(entry.text.trimEnd()))) {
            return tentative && !entry.archived && !QUESTION.test(entry.text.trimEnd()) &&
                (ANSWER.test(entry.text) || REVIEWED.test(entry.text) || PASS.test(entry.text));
        }
        if (entry.archived) {
            const best = archive.get(entry.primary.rel);
            return !currentOnly && (entry.referenced || (entry.distinctScore >= strongest / 2 &&
                (!best || best === entry || !covers(best, entry))));
        }
        // Unattributed legacy recaps can contain earlier states. A consolidated
        // passage matching a strict superset of the same terms takes precedence
        // on a focused lookup. This has no effect on durable fact state.
        if (handbook && distinctWords >= 3 && !entry.pending && !entry.referenced &&
            entry.uncitedRecap &&
            handbook.matches.size > entry.matches.size && covers(handbook, entry) &&
            !REVIEWED.test(entry.text) && !ANSWER.test(entry.text) && !PASS.test(entry.text))
            return false;
        return entry.pending || entry.referenced || entry.matches.size > 2 || entry.score >= strongest / 5;
    });
}
/** Lexical tie-breaker for the model, calculated on the visible excerpt.
 * Keep compound identifiers intact. CJK phrases can occur without spaces.
 * This is not a confidence score and never excludes a semantic alternative. */
export function exactTermCoverage(query, excerpt) {
    const words = (value) => value.toLowerCase().match(/[\p{L}\p{N}]+(?:[_.:/-][\p{L}\p{N}]+)*/gu) ?? [];
    const terms = new Set(words(query.slice(0, 2048)).filter((w) => w.length >= 2).slice(0, 32));
    if (terms.size < 2)
        return undefined;
    const text = excerpt.toLowerCase();
    const tokens = new Set(words(text));
    let matched = 0;
    for (const term of terms) {
        if (tokens.has(term) || (/^\p{Script=Han}+$/u.test(term) && text.includes(term)))
            matched++;
    }
    return matched + "/" + terms.size;
}
